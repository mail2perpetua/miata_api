import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withTransaction } from '../../config/db.js';
import { AppError, conflict, notFound } from '../../utils/AppError.js';
import { addDays, today } from '../../utils/dates.js';
import { logger } from '../../utils/logger.js';
import { logActivity } from '../../services/activity.service.js';
import { isEmailConfigured, sendEmail } from '../../services/email.service.js';
import { offerLetterEmail } from '../../services/email.templates.js';
import { getFeeSettings } from '../../services/settings.service.js';
import { deleteStoredFile, resolveStoragePath, STORAGE_DIRS } from '../../services/storage.service.js';
import * as enquiries from './enquiries.repository.js';
import { INSTITUTION, OFFER_DEFAULTS } from './offerLetter.content.js';
import { renderOfferLetterPdf } from './offerLetter.pdf.js';
import { latestApplicationByEmail } from '../applications/applications.repository.js';
import { STUDY_MODE_LABEL } from '../applications/applications.schemas.js';
import * as repo from './offerLetter.repository.js';

// Conditional offer letters (Admin → Enquiries). Lifecycle: pending (no row) → generated (details saved, PDF can be
// previewed) → sent (e-mailed with the PDF attached). Editing a sent letter makes it "generated" until it is re-sent.

// ─── Shapes ─────────────────────────────────────────────────────────────

/** The letter fields used by the PDF and the e-mail, from a stored row. */
export function letterData(row) {
  return {
    referenceNumber: row.reference_number,
    letterDate: row.letter_date,
    studentName: row.student_name,
    address: row.address,
    country: row.country,
    courseId: row.course_id,
    courseTitle: row.course_title,
    studyMode: row.study_mode,
    startDate: row.start_date,
    endDate: row.end_date,
    currency: row.currency,
    tuitionFee: row.tuition_fee,
    depositAmount: row.deposit_amount,
    fullPaymentDiscount: row.full_payment_discount,
  };
}

/** A stored letter as the API returns it: no storage key, and a send that died mid-way reported as failed. */
export function presentOfferLetter(row) {
  if (!row) return null;
  const { sent_pdf_key: _key, send_started_at: _started, ...rest } = row;
  if (row.email_status === 'sending' && !repo.isSending(row)) {
    return { ...rest, email_status: 'failed', email_error: 'The last send was interrupted. Please send the letter again.' };
  }
  return rest;
}

