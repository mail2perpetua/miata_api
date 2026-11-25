import { pool } from '../../config/db.js';
import {
  professorAssignmentPredicate,
  professorAssignmentVisiblePredicate,
  professorStudentPredicate,
  professorSubmissionPredicate,
  studentInBatchPredicate,
} from '../../repositories/scope.js';
import { limitOffset, orderBy, paged, SqlBuilder } from '../../utils/sql.js';

// Manager queries take `professorId`: a professor sees, counts and reviews only their scope, by the same rules as
// assignments (repositories/scope.js; the predicates only read `batch_id`, `course_id` and `module_id` of the aliased
// row). `null` means an admin, who sees everything.

/** Worksheet aliased `alias` is assigned to the student: course-wide, or set for their batch (or them). */
export const worksheetAudiencePredicate = (alias, studentIdExpr) =>
  `worksheet_assigned_to(${alias}.id, ${alias}.batch_id, ${alias}.module_id, ${studentIdExpr})`;

const WORKSHEET_FROM = `
  FROM practical_worksheets w
  JOIN courses c ON c.id = w.course_id
  LEFT JOIN modules m ON m.id = w.module_id
  LEFT JOIN batches wb ON wb.id = w.batch_id
  LEFT JOIN files tf ON tf.id = w.template_file_id
  LEFT JOIN users cb ON cb.id = w.created_by`;

/** Course, module, template, author and audience (its batch and, when students were selected, who) of `w`. */
const WORKSHEET_COLUMNS = `
  c.title AS course_title, c.code AS course_code, m.title AS module_title,
  tf.original_name AS template_name, tf.size_bytes AS template_size, cb.full_name AS created_by_name,
  wb.name AS batch_name, wb.code AS batch_code,
  (SELECT count(*) FROM worksheet_students x WHERE x.worksheet_id = w.id) AS recipient_count,
  COALESCE((SELECT json_agg(json_build_object('id', ru.id, 'full_name', ru.full_name) ORDER BY ru.full_name)
              FROM worksheet_students x JOIN users ru ON ru.id = x.student_id WHERE x.worksheet_id = w.id), '[]') AS recipients`;

/** Entry count and totals of the logbook aliased `alias` (zero when there is none). */
const entryTotalColumns = (alias) => `
  (SELECT count(*) FROM worksheet_entries we WHERE we.submission_id = ${alias}.id) AS entry_count,
  COALESCE((SELECT sum(we.scan_count) FROM worksheet_entries we WHERE we.submission_id = ${alias}.id), 0) AS total_scans,
  COALESCE((SELECT sum(we.duration_hours) FROM worksheet_entries we WHERE we.submission_id = ${alias}.id), 0) AS total_hours`;

/** Restrict counted students to a professor's (`p`) and/or one batch's (`b`) students; null = everyone. */
function narrowStudents(p, b) {
  if (!p && !b) return null;
  return (studentIdExpr) =>
    [p && professorStudentPredicate(studentIdExpr, 'w.course_id', p), b && studentInBatchPredicate(studentIdExpr, b)]
      .filter(Boolean)
      .join(' AND ');
}

/** Logbook counts of `w` over the students it is for (each student has at most one logbook per worksheet). */
function logbookCounts(narrow) {
  const and = (expr) => (narrow ? ` AND ${narrow(expr)}` : '');
  const count = (condition) =>
    `(SELECT count(*) FROM worksheet_submissions s WHERE s.worksheet_id = w.id AND ${condition}${and('s.student_id')})`;
  return `
  (SELECT count(*) FROM course_enrolments e WHERE e.course_id = w.course_id AND e.status IN ('active', 'completed')
     AND ${worksheetAudiencePredicate('w', 'e.student_id')}${and('e.student_id')}) AS student_count,
  ${count(`s.status = 'draft'`)} AS draft_count,
  ${count(`s.status <> 'draft'`)} AS submitted_count,
  ${count(`s.status IN ('submitted', 'in_review')`)} AS pending_count,
  ${count(`s.status = 'rework'`)} AS rework_count,
  ${count(`s.status = 'completed'`)} AS completed_count`;
}

const canManage = (p) => (p ? professorAssignmentPredicate('w', p) : 'TRUE');

