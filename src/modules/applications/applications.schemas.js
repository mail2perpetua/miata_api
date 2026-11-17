import { z } from 'zod';
import { email, id, listQuery, optionalId, optionalText, password, requiredText } from '../../validators/common.js';

export const APPLICATION_STATUSES = ['pending', 'approved', 'rejected'];
export const STUDY_MODES = ['hybrid', 'on_shore'];
export const STUDY_MODE_LABEL = { hybrid: 'Hybrid (6 months, online)', on_shore: 'On Shore (1 year, full-time)' };

/**
 * The document uploads of the Apply Now form: multipart field → stored category, label and how many files.
 * All optional: only full name, e-mail, phone and country are mandatory on the form.
 */
export const DOCUMENT_FIELDS = [
  { name: 'degreeCertificates', category: 'degree_certificate', label: 'Undergraduate degree certificate', maxCount: 2, required: false },
  { name: 'transcripts', category: 'transcript', label: 'Academic transcripts', maxCount: 6, required: false },
  { name: 'passport', category: 'passport', label: 'Passport', maxCount: 2, required: false },
  { name: 'cv', category: 'cv', label: 'CV / résumé', maxCount: 1, required: false },
  { name: 'englishProficiency', category: 'english_proficiency', label: 'English proficiency proof', maxCount: 2, required: false },
  { name: 'referenceLetters', category: 'reference_letter', label: 'Reference letters', maxCount: 4, required: false },
  { name: 'workExperience', category: 'work_experience', label: 'Work experience certificates', maxCount: 5, required: false },
];
export const DOCUMENT_LABEL = Object.fromEntries(DOCUMENT_FIELDS.map((f) => [f.category, f.label]));

const requiredPhone = z
  .string({ error: 'Phone number is required' })
  .trim()
  .min(1, 'Phone number is required')
  .max(30)
  .regex(/^[+\d][\d\s()-]{5,29}$/, 'Enter a valid phone number');

/** Optional; '' (nothing chosen on a multipart form) becomes null. */
const optionalStudyMode = z
  .preprocess((v) => (v === '' ? null : v), z.enum(STUDY_MODES, { error: 'Choose a valid mode of study' }).nullish())
  .transform((v) => v ?? null);

// Mandatory: full name, e-mail, phone and country. Everything else is optional.
const applicant = {
  fullName: requiredText(120, 'Full name'),
  email,
  phone: requiredPhone,
  country: requiredText(100, 'Country'),
  agentName: optionalText(120),
  agentContact: optionalText(200),
  studyMode: optionalStudyMode,
  statement: optionalText(5000),
};

/** The public form (multipart: every value arrives as a string). */
export const applicationSchema = z.object({
  ...applicant,
  acceptTerms: z.union([z.literal(true), z.literal('true')], { error: 'Please read and accept the terms to submit your application' }),
});

export const updateApplicationSchema = z.object(applicant);

export const listApplicationsQuery = listQuery(['created_at', 'full_name', 'status'], {
  status: z.enum(APPLICATION_STATUSES).optional(),
  studyMode: z.enum(STUDY_MODES).optional(),
});

/** Approving creates the student account: optional courses, batch and referring agent, as when adding a student. */
export const approveSchema = z.object({
  courseIds: z.array(id).max(20).default([]),
  batchId: optionalId,
  agentId: optionalId,
  temporaryPassword: z.preprocess((v) => (v === '' || v === null ? undefined : v), password.optional()),
  note: optionalText(1000),
});

export const rejectSchema = z.object({ note: optionalText(1000) });

export const applicationIdParams = z.object({ applicationId: id });
export const documentParams = z.object({ applicationId: id, documentId: id });
export const documentQuery = z.object({
  download: z
    .enum(['1', 'true', '0', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});
