import { Router } from 'express';
import { z } from 'zod';
import { uploadSingle } from '../../middleware/upload.js';
import { validate } from '../../middleware/validate.js';
import { boolish, id, listQuery, optionalId, optionalText, requiredText } from '../../validators/common.js';
import { normalizeMeetingUrl } from '../meetings/meetings.service.js';
import * as ctrl from './materials.controller.js';

// Course material: documents and links. Each router is mounted inside its role namespace (behind authenticate +
// authorize):
//   /api/professor — share material in their teaching scope (as for assignments)
//   /api/admin     — the same for every course and batch
//   /api/student   — published material of their courses that is for them

const materialParams = z.object({ materialId: id });
// The document itself: pdf, doc(x), ppt(x), xls(x), zip, txt, jpg, png, webp, gif; ≤ MAX_MATERIAL_SIZE_MB.
const file = uploadSingle('file', 'material', { required: false });
// File materials split by what the file is (the Documents and Images tabs of Video Upload): images are JPG, PNG, WebP
// or GIF; documents every other file. Links are neither.
const fileType = z.enum(['document', 'image']);

const webAddress = z
  .union([z.string().trim().max(2000), z.null()])
  .optional()
  .transform((v) => (v ? normalizeMeetingUrl(v) : null))
  .refine((v) => {
    if (v === null) return true;
    try {
      const url = new URL(v);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.hostname.includes('.');
    } catch {
      return false;
    }
  }, 'Enter a web address such as https://example.org/reading');

// Sent as multipart/form-data (optional file), so every value may arrive as a string. No batchId = course-wide.
const materialSchema = z.object({
  courseId: id,
  moduleId: optionalId,
  batchId: optionalId,
  kind: z.enum(['file', 'link']).optional(),
  title: requiredText(200, 'Title'),
  description: optionalText(5000),
  url: webAddress,
  position: z.coerce.number().int().min(0).max(10000).default(0),
  isPublished: boolish.default(true),
  // Optional: the file must be this type (a file material is implied). Sent by the Documents and Images tabs.
  fileType: fileType.optional(),
});

const materialsQuery = listQuery(['title', 'created_at', 'position'], {
  courseId: id.optional(),
  moduleId: id.optional(),
  batchId: id.optional(),
  kind: z.enum(['file', 'link']).optional(),
  fileType: fileType.optional(),
  published: boolish.optional(),
});

function managerRoutes() {
  return Router()
    .get('/materials', validate({ query: materialsQuery }), ctrl.list)
    .post('/materials', file, validate({ body: materialSchema }), ctrl.create)
    .get('/materials/:materialId', validate({ params: materialParams }), ctrl.get)
    .put('/materials/:materialId', file, validate({ params: materialParams, body: materialSchema }), ctrl.update)
    .patch(
      '/materials/:materialId/publish',
      validate({ params: materialParams, body: z.object({ isPublished: z.boolean() }) }),
      ctrl.publish,
    )
    .delete('/materials/:materialId', validate({ params: materialParams }), ctrl.remove)
    .get('/materials/:materialId/file', validate({ params: materialParams }), ctrl.download);
}

export const professorMaterialRoutes = managerRoutes();
export const adminMaterialRoutes = managerRoutes();

export const studentMaterialRoutes = Router()
  .get('/materials', validate({ query: z.object({ courseId: id.optional(), moduleId: id.optional() }) }), ctrl.studentList)
  .get('/materials/:materialId/file', validate({ params: materialParams }), ctrl.studentDownload);
