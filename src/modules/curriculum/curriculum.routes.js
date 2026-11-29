import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { MODULE_STATUSES } from '../../repositories/moduleStatus.repository.js';
import { id, optionalText, requiredText } from '../../validators/common.js';
import { meetingPlatform, normalizeMeetingUrl } from '../meetings/meetings.service.js';
import * as ctrl from './curriculum.controller.js';

// Curriculum professors keep up to date, and session class links. Each router is mounted inside its role namespace:
//   /api/professor — add modules to courses they teach, edit their modules and curriculum topics, set session links
//   /api/admin     — set session links and any module's teaching status (the rest of the curriculum: admin/courses)

const courseParams = z.object({ courseId: id });
const moduleParams = z.object({ moduleId: id });
const lessonParams = z.object({ lessonId: id });

const moduleSchema = z.object({ title: requiredText(200, 'Module title'), description: optionalText(5000) });
const topicSchema = z.object({
  title: requiredText(200, 'Topic title'),
  content: optionalText(20000),
  durationMinutes: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000)
    .nullish()
    .transform((v) => v ?? null),
});
export const moduleStatusSchema = z.object({ status: z.enum(MODULE_STATUSES, { error: 'Choose Not Started, In Progress or Completed' }) });

/** A link field: omitted = unchanged, '' or null = clear, otherwise checked by `rule` (a link without a scheme is https). */
const linkField = (rule, message) =>
  z
    .union([z.string().trim().max(2000), z.null()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v ? normalizeMeetingUrl(v) : null))
    .refine((v) => v === undefined || v === null || rule(v), message);

const isHttpsUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname.includes('.'));
  } catch {
    return false;
  }
};

const sessionLinksSchema = z
  .object({
    meetingUrl: linkField(
      (v) => Boolean(meetingPlatform(v)),
      'Use a Google Meet (meet.google.com/…), Zoom (zoom.us/j/…) or Microsoft Teams (teams.microsoft.com/… or teams.live.com/…) link',
    ),
    recordingUrl: linkField(isHttpsUrl, 'Enter the recording’s web address (https://…)'),
  })
  .refine((v) => v.meetingUrl !== undefined || v.recordingUrl !== undefined, { message: 'Nothing to change', path: ['meetingUrl'] });

const sessionLinks = ['/sessions/:lessonId/links', validate({ params: lessonParams, body: sessionLinksSchema }), ctrl.setSessionLinks];

export const professorCurriculumRoutes = Router()
  .post('/courses/:courseId/modules', validate({ params: courseParams, body: moduleSchema }), ctrl.addModule)
  .put('/modules/:moduleId', validate({ params: moduleParams, body: moduleSchema }), ctrl.updateModule)
  .delete('/modules/:moduleId', validate({ params: moduleParams }), ctrl.deleteModule)
  .post('/modules/:moduleId/topics', validate({ params: moduleParams, body: topicSchema }), ctrl.addTopic)
  .put('/topics/:lessonId', validate({ params: lessonParams, body: topicSchema }), ctrl.updateTopic)
  .delete('/topics/:lessonId', validate({ params: lessonParams }), ctrl.deleteTopic)
  .put(...sessionLinks);

export const adminCurriculumRoutes = Router()
  .put('/modules/:moduleId/status', validate({ params: moduleParams, body: moduleStatusSchema }), ctrl.adminSetModuleStatus)
  .put(...sessionLinks);
