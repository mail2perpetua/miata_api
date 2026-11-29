import { withTransaction } from '../../config/db.js';
import { AppError, conflict, forbidden, notFound } from '../../utils/AppError.js';
import { logActivity } from '../../services/activity.service.js';
import { notifyUsers } from '../../services/notification.service.js';
import { deleteStoredFile, recordUpload } from '../../services/storage.service.js';
import { videoStreamUrl } from '../../services/videoAccess.service.js';
import { replaceAvailability } from '../../repositories/batches.repository.js';
import { readMp4Duration } from '../../utils/mp4.js';
import { assertAvailabilityBatches } from '../admin/batches/batches.service.js';
import { placementScope } from '../professor/professor.repository.js';
import * as repo from './videos.repository.js';

// Videos, uploaded and managed by admins (every course) and professors. A professor manages a video placed where they may
// place course-wide work (a course they teach as a whole, or a module they teach), or one restricted only to batches they
// teach; they see the videos of every course they see.

const invalid = (field, message) => new AppError(422, 'VALIDATION_ERROR', message, { [field]: message });
const scopeOf = (actor) => (actor.role === 'professor' ? actor.id : null);

/** Course → module → lesson must be consistent. A lesson implies its module. */
async function resolvePlacement(data, db) {
  const { rowCount } = await db.query('SELECT 1 FROM courses WHERE id = $1', [data.courseId]);
  if (!rowCount) throw invalid('courseId', 'Select a valid course');
  let { moduleId } = data;
  if (data.lessonId) {
    const { rows } = await db.query('SELECT l.module_id, m.course_id FROM lessons l JOIN modules m ON m.id = l.module_id WHERE l.id = $1', [
      data.lessonId,
    ]);
    if (rows[0]?.course_id !== data.courseId) throw invalid('lessonId', 'The lesson does not belong to the selected course');
    if (moduleId && moduleId !== rows[0].module_id) throw invalid('lessonId', 'The lesson does not belong to the selected module');
    moduleId = rows[0].module_id;
  }
  if (moduleId) {
    const { rows } = await db.query('SELECT course_id FROM modules WHERE id = $1', [moduleId]);
    if (rows[0]?.course_id !== data.courseId) throw invalid('moduleId', 'The module does not belong to the selected course');
  }
  return { ...data, moduleId };
}

/**
 * Where a professor may put a video: anywhere they may place course-wide work (and restrict it to any of the course's
 * batches), or — teaching the course through batches — restricted to batches they teach. Admins: anywhere.
 */
async function assertProfessorPlacement(actor, { courseId, moduleId }, batchIds, db) {
  const professorId = scopeOf(actor);
  if (!professorId) return;
  const scope = await placementScope(professorId, courseId, moduleId, db);
  if (!scope.teaches_course) throw invalid('courseId', 'You can only add videos to courses you teach');
  if (scope.can_place) return;
  if (batchIds.length) {
    if ((await repo.countTaughtBatches(professorId, batchIds, db)) !== batchIds.length) {
      throw invalid('batchIds', 'You can only make videos available to batches you teach');
    }
    return;
  }
  if (scope.teaches_through_batch) {
    throw invalid('batchIds', 'You teach this course through a batch. Choose the batch(es) this video is for.');
  }
  throw invalid('moduleId', moduleId ? 'You can only add videos to modules you teach' : 'Select one of the modules you teach');
}

/** Restrict the video to some batches (validated against its course); an empty list makes it available to every batch. */
async function saveAvailability(videoId, courseId, batchIds, db) {
  await replaceAvailability('video', videoId, await assertAvailabilityBatches(courseId, batchIds, db), db);
}

/** Tell the actively enrolled students who can watch it (batch availability applies). */
async function notifyPublished(video, db) {
  const { rows } = await db.query(
    `SELECT e.student_id FROM course_enrolments e
      WHERE e.course_id = $1 AND e.status = 'active' AND video_available_to($2, $3, e.student_id)`,
    [video.course_id, video.id, video.module_id],
  );
  await notifyUsers(
    rows.map((r) => r.student_id),
    { type: 'video_published', title: `New video: ${video.title}`, link: `/student/videos/${video.id}` },
    db,
  );
}

