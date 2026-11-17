import { Router } from 'express';
import { applicationLimiter } from '../../middleware/rateLimiters.js';
import { uploadFields } from '../../middleware/upload.js';
import { validate } from '../../middleware/validate.js';
import * as ctrl from './applications.controller.js';
import { applicationSchema, DOCUMENT_FIELDS } from './applications.schemas.js';

// Public endpoint used by the website's Apply Now form (miata-web ApplyPage): details + documents in one multipart request.
const router = Router();

router.post(
  '/',
  applicationLimiter,
  uploadFields(
    DOCUMENT_FIELDS.map(({ name, maxCount }) => ({ name, maxCount })),
    'application_document',
    { maxTotalBytes: 60 * 1024 * 1024 },
  ),
  validate({ body: applicationSchema }),
  ctrl.submit,
);

export default router;