/** 'YYYY-MM-DD' plus a course duration. Months and years keep the day of the month (31 Jan + 1 month → 28/29 Feb). */
export function addDuration(isoDate, value, unit) {
  if (!isoDate || !value || !unit) return null;
  if (unit === 'days') return addDays(isoDate, value);
  if (unit === 'weeks') return addDays(isoDate, value * 7);
  const months = unit === 'years' ? value * 12 : value;
  const [y, m, d] = isoDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/** 'MIATA_Offer_Letter_MIATA-2026-1011_Priya_Sharma.pdf' (ASCII only, for every mail client). */
export function offerLetterFileName(row) {
  const name = row.student_name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return `MIATA_Offer_Letter_${row.reference_number}${name ? `_${name}` : ''}.pdf`;
}

// ─── Prefill ────────────────────────────────────────────────────────────

/** The course an enquirer asked about: a course whose title or code matches their "course of interest". */
function matchCourse(interest, courses) {
  const wanted = interest?.trim().toLowerCase();
  if (!wanted || wanted.length < 3) return null;
  return (
    courses.find((c) => c.code.toLowerCase() === wanted) ??
    courses.find((c) => c.title.toLowerCase().includes(wanted) || wanted.includes(c.title.toLowerCase())) ??
    null
  );
}

/** The next start: the course's own start date, else its next batch, when still in the future. */
function upcomingStart(course, todayIso) {
  if (!course) return null;
  if (course.start_date && course.start_date >= todayIso) return course.start_date;
  return course.next_batch_start ?? null;
}

/**
 * A first draft from everything MIATA already knows: the enquiry (name, course of interest), a student account with
 * the same e-mail (address, country, the course an agent applied for), an online application from that e-mail (country,
 * mode of study), the course catalogue (title, fee, duration, start) and the fee settings (currency).
 */
async function buildDraft(enquiry, courses) {
  const [student, application, fees] = await Promise.all([
    repo.studentDetailsByEmail(enquiry.email),
    latestApplicationByEmail(enquiry.email),
    getFeeSettings(),
  ]);
  const sources = ['enquiry'];

  const applied = student?.applied_course_id ? courses.find((c) => c.id === student.applied_course_id) : null;
  const matched = applied ? null : matchCourse(enquiry.course_interest, courses);
  const course = applied ?? matched ?? courses.find((c) => c.fee_amount) ?? courses[0] ?? null;
  if (applied) sources.push('agent application');

  const address = [student?.address, student?.city].filter(Boolean).join('\n') || null;
  if (address || student?.country) sources.push('student profile');
  if (application) sources.push('online application');
  if (course) sources.push('course catalogue');

  const startDate = upcomingStart(course, today());
  const endDate =
    startDate && startDate === course?.start_date && course.end_date
      ? course.end_date
      : addDuration(startDate, course?.duration_value, course?.duration_unit);
  const fee = course?.fee_amount ?? null;
  const deposit = fee ? Math.min(OFFER_DEFAULTS.depositAmount, fee) : OFFER_DEFAULTS.depositAmount;
  const discount = fee === null || fee - deposit > OFFER_DEFAULTS.fullPaymentDiscount ? OFFER_DEFAULTS.fullPaymentDiscount : 0;

  return {
    draft: {
      studentName: enquiry.name,
      address,
      country: student?.country ?? application?.country ?? null,
      courseId: course?.id ?? null,
      courseTitle: course?.title ?? enquiry.course_interest ?? '',
      studyMode: STUDY_MODE_LABEL[application?.study_mode] ?? null,
      startDate,
      endDate,
      currency: fees.currency,
      tuitionFee: fee,
      depositAmount: deposit,
      fullPaymentDiscount: discount,
    },
    prefilledFrom: sources,
  };
}

const draftFromRow = (row) => {
  const { referenceNumber: _ref, letterDate: _date, ...draft } = letterData(row);
  return draft;
};

// ─── Read ───────────────────────────────────────────────────────────────

/** Everything the admin's offer letter dialog needs: the stored letter (if any), a draft, courses and e-mail state. */
export async function getOfferLetter(enquiryId) {
  const enquiry = await enquiries.findEnquiry(enquiryId);
  if (!enquiry) throw notFound('Enquiry');
  const [row, courses] = await Promise.all([repo.findOfferLetter(enquiryId), repo.offerCourses()]);
  const { draft, prefilledFrom } = row ? { draft: draftFromRow(row), prefilledFrom: [] } : await buildDraft(enquiry, courses);
  return {
    enquiry: { id: enquiry.id, name: enquiry.name, email: enquiry.email, phone: enquiry.phone, courseInterest: enquiry.course_interest },
    offerLetter: presentOfferLetter(row),
    draft,
    prefilledFrom,
    courses,
    email: {
      to: enquiry.email,
      configured: isEmailConfigured(),
      subject: row ? offerLetterEmail(letterData(row)).subject : null,
      fileName: row ? offerLetterFileName(row) : null,
    },
  };
}

/** The PDF: the stored copy of exactly what was e-mailed while the letter is "sent", otherwise freshly rendered. */
export async function offerLetterPdf(enquiryId) {
  const row = await repo.findOfferLetter(enquiryId);
  if (!row) throw notFound('Offer letter');
  if (row.status === 'sent' && row.sent_pdf_key) {
    try {
      return { pdf: await fs.readFile(resolveStoragePath(row.sent_pdf_key)), fileName: offerLetterFileName(row) };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      logger.warn('Stored offer letter PDF is missing; rendering it again', { enquiryId, key: row.sent_pdf_key });
    }
  }
  return { pdf: await renderOfferLetterPdf(letterData(row)), fileName: offerLetterFileName(row) };
}

// ─── Generate ───────────────────────────────────────────────────────────

/** Save the letter's details (first time: assign the reference number). The letter is dated today. */
export async function saveOfferLetter(enquiryId, details, actor) {
  if (details.courseId && !(await repo.courseExists(details.courseId))) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Please correct the highlighted fields', { courseId: 'This course no longer exists' });
  }
  await withTransaction(async (db) => {
    if (!(await repo.lockEnquiry(enquiryId, db))) throw notFound('Enquiry');
    const existing = await repo.findOfferLetter(enquiryId, db);
    if (repo.isSending(existing)) throw conflict('This offer letter is being sent right now. Try again in a moment.');
    const options = { letterDate: today(), actorId: actor.id };
    const row = existing
      ? await repo.updateOfferLetter(existing.id, details, options, db)
      : await repo.insertOfferLetter(enquiryId, details, options, db);
    const ref = row.reference_number;
    if (!existing) await enquiries.insertNote(enquiryId, actor.id, `Conditional offer letter ${ref} generated`, db);
    else if (existing.status === 'sent') {
      await enquiries.insertNote(enquiryId, actor.id, `Conditional offer letter ${ref} updated after it was sent — send it again`, db);
    }
    await logActivity(
      {
        actorId: actor.id,
        action: existing ? 'enquiry.offer_letter_updated' : 'enquiry.offer_letter_generated',
        entityType: 'enquiry',
        entityId: enquiryId,
        description: `Conditional offer letter ${ref} ${existing ? 'updated' : 'generated'} for ${row.student_name}`,
        metadata: { referenceNumber: ref, courseTitle: row.course_title },
      },
      db,
    );
  });
  return getOfferLetter(enquiryId);
}