function withoutStorageKey(video) {
  const { storage_key: _key, ...rest } = video;
  return rest;
}

export const listVideos = (actor, query) => repo.listVideos(scopeOf(actor), query);

export async function getVideo(actor, id) {
  const video = await repo.findVideo(id, undefined, scopeOf(actor));
  if (!video) throw notFound('Video');
  return withoutStorageKey(video);
}

/** A video the actor may change: 404 outside what they see, 403 when they see it but it is not theirs to manage. */
async function requireManaged(actor, id, db) {
  const video = await repo.findVideo(id, db, scopeOf(actor));
  if (!video) throw notFound('Video');
  if (!video.can_manage)
    throw forbidden('This video is managed by the course’s professors or an admin. You can watch it, but not change it.');
  return video;
}

export async function uploadVideo(data, file, actor) {
  // Completion depends on duration, so prefer the duration stored in the file over the browser-reported value.
  const measured = file.canonicalMime === 'video/mp4' ? await readMp4Duration(file.path) : null;
  const durationSeconds = measured ? Math.max(1, Math.round(measured)) : data.durationSeconds;
  const video = await withTransaction(async (db) => {
    const placed = await resolvePlacement({ ...data, durationSeconds }, db);
    await assertProfessorPlacement(actor, placed, data.batchIds ?? [], db);
    const stored = await recordUpload(file, 'video', actor.id, db);
    const created = await repo.insertVideo(placed, stored.id, actor.id, db);
    await saveAvailability(created.id, created.course_id, data.batchIds ?? [], db);
    if (created.is_published) await notifyPublished(created, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'video.uploaded',
        entityType: 'video',
        entityId: created.id,
        description: `Video "${created.title}" uploaded${actor.role === 'professor' ? ` by ${actor.full_name}` : ''}`,
        metadata: { courseId: created.course_id, sizeBytes: stored.size_bytes },
      },
      db,
    );
    return created;
  });
  return getVideo(actor, video.id);
}

export async function updateVideo(id, data, actor) {
  await withTransaction(async (db) => {
    const existing = await requireManaged(actor, id, db);
    if (existing.course_id !== data.courseId && (await repo.hasProgress(id, db))) {
      throw conflict('Students have already watched this video, so it cannot be moved to another course');
    }
    const placed = await resolvePlacement(data, db);
    // Kept as is when not sent; re-checked either way, since the course may have changed.
    const batchIds = data.batchIds ?? existing.batches.map((b) => b.id);
    await assertProfessorPlacement(actor, placed, batchIds, db);
    const updated = await repo.updateVideo(id, placed, db);
    await saveAvailability(id, updated.course_id, batchIds, db);
    if (updated.is_published && !existing.is_published) await notifyPublished(updated, db);
    await logActivity(
      { actorId: actor.id, action: 'video.updated', entityType: 'video', entityId: id, description: `Video "${updated.title}" updated` },
      db,
    );
  });
  return getVideo(actor, id);
}

export async function setPublished(id, isPublished, actor) {
  await withTransaction(async (db) => {
    const existing = await requireManaged(actor, id, db);
    const updated = await repo.setPublished(id, isPublished, db);
    if (isPublished && !existing.is_published) await notifyPublished(updated, db);
    await logActivity(
      {
        actorId: actor.id,
        action: isPublished ? 'video.published' : 'video.unpublished',
        entityType: 'video',
        entityId: id,
        description: `Video "${updated.title}" ${isPublished ? 'published' : 'unpublished'}`,
      },
      db,
    );
  });
  return getVideo(actor, id);
}

export async function deleteVideo(id, actor) {
  const storageKey = await withTransaction(async (db) => {
    const video = await requireManaged(actor, id, db);
    const key = await repo.deleteVideo(video, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'video.deleted',
        entityType: 'video',
        entityId: id,
        description: `Video "${video.title}" deleted`,
        metadata: { courseId: video.course_id },
      },
      db,
    );
    return key;
  });
  await deleteStoredFile(storageKey);
}

export async function previewUrl(id, user) {
  await getVideo(user, id);
  return videoStreamUrl(user, id);
}