/** Worksheets set for the batch, or course-wide in a course the batch takes. */
const worksheetInBatch = (b) => `(w.batch_id = ${b} OR (w.batch_id IS NULL AND EXISTS (
  SELECT 1 FROM batch_courses bc WHERE bc.batch_id = ${b} AND bc.course_id = w.course_id)))`;

const WORKSHEET_SORTS = { title: 'w.title', due_at: 'w.due_at', created_at: 'w.created_at', pending: 'pending_count' };

// ─── Worksheets (managers) ─────────────────────────────────────────────

/**
 * Worksheets with their logbook counts. A professor gets the worksheets they manage (drafts included) plus course-wide
 * work in their batches' courses (`can_manage` false), counted over the students they teach; with `batchId`, only that
 * batch's worksheets and students.
 */
export async function listWorksheets(professorId, { page, pageSize, search, sort, order, courseId, moduleId, batchId, published }) {
  const q = new SqlBuilder();
  const p = professorId ? q.param(professorId) : null;
  const b = batchId ? q.param(batchId) : null;
  if (p) q.where(professorAssignmentVisiblePredicate('w', p));
  if (b) q.where(worksheetInBatch(b));
  q.search(search, ['w.title', 'c.title']);
  if (courseId) q.where(`w.course_id = ${q.param(courseId)}`);
  if (moduleId) q.where(`w.module_id = ${q.param(moduleId)}`);
  if (published !== undefined) q.where(`w.is_published = ${q.param(published)}`);
  return paged(
    pool,
    `SELECT w.*, ${WORKSHEET_COLUMNS}, ${canManage(p)} AS can_manage, ${logbookCounts(narrowStudents(p, b))},
            count(*) OVER () AS total_count
       ${WORKSHEET_FROM}
       ${q.whereClause()}
       ${orderBy(sort, order, WORKSHEET_SORTS, 'created_at')}
       ${limitOffset(q, { page, pageSize })}`,
    q.params,
  );
}

/** One worksheet the manager may see (null otherwise), with its counts. */
export async function findWorksheet(professorId, worksheetId, db = pool) {
  const params = [worksheetId];
  if (professorId) params.push(professorId);
  const p = professorId ? '$2' : null;
  const { rows } = await db.query(
    `SELECT w.*, ${WORKSHEET_COLUMNS}, ${canManage(p)} AS can_manage, ${logbookCounts(narrowStudents(p, null))}
       ${WORKSHEET_FROM}
      WHERE w.id = $1${p ? ` AND ${professorAssignmentVisiblePredicate('w', p)}` : ''}`,
    params,
  );
  return rows[0] || null;
}

