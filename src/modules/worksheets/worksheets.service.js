import { withTransaction } from '../../config/db.js';
import { AppError, conflict, forbidden, notFound } from '../../utils/AppError.js';
import { today } from '../../utils/dates.js';
import { logActivity } from '../../services/activity.service.js';
import { notifyRole, notifyUsers } from '../../services/notification.service.js';
import { deleteStoredFile, recordUpload } from '../../services/storage.service.js';
import * as professorRepo from '../professor/professor.repository.js';
import { assignableModules, courses as professorCourses } from '../professor/professor.service.js';
import { EDITABLE_STATUSES, MAX_ENTRIES, REVIEWABLE_STATUSES, WORKSHEET_CATEGORIES } from './worksheets.constants.js';
import * as repo from './worksheets.repository.js';

// Practical worksheets: clinical training logbooks (see migration 023).
//   Managers — professors within their teaching scope (the assignment rules: course-wide work where they teach the
//   course or module, batch work for their batches), and admins everywhere — create, publish and review them.
//   Students fill in their logbook (details, Clinical Scan Log entries, an optional completed file) and submit it.

const invalid = (field, message) => new AppError(422, 'VALIDATION_ERROR', message, { [field]: message });

/** The professor whose scope applies, or null for an admin (who sees everything). */
const scopeOf = (actor) => (actor.role === 'professor' ? actor.id : null);

/** Where a manager's notifications link to, by role. */
const reviewLink = (role, submissionId) => `/${role}/worksheets/submissions/${submissionId}`;

/** Delete a file row and return its storage key, so the bytes can be removed after the transaction commits. */
async function detachFile(fileId, db) {
  if (!fileId) return null;
  const { rows } = await db.query('DELETE FROM files WHERE id = $1 RETURNING storage_key', [fileId]);
  return rows[0]?.storage_key ?? null;
}

/** Per category of the Clinical Scan Log: entries, scans and hours, how much of it is verified and by whom; plus totals. */
export function specialtySummary(entries) {
  const round = (hours) => Math.round(hours * 100) / 100;
  const rows = new Map(
    WORKSHEET_CATEGORIES.map((category) => [
      category,
      { category, entries: 0, scans: 0, hours: 0, verified_scans: 0, verified_hours: 0, verifiers: new Set() },
    ]),
  );
  for (const e of entries) {
    const row = rows.get(e.category);
    row.entries += 1;
    row.scans += e.scan_count;
    row.hours += e.duration_hours;
    if (e.verified_at) {
      row.verified_scans += e.scan_count;
      row.verified_hours += e.duration_hours;
      if (e.verified_by_name) row.verifiers.add(e.verified_by_name);
    }
  }
  const categories = [...rows.values()].map((r) => ({
    ...r,
    hours: round(r.hours),
    verified_hours: round(r.verified_hours),
    verifiers: [...r.verifiers],
  }));
  const sum = (key) => categories.reduce((n, r) => n + r[key], 0);
  return {
    categories,
    totals: {
      entries: entries.length,
      scans: sum('scans'),
      hours: round(sum('hours')),
      verified_entries: entries.filter((e) => e.verified_at).length,
      verified_scans: sum('verified_scans'),
      verified_hours: round(sum('verified_hours')),
    },
  };
}

/** A logbook with its scan log, summary and review history. The file is described, never its storage key. */
async function withLogbook(submission) {
  const [entries, reviews] = await Promise.all([repo.logbookEntries(submission.id), repo.logbookReviews(submission.id)]);
  const { file_id: fileId, ...rest } = submission;
  return { ...rest, has_file: Boolean(fileId), entries, summary: specialtySummary(entries), reviews };
}

// ─── Authoring (professors and admins) ─────────────────────────────────

export const listWorksheets = (actor, query) => repo.listWorksheets(scopeOf(actor), query);

export async function getWorksheet(actor, worksheetId, db) {
  const worksheet = await repo.findWorksheet(scopeOf(actor), worksheetId, db);
  if (!worksheet) throw notFound('Worksheet');
  return worksheet;
}

