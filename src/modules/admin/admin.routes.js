import { Router } from 'express';
import dashboardRoutes from './dashboard/dashboard.routes.js';
import lookupRoutes from './lookups/lookups.routes.js';
import courseRoutes from './courses/courses.routes.js';
import batchRoutes from './batches/batches.routes.js';
import enrolmentRoutes from './enrolments/enrolments.routes.js';
import paymentRoutes from './payments/payments.routes.js';
import teachingRoutes from './teaching/teaching.routes.js';
import studentRoutes from './students/students.routes.js';
import professorRoutes from './professors/professors.routes.js';
import agentRoutes from './agents/agents.routes.js';
import referralRoutes from './referrals/referrals.routes.js';
import assignmentRoutes from './assignments/assignments.routes.js';
import enquiryRoutes from '../enquiries/enquiries.admin.routes.js';
import applicationRoutes from '../applications/applications.admin.routes.js';
import settingsRoutes from './settings/settings.routes.js';
import activityRoutes from './activity/activity.routes.js';
import { adminCurriculumRoutes } from '../curriculum/curriculum.routes.js';
import { adminDocumentRoutes } from '../documents/documents.routes.js';
import { adminMaterialRoutes } from '../materials/materials.routes.js';
import { adminMeetingRoutes } from '../meetings/meetings.routes.js';
import { adminResultRoutes } from '../results/results.routes.js';
import { adminVideoRoutes } from '../videos/videos.routes.js';
import { adminWorksheetRoutes } from '../worksheets/worksheets.routes.js';

// Mounted at /api/admin behind authenticate + authorize('admin').
const router = Router();

for (const routes of [
  dashboardRoutes,
  lookupRoutes,
  courseRoutes,
  adminCurriculumRoutes,
  adminResultRoutes,
  batchRoutes,
  enrolmentRoutes,
  paymentRoutes,
  teachingRoutes,
  studentRoutes,
  professorRoutes,
  agentRoutes,
  referralRoutes,
  assignmentRoutes,
  adminWorksheetRoutes,
  adminMeetingRoutes,
  adminVideoRoutes,
  adminMaterialRoutes,
  adminDocumentRoutes,
  enquiryRoutes,
  applicationRoutes,
  settingsRoutes,
  activityRoutes,
]) {
  router.use(routes);
}

export default router;
