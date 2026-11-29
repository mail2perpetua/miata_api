import { z } from 'zod';
import { boolish, id, idList, isoDateTime, optionalId, optionalText, requiredText } from './common.js';

// Assignment authoring and review, shared by /api/professor and /api/admin.

// Sent as multipart/form-data (optional attachment), so every value may arrive as a string.
// No batchId = course-wide; batchId = that batch, narrowed to studentIds when some are selected.
export const assignmentSchema = z.object({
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
  isRequired: boolish.default(true),
  isPublished: boolish.default(true),
  removeAttachment: boolish.default(false),
});

export const reviewSchema = z
  .object({
    decision: z.enum(['completed', 'rework']),
    feedback: z
      .string()
      .trim()
      .max(5000)
      .optional()
      .transform((v) => v || null),
  })
  .refine((v) => v.decision !== 'rework' || v.feedback, { message: 'Explain what needs to be reworked', path: ['feedback'] });

export const commentSchema = z.object({ body: requiredText(5000, 'Comment') });
