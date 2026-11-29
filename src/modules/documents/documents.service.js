import { withTransaction } from '../../config/db.js';
import { AppError, notFound } from '../../utils/AppError.js';
import { calendarDate, instantOnDay, today } from '../../utils/dates.js';
import { formatMoney } from '../../utils/money.js';
import { logActivity } from '../../services/activity.service.js';
import { getFeeSettings } from '../../services/settings.service.js';
import { applyResult, studentResults } from '../results/results.service.js';
import * as worksheetRepo from '../worksheets/worksheets.repository.js';
import { getSubmission, specialtySummary } from '../worksheets/worksheets.service.js';
import * as repo from './documents.repository.js';
import { renderCertificatePdf } from './pdf/certificate.pdf.js';
import { renderLogbookPdf } from './pdf/logbook.pdf.js';
import { renderTranscriptPdf } from './pdf/transcript.pdf.js';

// The documents a student downloads (and admins download for them): the Professional Certificate of Course Completion,
// the academic transcript (mark sheet) and the Clinical Supervision Log Book. Each is generated on request from the
// records, so it always shows the current state; a certificate keeps the number and issue date it was first given, unless
// an admin corrects them (with the printed name, course title or completion date) for that student. An admin may also
// correct a student's transcript: the name and course titles it prints, and the grades (the student's module results).

const unavailable = (message) => new AppError(409, 'CERTIFICATE_NOT_AVAILABLE', message);

async function requireStudent(studentId) {
  const student = await repo.studentInfo(studentId);
  if (!student) throw notFound('Student');
  return student;
}

const studentDetails = (s) => ({
  fullName: s.full_name,
  studentCode: s.student_code,
  dateOfBirth: s.date_of_birth,
  batchName: s.batch_name,
});

const fileSafe = (text) => text.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * Why the enrolment has no certificate yet (null when it may have one): the course is not completed, a module's latest
 * result is a fail, or — for the student, not for admins (`feesDue: false`) — fees are still owed on the course.
 */
function certificateBlocker(enrolment, failedModules, { feesDue = true, currency } = {}) {
  if (enrolment.status !== 'completed') {
    return enrolment.status === 'suspended'
      ? 'This enrolment is suspended. Please contact MIATA.'
      : 'Your certificate will be available once you have completed the course.';
  }
  if (failedModules.length) {
    return `The latest result for ${failedModules.map((m) => `"${m.title}"`).join(', ')} is a fail. The certificate is issued once every graded module is passed.`;
  }
  if (feesDue && enrolment.fee_balance > 0) {
    return `Your certificate will be available once the course fees are paid in full (${formatMoney(enrolment.fee_balance, currency)} outstanding).`;
  }
  return null;
}

/** The graded modules of the student's course whose latest result is a fail. */
async function failedModules(studentId, courseId) {
  const results = await studentResults(studentId, courseId);
  return results.courses[0]?.modules.filter((m) => m.result === 'fail') ?? [];
}

/**
 * What the student can download now (the dashboard's Documents section; admins see the same as the student). Each
 * certificate states the two conditions the student must meet separately: the course is completed, and its fees are paid
 * in full (approved payments; `fee_pending` is still awaiting verification).
 */
export async function documentsSummary(studentId) {
  const [enrolments, results, logbooks, { currency }] = await Promise.all([
    repo.enrolmentsWithCertificates(studentId),
    studentResults(studentId),
    repo.studentLogbooks(studentId),
    getFeeSettings(),
  ]);
  return {
    certificates: enrolments.map((e) => {
      const failed = results.courses.find((c) => c.enrolment_id === e.enrolment_id)?.modules.filter((m) => m.result === 'fail') ?? [];
      const reason = certificateBlocker(e, failed, { currency });
      return {
        enrolment_id: e.enrolment_id,
        course_id: e.course_id,
        course_title: e.course_title,
        course_code: e.course_code,
        enrolment_status: e.status,
        completed_at: e.completed_at,
        course_completed: e.status === 'completed',
        payment_completed: e.fee_balance <= 0,
        fee_balance: e.fee_balance,
        fee_pending: e.fee_pending,
        failed_modules: failed.map((m) => m.title),
        currency,
        available: !reason,
        reason,
        certificate_number: e.certificate_number,
        issued_at: e.issued_at,
        issued_on: e.certificate_number ? (e.issued_on ?? calendarDate(e.issued_at)) : null,
      };
    }),
    transcript: {
      available: enrolments.length > 0,
      interim: enrolments.some((e) => e.status !== 'completed'),
      courses: enrolments.map((e) => ({ course_id: e.course_id, course_title: e.course_title, enrolment_status: e.status })),
    },
    logbooks: logbooks.map((l) => ({
      worksheet_id: l.worksheet_id,
      title: l.worksheet_title,
      course_id: l.course_id,
      course_title: l.course_title,
      status: l.status,
      reviewed_at: l.reviewed_at,
    })),
  };
}