/** Course-wide work a professor reviews through a batch is visible to them, but only its own professors change it. */
function assertManages(worksheet) {
  if (!worksheet.can_manage) {
    throw forbidden('This course-wide worksheet is managed by the course professors. You review it for your batch.');
  }
}

/**
 * Where a worksheet may go. Admins: any course, its modules, any active batch taking the course. Professors: as for
 * assignments — course-wide where they teach the course (or the module), or for one of their batches.
 */
async function assertPlacement(actor, { courseId, moduleId, batchId, studentIds }, db) {
  const professorId = scopeOf(actor);
  const { rowCount } = await db.query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  if (!rowCount) throw invalid('courseId', 'Select a valid course');
  if (moduleId) {
    const { rows } = await db.query('SELECT course_id FROM modules WHERE id = $1', [moduleId]);
    if (rows[0]?.course_id !== courseId) throw invalid('moduleId', 'The module does not belong to the selected course');
  }

  if (!batchId) {
    if (studentIds.length) throw invalid('studentIds', 'Choose a batch to set this worksheet for selected students');
    if (!professorId) return;
    const scope = await professorRepo.placementScope(professorId, courseId, moduleId, db);
    if (!scope.teaches_course) throw invalid('courseId', 'You can only add worksheets to courses you teach');
    if (scope.can_place) return;
    if (scope.teaches_through_batch) {
      throw invalid('batchId', 'You teach this course through a batch. Choose the batch to set this worksheet for.');
    }
    throw invalid('moduleId', moduleId ? 'You can only add worksheets to modules you teach' : 'Select one of the modules you teach');
  }

  const batch = await professorRepo.batchPlacement(professorId, batchId, courseId, db);
  if (!batch) throw invalid('batchId', 'Select a valid batch');
  if (professorId && !batch.teaches_batch) throw invalid('batchId', 'You can only set worksheets for batches you teach');
  if (!batch.is_active) throw invalid('batchId', `"${batch.name}" is inactive. Activate it before setting new work.`);
  if (!batch.takes_course) throw invalid('courseId', `"${batch.name}" does not take this course`);
  if (moduleId && !(await professorRepo.moduleAvailableToBatch(moduleId, batchId, db))) {
    throw invalid('moduleId', 'This module is not available to the selected batch');
  }
  if (studentIds.length && (await professorRepo.countBatchStudentsInCourse(batchId, courseId, studentIds, db)) !== studentIds.length) {
    throw invalid('studentIds', 'Select students of this batch who are enrolled in the course');
  }
}

/** Notify the students a worksheet has just been assigned to (on publishing, or when its audience grows). */
async function notifyNewlyAssigned(worksheet, previousStudentIds, db) {
  if (!worksheet.is_published) return;
  const before = new Set(previousStudentIds);
  const added = (await repo.audienceStudentIds(worksheet.id, db)).filter((id) => !before.has(id));
  await notifyUsers(
    added,
    { type: 'worksheet_published', title: `New practical worksheet: ${worksheet.title}`, link: `/student/worksheets/${worksheet.id}` },
    db,
  );
}

export async function createWorksheet(actor, data, file) {
  const created = await withTransaction(async (db) => {
    await assertPlacement(actor, data, db);
    const template = file ? await recordUpload(file, 'attachment', actor.id, db) : null;
    const row = await repo.insertWorksheet(data, template?.id ?? null, actor.id, db);
    if (data.batchId) await repo.replaceRecipients(row.id, data.studentIds, db);
    await notifyNewlyAssigned(row, [], db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'worksheet.created',
        entityType: 'worksheet',
        entityId: row.id,
        description: `${actor.full_name} created practical worksheet "${row.title}"${row.is_published ? '' : ' (draft)'}`,
        metadata: { courseId: row.course_id, batchId: row.batch_id, studentIds: data.studentIds },
      },
      db,
    );
    return row;
  });
  return getWorksheet(actor, created.id);
}

