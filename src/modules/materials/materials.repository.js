import { pool } from '../../config/db.js';
import {
  professorAssignmentPredicate,
  professorAssignmentVisiblePredicate,
  studentCoursePredicate,
  studentMaterialPredicate,
} from '../../repositories/scope.js';
import { limitOffset, orderBy, paged, SqlBuilder } from '../../utils/sql.js';

// Course material (migration 024). Manager queries take `professorId`: a professor sees the material they manage plus
// course-wide material in their batches' courses (read-only), by the assignment rules (repositories/scope.js; the
// predicates read `batch_id`, `course_id` and `module_id` of the aliased row). `null` means an admin, who sees everything.

const FROM = `FROM course_materials mt
  JOIN courses c ON c.id = mt.course_id
  LEFT JOIN modules m ON m.id = mt.module_id
  LEFT JOIN batches mtb ON mtb.id = mt.batch_id
  LEFT JOIN files f ON f.id = mt.file_id
  LEFT JOIN users cb ON cb.id = mt.created_by`;

/** Everything about a material but the file's storage key. */
const COLUMNS = `mt.id, mt.course_id, mt.module_id, mt.batch_id, mt.kind, mt.title, mt.description, mt.url, mt.file_id, mt.position,
  mt.is_published, mt.published_at, mt.created_by, mt.created_at, mt.updated_at,
  c.title AS course_title, c.code AS course_code, m.title AS module_title, mtb.name AS batch_name, mtb.code AS batch_code,
  f.original_name AS file_name, f.size_bytes AS file_size, f.mime_type AS file_type, cb.full_name AS created_by_name`;

const canManage = (p) => (p ? professorAssignmentPredicate('mt', p) : 'TRUE');

/** Material shared with the batch, or course-wide in a course the batch takes. */
const materialInBatch = (b) => `(mt.batch_id = ${b} OR (mt.batch_id IS NULL AND EXISTS (
  SELECT 1 FROM batch_courses bc WHERE bc.batch_id = ${b} AND bc.course_id = mt.course_id)))`;

const SORTS = { title: 'mt.title', created_at: 'mt.created_at', position: 'mt.position' };

export async function listMaterials(
  professorId,
  { page, pageSize, search, sort, order, courseId, moduleId, batchId, kind, fileType, published },
) {
  const q = new SqlBuilder();
  const p = professorId ? q.param(professorId) : null;
  if (p) q.where(professorAssignmentVisiblePredicate('mt', p));
  if (batchId) q.where(materialInBatch(q.param(batchId)));
  q.search(search, ['mt.title', 'c.title', 'm.title', 'f.original_name']);
  if (courseId) q.where(`mt.course_id = ${q.param(courseId)}`);
  if (moduleId) q.where(`mt.module_id = ${q.param(moduleId)}`);
  if (kind) q.where(`mt.kind = ${q.param(kind)}`);
  // Images are files stored with an image/* type (JPG, PNG, WebP, GIF); documents are every other file.
  if (fileType) q.where(`(mt.kind = 'file' AND f.mime_type ${fileType === 'image' ? '' : 'NOT '}LIKE 'image/%')`);
  if (published !== undefined) q.where(`mt.is_published = ${q.param(published)}`);
  return paged(
    pool,
    `SELECT ${COLUMNS}, ${canManage(p)} AS can_manage, count(*) OVER () AS total_count
       ${FROM} ${q.whereClause()}
       ${orderBy(sort, order, SORTS, 'created_at')}, mt.id
       ${limitOffset(q, { page, pageSize })}`,
    q.params,
  );
}

/** One material the manager may see (null otherwise). `lock` takes a row lock (inside a transaction). */
export async function findMaterial(professorId, materialId, db = pool, { lock = false } = {}) {
  const p = professorId ? '$2' : null;
  const { rows } = await db.query(
    `SELECT ${COLUMNS}, ${canManage(p)} AS can_manage ${FROM}
      WHERE mt.id = $1${p ? ` AND ${professorAssignmentVisiblePredicate('mt', p)}` : ''}
      ${lock ? 'FOR UPDATE OF mt' : ''}`,
    p ? [materialId, professorId] : [materialId],
  );
  return rows[0] || null;
}