export async function insertWorksheet(data, templateFileId, userId, db) {
  const { rows } = await db.query(
    `INSERT INTO practical_worksheets (course_id, module_id, batch_id, title, instructions, due_at, is_published, template_file_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [data.courseId, data.moduleId, data.batchId, data.title, data.instructions, data.dueAt, data.isPublished, templateFileId, userId],
  );
  return rows[0];
}

export async function updateWorksheet(id, data, templateFileId, db) {
  const { rows } = await db.query(
    `UPDATE practical_worksheets SET course_id = $2, module_id = $3, batch_id = $4, title = $5, instructions = $6, due_at = $7,
            is_published = $8, template_file_id = $9
      WHERE id = $1 RETURNING *`,
    [id, data.courseId, data.moduleId, data.batchId, data.title, data.instructions, data.dueAt, data.isPublished, templateFileId],
  );
  return rows[0] || null;
}

/** Replace the selected students of a batch worksheet (an empty list means the whole batch). */
export async function replaceRecipients(worksheetId, studentIds, db) {
  await db.query('DELETE FROM worksheet_students WHERE worksheet_id = $1', [worksheetId]);
  if (studentIds.length) {
    await db.query('INSERT INTO worksheet_students (worksheet_id, student_id) SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING', [
      worksheetId,
      studentIds,
    ]);
  }
}

/** Actively enrolled students a worksheet is assigned to (who is notified when it is published). */
export async function audienceStudentIds(worksheetId, db = pool) {
  const { rows } = await db.query(
    `SELECT e.student_id FROM practical_worksheets w
       JOIN course_enrolments e ON e.course_id = w.course_id AND e.status = 'active'
      WHERE w.id = $1 AND ${worksheetAudiencePredicate('w', 'e.student_id')}`,
    [worksheetId],
  );
  return rows.map((r) => r.student_id);
}

export async function hasLogbooks(worksheetId, db = pool) {
  const { rowCount } = await db.query('SELECT 1 FROM worksheet_submissions WHERE worksheet_id = $1 LIMIT 1', [worksheetId]);
  return rowCount > 0;
}

export async function deleteWorksheet(id, db) {
  await db.query('DELETE FROM practical_worksheets WHERE id = $1', [id]);
}

export async function templateFile(worksheetId) {
  const { rows } = await pool.query('SELECT f.* FROM practical_worksheets w JOIN files f ON f.id = w.template_file_id WHERE w.id = $1', [
    worksheetId,
  ]);
  return rows[0] || null;
}

/**
 * Every student a worksheet is for (or who already has a logbook for it), with their logbook's status and totals.
 * A professor sees only the students they teach.
 */
export async function worksheetRoster(professorId, worksheet) {
  // Every parameter must appear in the SQL (PostgreSQL cannot type an unused one): the course only narrows professors.
  const params = professorId ? [worksheet.id, worksheet.course_id, professorId] : [worksheet.id];
  const { rows } = await pool.query(
    `WITH people AS (
       SELECT e.student_id FROM practical_worksheets w
         JOIN course_enrolments e ON e.course_id = w.course_id AND e.status IN ('active', 'completed')
        WHERE w.id = $1 AND ${worksheetAudiencePredicate('w', 'e.student_id')}
       UNION
       SELECT student_id FROM worksheet_submissions WHERE worksheet_id = $1
     )
     SELECT u.id AS student_id, u.full_name, u.is_active, sp.student_code, sb.id AS batch_id, sb.name AS batch_name,
            s.id AS submission_id, COALESCE(s.status, 'not_started') AS status, s.submitted_at, s.reviewed_at, s.submit_count,
            ${entryTotalColumns('s')}
       FROM people pe
       JOIN users u ON u.id = pe.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN batch_students sbs ON sbs.student_id = u.id
       LEFT JOIN batches sb ON sb.id = sbs.batch_id
       LEFT JOIN worksheet_submissions s ON s.worksheet_id = $1 AND s.student_id = u.id
      ${professorId ? `WHERE ${professorStudentPredicate('u.id', '$2::bigint', '$3')}` : ''}
      ORDER BY u.full_name, u.id`,
    params,
  );
  return rows;
}

// ─── Logbooks (review) ─────────────────────────────────────────────────

const SUBMISSION_SORTS = {
  submitted_at: 's.submitted_at',
  updated_at: 's.updated_at',
  status: 's.status',
  student: 'u.full_name',
  worksheet: 'w.title',
  due_at: 'w.due_at',
};

/**
 * Logbooks the manager may review. Without `status` only handed-in logbooks (not drafts); `pending` = awaiting review,
 * `all` includes drafts.
 */
export async function listSubmissions(professorId, filters) {
  const q = new SqlBuilder();
  if (professorId) q.where(professorSubmissionPredicate('s', 'w', q.param(professorId)));
  if (!filters.status) q.where(`s.status <> 'draft'`);
  else if (filters.status !== 'all') {
    const statuses = filters.status === 'pending' ? ['submitted', 'in_review'] : [filters.status];
    q.where(`s.status = ANY(${q.param(statuses)}::text[])`);
  }
  if (filters.courseId) q.where(`w.course_id = ${q.param(filters.courseId)}`);
  if (filters.worksheetId) q.where(`w.id = ${q.param(filters.worksheetId)}`);
  if (filters.studentId) q.where(`s.student_id = ${q.param(filters.studentId)}`);
  if (filters.batchId) q.where(studentInBatchPredicate('s.student_id', q.param(filters.batchId)));
  q.search(filters.search, ['u.full_name', 'sp.student_code', 'w.title']);

  return paged(
    pool,
    `SELECT s.id, s.status, s.submitted_at, s.reviewed_at, s.submit_count, s.updated_at, s.training_site,
            w.id AS worksheet_id, w.title AS worksheet_title, w.due_at,
            c.id AS course_id, c.title AS course_title, m.title AS module_title,
            u.id AS student_id, u.full_name AS student_name, sp.student_code,
            sb.id AS batch_id, sb.name AS batch_name, sb.code AS batch_code,
            rv.full_name AS reviewer_name, ${entryTotalColumns('s')},
            count(*) OVER () AS total_count
       FROM worksheet_submissions s
       JOIN practical_worksheets w ON w.id = s.worksheet_id
       JOIN courses c ON c.id = w.course_id
       LEFT JOIN modules m ON m.id = w.module_id
       JOIN users u ON u.id = s.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN batch_students sbs ON sbs.student_id = s.student_id
       LEFT JOIN batches sb ON sb.id = sbs.batch_id
       LEFT JOIN users rv ON rv.id = s.reviewed_by
       ${q.whereClause()}
       ${orderBy(filters.sort, filters.order, SUBMISSION_SORTS, 'submitted_at')}
       ${limitOffset(q, filters)}`,
    q.params,
  );
}

/** A logbook with its worksheet, course, student and file (no authorisation applied). */
export async function findSubmission(id, db = pool) {
  const { rows } = await db.query(
    `SELECT s.*, w.title AS worksheet_title, w.instructions, w.due_at, w.course_id, w.module_id, w.batch_id AS worksheet_batch_id,
            w.template_file_id IS NOT NULL AS has_template,
            c.title AS course_title, c.code AS course_code, m.title AS module_title,
            u.full_name AS student_name, sp.student_code,
            sb.id AS batch_id, sb.name AS batch_name, sb.code AS batch_code,
            f.original_name AS file_name, f.size_bytes AS file_size,
            rv.full_name AS reviewer_name
       FROM worksheet_submissions s
       JOIN practical_worksheets w ON w.id = s.worksheet_id
       JOIN courses c ON c.id = w.course_id
       LEFT JOIN modules m ON m.id = w.module_id
       JOIN users u ON u.id = s.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN batch_students sbs ON sbs.student_id = s.student_id
       LEFT JOIN batches sb ON sb.id = sbs.batch_id
       LEFT JOIN files f ON f.id = s.file_id
       LEFT JOIN users rv ON rv.id = s.reviewed_by
      WHERE s.id = $1`,
    [id],
  );
  return rows[0] || null;
}

/** The professor may review the logbook: the batch's professors for a batched enrolment, else the worksheet's managers. */
export async function canReviewSubmission(professorId, submissionId) {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM worksheet_submissions s JOIN practical_worksheets w ON w.id = s.worksheet_id
      WHERE s.id = $1 AND ${professorSubmissionPredicate('s', 'w', '$2')}`,
    [submissionId, professorId],
  );
  return rowCount > 0;
}