export async function updateWorksheet(actor, worksheetId, data, file) {
  let staleKey = null;
  await withTransaction(async (db) => {
    const existing = await getWorksheet(actor, worksheetId, db);
    assertManages(existing);
    if (await repo.hasLogbooks(worksheetId, db)) {
      if (existing.course_id !== data.courseId) throw conflict('A worksheet students have started cannot be moved to another course');
      if (existing.batch_id !== data.batchId) throw conflict('A worksheet students have started cannot be moved to another batch');
    }
    await assertPlacement(actor, data, db);
    const previousStudentIds = existing.is_published ? await repo.audienceStudentIds(worksheetId, db) : [];

    let templateId = existing.template_file_id;
    if (file) templateId = (await recordUpload(file, 'attachment', actor.id, db)).id;
    else if (data.removeTemplate) templateId = null;

    const updated = await repo.updateWorksheet(worksheetId, data, templateId, db);
    await repo.replaceRecipients(worksheetId, data.batchId ? data.studentIds : [], db);
    if (templateId !== existing.template_file_id) staleKey = await detachFile(existing.template_file_id, db);
    await notifyNewlyAssigned(updated, previousStudentIds, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'worksheet.updated',
        entityType: 'worksheet',
        entityId: worksheetId,
        description: `${actor.full_name} updated practical worksheet "${updated.title}"`,
      },
      db,
    );
  });
  if (staleKey) await deleteStoredFile(staleKey);
  return getWorksheet(actor, worksheetId);
}

/** Students' logbooks are part of their records: a worksheet that has any can be unpublished, not deleted. */
export async function deleteWorksheet(actor, worksheetId) {
  let staleKey = null;
  await withTransaction(async (db) => {
    const existing = await getWorksheet(actor, worksheetId, db);
    assertManages(existing);
    if (await repo.hasLogbooks(worksheetId, db)) {
      throw conflict('Students have already started this worksheet. Unpublish it instead of deleting it.');
    }
    await repo.deleteWorksheet(worksheetId, db);
    staleKey = await detachFile(existing.template_file_id, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'worksheet.deleted',
        entityType: 'worksheet',
        entityId: worksheetId,
        description: `${actor.full_name} deleted practical worksheet "${existing.title}"`,
      },
      db,
    );
  });
  if (staleKey) await deleteStoredFile(staleKey);
}

export async function worksheetTemplate(actor, worksheetId) {
  await getWorksheet(actor, worksheetId);
  const file = await repo.templateFile(worksheetId);
  if (!file) throw notFound('Worksheet template');
  return file;
}

/** The students a worksheet is for (those the professor teaches), each with their logbook's progress. */
export async function worksheetStudents(actor, worksheetId) {
  return repo.worksheetRoster(scopeOf(actor), await getWorksheet(actor, worksheetId));
}

// ─── Form options ───────────────────────────────────────────────────────

/** Courses a manager may place worksheets in: the professor's teaching courses, or every course for admins. */
export const courseOptions = (actor) => (scopeOf(actor) ? professorCourses(actor.id) : repo.allCourseOptions());

/** Modules a worksheet may go in (for a batch: those available to it; a module professor: their own). */
export async function moduleOptions(actor, courseId, batchId = null) {
  if (scopeOf(actor)) return assignableModules(actor.id, courseId, batchId);
  if (!(await repo.courseExists(courseId))) throw notFound('Course');
  return repo.courseModules(courseId, batchId);
}

/** Students of a batch enrolled in the course (for "only selected students"); professors only for their batches. */
export async function studentOptions(actor, courseId, batchId) {
  const batch = await professorRepo.batchPlacement(scopeOf(actor), batchId, courseId);
  if (!batch || (scopeOf(actor) && !batch.teaches_batch)) throw notFound('Batch');
  return repo.batchStudentsInCourse(batchId, courseId);
}

// ─── Review (professors in scope, admins) ──────────────────────────────

export const listSubmissions = (actor, query) => repo.listSubmissions(scopeOf(actor), query);

