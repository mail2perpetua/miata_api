import { pool } from '../../config/db.js';

// A send that has been "sending" this long is assumed dead (API stopped mid-send) and may be claimed again.
const STUCK_MINUTES = 5;

const SELECT_LETTER = `SELECT o.*, g.full_name AS generated_by_name, s.full_name AS sent_by_name
       FROM enquiry_offer_letters o
       LEFT JOIN users g ON g.id = o.generated_by
       LEFT JOIN users s ON s.id = o.sent_by`;

/** The enquiry's letter of one type ('conditional' | 'unconditional'), or null while it is pending. */
export async function findOfferLetter(enquiryId, type, db = pool) {
  const { rows } = await db.query(`${SELECT_LETTER} WHERE o.enquiry_id = $1 AND o.letter_type = $2`, [enquiryId, type]);
  return rows[0] || null;
}

/** All the enquiry's letters (none, one or both types), conditional first. */
export async function findOfferLetters(enquiryId, db = pool) {
  const { rows } = await db.query(`${SELECT_LETTER} WHERE o.enquiry_id = $1 ORDER BY o.letter_type`, [enquiryId]);
  return rows;
}

/** Lock the enquiry row so two first generations of the same letter run one after the other. */
export async function lockEnquiry(enquiryId, db) {
  const { rows } = await db.query('SELECT * FROM enquiries WHERE id = $1 FOR UPDATE', [enquiryId]);
  return rows[0] || null;
}

/** Courses an offer can be made for: active ones, with their fee, duration, dates and next batch start. */
export async function offerCourses(db = pool) {
  const { rows } = await db.query(
    `SELECT c.id, c.code, c.title, c.fee_amount, c.duration_value, c.duration_unit, c.start_date, c.end_date,
            (SELECT min(b.start_date) FROM batch_courses bc JOIN batches b ON b.id = bc.batch_id
              WHERE bc.course_id = c.id AND b.is_active AND b.start_date >= CURRENT_DATE) AS next_batch_start
       FROM courses c
      WHERE c.is_active
      ORDER BY c.fee_amount DESC NULLS LAST, c.title`,
  );
  return rows;
}

export async function courseExists(courseId, db = pool) {
  const { rowCount } = await db.query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  return rowCount > 0;
}

/**
 * What MIATA already knows about the enquirer from a student account with the same e-mail: the profile address and
 * country, and the course an agent applied for on their behalf (agent Apply Now).
 */
export async function studentDetailsByEmail(email, db = pool) {
  const { rows } = await db.query(
    `SELECT u.full_name, sp.address, sp.city, sp.country, r.applied_course_id
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN agent_referrals r ON r.student_id = u.id
      WHERE lower(u.email) = lower($1) AND u.role = 'student'
      LIMIT 1`,
    [email],
  );
  return rows[0] || null;
}

const COLUMNS = [
  'student_name',
  'address',
  'country',
  'course_id',
  'course_title',
  'study_mode',
  'start_date',
  'end_date',
  'currency',
  'tuition_fee',
  'deposit_amount',
  'full_payment_discount',
];
const values = (d) => [
  d.studentName,
  d.address,
  d.country,
  d.courseId,
  d.courseTitle,
  d.studyMode,
  d.startDate,
  d.endDate,
  d.currency,
  d.tuitionFee,
  d.depositAmount,
  d.fullPaymentDiscount,
];

/**
 * First generation of a letter type: a new letter with the next reference number (MIATA-<year of the letter>-<n>).
 * Conditional and unconditional letters share the number sequence, so every letter has its own reference.
 */
export async function insertOfferLetter(enquiryId, type, details, { letterDate, actorId }, db) {
  const { rows } = await db.query(
    `INSERT INTO enquiry_offer_letters
            (enquiry_id, letter_type, reference_number, letter_date, generated_by, ${COLUMNS.join(', ')})
     VALUES ($1, $2, 'MIATA-' || extract(year FROM $3::date) || '-' || nextval('offer_letter_reference_seq'), $3, $4,
             ${COLUMNS.map((_, i) => `$${i + 5}`).join(', ')})
     RETURNING *`,
    [enquiryId, type, letterDate, actorId, ...values(details)],
  );
  return rows[0];
}

/** New details for an existing letter: dated today and "generated" again (a sent letter must be re-sent). */
export async function updateOfferLetter(id, details, { letterDate, actorId }, db) {
  const { rows } = await db.query(
    `UPDATE enquiry_offer_letters
        SET ${COLUMNS.map((c, i) => `${c} = $${i + 4}`).join(', ')},
            letter_date = $2, generated_by = $3, status = 'generated', email_status = NULL, email_error = NULL
      WHERE id = $1
      RETURNING *`,
    [id, letterDate, actorId, ...values(details)],
  );
  return rows[0];
}

export const isSending = (letter) =>
  letter?.email_status === 'sending' && Date.now() - new Date(letter.send_started_at).getTime() < STUCK_MINUTES * 60_000;

/** Claim the letter for sending; null when another send is already in flight (double click, two admins). */
export async function claimForSending(enquiryId, type, db = pool) {
  const { rows } = await db.query(
    `UPDATE enquiry_offer_letters
        SET email_status = 'sending', email_error = NULL, send_started_at = now()
      WHERE enquiry_id = $1 AND letter_type = $3
        AND (email_status IS DISTINCT FROM 'sending' OR send_started_at < now() - make_interval(mins => $2))
      RETURNING *`,
    [enquiryId, STUCK_MINUTES, type],
  );
  return rows[0] || null;
}

export async function markSent(id, { to, actorId, pdfKey }, db) {
  const { rows } = await db.query(
    `UPDATE enquiry_offer_letters
        SET status = 'sent', email_status = 'sent', email_error = NULL, sent_at = now(), sent_to = $2, sent_by = $3,
            sent_count = sent_count + 1, sent_pdf_key = $4
      WHERE id = $1
      RETURNING *`,
    [id, to, actorId, pdfKey],
  );
  return rows[0];
}

/** A failed or skipped send: the letter stays as it was ("generated", or "sent" for an earlier copy). */
export async function markSendFailed(id, { status, error }, db = pool) {
  await db.query('UPDATE enquiry_offer_letters SET email_status = $2, email_error = $3 WHERE id = $1', [
    id,
    status,
    error?.slice(0, 500) ?? null,
  ]);
}