/** Active professors who may review a logbook (notified when it is submitted). */
export async function reviewerIds(submissionId, db = pool) {
  const { rows } = await db.query(
    `SELECT p.id FROM users p
       CROSS JOIN worksheet_submissions s JOIN practical_worksheets w ON w.id = s.worksheet_id
      WHERE s.id = $1 AND p.role = 'professor' AND p.is_active AND ${professorSubmissionPredicate('s', 'w', 'p.id')}`,
    [submissionId],
  );
  return rows.map((r) => r.id);
}

/** The Clinical Scan Log of a logbook, in date order. */
export async function logbookEntries(submissionId, db = pool) {
  const { rows } = await db.query(
    `SELECT e.id, e.entry_date, e.category, e.procedure_type, e.scan_count, e.duration_hours, e.supervisor_name, e.reflection,
            e.supervisor_feedback, e.verified_at, vu.full_name AS verified_by_name, e.created_at, e.updated_at
       FROM worksheet_entries e LEFT JOIN users vu ON vu.id = e.verified_by
      WHERE e.submission_id = $1
      ORDER BY e.entry_date, e.id`,
    [submissionId],
  );
  return rows;
}

/** Review decisions of a logbook, newest first. */
export async function logbookReviews(submissionId, db = pool) {
  const { rows } = await db.query(
    `SELECT r.id, r.decision, r.feedback, r.verified_scans, r.verified_hours, r.created_at,
            u.full_name AS reviewer_name, u.role AS reviewer_role
       FROM worksheet_reviews r JOIN users u ON u.id = r.reviewer_id
      WHERE r.submission_id = $1
      ORDER BY r.created_at DESC, r.id DESC`,
    [submissionId],
  );
  return rows;
}

/** Lock a logbook for a status change (with its worksheet's title and course). */
export async function lockSubmission(submissionId, db) {
  const { rows } = await db.query(
    `SELECT s.*, w.title AS worksheet_title, w.course_id
       FROM worksheet_submissions s JOIN practical_worksheets w ON w.id = s.worksheet_id
      WHERE s.id = $1 FOR UPDATE OF s`,
    [submissionId],
  );
  return rows[0] || null;
}

