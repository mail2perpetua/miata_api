import { pool } from '../../config/db.js';
import { limitOffset, orderBy, paged, SqlBuilder } from '../../utils/sql.js';

const SORTS = { created_at: 'e.created_at', status: 'e.status', name: 'e.name', follow_up_on: 'e.follow_up_on' };

export async function insertEnquiry(data, { source, createdBy = null, ip = null, emailStatus = 'pending' }, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO enquiries (name, email, phone, subject, message, course_interest, source, created_by, ip_address, email_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [data.name, data.email, data.phone, data.subject, data.message, data.courseInterest, source, createdBy, ip, emailStatus],
  );
  return rows[0];
}

export async function setEmailOutcome(id, { status, error = null }) {
  await pool.query('UPDATE enquiries SET email_status = $2, email_error = $3 WHERE id = $1', [id, status, error]);
}

/**
 * Offer letter filter. With `offerType`, the status of that letter (pending = none of that type yet; no status = has
 * that letter). Without it, pending = no offer letter at all, generated / sent = a letter of either type is.
 */
function filterOfferLetters(q, offerStatus, offerType) {
  if (offerType) {
    const o = offerType === 'unconditional' ? 'ou' : 'oc';
    if (offerStatus === 'pending') q.where(`${o}.id IS NULL`);
    else if (offerStatus) q.where(`${o}.status = ${q.param(offerStatus)}`);
    else q.where(`${o}.id IS NOT NULL`);
  } else if (offerStatus === 'pending') q.where('oc.id IS NULL AND ou.id IS NULL');
  else if (offerStatus) {
    const p = q.param(offerStatus);
    q.where(`(oc.status = ${p} OR ou.status = ${p})`);
  }
}

export async function listEnquiries({ page, pageSize, search, sort, order, status, source, from, to, offerStatus, offerType }) {
  const q = new SqlBuilder();
  q.search(search, ['e.name', 'e.email', 'e.phone', 'e.subject', 'e.course_interest']);
  if (status) q.where(`e.status = ${q.param(status)}`);
  if (source) q.where(`e.source = ${q.param(source)}`);
  if (from) q.where(`e.created_at >= ${q.param(from)}::date`);
  if (to) q.where(`e.created_at < ${q.param(to)}::date + 1`);
  filterOfferLetters(q, offerStatus, offerType);
  return paged(
    pool,
    `SELECT e.id, e.name, e.email, e.phone, e.subject, e.course_interest, e.source, e.status, e.follow_up_on,
            e.email_status, e.created_at, e.updated_at, left(e.message, 160) AS message_preview,
            (SELECT count(*) FROM enquiry_notes n WHERE n.enquiry_id = e.id AND NOT n.is_system) AS note_count,
            json_build_object('conditional', COALESCE(oc.status, 'pending'),
                              'unconditional', COALESCE(ou.status, 'pending')) AS offer_statuses,
            count(*) OVER () AS total_count
       FROM enquiries e
       LEFT JOIN enquiry_offer_letters oc ON oc.enquiry_id = e.id AND oc.letter_type = 'conditional'
       LEFT JOIN enquiry_offer_letters ou ON ou.enquiry_id = e.id AND ou.letter_type = 'unconditional'
       ${q.whereClause()}
       ${orderBy(sort, order, SORTS, 'created_at')}
       ${limitOffset(q, { page, pageSize })}`,
    q.params,
  );
}

export async function statusCounts() {
  const { rows } = await pool.query(
    `SELECT s.status, count(e.id) AS count
       FROM unnest(ARRAY['new', 'contacted', 'follow_up', 'converted', 'closed']) AS s(status)
       LEFT JOIN enquiries e ON e.status = s.status
      GROUP BY s.status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.count]));
}

export async function findEnquiry(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM enquiries WHERE id = $1', [id]);
  return rows[0] || null;
}

export async function enquiryNotes(id) {
  const { rows } = await pool.query(
    `SELECT n.id, n.note, n.created_at, u.full_name AS author_name
       FROM enquiry_notes n LEFT JOIN users u ON u.id = n.author_id
      WHERE n.enquiry_id = $1 AND NOT n.is_system ORDER BY n.created_at DESC`,
    [id],
  );
  return rows;
}

/** The student added from this enquiry, else a student account with the enquirer's e-mail; null when there is neither. */
export async function findEnquiryStudent(enquiry) {
  const { rows } = await pool.query(
    `SELECT u.id, u.full_name, sp.student_code
       FROM users u LEFT JOIN student_profiles sp ON sp.user_id = u.id
      WHERE u.role = 'student' AND (u.id = $1 OR lower(u.email) = lower($2))
      ORDER BY (u.id = $1) IS TRUE DESC LIMIT 1`,
    [enquiry.student_id, enquiry.email],
  );
  return rows[0] || null;
}

export async function updateEnquiry(id, { status, followUpOn }, db) {
  const { rows } = await db.query(
    `UPDATE enquiries SET status = COALESCE($2, status),
            follow_up_on = CASE WHEN $4::boolean THEN $3::date ELSE follow_up_on END
      WHERE id = $1 RETURNING *`,
    [id, status ?? null, followUpOn ?? null, followUpOn !== undefined],
  );
  return rows[0] || null;
}

/** Correct the enquirer's details (name, contact, subject, message, course of interest). */
export async function updateEnquiryDetails(id, data, db) {
  const { rows } = await db.query(
    `UPDATE enquiries SET name = $2, email = $3, phone = $4, subject = $5, message = $6, course_interest = $7
      WHERE id = $1 RETURNING *`,
    [id, data.name, data.email, data.phone, data.subject, data.message, data.courseInterest],
  );
  return rows[0] || null;
}

export async function insertNote(enquiryId, authorId, note, db = pool) {
  const { rows } = await db.query('INSERT INTO enquiry_notes (enquiry_id, author_id, note) VALUES ($1, $2, $3) RETURNING *', [
    enquiryId,
    authorId,
    note,
  ]);
  return rows[0];
}