// ─── Certificate ────────────────────────────────────────────────────────

/** What a certificate prints: an admin's corrections, else the student's name, the course's title and the day it was first issued. */
const printed = (cert, student, enrolment) => ({
  certificateNumber: cert.certificate_number,
  studentName: cert.student_name ?? student.full_name,
  courseTitle: cert.course_title ?? enrolment.course_title,
  completedOn: cert.completed_on,
  issuedOn: cert.issued_on ?? calendarDate(cert.issued_at),
});

/** Issue the enrolment's certificate unless it already has one (logged when issued now); returns the certificate row. */
async function issue(enrolment, student, actor, db) {
  const { row, issued } = await repo.issueCertificate(enrolment.enrolment_id, calendarDate(enrolment.completed_at), today(), actor.id, db);
  if (issued) {
    await logActivity(
      {
        actorId: actor.id,
        action: 'certificate.issued',
        entityType: 'enrolment',
        entityId: enrolment.enrolment_id,
        description: `Certificate ${row.certificate_number} issued to ${student.full_name} for ${enrolment.course_title}`,
        metadata: { studentId: student.id, courseId: enrolment.course_id },
      },
      db,
    );
  }
  return row;
}

/**
 * The certificate of the student's completed course: numbered and dated on the first download (by them or an admin).
 * Students also need a zero fee balance on the course; admins may download it while fees are owed.
 */
export async function certificate(studentId, courseId, actor) {
  const student = await requireStudent(studentId);
  const [enrolment] = await repo.enrolmentsWithCertificates(studentId, courseId);
  if (!enrolment) throw notFound('Course');
  const [failed, { currency }] = await Promise.all([failedModules(studentId, courseId), getFeeSettings()]);
  const reason = certificateBlocker(enrolment, failed, { feesDue: actor.role === 'student', currency });
  if (reason) throw unavailable(reason);

  const issued = await withTransaction((db) => issue(enrolment, student, actor, db));
  const pdf = await renderCertificatePdf({ ...printed(issued, student, enrolment), studentCode: student.student_code });
  return { pdf, fileName: `MIATA-Certificate-${issued.certificate_number}.pdf` };
}

// ─── Certificate details (admins) ───────────────────────────────────────

const DETAIL_LABELS = {
  certificate_number: 'certificate number',
  student_name: 'name',
  course_title: 'course title',
  completed_on: 'completion date',
  issued_on: 'date of issue',
};

/**
 * A certificate's details for the admin's edit form: `values` are what is stored (a NULL name, course title or date of
 * issue means the default applies) and `defaults` what it prints without a correction. Saving issues a certificate that
 * has not been issued yet, so it is editable once it could be downloaded by an admin (course completed, no failed module).
 */
export async function certificateDetails(studentId, courseId) {
  const student = await requireStudent(studentId);
  const [enrolment] = await repo.enrolmentsWithCertificates(studentId, courseId);
  if (!enrolment) throw notFound('Course');
  const cert = enrolment.certificate_number ? await repo.certificateOf(enrolment.enrolment_id) : null;
  const reason = cert ? null : certificateBlocker(enrolment, await failedModules(studentId, courseId), { feesDue: false });
  const completedOn = enrolment.completed_at ? calendarDate(enrolment.completed_at) : null;
  return {
    course_id: enrolment.course_id,
    enrolment_status: enrolment.status,
    issued: Boolean(cert),
    editable: !reason,
    reason,
    values: {
      certificate_number: cert?.certificate_number ?? null,
      student_name: cert?.student_name ?? null,
      course_title: cert?.course_title ?? null,
      completed_on: cert?.completed_on ?? completedOn,
      issued_on: cert?.issued_on ?? null,
    },
    defaults: {
      student_name: student.full_name,
      course_title: enrolment.course_title,
      completed_on: completedOn,
      issued_on: cert ? calendarDate(cert.issued_at) : today(),
    },
    edited_at: cert?.edited_at ?? null,
    edited_by_name: cert?.edited_by_name ?? null,
  };
}