export async function startReview(submissionId, db) {
  const { rowCount } = await db.query(`UPDATE worksheet_submissions SET status = 'in_review' WHERE id = $1 AND status = 'submitted'`, [
    submissionId,
  ]);
  return rowCount > 0;
}

/**
 * A reviewer's annotation of one entry: `feedback` (undefined = unchanged) and `verified` (undefined = unchanged; true
 * signs it — keeping the first signature —, false clears it). Returns false when the entry is not in the logbook.
 */
export async function annotateEntry(entryId, submissionId, { verified, feedback }, reviewerId, db) {
  const { rowCount } = await db.query(
    `UPDATE worksheet_entries
        SET supervisor_feedback = CASE WHEN $3::boolean THEN $4::text ELSE supervisor_feedback END,
            verified_at = CASE WHEN $5::boolean IS NULL THEN verified_at WHEN $5::boolean THEN COALESCE(verified_at, now()) END,
            verified_by = CASE WHEN $5::boolean IS NULL THEN verified_by
                               WHEN $5::boolean THEN CASE WHEN verified_at IS NULL THEN $6::bigint ELSE verified_by END END
      WHERE id = $1 AND submission_id = $2`,
    [entryId, submissionId, feedback !== undefined, feedback ?? null, verified ?? null, reviewerId],
  );
  return rowCount > 0;
}

/** Sign-off: every entry not yet verified is verified by the reviewer. */
export async function verifyAllEntries(submissionId, reviewerId, db) {
  await db.query('UPDATE worksheet_entries SET verified_at = now(), verified_by = $2 WHERE submission_id = $1 AND verified_at IS NULL', [
    submissionId,
    reviewerId,
  ]);
}

export async function entryTotals(submissionId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*) AS entries, COALESCE(sum(scan_count), 0) AS scans, COALESCE(sum(duration_hours), 0) AS hours
       FROM worksheet_entries WHERE submission_id = $1`,
    [submissionId],
  );
  return rows[0];
}

/** Record a decision on the logbook; a sign-off also records the reviewer's designation (kept when not given). */
export async function setReviewStatus(submissionId, status, reviewerId, designation, db) {
  await db.query(
    `UPDATE worksheet_submissions
        SET status = $2, reviewed_at = now(), reviewed_by = $3, supervisor_designation = COALESCE($4, supervisor_designation)
      WHERE id = $1`,
    [submissionId, status, reviewerId, designation],
  );
}

export async function insertReview({ submissionId, reviewerId, decision, feedback, verifiedScans, verifiedHours }, db) {
  await db.query(
    `INSERT INTO worksheet_reviews (submission_id, reviewer_id, decision, feedback, verified_scans, verified_hours)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [submissionId, reviewerId, decision, feedback, verifiedScans, verifiedHours],
  );
}

export async function submissionFile(submissionId) {
  const { rows } = await pool.query('SELECT f.* FROM worksheet_submissions s JOIN files f ON f.id = s.file_id WHERE s.id = $1', [
    submissionId,
  ]);
  return rows[0] || null;
}

// ─── Form options (admins; professors use their teaching scope) ────────

/** Every course with the batches taking it, shaped like the professor's course list (admins may place work anywhere). */
export async function allCourseOptions() {
  const { rows } = await pool.query(
    `SELECT c.id, c.title, c.code, c.is_active, TRUE AS whole_course, '[]'::json AS modules,
            COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name, 'code', b.code, 'is_active', b.is_active) ORDER BY b.name)
                        FROM batch_courses bc JOIN batches b ON b.id = bc.batch_id WHERE bc.course_id = c.id), '[]') AS batches
       FROM courses c
      ORDER BY c.is_active DESC, c.title`,
  );
  return rows;
}

export async function courseExists(courseId) {
  const { rowCount } = await pool.query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  return rowCount > 0;
}

/** Modules of a course, or with `batchId` those available to that batch. */
export async function courseModules(courseId, batchId = null) {
  const { rows } = await pool.query(
    `SELECT m.id, m.title, m.position FROM modules m
      WHERE m.course_id = $1
        AND ($2::bigint IS NULL OR NOT EXISTS (SELECT 1 FROM module_batches mb WHERE mb.module_id = m.id)
             OR EXISTS (SELECT 1 FROM module_batches mb WHERE mb.module_id = m.id AND mb.batch_id = $2))
      ORDER BY m.position, m.id`,
    [courseId, batchId],
  );
  return rows;
}

