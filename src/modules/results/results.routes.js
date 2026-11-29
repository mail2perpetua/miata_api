import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { id, optionalText } from '../../validators/common.js';
import * as ctrl from './results.controller.js';
import { GRADE_LETTERS } from './results.constants.js';

// Module results (the transcript's grades). Each router is mounted inside its role namespace:
//   /api/professor — grade the students they teach in a module
//   /api/admin     — the same for every module, and any student's results
//   /api/student   — their own results

const moduleParams = z.object({ moduleId: id });
const resultParams = z.object({ moduleId: id, studentId: id });
const rosterQuery = z.object({ batchId: id.optional(), search: z.string().trim().max(100).optional() });
const resultSchema = z.object({
  grade: z
    .string({ error: 'Choose a grade' })
    .trim()
    .toUpperCase()
    .pipe(z.enum(GRADE_LETTERS, { error: 'Choose a grade from A to F' })),
  remarks: optionalText(1000),
});

function managerRoutes() {
  return Router()
    .get('/modules/:moduleId/results', validate({ params: moduleParams, query: rosterQuery }), ctrl.roster)
    .get('/modules/:moduleId/results/:studentId', validate({ params: resultParams }), ctrl.get)
    .put('/modules/:moduleId/results/:studentId', validate({ params: resultParams, body: resultSchema }), ctrl.record)
    .post('/modules/:moduleId/results/:studentId/attempts', validate({ params: resultParams, body: resultSchema }), ctrl.resit);
}

export const professorResultRoutes = managerRoutes();

export const adminResultRoutes = managerRoutes().get(
  '/students/:studentId/results',
  validate({ params: z.object({ studentId: id }), query: z.object({ courseId: id.optional() }) }),
  ctrl.adminStudentResults,
);

export const studentResultRoutes = Router().get('/results', validate({ query: z.object({ courseId: id.optional() }) }), ctrl.ownResults);