/** Out-of-scope logbooks are reported as missing so their existence is not revealed. */
async function requireSubmission(actor, submissionId) {
  const professorId = scopeOf(actor);
  if (professorId && !(await repo.canReviewSubmission(professorId, submissionId))) throw notFound('Logbook');
  const submission = await repo.findSubmission(submissionId);
  if (!submission) throw notFound('Logbook');
  return submission;
}

export async function getSubmission(actor, submissionId) {
  const logbook = await withLogbook(await requireSubmission(actor, submissionId));
  return {
    ...logbook,
    can_review: REVIEWABLE_STATUSES.includes(logbook.status),
    can_reopen: logbook.status === 'completed',
  };
}

export async function getSubmissionFile(actor, submissionId) {
  await requireSubmission(actor, submissionId);
  const file = await repo.submissionFile(submissionId);
  if (!file) throw notFound('Worksheet file');
  return file;
}

/** Opening a submitted logbook moves it to "In Review", so the student can see it is being looked at. */
export async function startReview(actor, submissionId) {
  await requireSubmission(actor, submissionId);
  await withTransaction(async (db) => {
    if (await repo.startReview(submissionId, db)) {
      await logActivity(
        {
          actorId: actor.id,
          action: 'worksheet_submission.review_started',
          entityType: 'worksheet_submission',
          entityId: submissionId,
          description: `${actor.full_name} started reviewing logbook #${submissionId}`,
        },
        db,
      );
    }
  });
  return getSubmission(actor, submissionId);
}

const notReviewable = (status) =>
  ({
    draft: 'The student has not submitted this logbook yet.',
    rework: 'Rework has already been requested. The student must submit the logbook again.',
    completed: 'This logbook is signed off. Reopen it to change it.',
  })[status] ?? 'This logbook cannot be reviewed now.';

/** Verify (sign) or un-verify an entry and/or leave feedback on it, while the logbook is under review. */
export async function annotateEntry(actor, submissionId, entryId, changes) {
  await requireSubmission(actor, submissionId);
  await withTransaction(async (db) => {
    const s = await repo.lockSubmission(submissionId, db);
    if (!REVIEWABLE_STATUSES.includes(s.status)) throw conflict(notReviewable(s.status));
    if (!(await repo.annotateEntry(entryId, submissionId, changes, actor.id, db))) throw notFound('Entry');
    await repo.startReview(submissionId, db);
  });
  return getSubmission(actor, submissionId);
}

/**
 * Decide on a logbook. "completed" signs it off: every entry is verified and the totals are recorded with the review.
 * "rework" (feedback required) returns it to the student — also for a completed logbook, which reopens it.
 */
export async function review(actor, submissionId, { decision, feedback, designation }) {
  await requireSubmission(actor, submissionId);
  await withTransaction(async (db) => {
    const s = await repo.lockSubmission(submissionId, db);
    const reopening = decision === 'rework' && s.status === 'completed';
    if (!REVIEWABLE_STATUSES.includes(s.status) && !reopening) throw conflict(notReviewable(s.status));

    let totals = null;
    if (decision === 'completed') {
      await repo.verifyAllEntries(submissionId, actor.id, db);
      totals = await repo.entryTotals(submissionId, db);
    }
    await repo.setReviewStatus(submissionId, decision, actor.id, decision === 'completed' ? designation : null, db);
    await repo.insertReview(
      {
        submissionId,
        reviewerId: actor.id,
        decision,
        feedback,
        verifiedScans: totals?.scans ?? null,
        verifiedHours: totals?.hours ?? null,
      },
      db,
    );
    await notifyUsers(
      [s.student_id],
      {
        type: decision === 'completed' ? 'worksheet_completed' : 'worksheet_rework',
        title:
          decision === 'completed'
            ? `"${s.worksheet_title}" signed off as Completed`
            : reopening
              ? `"${s.worksheet_title}" reopened for rework`
              : `Rework requested on "${s.worksheet_title}"`,
        body: feedback ? feedback.slice(0, 140) : null,
        link: `/student/worksheets/${s.worksheet_id}`,
      },
      db,
    );
    const outcome = decision === 'completed' ? 'Completed' : reopening ? 'reopened for rework' : 'Rework Required';
    await logActivity(
      {
        actorId: actor.id,
        action: `worksheet_submission.${reopening ? 'reopened' : decision}`,
        entityType: 'worksheet_submission',
        entityId: submissionId,
        description: `${actor.full_name} marked logbook "${s.worksheet_title}" as ${outcome}`,
        metadata: { studentId: s.student_id, worksheetId: s.worksheet_id, ...(totals ? { scans: totals.scans, hours: totals.hours } : {}) },
      },
      db,
    );
  });
  return getSubmission(actor, submissionId);
}

