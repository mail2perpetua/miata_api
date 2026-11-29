import { withTransaction } from '../../config/db.js';
import { AppError, conflict, forbidden, notFound } from '../../utils/AppError.js';
import { today } from '../../utils/dates.js';
import { logActivity } from '../../services/activity.service.js';
import { notifyUsers } from '../../services/notification.service.js';
import { sessionClass } from '../../services/sessions.service.js';
import { setTeachingStatus } from '../../repositories/moduleStatus.repository.js';
import * as curriculum from '../admin/courses/curriculum.repository.js';
import { meetingPlatform } from '../meetings/meetings.service.js';
import * as professorRepo from '../professor/professor.repository.js';
import { teachingModules } from '../professor/professor.service.js';
import * as repo from './curriculum.repository.js';

// The curriculum professors keep up to date themselves (migration 024), and the class links of weekly sessions.
//   Professors add modules to the courses they teach (whole course, or modules of it); a module professor who adds one
//   becomes its professor. They edit the modules they teach, add / edit / delete their curriculum topics (lessons without
//   a week; the weekly timetable stays with admins), and delete a module they added while nothing is attached to it.
//   Professors (for the modules they teach) and admins (everywhere) set a session's online class link and recording.
//   Admins keep their own curriculum routes (admin/courses) and also set any module's teaching status.

const invalid = (field, message) => new AppError(422, 'VALIDATION_ERROR', message, { [field]: message });
const scopeOf = (actor) => (actor.role === 'professor' ? actor.id : null);
const STATUS_LABELS = { not_started: 'Not Started', in_progress: 'In Progress', completed: 'Completed' };

/** A module the professor teaches (see GET /professor/modules), or 404. */
async function requireTeachingModule(professorId, moduleId, db) {
  const module = await professorRepo.teachingModules(professorId, { moduleId }, db);
  if (!module) throw notFound('Module');
  return module;
}

// ─── Modules (professors) ───────────────────────────────────────────────

/**
 * Add a module at the end of a course the professor teaches. Course professors add it to their course; a module professor
 * also becomes the new module's professor (on a course with lecturers only a linked lecturer may: the rule admins follow
 * when assigning module professors). Professors who teach the course only through a batch cannot add modules.
 */
export async function addModule(professor, courseId, data) {
  const moduleId = await withTransaction(async (db) => {
    const course = await repo.courseForProfessor(professor.id, courseId, db);
    if (!course?.visible) throw notFound('Course');
    if (!course.is_active) throw invalid('courseId', 'This course is inactive');
    if (!course.course_professor && !course.module_professor) {
      throw forbidden('You teach this course through a batch. Ask an admin or one of the course’s professors to add the module.');
    }
    if (!course.course_professor && course.has_lecturers && !course.is_lecturer) {
      throw forbidden('Only the course’s lecturers can add modules to it');
    }
    const module = await curriculum.insertModule(courseId, data, db, professor.id);
    if (!course.course_professor) await repo.assignModuleProfessor(module.id, professor.id, db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'module.created',
        entityType: 'module',
        entityId: module.id,
        description: `${professor.full_name} added module "${module.title}" to ${course.title}`,
        metadata: { courseId },
      },
      db,
    );
    return module.id;
  });
  return teachingModules(professor.id, { moduleId });
}

export async function updateModule(professor, moduleId, data) {
  await withTransaction(async (db) => {
    const existing = await requireTeachingModule(professor.id, moduleId, db);
    await curriculum.updateModule(moduleId, data, db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'module.updated',
        entityType: 'module',
        entityId: moduleId,
        description: `${professor.full_name} updated module "${data.title}" (${existing.course_title})`,
      },
      db,
    );
  });
  return teachingModules(professor.id, { moduleId });
}

/** A professor deletes only a module they added, and only while it is empty (its curriculum topics go with it). */
export async function deleteModule(professor, moduleId) {
  await withTransaction(async (db) => {
    const module = await requireTeachingModule(professor.id, moduleId, db);
    const usage = await repo.moduleUsage(moduleId, db);
    if (usage.created_by !== professor.id) throw forbidden('You can only delete modules you added. Ask an admin to remove this one.');
    const blockers = [
      [usage.sessions, 'scheduled session'],
      [usage.videos, 'video'],
      [usage.materials, 'material'],
      [usage.assignments, 'assignment'],
      [usage.worksheets, 'practical worksheet'],
      [usage.results, 'recorded result'],
    ]
      .filter(([n]) => n)
      .map(([n, word]) => `${n} ${word}${n === 1 ? '' : 's'}`);
    if (blockers.length) {
      throw conflict(`"${module.title}" cannot be deleted because it has ${blockers.join(', ')}. Move or remove them first.`, { blockers });
    }
    await curriculum.deleteModule(moduleId, db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'module.deleted',
        entityType: 'module',
        entityId: moduleId,
        description: `${professor.full_name} deleted module "${module.title}" from ${module.course_title}`,
      },
      db,
    );
  });
}

// ─── Curriculum topics (professors) ─────────────────────────────────────