/**
 * Correct what one student's certificate prints (admins): its number, the name, the course title, the completion date and
 * the date of issue. A name, title or date of issue equal to its default is stored as no correction, so it keeps following
 * the account, the course and the issue record. A certificate not yet issued is issued first. Changes are logged with
 * their previous values; the student's next download prints the new details.
 */
export async function updateCertificateDetails(studentId, courseId, input, actor) {
  const student = await requireStudent(studentId);
  const [enrolment] = await repo.enrolmentsWithCertificates(studentId, courseId);
  if (!enrolment) throw notFound('Course');
  if (!enrolment.certificate_number) {
    const reason = certificateBlocker(enrolment, await failedModules(studentId, courseId), { feesDue: false });
    if (reason) throw unavailable(reason);
  }

  await withTransaction(async (db) => {
    if (!enrolment.certificate_number) await issue(enrolment, student, actor, db);
    const cert = await repo.lockCertificate(enrolment.enrolment_id, db);
    const firstIssuedOn = calendarDate(cert.issued_at);
    const next = {
      certificate_number: input.certificateNumber ?? cert.certificate_number,
      student_name: input.studentName === student.full_name ? null : input.studentName,
      course_title: input.courseTitle === enrolment.course_title ? null : input.courseTitle,
      completed_on: input.completedOn,
      issued_on: input.issuedOn === firstIssuedOn ? null : input.issuedOn,
    };

    const errors = {};
    const now = today();
    const issuedOn = next.issued_on ?? firstIssuedOn;
    if (next.completed_on > now) errors.completedOn = 'The completion date cannot be in the future';
    else if (next.completed_on < calendarDate(enrolment.enrolled_at)) {
      errors.completedOn = 'The completion date cannot be before the joining date';
    }
    if (issuedOn > now) errors.issuedOn = 'The date of issue cannot be in the future';
    else if (issuedOn < next.completed_on) errors.issuedOn = 'The date of issue cannot be before the completion date';
    if (next.certificate_number !== cert.certificate_number && (await repo.certificateNumberTaken(next.certificate_number, cert.id, db))) {
      errors.certificateNumber = `Certificate No. ${next.certificate_number} is already used by another certificate`;
    }
    if (Object.keys(errors).length) throw new AppError(422, 'VALIDATION_ERROR', 'Please correct the highlighted fields', errors);

    const changed = Object.keys(next).filter((k) => (cert[k] ?? null) !== next[k]);
    if (!changed.length) return;
    await repo.updateCertificateDetails(cert.id, next, actor.id, db);
    // The completion date is one record: the enrolment (transcript, student pages) follows the certificate.
    if (enrolment.completed_at && calendarDate(enrolment.completed_at) !== next.completed_on) {
      await repo.setCompletedAt(enrolment.enrolment_id, instantOnDay(next.completed_on, enrolment.completed_at), db);
    }
    await logActivity(
      {
        actorId: actor.id,
        action: 'certificate.updated',
        entityType: 'enrolment',
        entityId: enrolment.enrolment_id,
        description: `Certificate ${next.certificate_number} of ${student.full_name} for ${enrolment.course_title} edited: ${changed.map((k) => DETAIL_LABELS[k]).join(', ')}`,
        metadata: { studentId, courseId, changes: Object.fromEntries(changed.map((k) => [k, { from: cert[k] ?? null, to: next[k] }])) },
      },
      db,
    );
  });
  return certificateDetails(studentId, courseId);
}

// ─── Transcript (mark sheet) ────────────────────────────────────────────

/**
 * The transcript of all the student's courses, or of one (404 when they are not enrolled in it). It prints an admin's
 * corrections (the name, a course's title) and, for a course with a certificate, the certificate's completion date.
 */