/** Students of a batch enrolled in a course (who can be selected for a batch worksheet). */
export async function batchStudentsInCourse(batchId, courseId) {
  const { rows } = await pool.query(
    `SELECT u.id, u.full_name, sp.student_code
       FROM batch_students bs
       JOIN course_enrolments e ON e.student_id = bs.student_id AND e.course_id = $2
       JOIN users u ON u.id = bs.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
      WHERE bs.batch_id = $1
      ORDER BY u.full_name, u.id`,
    [batchId, courseId],
  );
  return rows;
}

// ─── Students ───────────────────────────────────────────────────────────

/** A student's derived logbook status for worksheet `w` (alias `s` = their logbook, if any). */
export const STUDENT_STATUS = `COALESCE(s.status, 'not_started')`;

/** Student may see the worksheet: it is assigned to them, or they already have a logbook for it (history survives a batch change). */
const studentWorksheetPredicate = (alias, studentExpr) => `(${worksheetAudiencePredicate(alias, studentExpr)}
  OR EXISTS (SELECT 1 FROM worksheet_submissions own WHERE own.worksheet_id = ${alias}.id AND own.student_id = ${studentExpr}))`;

/** Published worksheets of the student's courses (active courses they are enrolled in), with their logbook's status. */
export async function studentWorksheets(studentId, { courseId, status, limit } = {}) {
  const q = new SqlBuilder();
  const sid = q.param(studentId);
  q.where(`e.student_id = ${sid}`);
  q.where(`e.status IN ('active', 'completed')`);
  q.where('c.is_active');
  q.where(studentWorksheetPredicate('w', sid));
  if (courseId) q.where(`w.course_id = ${q.param(courseId)}`);
  if (status) q.where(`${STUDENT_STATUS} = ${q.param(status)}`);
  const limitSql = limit ? `LIMIT ${q.param(limit)}` : '';
  const { rows } = await pool.query(
    `SELECT w.id, w.title, w.due_at, w.course_id, w.module_id, w.batch_id, w.template_file_id IS NOT NULL AS has_template,
            c.title AS course_title, m.title AS module_title, wb.name AS batch_name,
            EXISTS (SELECT 1 FROM worksheet_students x WHERE x.worksheet_id = w.id) AS for_selected_students,
            ${STUDENT_STATUS} AS status, s.id AS submission_id, s.submitted_at, s.reviewed_at, s.submit_count,
            ${entryTotalColumns('s')},
            (w.due_at IS NOT NULL AND w.due_at < now() AND ${STUDENT_STATUS} IN ('not_started', 'draft')) AS is_overdue
       FROM course_enrolments e
       JOIN practical_worksheets w ON w.course_id = e.course_id AND w.is_published
       JOIN courses c ON c.id = w.course_id
       LEFT JOIN modules m ON m.id = w.module_id
       LEFT JOIN batches wb ON wb.id = w.batch_id
       LEFT JOIN worksheet_submissions s ON s.worksheet_id = w.id AND s.student_id = e.student_id
      ${q.whereClause()}
      ORDER BY (${STUDENT_STATUS} IN ('not_started', 'draft', 'rework')) DESC, w.due_at ASC NULLS LAST, w.id
      ${limitSql}`,
    q.params,
  );
  return rows;
}

/** A published worksheet the student may see, with their enrolment status and student code (null otherwise). */
export async function findStudentWorksheet(studentId, worksheetId, db = pool) {
  const { rows } = await db.query(
    `SELECT w.id, w.title, w.instructions, w.due_at, w.course_id, w.module_id, w.batch_id, w.template_file_id,
            c.title AS course_title, c.code AS course_code, m.title AS module_title, wb.name AS batch_name,
            tf.original_name AS template_name, tf.size_bytes AS template_size,
            EXISTS (SELECT 1 FROM worksheet_students x WHERE x.worksheet_id = w.id) AS for_selected_students,
            e.status AS enrolment_status,
            (SELECT sp.student_code FROM student_profiles sp WHERE sp.user_id = $2) AS student_code,
            (SELECT sb.name FROM batch_students sbs JOIN batches sb ON sb.id = sbs.batch_id WHERE sbs.student_id = $2) AS student_batch_name
       FROM practical_worksheets w
       JOIN courses c ON c.id = w.course_id
       JOIN course_enrolments e ON e.course_id = w.course_id AND e.student_id = $2
       LEFT JOIN modules m ON m.id = w.module_id
       LEFT JOIN batches wb ON wb.id = w.batch_id
       LEFT JOIN files tf ON tf.id = w.template_file_id
      WHERE w.id = $1 AND w.is_published AND c.is_active AND e.status IN ('active', 'completed')
        AND ${studentWorksheetPredicate('w', '$2')}`,
    [worksheetId, studentId],
  );
  return rows[0] || null;
}

