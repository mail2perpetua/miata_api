import { Router } from 'express';
import { uploadSingle } from '../../../middleware/upload.js';
import { validate } from '../../../middleware/validate.js';
import { assignmentSchema, commentSchema, reviewSchema } from '../../../validators/assignments.js';
import * as ctrl from './assignments.controller.js';
import * as s from './assignments.schemas.js';

// Admins see every assignment and submission, and create, edit, publish, delete and review them anywhere — the same
// rules as professors (/api/professor), without the teaching scope.
const router = Router();
const attachment = uploadSingle('attachment', 'attachment', { required: false });

router.get('/assignments', validate({ query: s.listAssignmentsQuery }), ctrl.list);
router.get('/assignments/:assignmentId', validate({ params: s.assignmentIdParams }), ctrl.get);
router.get('/assignments/:assignmentId/attachment', validate({ params: s.assignmentIdParams }), ctrl.attachment);
router.post('/assignments', attachment, validate({ body: assignmentSchema }), ctrl.create);
router.put('/assignments/:assignmentId', attachment, validate({ params: s.assignmentIdParams, body: assignmentSchema }), ctrl.update);
router.delete('/assignments/:assignmentId', validate({ params: s.assignmentIdParams }), ctrl.remove);

router.get('/submissions', validate({ query: s.listSubmissionsQuery }), ctrl.listSubmissions);
router.get('/submissions/:submissionId', validate({ params: s.submissionIdParams }), ctrl.getSubmission);
router.get('/submissions/:submissionId/file', validate({ params: s.submissionIdParams }), ctrl.submissionFile);
router.post('/submissions/:submissionId/start-review', validate({ params: s.submissionIdParams }), ctrl.startReview);
router.post('/submissions/:submissionId/comments', validate({ params: s.submissionIdParams, body: commentSchema }), ctrl.comment);
router.post('/submissions/:submissionId/review', validate({ params: s.submissionIdParams, body: reviewSchema }), ctrl.review);

export default router;
