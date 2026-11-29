import { withTransaction } from '../../config/db.js';
import { conflict, notFound } from '../../utils/AppError.js';
import { logActivity } from '../../services/activity.service.js';
import { notifyUsers } from '../../services/notification.service.js';
import { GRADES, gradeLabel } from './results.constants.js';
import * as repo from './results.repository.js';

// Module results — the grades on a student's transcript (mark sheet). Professors grade the students they teach in a
// module (the batch's professors for a batched enrolment, else the course's or the module's professors); admins grade
// anyone. One row per attempt: recording a grade sets the latest attempt (attempt 1 the first time); a resit after a
// fail is a new attempt. Results do not affect course completion; a failed module withholds the certificate.

const scopeOf = (actor) => (actor.role === 'professor' ? actor.id : null);
const RESULT_LABEL = { pass: 'Pass', fail: 'Fail' };

/** The module (404 outside the manager's courses), its students with their latest result, and a summary. */
export async function moduleRoster(actor, moduleId, query = {}) {
  const professorId = scopeOf(actor);
  const module = await repo.findModule(professorId, moduleId);
  if (!module) throw notFound('Module');
  const students = await repo.roster(professorId, moduleId, query);
  const graded = students.filter((s) => s.grade);
  return {
    module,
    grades: GRADES,
    summary: {
      students: students.length,
      graded: graded.length,
      passed: graded.filter((s) => s.result === 'pass').length,
      failed: graded.filter((s) => s.result === 'fail').length,
    },
    students,
  };
}

async function requireGradable(actor, moduleId, studentId, db) {
  const target = await repo.gradable(scopeOf(actor), moduleId, studentId, db);
  if (!target) throw notFound('Student');
  return target;
}

/** One student's result in the module, every attempt (newest first). */
export async function studentResult(actor, moduleId, studentId) {
  const target = await requireGradable(actor, moduleId, studentId);
  return { ...target, attempts: await repo.attempts(moduleId, studentId) };
}

/**
 * Record (or correct) the grade of the student's latest attempt — attempt 1 the first time — in the caller's transaction.
 * With `resit`, record a new attempt instead, which is allowed only after a failed one. `remarks` undefined keeps the
 * latest attempt's remarks. Nothing happens when the grade and remarks are unchanged; otherwise the student is notified
 * and the change is logged. Returns whether anything was recorded.
 */
export async function applyResult(actor, moduleId, studentId, { grade, remarks }, { resit = false } = {}, db) {
  const target = await requireGradable(actor, moduleId, studentId, db);
  // Serialise changes to this student's results in the module (two first grades cannot both become attempt 1).
  await db.query('SELECT pg_advisory_xact_lock($1, $2)', [moduleId, studentId]);
  const [latest] = await repo.attempts(moduleId, studentId, db);
  if (resit) {
    if (!latest) throw conflict('Record the first attempt before a resit.');
    if (latest.result !== 'fail') throw conflict(`Attempt ${latest.attempt_no} is a pass. A resit can only follow a failed attempt.`);
    if (latest.attempt_no >= 20) throw conflict('No further attempts can be recorded.');
  }
  const note = remarks === undefined ? (resit ? null : (latest?.remarks ?? null)) : remarks;
  if (!resit && latest?.grade === grade && (latest.remarks ?? null) === note) return false;
  const attemptNo = resit || !latest ? (latest?.attempt_no ?? 0) + 1 : latest.attempt_no;
  if (resit || !latest) await repo.insertAttempt({ moduleId, studentId, attemptNo, grade, remarks: note }, actor.id, db);
  else await repo.updateAttempt(latest.id, { grade, remarks: note }, actor.id, db);

  const result = ['A', 'B', 'C', 'D'].includes(grade) ? 'pass' : 'fail';
  await notifyUsers(
    [studentId],
    {
      type: 'module_result',
      title: `Result for "${target.module_title}": grade ${grade} (${RESULT_LABEL[result]})`,
      body: attemptNo > 1 ? `Attempt ${attemptNo}` : target.course_title,
      link: '/student/results',
    },
    db,
  );
  const changed = latest && !resit ? ` (was ${latest.grade})` : '';
  await logActivity(
    {
      actorId: actor.id,
      action: resit ? 'module_result.resit' : latest ? 'module_result.updated' : 'module_result.recorded',
      entityType: 'module',
      entityId: moduleId,
      description: `${actor.full_name} recorded grade ${grade}${changed} for ${target.full_name} in "${target.module_title}" (attempt ${attemptNo})`,
      metadata: { studentId, attemptNo, grade, previousGrade: !resit ? (latest?.grade ?? null) : null },
    },
    db,
  );
  return true;
}

async function saveResult(actor, moduleId, studentId, data, { resit }) {
  await withTransaction((db) => applyResult(actor, moduleId, studentId, data, { resit }, db));
  return studentResult(actor, moduleId, studentId);
}

export const recordResult = (actor, moduleId, studentId, data) => saveResult(actor, moduleId, studentId, data, { resit: false });
export const recordResit = (actor, moduleId, studentId, data) => saveResult(actor, moduleId, studentId, data, { resit: true });

// ─── Students (own results) and admins (any student) ────────────────────

/** The mark sheet as data: per course, its modules with the latest grade and every attempt, plus the grade key. */
export async function studentResults(studentId, courseId = null) {
  const courses = await repo.studentResults(studentId, courseId);
  return {
    grades: GRADES,
    courses: courses.map((c) => ({
      ...c,
      modules: c.modules.map((m) => ({ ...m, grade_label: gradeLabel(m.grade) })),
      summary: summarize(c.modules),
    })),
  };
}

/** How many modules there are, are graded, passed and failed (latest attempts). */
export function summarize(modules) {
  const graded = modules.filter((m) => m.grade);
  return {
    modules: modules.length,
    graded: graded.length,
    passed: graded.filter((m) => m.result === 'pass').length,
    failed: graded.filter((m) => m.result === 'fail').length,
  };
}
