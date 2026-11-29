import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { boolish, calendarDay, id, optionalText } from '../../validators/common.js';
import { GRADE_LETTERS } from '../results/results.constants.js';
import * as ctrl from './documents.controller.js';

// Student documents as PDFs (downloads; `?inline=true` shows them in the browser instead). Each router is mounted inside
// its role namespace:
//   /api/student   — their own certificate(s), transcript and clinical supervision log book
//   /api/admin     — the same for any student, any logbook as a PDF, and corrections to one student's certificate and
//                    transcript
//   /api/professor — the logbooks they review, as a PDF

const disposition = { inline: boolish.default(false) };
const courseParams = z.object({ courseId: id });
const studentParams = z.object({ studentId: id });
const certificateParams = z.object({ studentId: id, courseId: id });
const submissionParams = z.object({ submissionId: id });

/** A printed text an admin may correct: '' or null restores the default (the account name, the course title). */
const correction = (max, label) => optionalText(max).refine((v) => v === null || v.length >= 2, `${label} must be at least 2 characters`);
const blankToNull = (schema) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullish()).transform((v) => v ?? null);
const certificateDetailsBody = z.object({
  // Blank keeps the current number (or assigns the next one when the certificate is issued by this save).
  certificateNumber: blankToNull(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9-]{2,39}$/, 'Use 3–40 letters, digits and hyphens, e.g. MIATA-C2026-00012'),
  ),
  studentName: correction(120, 'The name'),
  courseTitle: correction(200, 'The course title'),
  completedOn: calendarDay,
  issuedOn: blankToNull(calendarDay),
});
// The whole editor is sent: the name, and per course its title and the grades to record (unchanged ones are ignored).
const transcriptDetailsBody = z.object({
  studentName: correction(120, 'The name'),
  courses: z
    .array(
      z.object({
        courseId: id,
        courseTitle: correction(200, 'The course title'),
        grades: z
          .array(
            z.object({
              moduleId: id,
              grade: z
                .string({ error: 'Choose a grade' })
                .trim()
                .toUpperCase()
                .pipe(z.enum(GRADE_LETTERS, { error: 'Choose a grade from A to F' })),
            }),
          )
          .max(200)
          .default([]),
      }),
    )
    .max(50)
    .default([]),
});
const transcriptQuery = z.object({ courseId: id.optional(), ...disposition });
const logbookQuery = z.object({ courseId: id.optional(), worksheetId: id.optional(), ...disposition });
const pdfQuery = z.object(disposition);

const reviewerPdf = [
  '/worksheet-submissions/:submissionId/pdf',
  validate({ params: submissionParams, query: pdfQuery }),
  ctrl.reviewerLogbook,
];

export const studentDocumentRoutes = Router()
  .get('/documents', ctrl.summary)
  .get('/courses/:courseId/certificate', validate({ params: courseParams, query: pdfQuery }), ctrl.ownCertificate)
  .get('/transcript', validate({ query: transcriptQuery }), ctrl.ownTranscript)
  .get('/logbook', validate({ query: logbookQuery }), ctrl.ownLogbook);

export const adminDocumentRoutes = Router()
  .get('/students/:studentId/documents', validate({ params: studentParams }), ctrl.studentSummary)
  .get('/students/:studentId/certificates/:courseId', validate({ params: certificateParams, query: pdfQuery }), ctrl.studentCertificate)
  .get('/students/:studentId/certificates/:courseId/details', validate({ params: certificateParams }), ctrl.certificateDetails)
  .put(
    '/students/:studentId/certificates/:courseId/details',
    validate({ params: certificateParams, body: certificateDetailsBody }),
    ctrl.updateCertificateDetails,
  )
  .get('/students/:studentId/transcript', validate({ params: studentParams, query: transcriptQuery }), ctrl.studentTranscript)
  .get('/students/:studentId/transcript/details', validate({ params: studentParams }), ctrl.transcriptDetails)
  .put(
    '/students/:studentId/transcript/details',
    validate({ params: studentParams, body: transcriptDetailsBody }),
    ctrl.updateTranscriptDetails,
  )
  .get('/students/:studentId/logbook', validate({ params: studentParams, query: logbookQuery }), ctrl.studentLogbook)
  .get(...reviewerPdf);

export const professorDocumentRoutes = Router().get(...reviewerPdf);