/** A curriculum topic (a lesson without a week) of a module the professor teaches, or 404. */
async function requireTopic(professorId, lessonId, db) {
  const lesson = await curriculum.findLesson(lessonId, db);
  if (!lesson || lesson.week_number !== null) throw notFound('Topic');
  await requireTeachingModule(professorId, lesson.module_id, db);
  return lesson;
}

const topicFields = ({ title, content, durationMinutes }) => ({
  title,
  content,
  durationMinutes,
  weekNumber: null,
  courseLecturerId: null,
});

export async function addTopic(professor, moduleId, data) {
  return withTransaction(async (db) => {
    const module = await requireTeachingModule(professor.id, moduleId, db);
    const topic = await curriculum.insertLesson(moduleId, topicFields(data), db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'lesson.created',
        entityType: 'lesson',
        entityId: topic.id,
        description: `${professor.full_name} added topic "${topic.title}" to ${module.title}`,
      },
      db,
    );
    return topic;
  });
}

export async function updateTopic(professor, lessonId, data) {
  return withTransaction(async (db) => {
    await requireTopic(professor.id, lessonId, db);
    const topic = await curriculum.updateLesson(lessonId, topicFields(data), db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'lesson.updated',
        entityType: 'lesson',
        entityId: lessonId,
        description: `${professor.full_name} updated topic "${topic.title}"`,
      },
      db,
    );
    return topic;
  });
}

export async function deleteTopic(professor, lessonId) {
  await withTransaction(async (db) => {
    const topic = await requireTopic(professor.id, lessonId, db);
    await curriculum.deleteLesson(lessonId, db);
    await logActivity(
      {
        actorId: professor.id,
        action: 'lesson.deleted',
        entityType: 'lesson',
        entityId: lessonId,
        description: `${professor.full_name} deleted topic "${topic.title}"`,
      },
      db,
    );
  });
}

// ─── Teaching status (admins; professors use PUT /professor/modules/:id/status) ──

export async function setModuleStatus(admin, moduleId, status) {
  await withTransaction(async (db) => {
    const module = await repo.moduleWithStatus(moduleId, db);
    if (!module) throw notFound('Module');
    if (module.teaching_status === status) return;
    await setTeachingStatus(moduleId, status, admin.id, db);
    await logActivity(
      {
        actorId: admin.id,
        action: `module.${status}`,
        entityType: 'module',
        entityId: moduleId,
        description: `${admin.full_name} marked module "${module.title}" (${module.course_title}) as ${STATUS_LABELS[status]}`,
        metadata: { courseId: module.course_id, from: module.teaching_status, to: status },
      },
      db,
    );
  });
  return repo.moduleWithStatus(moduleId);
}

// ─── Session class links (professors in scope, admins) ──────────────────

/**
 * Set or clear a weekly session's class links: `meetingUrl` (the Google Meet / Zoom / Teams class it is held in) and
 * `recordingUrl`. A key left out keeps its link; null clears it. Professors: sessions of the modules they teach, or taught
 * by a lecturer linked to them. Students taking the module are notified when a link is added or changed.
 */
export async function setSessionLinks(actor, lessonId, changes) {
  const professorId = scopeOf(actor);
  await withTransaction(async (db) => {
    const session = await repo.sessionForLinks(lessonId, professorId, db);
    if (!session || (professorId && !session.in_scope)) throw notFound('Session');
    if (session.week_number === null) {
      throw invalid('lessonId', 'Class links belong to scheduled weekly sessions. Add a week to this topic first.');
    }
    const next = {
      meetingUrl: changes.meetingUrl === undefined ? session.meeting_url : changes.meetingUrl,
      recordingUrl: changes.recordingUrl === undefined ? session.recording_url : changes.recordingUrl,
    };
    if (next.meetingUrl === session.meeting_url && next.recordingUrl === session.recording_url) return;
    await repo.updateSessionLinks(lessonId, { ...next, platform: next.meetingUrl ? meetingPlatform(next.meetingUrl) : null }, actor.id, db);

    const added = [
      next.meetingUrl && next.meetingUrl !== session.meeting_url && 'class link',
      next.recordingUrl && next.recordingUrl !== session.recording_url && 'recording',
    ].filter(Boolean);
    if (added.length) {
      await notifyUsers(
        await repo.moduleStudentIds(session.module_id, db),
        {
          type: 'session_links',
          title: `${added.join(' and ')} for "${session.title}" (week ${session.week_number})`.replace(/^./, (c) => c.toUpperCase()),
          body: session.module_title,
          link: '/student/classes',
        },
        db,
      );
    }
    await logActivity(
      {
        actorId: actor.id,
        action: 'session.links_updated',
        entityType: 'lesson',
        entityId: lessonId,
        description: `${actor.full_name} updated the class links of "${session.title}" (week ${session.week_number})`,
        metadata: {
          meetingUrl: next.meetingUrl !== session.meeting_url ? (next.meetingUrl ? 'set' : 'cleared') : 'unchanged',
          recordingUrl: next.recordingUrl !== session.recording_url ? (next.recordingUrl ? 'set' : 'cleared') : 'unchanged',
        },
      },
      db,
    );
  });
  const row = await repo.sessionRow(lessonId);
  return { ...sessionClass(row, Date.now(), today()), links_updated_at: row.links_updated_at, links_updated_by: row.links_updated_by_name };
}
