import { withTransaction } from '../config/db.js';
import { AppError, notFound } from '../utils/AppError.js';
import { calendarDate, instantOnDay, today } from '../utils/dates.js';
import { logger } from '../utils/logger.js';
import { logActivity } from './activity.service.js';
import { notifyRole, notifyUsers } from './notification.service.js';
import { createPasswordResetToken, sendPasswordResetEmail } from './passwordReset.service.js';
import { summarizeProgress } from './progress.service.js';
import { getCompletionPolicy } from './settings.service.js';
import { endAllSessions } from './token.service.js';

/**
 * Complete an active enrolment in the caller's transaction: enrolment → completed, activity log, notifications, then per
 * policy: forced password reset and/or invalidation of every session of the student. `admin` is the admin who marked it
 * completed by hand (null when the student met the completion policy). Returns what the caller finishes after commit.
 */
async function completeEnrolment(db, enrolment, policy, { progress, actorId, ip, admin = null, completedAt = null }) {
  const { student_id: studentId, course_id: courseId } = enrolment;
  await db.query(`UPDATE course_enrolments SET status = 'completed', completed_at = COALESCE($2::timestamptz, now()) WHERE id = $1`, [
    enrolment.id,
    completedAt,
  ]);

  const { rows: infoRows } = await db.query(
    `SELECT u.id, u.full_name, u.email, c.title AS course_title, r.agent_id
       FROM users u
       JOIN courses c ON c.id = $2
       LEFT JOIN agent_referrals r ON r.student_id = u.id
      WHERE u.id = $1`,
    [studentId, courseId],
  );
  const info = infoRows[0];

  await logActivity(
    {
      actorId: actorId ?? studentId,
      action: 'course.completed',
      entityType: 'course',
      entityId: courseId,
      description: admin
        ? `${admin.full_name} marked ${info.course_title} as completed for ${info.full_name}`
        : `${info.full_name} completed ${info.course_title}`,
      metadata: { studentId, enrolmentId: enrolment.id, progress, policy, manual: Boolean(admin), completedAt },
      ip,
    },
    db,
  );
  await notifyUsers(
    [studentId],
    {
      type: 'course_completed',
      title: `Course completed: ${info.course_title}`,
      body: 'Congratulations! Your completion has been recorded.',
      link: '/student/completion',
    },
    db,
  );
  if (info.agent_id) {
    await notifyUsers(
      [info.agent_id],
      { type: 'referral_completed', title: `${info.full_name} completed ${info.course_title}`, link: '/agent/students' },
      db,
    );
  }
  await notifyRole(
    'admin',
    { type: 'course_completed', title: `${info.full_name} completed ${info.course_title}`, link: `/admin/students/${studentId}` },
    db,
  );

  const resetRequired = policy.passwordResetOnCompletion !== 'none';
  if (resetRequired) {
    await db.query(`UPDATE users SET must_reset_password = TRUE, password_reset_reason = 'course_completed' WHERE id = $1`, [studentId]);
  }
  // A pending password reset blocks API access anyway, so the session always ends in that case.
  const sessionEnded = policy.logoutOnCompletion || resetRequired;
  if (sessionEnded) await endAllSessions(studentId, db);

  const resetToken = policy.passwordResetOnCompletion === 'email_link' ? await createPasswordResetToken(studentId, 'reset', db) : null;

  return { completed: true, sessionEnded, resetRequired, info, resetToken };
}

/** After commit: e-mail the reset link (an e-mail failure must not undo the completion), and report the outcome. */
async function finish(outcome, studentId) {
  if (outcome.resetToken) {
    // The student can still sign in with their current password and will be taken to the mandatory reset screen.
    const result = await sendPasswordResetEmail(outcome.info, outcome.resetToken, { reason: 'course_completed' });
    if (result.status !== 'sent') logger.warn('Completion reset email not delivered', { studentId, status: result.status });
  }
  return {
    completed: outcome.completed,
    sessionEnded: outcome.sessionEnded ?? false,
    resetRequired: outcome.resetRequired ?? false,
  };
}

const dateError = (message) => new AppError(422, 'VALIDATION_ERROR', message, { completedOn: message });

/**
 * Check whether a student has satisfied the completion policy for a course and, if so, complete it.
 *
 * Called by the backend after a video crosses the watch threshold or a professor marks a submission Completed. Students
 * cannot complete a course on request; only an admin can, with completeEnrolmentByAdmin.
 */
export async function evaluateCourseCompletion(studentId, courseId, { actorId = null, ip = null } = {}) {
  const policy = await getCompletionPolicy();

  const outcome = await withTransaction(async (db) => {
    const { rows: enrolments } = await db.query(
      'SELECT id, status, student_id, course_id FROM course_enrolments WHERE student_id = $1 AND course_id = $2 FOR UPDATE',
      [studentId, courseId],
    );
    const enrolment = enrolments[0];
    if (!enrolment || enrolment.status !== 'active') return { completed: false };

    const { rows: countRows } = await db.query('SELECT * FROM enrolment_progress WHERE enrolment_id = $1', [enrolment.id]);
    const progress = summarizeProgress(countRows[0], policy, enrolment.status);
    if (!progress.criteria_met) return { completed: false, progress };

    return completeEnrolment(db, enrolment, policy, { progress, actorId, ip });
  });

  return finish(outcome, studentId);
}

/**
 * An admin marks an active enrolment completed, whatever its progress (e.g. requirements met outside the portal), dated
 * `completedOn` (default today; not in the future, not before the joining date). It is then permanent, as any completed
 * enrolment: the same notifications and completion policy (sign-out, password reset) apply as for an automatic
 * completion, and the certificate becomes available once the course fees are paid in full.
 */
export async function completeEnrolmentByAdmin(enrolmentId, admin, { completedOn = null, ip = null } = {}) {
  const policy = await getCompletionPolicy();

  const outcome = await withTransaction(async (db) => {
    const { rows } = await db.query(
      'SELECT id, status, student_id, course_id, enrolled_at FROM course_enrolments WHERE id = $1 FOR UPDATE',
      [enrolmentId],
    );
    const enrolment = rows[0];
    if (!enrolment) throw notFound('Enrolment');
    if (enrolment.status === 'completed') throw new AppError(409, 'CONFLICT', 'This course is already completed');
    if (enrolment.status !== 'active') {
      throw new AppError(409, 'CONFLICT', 'A suspended enrolment cannot be completed. Reactivate it first.');
    }

    const day = completedOn ?? today();
    if (day > today()) throw dateError('The completion date cannot be in the future');
    if (day < calendarDate(enrolment.enrolled_at)) throw dateError('The completion date cannot be before the joining date');

    const { rows: countRows } = await db.query('SELECT * FROM enrolment_progress WHERE enrolment_id = $1', [enrolment.id]);
    const progress = summarizeProgress(countRows[0], policy, enrolment.status);
    return completeEnrolment(db, enrolment, policy, { progress, actorId: admin.id, ip, admin, completedAt: instantOnDay(day) });
  });

  return finish(outcome, outcome.info.id);
}