export async function insertMaterial(data, fileId, userId, db) {
  const { rows } = await db.query(
    `INSERT INTO course_materials (course_id, module_id, batch_id, kind, title, description, file_id, url, position, is_published,
                                   published_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10 THEN now() END, $11) RETURNING *`,
    [
      data.courseId,
      data.moduleId,
      data.batchId,
      data.kind,
      data.title,
      data.description,
      fileId,
      data.kind === 'link' ? data.url : null,
      data.position,
      data.isPublished,
      userId,
    ],
  );
  return rows[0];
}

export async function updateMaterial(id, data, fileId, db) {
  const { rows } = await db.query(
    `UPDATE course_materials SET course_id = $2, module_id = $3, batch_id = $4, title = $5, description = $6, file_id = $7,
            url = $8, position = $9, is_published = $10,
            published_at = CASE WHEN $10 AND published_at IS NULL THEN now() WHEN NOT $10 THEN NULL ELSE published_at END
      WHERE id = $1 RETURNING *`,
    [id, data.courseId, data.moduleId, data.batchId, data.title, data.description, fileId, data.url, data.position, data.isPublished],
  );
  return rows[0] || null;
}

export async function setPublished(id, isPublished, db) {
  const { rows } = await db.query(
    `UPDATE course_materials SET is_published = $2,
            published_at = CASE WHEN $2 AND published_at IS NULL THEN now() WHEN NOT $2 THEN NULL ELSE published_at END
      WHERE id = $1 RETURNING *`,
    [id, isPublished],
  );
  return rows[0] || null;
}

export async function deleteMaterial(id, db) {
  await db.query('DELETE FROM course_materials WHERE id = $1', [id]);
}

export async function fileRow(materialId, db = pool) {
  const { rows } = await db.query('SELECT f.* FROM course_materials mt JOIN files f ON f.id = mt.file_id WHERE mt.id = $1', [materialId]);
  return rows[0] || null;
}

/** Actively enrolled students who can see the material (told when it is published). */
export async function audienceStudentIds(material, db = pool) {
  const { rows } = await db.query(
    `SELECT e.student_id FROM course_enrolments e
      WHERE e.course_id = $1 AND e.status = 'active' AND material_available_to($2, $3, e.student_id)`,
    [material.course_id, material.batch_id, material.module_id],
  );
  return rows.map((r) => r.student_id);
}

// ─── Students ───────────────────────────────────────────────────────────

const STUDENT_COLUMNS = `mt.id, mt.course_id, mt.module_id, mt.kind, mt.title, mt.description, mt.url, mt.position, mt.published_at,
  c.title AS course_title, m.title AS module_title, mtb.name AS batch_name,
  f.original_name AS file_name, f.size_bytes AS file_size, f.mime_type AS file_type`;

/** Published material the student may see: course access, course-wide or their batch's, in a module available to them. */
export async function studentMaterials(studentId, { courseId = null, moduleId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT ${STUDENT_COLUMNS} ${FROM}
      WHERE mt.is_published AND ${studentCoursePredicate('mt.course_id', '$1')} AND ${studentMaterialPredicate('mt', '$1')}
        AND ($2::bigint IS NULL OR mt.course_id = $2) AND ($3::bigint IS NULL OR mt.module_id = $3)
      ORDER BY c.title, m.position NULLS FIRST, m.id, mt.position, mt.id`,
    [studentId, courseId, moduleId],
  );
  return rows;
}

export async function studentMaterialFile(studentId, materialId) {
  const { rows } = await pool.query(
    `SELECT f.* FROM course_materials mt JOIN files f ON f.id = mt.file_id
      WHERE mt.id = $1 AND mt.is_published AND ${studentCoursePredicate('mt.course_id', '$2')} AND ${studentMaterialPredicate('mt', '$2')}`,
    [materialId, studentId],
  );
  return rows[0] || null;
}
