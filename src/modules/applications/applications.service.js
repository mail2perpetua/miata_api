import fs from 'node:fs/promises';
import { env } from '../../config/env.js';
import { withTransaction } from '../../config/db.js';
import { AppError, conflict, notFound } from '../../utils/AppError.js';
import { logger } from '../../utils/logger.js';
import { logActivity } from '../../services/activity.service.js';
import { isEmailConfigured, sendEmail } from '../../services/email.service.js';
import { applicationNotificationEmail, applicationReceivedEmail } from '../../services/email.templates.js';
import { notifyRole } from '../../services/notification.service.js';
import { deleteStoredFile, recordUpload } from '../../services/storage.service.js';
import { createManagedAccount } from '../admin/accounts/accounts.service.js';
import { setUpNewStudent } from '../admin/students/students.service.js';
import { DOCUMENT_FIELDS, STUDY_MODE_LABEL } from './applications.schemas.js';
import * as repo from './applications.repository.js';

// Online applications from the website's Apply Now form. Lifecycle: pending → approved (student account created, or an
// existing student with the same e-mail linked) | rejected. Approved applications stay listed with their student.

const uploaded = (files) => Object.values(files ?? {}).flat();

// ─── Public: submit ─────────────────────────────────────────────────────

/** E-mails after a submission: acknowledgement to the applicant, notification to the admissions team. Never throws. */
async function sendSubmissionEmails(application, documentCount) {
  const extra = { studyModeLabel: STUDY_MODE_LABEL[application.study_mode] ?? null, documentCount };
  const results = await Promise.all([
    sendEmail({ to: application.email, ...applicationReceivedEmail(application, extra), replyTo: 'info@miataedu.org' }),
    sendEmail({ to: env.smtp.enquiryRecipients, ...applicationNotificationEmail(application, extra), replyTo: application.email }),
  ]);
  for (const [who, r] of [
    ['applicant', results[0]],
    ['admissions team', results[1]],
  ]) {
    if (r.status === 'failed') logger.warn(`Application e-mail to the ${who} failed`, { applicationId: application.id, error: r.error });
  }
  return results;
}

/**
 * Store an application and its documents (one transaction), notify admins in-app, then e-mail the applicant and the
 * admissions team without making the applicant wait. `files` is multer's { field: [file] } map. Returns
 * { application, emails } — `emails` resolves once both e-mails have been attempted (tests await it).
 */
export async function submitApplication(data, files, ip) {
  const missing = DOCUMENT_FIELDS.filter((f) => f.required && !files?.[f.name]?.length);
  if (missing.length) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'Please upload the required documents',
      Object.fromEntries(missing.map((f) => [f.name, `Please upload your ${f.label.toLowerCase()}`])),
    );
  }
  let application;
  try {
    application = await withTransaction(async (db) => {
      const created = await repo.insertApplication(data, { ip }, db);
      for (const field of DOCUMENT_FIELDS) {
        for (const file of files[field.name] ?? []) {
          const row = await recordUpload(file, 'application_document', null, db);
          await repo.insertDocument(created.id, row.id, field.category, db);
        }
      }
      await notifyRole(
        'admin',
        {
          type: 'application_received',
          title: `New online application from ${created.full_name}`,
          body: [created.reference_number, STUDY_MODE_LABEL[created.study_mode]].filter(Boolean).join(' · '),
          link: '/admin/students?tab=applications',
        },
        db,
      );
      await logActivity(
        {
          action: 'application.received',
          entityType: 'application',
          entityId: created.id,
          description: `Online application ${created.reference_number} from ${created.full_name}`,
          ip,
        },
        db,
      );
      return created;
    });
  } catch (err) {
    // recordUpload marks files as kept; after a rollback nothing references them any more.
    await Promise.all(uploaded(files).map((f) => fs.unlink(f.path).catch(() => {})));
    throw err;
  }
  const emails = sendSubmissionEmails(application, uploaded(files).length).catch((err) => {
    logger.error('Application e-mails failed', { applicationId: application.id, error: err.message });
    return [];
  });
  return { application, emails };
}

// ─── Admin ──────────────────────────────────────────────────────────────

export const listApplications = (query) => repo.listApplications(query);
export const applicationCounts = () => repo.statusCounts();

/**
 * One application for review: its documents, any account already using the e-mail address (approving links an existing
 * student; another role blocks approval), the agent the applicant named (when it matches an agent account) and whether
 * approving needs a temporary password (no SMTP).
 */