// ─── Students ───────────────────────────────────────────────────────────

export const studentWorksheets = (studentId, query) => repo.studentWorksheets(studentId, query);

/** Whether the student may change their logbook now, with a reason when not (or a hint while rework is open). */
function editState(worksheet, status) {
  if (worksheet.enrolment_status !== 'active') return { can_edit: false, reason: 'This course is completed — the logbook is closed.' };
  if (status === 'rework') return { can_edit: true, reason: 'Rework requested — update your logbook and submit it again.' };
  if (EDITABLE_STATUSES.includes(status)) return { can_edit: true, reason: null };
  if (status === 'completed') return { can_edit: false, reason: 'Your logbook has been signed off as Completed.' };
  return { can_edit: false, reason: 'Your logbook is awaiting review. You can edit it again if your supervisor requests rework.' };
}

async function requireStudentWorksheet(studentId, worksheetId, db) {
  const worksheet = await repo.findStudentWorksheet(studentId, worksheetId, db);
  if (!worksheet) throw notFound('Worksheet');
  return worksheet;
}

/** The worksheet brief and the student's logbook (null before they start), with what they may do next. */
export async function studentWorksheet(student, worksheetId) {
  const w = await requireStudentWorksheet(student.id, worksheetId);
  const submission = await repo.studentSubmission(student.id, worksheetId);
  const logbook = submission ? await withLogbook(submission) : null;
  const status = submission?.status ?? 'not_started';
  const state = editState(w, status);
  const { template_file_id: templateId, student_code: studentCode, student_batch_name: cohort, ...brief } = w;
  return {
    ...brief,
    has_template: Boolean(templateId),
    student: { full_name: student.full_name, student_code: studentCode, batch_name: cohort },
    status,
    is_overdue: Boolean(w.due_at && new Date(w.due_at) < new Date() && ['not_started', 'draft'].includes(status)),
    ...state,
    can_submit: state.can_edit && Boolean(logbook && (logbook.entries.length > 0 || logbook.has_file)),
    submission: logbook,
  };
}

export async function studentTemplate(studentId, worksheetId) {
  await requireStudentWorksheet(studentId, worksheetId);
  const file = await repo.templateFile(worksheetId);
  if (!file) throw notFound('Worksheet template');
  return file;
}

export async function studentFile(studentId, worksheetId) {
  await requireStudentWorksheet(studentId, worksheetId);
  const submission = await repo.studentSubmission(studentId, worksheetId);
  const file = submission ? await repo.submissionFile(submission.id) : null;
  if (!file) throw notFound('Worksheet file');
  return file;
}

/**
 * Run `change(logbook, db)` on the student's logbook (started as a draft when needed) while they may edit it. `change`
 * may return a storage key to delete once the transaction has committed. Returns the updated worksheet view.
 */
async function editLogbook(student, worksheetId, change) {
  const worksheet = await requireStudentWorksheet(student.id, worksheetId);
  let staleKey = null;
  await withTransaction(async (db) => {
    await repo.createDraft(worksheetId, student.id, db);
    const logbook = await repo.studentSubmission(student.id, worksheetId, db, { lock: true });
    const state = editState(worksheet, logbook.status);
    if (!state.can_edit) throw new AppError(409, 'WORKSHEET_LOCKED', state.reason);
    staleKey = (await change(logbook, db)) ?? null;
  });
  if (staleKey) await deleteStoredFile(staleKey);
  return studentWorksheet(student, worksheetId);
}

