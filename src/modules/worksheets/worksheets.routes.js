import { Router } from 'express';
import { z } from 'zod';
import { uploadSingle } from '../../middleware/upload.js';
import { validate } from '../../middleware/validate.js';
import { id } from '../../validators/common.js';
import * as ctrl from './worksheets.controller.js';
import * as s from './worksheets.schemas.js';

// Practical worksheets (clinical training logbooks). Each router is mounted inside its role namespace (behind
// authenticate + authorize):
//   /api/professor — create, publish and review worksheets in their teaching scope (as for assignments)
//   /api/admin     — the same for every course and batch
//   /api/student   — complete and submit their own logbooks

const worksheetParams = z.object({ worksheetId: id });
const submissionParams = z.object({ submissionId: id });
const reviewEntryParams = z.object({ submissionId: id, entryId: id });
const studentEntryParams = z.object({ worksheetId: id, entryId: id });
// The blank worksheet students download (pdf, doc(x), xls(x), ppt(x), zip, txt, jpg, png).
const template = uploadSingle('template', 'attachment', { required: false });

function managerRoutes() {
  return Router()
    .get('/worksheet-options/courses', ctrl.courseOptions)
    .get(
      '/worksheet-options/courses/:courseId/modules',
      validate({ params: z.object({ courseId: id }), query: s.optionsQuery }),
      ctrl.moduleOptions,
    )
    .get('/worksheet-options/students', validate({ query: s.studentOptionsQuery }), ctrl.studentOptions)
    .get('/worksheets', validate({ query: s.worksheetsQuery }), ctrl.list)
    .post('/worksheets', template, validate({ body: s.worksheetSchema }), ctrl.create)
    .get('/worksheets/:worksheetId', validate({ params: worksheetParams }), ctrl.get)
    .put('/worksheets/:worksheetId', template, validate({ params: worksheetParams, body: s.worksheetSchema }), ctrl.update)
    .delete('/worksheets/:worksheetId', validate({ params: worksheetParams }), ctrl.remove)
    .get('/worksheets/:worksheetId/template', validate({ params: worksheetParams }), ctrl.template)
    .get('/worksheets/:worksheetId/students', validate({ params: worksheetParams }), ctrl.roster)
    .get('/worksheet-submissions', validate({ query: s.submissionsQuery }), ctrl.submissions)
    .get('/worksheet-submissions/:submissionId', validate({ params: submissionParams }), ctrl.submission)
    .get('/worksheet-submissions/:submissionId/file', validate({ params: submissionParams }), ctrl.submissionFile)
    .put(
      '/worksheet-submissions/:submissionId/entries/:entryId',
      validate({ params: reviewEntryParams, body: s.annotateSchema }),
      ctrl.annotate,
    )
    .post('/worksheet-submissions/:submissionId/review', validate({ params: submissionParams, body: s.reviewSchema }), ctrl.review);
}

// Professors' review page moves a submitted logbook to "In Review" when they open it.
export const professorWorksheetRoutes = managerRoutes().post(
  '/worksheet-submissions/:submissionId/start-review',
  validate({ params: submissionParams }),
  ctrl.startReview,
);

export const adminWorksheetRoutes = managerRoutes();

export const studentWorksheetRoutes = Router()
  .get('/worksheets', validate({ query: s.studentWorksheetsQuery }), ctrl.studentList)
  .get('/worksheets/:worksheetId', validate({ params: worksheetParams }), ctrl.studentGet)
  .get('/worksheets/:worksheetId/template', validate({ params: worksheetParams }), ctrl.studentTemplate)
  .put('/worksheets/:worksheetId/details', validate({ params: worksheetParams, body: s.detailsSchema }), ctrl.saveDetails)
  .post('/worksheets/:worksheetId/entries', validate({ params: worksheetParams, body: s.entrySchema }), ctrl.addEntry)
  .put('/worksheets/:worksheetId/entries/:entryId', validate({ params: studentEntryParams, body: s.entrySchema }), ctrl.updateEntry)
  .delete('/worksheets/:worksheetId/entries/:entryId', validate({ params: studentEntryParams }), ctrl.deleteEntry)
  .get('/worksheets/:worksheetId/file', validate({ params: worksheetParams }), ctrl.downloadFile)
  .put('/worksheets/:worksheetId/file', uploadSingle('file', 'submission'), validate({ params: worksheetParams }), ctrl.uploadFile)
  .delete('/worksheets/:worksheetId/file', validate({ params: worksheetParams }), ctrl.removeFile)
  .post('/worksheets/:worksheetId/submit', validate({ params: worksheetParams, body: s.submitSchema }), ctrl.submit);
