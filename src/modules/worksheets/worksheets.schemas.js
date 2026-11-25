import { z } from 'zod';
import { boolish, id, idList, isoDate, isoDateTime, listQuery, optionalId, optionalText, requiredText } from '../../validators/common.js';
import { WORKSHEET_CATEGORIES } from './worksheets.constants.js';

/** A real calendar day ('2026-02-31' is refused here rather than by the database). */
const calendarDay = isoDate.refine((d) => {
  const parsed = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
}, 'Enter a valid date');

const optionalDay = z
  .union([calendarDay, z.literal(''), z.null()])
  .optional()
  .transform((v) => v || null);

// ─── Managers (professors and admins) ──────────────────────────────────

// Sent as multipart/form-data (optional template file), so every value may arrive as a string.
// No batchId = course-wide; batchId = that batch, narrowed to studentIds when some are selected.
export const worksheetSchema = z.object({
  courseId: id,
  moduleId: optionalId,
  batchId: optionalId,
  studentIds: idList(500),
  title: requiredText(200, 'Title'),
  instructions: optionalText(10000),
  dueAt: z
    .union([isoDateTime, z.literal(''), z.null()])
    .optional()
    .transform((v) => v || null),
  isPublished: boolish.default(true),
  removeTemplate: boolish.default(false),
});

export const worksheetsQuery = listQuery(['title', 'due_at', 'created_at', 'pending'], {
  courseId: id.optional(),
  moduleId: id.optional(),
  batchId: id.optional(),
  published: boolish.optional(),
});

export const submissionsQuery = listQuery(['submitted_at', 'updated_at', 'status', 'student', 'worksheet', 'due_at'], {
  // No status = handed-in logbooks; pending = awaiting review; all = including drafts.
  status: z.enum(['pending', 'draft', 'submitted', 'in_review', 'rework', 'completed', 'all']).optional(),
  courseId: id.optional(),
  batchId: id.optional(),
  worksheetId: id.optional(),
  studentId: id.optional(),
});

/** A reviewer's annotation of one entry: verify (sign) or clear it, and/or feedback ('' or null clears it). */
export const annotateSchema = z
  .object({
    verified: z.boolean().optional(),
    feedback: z
      .union([z.string().trim().max(2000), z.null()])
      .optional()
      .transform((v) => (v === undefined ? undefined : v || null)),
  })
  .refine((v) => v.verified !== undefined || v.feedback !== undefined, { message: 'Nothing to change', path: ['verified'] });

export const reviewSchema = z
  .object({
    decision: z.enum(['completed', 'rework']),
    feedback: optionalText(5000),
    designation: optionalText(200),
  })
  .refine((v) => v.decision !== 'rework' || v.feedback, { message: 'Explain what needs to be reworked', path: ['feedback'] });

export const optionsQuery = z.object({ batchId: id.optional() });
export const studentOptionsQuery = z.object({ courseId: id, batchId: id });

// ─── Students ───────────────────────────────────────────────────────────

export const studentWorksheetsQuery = z.object({
  courseId: id.optional(),
  status: z.enum(['not_started', 'draft', 'submitted', 'in_review', 'rework', 'completed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** The logbook's header: where and when the placement is, and who supervises it. */
export const detailsSchema = z
  .object({
    trainingSite: optionalText(200),
    trainingStart: optionalDay,
    trainingEnd: optionalDay,
    clinicalSupervisor: optionalText(200),
    modality: optionalText(100),
  })
  .refine((v) => !v.trainingStart || !v.trainingEnd || v.trainingEnd >= v.trainingStart, {
    message: 'The training period cannot end before it starts',
    path: ['trainingEnd'],
  });

/** One row of the Clinical Scan Log. */
export const entrySchema = z
  .object({
    entryDate: z
      .string({ error: 'Date is required' })
      .pipe(calendarDay)
      .refine((d) => d >= '2000-01-01', 'Enter the date of the session'),
    category: z.enum(WORKSHEET_CATEGORIES, { error: 'Choose a specialty / examination category' }),
    procedureType: requiredText(200, 'Scan / procedure type'),
    scanCount: z.coerce
      .number({ error: 'Enter the number of scans' })
      .int('Use a whole number')
      .min(0, 'Cannot be negative')
      .max(500, 'At most 500 scans per entry')
      .default(0),
    durationHours: z.coerce
      .number({ error: 'Enter the training hours' })
      .min(0, 'Cannot be negative')
      .max(24, 'At most 24 hours per entry')
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Use at most two decimals')
      .default(0),
    supervisorName: optionalText(200),
    reflection: optionalText(2000),
  })
  .refine((v) => v.scanCount > 0 || v.durationHours > 0, {
    message: 'Enter the number of scans or the training hours',
    path: ['scanCount'],
  });

export const submitSchema = z.object({ notes: optionalText(2000) });