/** The student's logbook for a worksheet (null when none), optionally locked for an update. */
export async function studentSubmission(studentId, worksheetId, db = pool, { lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT s.*, f.original_name AS file_name, f.size_bytes AS file_size, rv.full_name AS reviewer_name
       FROM worksheet_submissions s
       LEFT JOIN files f ON f.id = s.file_id
       LEFT JOIN users rv ON rv.id = s.reviewed_by
      WHERE s.worksheet_id = $1 AND s.student_id = $2
      ${lock ? 'FOR UPDATE OF s' : ''}`,
    [worksheetId, studentId],
  );
  return rows[0] || null;
}

/** Start the student's logbook as a draft (nothing happens when it exists). */
export async function createDraft(worksheetId, studentId, db) {
  await db.query(
    `INSERT INTO worksheet_submissions (worksheet_id, student_id) VALUES ($1, $2) ON CONFLICT (worksheet_id, student_id) DO NOTHING`,
    [worksheetId, studentId],
  );
}

export async function updateDetails(submissionId, data, db) {
  await db.query(
    `UPDATE worksheet_submissions SET training_site = $2, training_start = $3, training_end = $4, clinical_supervisor = $5, modality = $6
      WHERE id = $1`,
    [submissionId, data.trainingSite, data.trainingStart, data.trainingEnd, data.clinicalSupervisor, data.modality],
  );
}

export async function countEntries(submissionId, db) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM worksheet_entries WHERE submission_id = $1', [submissionId]);
  return rows[0].n;
}

const entryValues = (d) => [d.entryDate, d.category, d.procedureType, d.scanCount, d.durationHours, d.supervisorName, d.reflection];

export async function insertEntry(submissionId, data, db) {
  await db.query(
    `INSERT INTO worksheet_entries (submission_id, entry_date, category, procedure_type, scan_count, duration_hours, supervisor_name, reflection)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [submissionId, ...entryValues(data)],
  );
}

/** The entry's content equals the new values ($3–$9 of updateEntry). In SET, column names read the row before the update. */
const UNCHANGED = `(entry_date, category, procedure_type, scan_count, duration_hours, supervisor_name, reflection)
  IS NOT DISTINCT FROM ($3::date, $4::text, $5::text, $6::int, $7::numeric, $8::text, $9::text)`;

/** Update a student's entry. A verified entry whose content changes loses its verification (it was signed as it was). */
export async function updateEntry(entryId, submissionId, data, db) {
  const { rowCount } = await db.query(
    `UPDATE worksheet_entries
        SET entry_date = $3, category = $4, procedure_type = $5, scan_count = $6, duration_hours = $7, supervisor_name = $8,
            reflection = $9,
            verified_at = CASE WHEN ${UNCHANGED} THEN verified_at END,
            verified_by = CASE WHEN ${UNCHANGED} THEN verified_by END
      WHERE id = $1 AND submission_id = $2`,
    [entryId, submissionId, ...entryValues(data)],
  );
  return rowCount > 0;
}

export async function deleteEntry(entryId, submissionId, db) {
  const { rowCount } = await db.query('DELETE FROM worksheet_entries WHERE id = $1 AND submission_id = $2', [entryId, submissionId]);
  return rowCount > 0;
}

export async function setSubmissionFile(submissionId, fileId, db) {
  await db.query('UPDATE worksheet_submissions SET file_id = $2 WHERE id = $1', [submissionId, fileId]);
}

export async function markSubmitted(submissionId, notes, db) {
  const { rows } = await db.query(
    `UPDATE worksheet_submissions SET status = 'submitted', submitted_at = now(), submit_count = submit_count + 1, notes = $2
      WHERE id = $1 RETURNING submit_count`,
    [submissionId, notes],
  );
  return rows[0];
}