export async function transcript(studentId, courseId = null) {
  const student = await requireStudent(studentId);
  const [results, enrolments, corrections] = await Promise.all([
    studentResults(studentId, courseId),
    repo.enrolmentsWithCertificates(studentId, courseId),
    repo.studentTranscript(studentId),
  ]);
  if (courseId && !results.courses.length) throw notFound('Course');
  const enrolmentOf = new Map(enrolments.map((e) => [e.enrolment_id, e]));
  const issuedOn = today();
  const reference = `TR-${student.student_code ?? student.id}-${issuedOn.replaceAll('-', '')}`;
  const pdf = await renderTranscriptPdf({
    reference,
    issuedOn,
    student: { ...studentDetails(student), fullName: corrections?.student_name ?? student.full_name },
    courses: results.courses.map((c) => ({
      courseTitle: enrolmentOf.get(c.enrolment_id)?.transcript_course_title ?? c.course_title,
      courseCode: c.course_code,
      enrolmentStatus: c.enrolment_status,
      enrolledAt: c.enrolled_at,
      completedAt: enrolmentOf.get(c.enrolment_id)?.completed_on ?? c.completed_at,
      startDate: c.start_date,
      endDate: c.end_date,
      batchName: c.batch_name,
      certificateNumber: enrolmentOf.get(c.enrolment_id)?.certificate_number ?? null,
      modules: c.modules.map((m) => ({
        number: m.number,
        title: m.title,
        attemptNo: m.attempt_no,
        grade: m.grade,
        result: m.result,
        recordedAt: m.recorded_at,
      })),
      summary: c.summary,
    })),
  });
  const suffix = courseId && results.courses[0] ? `-${fileSafe(results.courses[0].course_code ?? String(courseId))}` : '';
  return { pdf, fileName: `MIATA-Transcript-${fileSafe(student.student_code ?? String(student.id))}${suffix}.pdf` };
}

// ─── Transcript details (admins) ────────────────────────────────────────

/**
 * The student's transcript for the admin's editor: the name it prints (`student_name`; NULL = the account name in
 * `defaults`) and, per course, the title it prints (`course_title`; NULL = `default_course_title`) and each module's
 * latest grade. The student ID, date of birth and batch come from the student's profile and are shown for reference.
 */
export async function transcriptDetails(studentId) {
  const student = await requireStudent(studentId);
  const [results, enrolments, corrections] = await Promise.all([
    studentResults(studentId),
    repo.enrolmentsWithCertificates(studentId),
    repo.studentTranscript(studentId),
  ]);
  const titleOf = new Map(enrolments.map((e) => [e.enrolment_id, e.transcript_course_title]));
  return {
    student_name: corrections?.student_name ?? null,
    defaults: { student_name: student.full_name },
    student_code: student.student_code,
    date_of_birth: student.date_of_birth,
    batch_name: student.batch_name,
    edited_at: corrections?.edited_at ?? null,
    edited_by_name: corrections?.edited_by_name ?? null,
    grades: results.grades,
    courses: results.courses.map((c) => ({
      course_id: c.course_id,
      course_code: c.course_code,
      enrolment_status: c.enrolment_status,
      course_title: titleOf.get(c.enrolment_id) ?? null,
      default_course_title: c.course_title,
      modules: c.modules.map((m) => ({
        id: m.id,
        number: m.number,
        title: m.title,
        attempt_no: m.attempt_no,
        grade: m.grade,
        result: m.result,
      })),
    })),
  };
}

/**
 * Correct one student's transcript (admins), in one transaction: the name it prints, each listed course's printed title
 * (a value equal to the default, or blank, removes the correction) and module grades. A grade corrects the student's
 * result for the module — its latest attempt, or attempt 1 when ungraded — exactly as on the module's results page: the
 * student is notified and it shows in their grades too. Printed changes are logged as transcript.updated.
 */