export const saveDetails = (student, worksheetId, data) =>
  editLogbook(student, worksheetId, (logbook, db) => repo.updateDetails(logbook.id, data, db).then(() => null));

function assertEntryDate(entryDate) {
  if (entryDate > today()) throw invalid('entryDate', 'The date cannot be in the future');
}

export const addEntry = (student, worksheetId, data) =>
  editLogbook(student, worksheetId, async (logbook, db) => {
    assertEntryDate(data.entryDate);
    if ((await repo.countEntries(logbook.id, db)) >= MAX_ENTRIES) {
      throw conflict(`A logbook can hold at most ${MAX_ENTRIES} entries`);
    }
    await repo.insertEntry(logbook.id, data, db);
  });

export const updateEntry = (student, worksheetId, entryId, data) =>
  editLogbook(student, worksheetId, async (logbook, db) => {
    assertEntryDate(data.entryDate);
    if (!(await repo.updateEntry(entryId, logbook.id, data, db))) throw notFound('Entry');
  });

export const deleteEntry = (student, worksheetId, entryId) =>
  editLogbook(student, worksheetId, async (logbook, db) => {
    if (!(await repo.deleteEntry(entryId, logbook.id, db))) throw notFound('Entry');
  });

/** Attach (or replace) the completed worksheet file — e.g. the filled-in, signed logbook. */
export const uploadFile = (student, worksheetId, file) =>
  editLogbook(student, worksheetId, async (logbook, db) => {
    const stored = await recordUpload(file, 'submission', student.id, db);
    await repo.setSubmissionFile(logbook.id, stored.id, db);
    return detachFile(logbook.file_id, db);
  });

export const removeFile = (student, worksheetId) =>
  editLogbook(student, worksheetId, async (logbook, db) => {
    if (!logbook.file_id) throw notFound('Worksheet file');
    await repo.setSubmissionFile(logbook.id, null, db);
    return detachFile(logbook.file_id, db);
  });

/** Hand the logbook in (first time, or again after rework). Its reviewers are notified — the admins when it has none. */
export async function submit(student, worksheetId, { notes }) {
  return editLogbook(student, worksheetId, async (logbook, db) => {
    const entryCount = await repo.countEntries(logbook.id, db);
    if (!entryCount && !logbook.file_id) {
      throw new AppError(409, 'WORKSHEET_EMPTY', 'Add at least one scan log entry, or attach your completed worksheet, before submitting.');
    }
    const { submit_count: count } = await repo.markSubmitted(logbook.id, notes, db);
    const { rows } = await db.query('SELECT title FROM practical_worksheets WHERE id = $1', [worksheetId]);
    const title = rows[0].title;
    const notification = {
      type: 'worksheet_submitted',
      title: `${student.full_name} submitted the logbook "${title}"`,
      body: count > 1 ? `Resubmission ${count}` : `${entryCount} scan log ${entryCount === 1 ? 'entry' : 'entries'}`,
    };
    const professorIds = await repo.reviewerIds(logbook.id, db);
    if (professorIds.length) {
      await notifyUsers(professorIds, { ...notification, link: reviewLink('professor', logbook.id) }, db);
    } else {
      await notifyRole('admin', { ...notification, link: reviewLink('admin', logbook.id) }, db);
    }
    await logActivity(
      {
        actorId: student.id,
        action: count > 1 ? 'worksheet_submission.resubmitted' : 'worksheet_submission.submitted',
        entityType: 'worksheet_submission',
        entityId: logbook.id,
        description: `${student.full_name} submitted the logbook "${title}"${count > 1 ? ` (submission ${count})` : ''}`,
        metadata: { worksheetId, entries: entryCount },
      },
      db,
    );
  });
}
