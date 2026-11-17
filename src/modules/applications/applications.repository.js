import { pool } from '../../config/db.js';
import { limitOffset, orderBy, paged, SqlBuilder } from '../../utils/sql.js';

const SORTS = { created_at: 'a.created_at', full_name: 'a.full_name', status: 'a.status' };

export async function insertApplication(data, { ip }, db) {
  const { rows } = await db.query(
    `INSERT INTO online_applications
            (reference_number, full_name, email, phone, country, agent_name, agent_contact, study_mode, statement,
             terms_accepted_at, ip_address)
     VALUES ('APP-' || to_char(now(), 'YYYY') || '-' || nextval('application_reference_seq'),
             $1, $2, $3, $4, $5, $6, $7, $8, now(), $9)
     RETURNING *`,
    [data.fullName, data.email, data.phone, data.country, data.agentName, data.agentContact, data.studyMode, data.statement, ip],
  );
  return rows[0];
}

export async function insertDocument(applicationId, fileId, category, db) {
  await db.query('INSERT INTO application_documents (application_id, file_id, category) VALUES ($1, $2, $3)', [
    applicationId,
    fileId,
    category,
  ]);
}

export async function listApplications({ page, pageSize, search, sort, order, status, studyMode }) {
  const q = new SqlBuilder();
  q.search(search, ['a.full_name', 'a.email', 'a.phone', 'a.country', 'a.reference_number', 'a.agent_name']);
  if (status) q.where(`a.status = ${q.param(status)}`);
  if (studyMode) q.where(`a.study_mode = ${q.param(studyMode)}`);
  return paged(
    pool,
    `SELECT a.id, a.reference_number, a.full_name, a.email, a.phone, a.country, a.agent_name, a.agent_contact, a.study_mode,
            a.status, a.reviewed_at, a.student_id, a.created_at,
            sp.student_code, (SELECT count(*) FROM application_documents d WHERE d.application_id = a.id) AS document_count,
            count(*) OVER () AS total_count
       FROM online_applications a
       LEFT JOIN student_profiles sp ON sp.user_id = a.student_id
       ${q.whereClause()}
       ${orderBy(sort, order, SORTS, 'created_at')}
       ${limitOffset(q, { page, pageSize })}`,
    q.params,
  );
}

export async function statusCounts() {
  const { rows } = await pool.query(
    `SELECT s.status, count(a.id) AS count
       FROM unnest(ARRAY['pending', 'approved', 'rejected']) AS s(status)
       LEFT JOIN online_applications a ON a.status = s.status
      GROUP BY s.status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.count]));
}

export async function findApplication(id, db = pool, { lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT a.*, r.full_name AS reviewed_by_name, u.full_name AS student_name, sp.student_code
       FROM online_applications a
       LEFT JOIN users r ON r.id = a.reviewed_by
       LEFT JOIN users u ON u.id = a.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = a.student_id
      WHERE a.id = $1 ${lock ? 'FOR UPDATE OF a' : ''}`,
    [id],
  );
  return rows[0] || null;
}

export async function applicationDocuments(applicationId, db = pool) {
  const { rows } = await db.query(
    `SELECT d.id, d.category, f.original_name, f.mime_type, f.size_bytes, d.created_at
       FROM application_documents d JOIN files f ON f.id = d.file_id
      WHERE d.application_id = $1 ORDER BY d.id`,
    [applicationId],
  );
  return rows;
}

/** The stored file of one document (for viewing / downloading). */
export async function findDocumentFile(applicationId, documentId) {
  const { rows } = await pool.query(
    `SELECT f.* FROM application_documents d JOIN files f ON f.id = d.file_id WHERE d.application_id = $1 AND d.id = $2`,
    [applicationId, documentId],
  );
  return rows[0] || null;
}

export async function updateApplication(id, d, db) {
  await db.query(
    `UPDATE online_applications
        SET full_name = $2, email = $3, phone = $4, country = $5, agent_name = $6, agent_contact = $7, study_mode = $8, statement = $9
      WHERE id = $1`,
    [id, d.fullName, d.email, d.phone, d.country, d.agentName, d.agentContact, d.studyMode, d.statement],
  );
}

export async function setReview(id, { status, note, reviewerId, studentId = null }, db) {
  await db.query(
    `UPDATE online_applications
        SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(), student_id = COALESCE($5, student_id)
      WHERE id = $1`,
    [id, status, note, reviewerId, studentId],
  );
}

/** Delete the application and its documents' file records; returns the storage keys to remove from disk. */
export async function deleteApplication(id, db) {
  const { rows } = await db.query(
    `SELECT f.id, f.storage_key FROM application_documents d JOIN files f ON f.id = d.file_id WHERE d.application_id = $1`,
    [id],
  );
  await db.query('DELETE FROM online_applications WHERE id = $1', [id]);
  if (rows.length) await db.query('DELETE FROM files WHERE id = ANY($1::bigint[])', [rows.map((r) => r.id)]);
  return rows.map((r) => r.storage_key);
}

/** Any account already using this e-mail address. */
export async function accountByEmail(email, db = pool) {
  const { rows } = await db.query(
    `SELECT u.id, u.role, u.full_name, u.is_active, sp.student_code
       FROM users u LEFT JOIN student_profiles sp ON sp.user_id = u.id
      WHERE lower(u.email) = lower($1)`,
    [email],
  );
  return rows[0] || null;
}

/** The agent the applicant named: an active agent whose e-mail is the given contact, or whose name matches exactly. */
export async function matchAgent({ agent_name: name, agent_contact: contact }, db = pool) {
  if (!name && !contact) return null;
  const { rows } = await db.query(
    `SELECT u.id, u.full_name, u.email
       FROM users u
      WHERE u.role = 'agent' AND u.is_active
        AND (($1::text IS NOT NULL AND lower(u.email) = lower($1)) OR ($2::text IS NOT NULL AND lower(u.full_name) = lower($2)))
      ORDER BY (lower(u.email) = lower(COALESCE($1, ''))) DESC
      LIMIT 2`,
    [contact?.trim() || null, name?.trim() || null],
  );
  // A name shared by two agents is not a match.
  if (rows.length === 2 && rows[0].email.toLowerCase() !== contact?.trim().toLowerCase()) return null;
  return rows[0] || null;
}

/** The newest application from an e-mail address (used to prefill an offer letter). */
export async function latestApplicationByEmail(email, db = pool) {
  const { rows } = await db.query('SELECT * FROM online_applications WHERE lower(email) = lower($1) ORDER BY created_at DESC LIMIT 1', [
    email,
  ]);
  return rows[0] || null;
}