// ─── Send ───────────────────────────────────────────────────────────────

async function storeSentCopy(pdf) {
  const key = `${STORAGE_DIRS.offer_letter}/${crypto.randomUUID()}.pdf`;
  const file = resolveStoragePath(key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, pdf);
  return key;
}

/**
 * Render the final PDF and e-mail it to the enquirer's address. The real outcome is stored: "sent" only when the mail
 * server accepted it; otherwise the letter keeps its status and the error is shown to the admin.
 * Returns the dialog data plus `delivery: { status, error }`.
 */
export async function sendOfferLetter(enquiryId, actor) {
  const enquiry = await enquiries.findEnquiry(enquiryId);
  if (!enquiry) throw notFound('Enquiry');
  if (!(await repo.findOfferLetter(enquiryId))) throw conflict('Generate the offer letter before sending it');
  if (!isEmailConfigured()) {
    throw new AppError(
      409,
      'EMAIL_NOT_CONFIGURED',
      'E-mail is not configured on the server (SMTP settings in miata_api/.env), so the letter cannot be sent.',
    );
  }
  const claimed = await repo.claimForSending(enquiryId);
  if (!claimed) throw conflict('This offer letter is already being sent');

  const letter = letterData(claimed);
  let result;
  try {
    const pdf = await renderOfferLetterPdf(letter);
    result = await sendEmail({
      to: enquiry.email,
      ...offerLetterEmail(letter),
      replyTo: INSTITUTION.email,
      attachments: [{ filename: offerLetterFileName(claimed), content: pdf, contentType: 'application/pdf' }],
    });
    if (result.status === 'sent') {
      const key = await storeSentCopy(pdf).catch((err) => {
        logger.warn('Could not store the sent offer letter PDF', { enquiryId, error: err.message });
        return null;
      });
      await withTransaction(async (db) => {
        await repo.markSent(claimed.id, { to: enquiry.email, actorId: actor.id, pdfKey: key }, db);
        await enquiries.insertNote(
          enquiryId,
          actor.id,
          `Conditional offer letter ${letter.referenceNumber} e-mailed to ${enquiry.email}`,
          db,
        );
        await logActivity(
          {
            actorId: actor.id,
            action: 'enquiry.offer_letter_sent',
            entityType: 'enquiry',
            entityId: enquiryId,
            description: `Conditional offer letter ${letter.referenceNumber} sent to ${letter.studentName}`,
            metadata: { referenceNumber: letter.referenceNumber, to: enquiry.email },
          },
          db,
        );
      });
      if (claimed.sent_pdf_key && claimed.sent_pdf_key !== key) await deleteStoredFile(claimed.sent_pdf_key);
    } else {
      await repo.markSendFailed(claimed.id, result);
    }
  } catch (err) {
    await repo.markSendFailed(claimed.id, { status: 'failed', error: err.message }).catch(() => {});
    throw err;
  }
  return { ...(await getOfferLetter(enquiryId)), delivery: { status: result.status, error: result.error ?? null } };
}