export async function updateTranscriptDetails(studentId, input, actor) {
  const student = await requireStudent(studentId);
  const [results, enrolments] = await Promise.all([studentResults(studentId), repo.enrolmentsWithCertificates(studentId)]);
  const courseOf = new Map(results.courses.map((c) => [c.course_id, c]));
  const enrolmentOf = new Map(enrolments.map((e) => [e.course_id, e]));
  for (const c of input.courses) {
    const course = courseOf.get(c.courseId);
    if (!course) throw notFound('Course');
    if (c.grades.some((g) => !course.modules.some((m) => m.id === g.moduleId))) throw notFound('Module');
  }

  await withTransaction(async (db) => {
    const saved = await repo.studentTranscript(studentId, db);
    const name = input.studentName === student.full_name ? null : input.studentName;
    const changes = [];
    if ((saved?.student_name ?? null) !== name) changes.push({ field: 'student_name', from: saved?.student_name ?? null, to: name });
    for (const c of input.courses) {
      const e = enrolmentOf.get(c.courseId);
      const title = c.courseTitle === e.course_title ? null : c.courseTitle;
      if ((e.transcript_course_title ?? null) === title) continue;
      await repo.setTranscriptCourseTitle(e.enrolment_id, title, db);
      changes.push({ field: 'course_title', courseId: c.courseId, from: e.transcript_course_title ?? null, to: title });
    }
    if (changes.length) {
      await repo.saveStudentTranscript(studentId, name, actor.id, db);
      const what = changes.map((ch) => (ch.field === 'student_name' ? 'name' : `title of ${enrolmentOf.get(ch.courseId).course_title}`));
      await logActivity(
        {
          actorId: actor.id,
          action: 'transcript.updated',
          entityType: 'user',
          entityId: studentId,
          description: `Transcript of ${student.full_name} edited: ${what.join(', ')}`,
          metadata: { studentId, changes },
        },
        db,
      );
    }
    for (const c of input.courses) {
      for (const g of c.grades) await applyResult(actor, g.moduleId, studentId, { grade: g.grade }, {}, db);
    }
  });
  return transcriptDetails(studentId);
}

// ─── Clinical Supervision Log Book ──────────────────────────────────────

/** A logbook (submission row) with its entries, Specialty Summary and reviews, as the renderer reads it. */
const toSection = (s, entries, reviews) => ({
  worksheetTitle: s.worksheet_title,
  courseTitle: s.course_title,
  moduleTitle: s.module_title,
  status: s.status,
  trainingSite: s.training_site,
  trainingStart: s.training_start,
  trainingEnd: s.training_end,
  clinicalSupervisor: s.clinical_supervisor,
  modality: s.modality,
  submittedAt: s.submitted_at,
  reviewedAt: s.reviewed_at,
  reviewerName: s.reviewer_name,
  supervisorDesignation: s.supervisor_designation,
  entries,
  summary: specialtySummary(entries),
  reviews,
});

async function logbookSection(s) {
  const [entries, reviews] = await Promise.all([worksheetRepo.logbookEntries(s.id), worksheetRepo.logbookReviews(s.id)]);
  return toSection(s, entries, reviews);
}

function renderBook(student, logbooks) {
  const issuedOn = today();
  return renderLogbookPdf({
    reference: `LB-${student.studentCode ?? 'STUDENT'}-${issuedOn.replaceAll('-', '')}`,
    issuedOn,
    student,
    logbooks,
    grandTotal: logbooks.length > 1 ? specialtySummary(logbooks.flatMap((l) => l.entries)) : null,
  });
}

/** Every logbook the student has started (optionally of one course or one worksheet) in one log book. */
export async function logbook(studentId, { courseId = null, worksheetId = null } = {}) {
  const student = await requireStudent(studentId);
  const rows = await repo.studentLogbooks(studentId, { courseId, worksheetId });
  if (!rows.length) throw notFound(worksheetId ? 'Logbook' : 'Logbooks');
  const logbooks = await Promise.all(rows.map(logbookSection));
  const pdf = await renderBook(studentDetails(student), logbooks);
  return { pdf, fileName: `MIATA-Clinical-Log-Book-${fileSafe(student.student_code ?? String(student.id))}.pdf` };
}

/** One logbook a reviewer may open (professor in scope, or admin), for printing and wet-ink signatures. */
export async function reviewerLogbook(actor, submissionId) {
  const s = await getSubmission(actor, submissionId);
  const pdf = await renderBook({ fullName: s.student_name, studentCode: s.student_code, batchName: s.batch_name }, [
    toSection(s, s.entries, s.reviews),
  ]);
  return { pdf, fileName: `MIATA-Clinical-Log-Book-${fileSafe(s.student_code ?? String(s.student_id))}-${submissionId}.pdf` };
}
