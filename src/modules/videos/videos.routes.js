import { Router } from 'express';
import { uploadSingle } from '../../middleware/upload.js';
import { validate } from '../../middleware/validate.js';
import * as ctrl from './videos.controller.js';
import * as s from './videos.schemas.js';

// Videos. Each router is mounted inside its role namespace (behind authenticate + authorize):
//   /api/admin     — every course
//   /api/professor — the courses they teach: course-wide in their course or module, or restricted to their batches
function managerRoutes() {
  return Router()
    .get('/videos', validate({ query: s.listVideosQuery }), ctrl.list)
    .post('/videos', uploadSingle('video', 'video'), validate({ body: s.uploadVideoSchema }), ctrl.upload)
    .get('/videos/:videoId', validate({ params: s.videoIdParams }), ctrl.get)
    .put('/videos/:videoId', validate({ params: s.videoIdParams, body: s.updateVideoSchema }), ctrl.update)
    .patch('/videos/:videoId/publish', validate({ params: s.videoIdParams, body: s.publishSchema }), ctrl.setPublished)
    .delete('/videos/:videoId', validate({ params: s.videoIdParams }), ctrl.remove)
    .get('/videos/:videoId/access', validate({ params: s.videoIdParams }), ctrl.access);
}

export const adminVideoRoutes = managerRoutes();
export const professorVideoRoutes = managerRoutes();