export async function getApplication(id) {
  const application = await repo.findApplication(id);
  if (!application) throw notFound('Application');
  const [documents, existingAccount, matchedAgent] = await Promise.all([
    repo.applicationDocuments(id),
    application.status === 'approved' ? null : repo.accountByEmail(application.email),
    repo.matchAgent(application),
  ]);
  return {
    ...application,
    study_mode_label: STUDY_MODE_LABEL[application.study_mode] ?? null,
    documents,
    existing_account: existingAccount,
    matched_agent: matchedAgent,
    email_configured: isEmailConfigured(),
  };
}

export async function documentFile(applicationId, documentId) {
  const file = await repo.findDocumentFile(applicationId, documentId);
  if (!file) throw notFound('Document');
  return file;
}

async function findForChange(id, db) {
  const application = await repo.findApplication(id, db, { lock: true });
  if (!application) throw notFound('Application');
  return application;
}

/** Correct the applicant's details. Approved applications are kept as approved; edit the student instead. */
export async function updateApplication(id, data, actor) {
  await withTransaction(async (db) => {
    const application = await findForChange(id, db);
    if (application.status === 'approved') {
      throw conflict('This application is approved. Edit the student’s details on their student page instead.');
    }
    await repo.updateApplication(id, data, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'application.updated',
        entityType: 'application',
        entityId: id,
        description: `Online application ${application.reference_number} (${data.fullName}) updated`,
      },
      db,
    );
  });
  return getApplication(id);
}

/**
 * Approve: create the student account (welcome e-mail with a set-password link; optional courses, batch and agent, as
 * with "Add student") — or, when a student already uses the e-mail address, link the application to that student.
 * Returns the application and `welcomeEmail` ({ status, error, recipient }) when an account was created.
 */
export async function approveApplication(id, input, actor) {
  const application = await repo.findApplication(id);
  if (!application) throw notFound('Application');
  if (application.status === 'approved') throw conflict('This application is already approved');
  const existing = await repo.accountByEmail(application.email);
  if (existing && existing.role !== 'student') {
    throw conflict(`${application.email} is already used by a ${existing.role} account. Edit the application's e-mail, or reject it.`);
  }

  const markApproved = async (studentId, db) => {
    const locked = await findForChange(id, db);
    if (locked.status === 'approved') throw conflict('This application is already approved');
    await repo.setReview(id, { status: 'approved', note: input.note, reviewerId: actor.id, studentId }, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'application.approved',
        entityType: 'application',
        entityId: id,
        description: `Online application ${application.reference_number} approved: ${application.full_name} ${existing ? 'linked to their student account' : 'added as a student'}`,
        metadata: { studentId, linked: Boolean(existing) },
      },
      db,
    );
  };

  if (existing) {
    await withTransaction((db) => markApproved(existing.id, db));
    return { ...(await getApplication(id)), welcomeEmail: null, linkedExistingStudent: true };
  }

  const data = {
    fullName: application.full_name,
    email: application.email,
    phone: application.phone,
    country: application.country,
    temporaryPassword: input.temporaryPassword,
    courseIds: input.courseIds,
    batchId: input.batchId,
    agentId: input.agentId,
  };
  const student = await createManagedAccount('student', data, actor, async (user, db) => {
    await setUpNewStudent(user, data, actor, db);
    await markApproved(user.id, db);
  });
  return { ...(await getApplication(id)), welcomeEmail: student.welcomeEmail, linkedExistingStudent: false };
}

export async function rejectApplication(id, { note }, actor) {
  await withTransaction(async (db) => {
    const application = await findForChange(id, db);
    if (application.status === 'approved') throw conflict('An approved application cannot be rejected');
    await repo.setReview(id, { status: 'rejected', note, reviewerId: actor.id }, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'application.rejected',
        entityType: 'application',
        entityId: id,
        description: `Online application ${application.reference_number} from ${application.full_name} rejected`,
        metadata: note ? { note } : {},
      },
      db,
    );
  });
  return getApplication(id);
}

/** Delete an application and its documents. An approved applicant's student account is not affected. */
export async function deleteApplication(id, actor) {
  const keys = await withTransaction(async (db) => {
    const application = await findForChange(id, db);
    const storageKeys = await repo.deleteApplication(id, db);
    await logActivity(
      {
        actorId: actor.id,
        action: 'application.deleted',
        entityType: 'application',
        entityId: id,
        description: `Online application ${application.reference_number} from ${application.full_name} deleted`,
      },
      db,
    );
    return storageKeys;
  });
  await Promise.all(keys.map(deleteStoredFile));
  return { deleted: true };
}
