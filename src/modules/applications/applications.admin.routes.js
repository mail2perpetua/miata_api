import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import * as ctrl from './applications.controller.js';
import * as s from './applications.schemas.js';

// Students → Online Applications (mounted under /api/admin).
const router = Router();
const params = { params: s.applicationIdParams };

router.get('/applications', validate({ query: s.listApplicationsQuery }), ctrl.list);
router.get('/applications/counts', ctrl.counts);
router.get('/applications/:applicationId', validate(params), ctrl.get);
router.get(
  '/applications/:applicationId/documents/:documentId',
  validate({ params: s.documentParams, query: s.documentQuery }),
  ctrl.document,
);
router.put('/applications/:applicationId', validate({ ...params, body: s.updateApplicationSchema }), ctrl.update);
router.post('/applications/:applicationId/approve', validate({ ...params, body: s.approveSchema }), ctrl.approve);
router.post('/applications/:applicationId/reject', validate({ ...params, body: s.rejectSchema }), ctrl.reject);
router.delete('/applications/:applicationId', validate(params), ctrl.remove);

export default router;
