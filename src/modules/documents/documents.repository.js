import { pool } from '../../config/db.js';

/** A student's identity for their documents (null when the user is not a student). */
export async function studentInfo(studentId) {
  const { rows } = await pool.query(
    `SELECT u.id, u.full_name, u.email, u.is_active, sp.student_code, sp.date_of_birth, b.name AS batch_name, b.code AS batch_code
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN batch_students bs ON bs.student_id = u.id
       LEFT JOIN batches b ON b.id = bs.batch_id
      WHERE u.id = $1 AND u.role = 'student'`,
    [studentId],
  );
  return rows[0] || null;
}

/**
 * The student's enrolments with their fees (approved payments only count as paid; `fee_pending` awaits verification) and
 * the certificate issued for each (if any).
 */
export async function enrolmentsWithCertificates(studentId, courseId = null) {
  const { rows } = await pool.query(
    `SELECT e.id AS enrolment_id, e.course_id, e.status, e.enrolled_at, e.completed_at, c.title AS course_title, c.code AS course_code,
            e.transcript_course_title, ef.balance AS fee_balance, ef.pending AS fee_pending, cc.certificate_number, cc.issued_at, cc.issued_on, cc.completed_on
       FROM course_enrolments e
       JOIN courses c ON c.id = e.course_id
       JOIN enrolment_fees ef ON ef.enrolment_id = e.id
       LEFT JOIN course_certificates cc ON cc.enrolment_id = e.id
      WHERE e.student_id = $1 AND ($2::bigint IS NULL OR e.course_id = $2)
      ORDER BY e.enrolled_at, e.id`,
    [studentId, courseId],
  );
  return rows;
}

/**
 * The certificate of a completed enrolment: issued (numbered MIATA-C<year>-<n>, dated today in APP_TIMEZONE) on the first
 * request, the same one afterwards. Returns { row, issued } — `issued` true when this call created it.
 */
export async function issueCertificate(enrolmentId, completedOn, issuedOn, userId, db) {
  // A number an admin typed may be the next one the sequence generates: that number is skipped and another drawn.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { rows: created } = await db.query(
      `INSERT INTO course_certificates (enrolment_id, certificate_number, completed_on, issued_at, issued_by)
       VALUES ($1, 'MIATA-C' || extract(year FROM $3::date) || '-' || lpad(nextval('course_certificate_number_seq')::text, 5, '0'),
               $2, now(), $4)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [enrolmentId, completedOn, issuedOn, userId],
    );
    if (created[0]) return { row: created[0], issued: true };
    const { rows } = await db.query('SELECT * FROM course_certificates WHERE enrolment_id = $1', [enrolmentId]);
    if (rows[0]) return { row: rows[0], issued: false };
  }
  throw new Error('No free certificate number found');
}

/** The certificate of an enrolment (null before it is issued), locked for an update. */
export async function lockCertificate(enrolmentId, db) {
  const { rows } = await db.query('SELECT * FROM course_certificates WHERE enrolment_id = $1 FOR UPDATE', [enrolmentId]);
  return rows[0] || null;
}

/** The certificate of an enrolment (null before it is issued), with the name of who last edited its details. */
export async function certificateOf(enrolmentId) {
  const { rows } = await pool.query(
    `SELECT cc.*, ed.full_name AS edited_by_name
       FROM course_certificates cc
       LEFT JOIN users ed ON ed.id = cc.edited_by
      WHERE cc.enrolment_id = $1`,
    [enrolmentId],
  );
  return rows[0] || null;
}

/** Whether another certificate already has this number. */
export async function certificateNumberTaken(number, exceptId, db) {
  const { rowCount } = await db.query('SELECT 1 FROM course_certificates WHERE certificate_number = $1 AND id <> $2', [number, exceptId]);
  return rowCount > 0;
}

/** Save an admin's corrections: the printed name, course title and date of issue are NULL where the default applies. */
export async function updateCertificateDetails(id, d, userId, db) {
  await db.query(
    `UPDATE course_certificates
        SET certificate_number = $2, student_name = $3, course_title = $4, completed_on = $5, issued_on = $6,
            edited_by = $7, edited_at = now()
      WHERE id = $1`,
    [id, d.certificate_number, d.student_name, d.course_title, d.completed_on, d.issued_on, userId],
  );
}

/** Move the enrolment's completion to `instant` (the certificate's completion date was corrected). */
export async function setCompletedAt(enrolmentId, instant, db) {
  await db.query('UPDATE course_enrolments SET completed_at = $2 WHERE id = $1', [enrolmentId, instant]);
}

/** The student's transcript corrections (null when none were made), with the name of who last edited them. */
export async function studentTranscript(studentId, db = pool) {
  const { rows } = await db.query(
    `SELECT st.*, ed.full_name AS edited_by_name
       FROM student_transcripts st
       LEFT JOIN users ed ON ed.id = st.edited_by
      WHERE st.student_id = $1`,
    [studentId],
  );
  return rows[0] || null;
}

/** Save the name the student's transcript prints (NULL: the account name) and record who changed its details. */
export async function saveStudentTranscript(studentId, studentName, userId, db) {
  await db.query(
    `INSERT INTO student_transcripts (student_id, student_name, edited_by, edited_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (student_id) DO UPDATE SET student_name = EXCLUDED.student_name, edited_by = EXCLUDED.edited_by, edited_at = now()`,
    [studentId, studentName, userId],
  );
}

/** The course title the student's transcript prints for this enrolment (NULL: the course's title). */
export async function setTranscriptCourseTitle(enrolmentId, title, db) {
  await db.query('UPDATE course_enrolments SET transcript_course_title = $2 WHERE id = $1', [enrolmentId, title]);
}

/** The student's logbooks (practical worksheet submissions), optionally of one course or one worksheet. */
export async function studentLogbooks(studentId, { courseId = null, worksheetId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT s.*, w.title AS worksheet_title, w.course_id, c.title AS course_title, m.title AS module_title,
            rv.full_name AS reviewer_name
       FROM worksheet_submissions s
       JOIN practical_worksheets w ON w.id = s.worksheet_id
       JOIN courses c ON c.id = w.course_id
       LEFT JOIN modules m ON m.id = w.module_id
       LEFT JOIN users rv ON rv.id = s.reviewed_by
      WHERE s.student_id = $1 AND ($2::bigint IS NULL OR w.course_id = $2) AND ($3::bigint IS NULL OR w.id = $3)
      ORDER BY c.title, w.created_at, w.id`,
    [studentId, courseId, worksheetId],
  );
  return rows;
}
