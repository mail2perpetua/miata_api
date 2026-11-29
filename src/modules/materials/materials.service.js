import { withTransaction } from '../../config/db.js';
import { AppError, forbidden, notFound } from '../../utils/AppError.js';
import { logActivity } from '../../services/activity.service.js';
import { notifyUsers } from '../../services/notification.service.js';
import { assertPlacement, MATERIAL_WORDING } from '../../services/placement.service.js';
import { deleteStoredFile, recordUpload } from '../../services/storage.service.js';
import { isImageMime } from '../../utils/fileTypes.js';
import * as repo from './materials.repository.js';

// Course material (migration 024): documents (PDF, Word, PowerPoint, Excel, …) and links professors and admins share in
// a course or one of its modules — course-wide, or with one batch (the assignment placement rules). Students see the
// published material of their courses that is for them, with the module (or the course) it belongs to.

const invalid = (field, message) => new AppError(422, 'VALIDATION_ERROR', message, { [field]: message });
const scopeOf = (actor) => (actor.role === 'professor' ? actor.id : null);

/** Course-wide material a professor sees through a batch is read-only for them; only its own professors change it. */
function assertManages(material) {
  if (!material.can_manage) {
    throw forbidden('This course-wide material is managed by the course professors. You can open it, but not change it.');
  }
}

/** A file material carries an uploaded file and no link; a link material a web address and no file. */
function assertContent(kind, { url, hasFile, fileSent }) {
  if (kind === 'file') {
    if (!hasFile) throw invalid('file', 'Choose the file to upload');
    if (url) throw invalid('url', 'A file material has no web address. Add the link as a separate material.');
  } else {
    if (fileSent) throw invalid('file', 'A link has no file. Upload the file as a separate material.');
    if (!url) throw invalid('url', 'Enter the web address');
  }
}

/**
 * With `fileType` (the Documents and Images tabs of Video Upload) the material is a file of that type: an image is JPG,
 * PNG, WebP or GIF, a document any other material file. `kind` is the material's kind; `mimeType` its (new) file's type.
 */
function assertFileType(fileType, { kind, mimeType }) {
  if (!fileType) return;
  if (kind !== 'file') throw invalid('kind', 'A link is neither a document nor an image. Manage links under Course Materials.');
  if (!mimeType) return; // no file yet: assertContent reports it
  if (fileType === 'image' && !isImageMime(mimeType)) throw invalid('file', 'Choose an image: JPG, PNG, WebP or GIF');
  if (fileType === 'document' && isImageMime(mimeType)) {
    throw invalid('file', 'Choose a document (PDF, Word, PowerPoint, Excel, ZIP or text). Upload images under Images.');
  }
}

async function notifyPublished(material, db) {
  await notifyUsers(
    await repo.audienceStudentIds(material, db),
    { type: 'material_published', title: `New course material: ${material.title}`, link: `/student/courses/${material.course_id}` },
    db,
  );
}

async function detachFile(fileId, db) {
  if (!fileId) return null;
  const { rows } = await db.query('DELETE FROM files WHERE id = $1 RETURNING storage_key', [fileId]);
  return rows[0]?.storage_key ?? null;
}

export const listMaterials = (actor, query) => repo.listMaterials(scopeOf(actor), query);

export async function getMaterial(actor, materialId, db) {
  const material = await repo.findMaterial(scopeOf(actor), materialId, db);
  if (!material) throw notFound('Material');
  return material;
}

export async function createMaterial(actor, data, file) {
  const kind = data.kind ?? (file || data.fileType ? 'file' : 'link');
  assertFileType(data.fileType, { kind, mimeType: file?.canonicalMime });
  assertContent(kind, { url: data.url, hasFile: Boolean(file), fileSent: Boolean(file) });
  const id = await withTransaction(async (db) => {
    await assertPlacement(scopeOf(actor), data, db, MATERIAL_WORDING);
    const stored = file ? await recordUpload(file, 'material', actor.id, db) : null;
    const row = await repo.insertMaterial({ ...data, kind }, stored?.id ?? null, actor.id, db);
    if (row.is_published) await notifyPublished(row, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'material.created',
        entityType: 'material',
        entityId: row.id,
        description: `${actor.full_name} added ${kind === 'file' ? 'file' : 'link'} "${row.title}"${row.is_published ? '' : ' (draft)'}`,
        metadata: { courseId: row.course_id, moduleId: row.module_id, batchId: row.batch_id, sizeBytes: stored?.size_bytes },
      },
      db,
    );
    return row.id;
  });
  return getMaterial(actor, id);
}

/** Change a material's details or placement; a file material may get a new file (the old one is deleted). */
export async function updateMaterial(actor, materialId, data, file) {
  let staleKey = null;
  await withTransaction(async (db) => {
    const existing = await repo.findMaterial(scopeOf(actor), materialId, db, { lock: true });
    if (!existing) throw notFound('Material');
    assertManages(existing);
    if (data.kind && data.kind !== existing.kind) {
      throw invalid('kind', 'A file cannot become a link (or a link a file). Add a new material instead.');
    }
    assertFileType(data.fileType, { kind: existing.kind, mimeType: file ? file.canonicalMime : existing.file_type });
    assertContent(existing.kind, { url: data.url, hasFile: Boolean(file || existing.file_id), fileSent: Boolean(file) });
    await assertPlacement(scopeOf(actor), data, db, MATERIAL_WORDING);
    const fileId = file ? (await recordUpload(file, 'material', actor.id, db)).id : existing.file_id;
    const updated = await repo.updateMaterial(materialId, { ...data, url: existing.kind === 'link' ? data.url : null }, fileId, db);
    if (fileId !== existing.file_id) staleKey = await detachFile(existing.file_id, db);
    if (updated.is_published && !existing.is_published) await notifyPublished(updated, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'material.updated',
        entityType: 'material',
        entityId: materialId,
        description: `${actor.full_name} updated material "${updated.title}"${file ? ' (new file)' : ''}`,
      },
      db,
    );
  });
  if (staleKey) await deleteStoredFile(staleKey);
  return getMaterial(actor, materialId);
}

export async function setPublished(actor, materialId, isPublished) {
  await withTransaction(async (db) => {
    const existing = await repo.findMaterial(scopeOf(actor), materialId, db, { lock: true });
    if (!existing) throw notFound('Material');
    assertManages(existing);
    if (existing.is_published === isPublished) return;
    const updated = await repo.setPublished(materialId, isPublished, db);
    if (isPublished) await notifyPublished(updated, db);
    await logActivity(
      {
        actorId: actor.id,
        action: isPublished ? 'material.published' : 'material.unpublished',
        entityType: 'material',
        entityId: materialId,
        description: `${actor.full_name} ${isPublished ? 'published' : 'unpublished'} material "${updated.title}"`,
      },
      db,
    );
  });
  return getMaterial(actor, materialId);
}

export async function deleteMaterial(actor, materialId) {
  let staleKey = null;
  await withTransaction(async (db) => {
    const existing = await repo.findMaterial(scopeOf(actor), materialId, db, { lock: true });
    if (!existing) throw notFound('Material');
    assertManages(existing);
    await repo.deleteMaterial(materialId, db);
    staleKey = await detachFile(existing.file_id, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'material.deleted',
        entityType: 'material',
        entityId: materialId,
        description: `${actor.full_name} deleted material "${existing.title}"`,
        metadata: { courseId: existing.course_id },
      },
      db,
    );
  });
  if (staleKey) await deleteStoredFile(staleKey);
}

export async function materialFile(actor, materialId) {
  await getMaterial(actor, materialId);
  const file = await repo.fileRow(materialId);
  if (!file) throw notFound('File');
  return file;
}

// ─── Students ───────────────────────────────────────────────────────────

export const studentMaterials = (studentId, filters) => repo.studentMaterials(studentId, filters);

export async function studentMaterialFile(studentId, materialId) {
  const file = await repo.studentMaterialFile(studentId, materialId);
  if (!file) throw notFound('Material');
  return file;
}
