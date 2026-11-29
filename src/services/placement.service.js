import { AppError } from '../utils/AppError.js';
import * as professorRepo from '../modules/professor/professor.repository.js';

const invalid = (field, message) => new AppError(422, 'VALIDATION_ERROR', message, { [field]: message });

/** What the 422 messages call the work being placed. */
export const ASSIGNMENT_WORDING = Object.freeze({
  course: 'You can only add assignments to courses you teach',
  module: 'You can only add assignments to modules you teach',
  selected: 'Choose a batch to assign work to selected students',
  throughBatch: 'You teach this course through a batch. Choose the batch to assign this work to.',
  batch: 'You can only assign work to batches you teach',
  inactive: (name) => `"${name}" is inactive. Activate it before assigning new work.`,
});

export const MATERIAL_WORDING = Object.freeze({
  course: 'You can only add material to courses you teach',
  module: 'You can only add material to modules you teach',
  selected: 'Course material is shared with a whole batch',
  throughBatch: 'You teach this course through a batch. Choose the batch to share this material with.',
  batch: 'You can only share material with batches you teach',
  inactive: (name) => `"${name}" is inactive. Activate it before sharing new material.`,
});

/**
 * Where course work (assignments, course material) may go — the rules of repositories/scope.js:
 *   course-wide (no batch): admins anywhere; professors where they teach the whole course, or inside a module they teach;
 *   for a batch: an active batch taking the course (professors: one of their batches), in a module available to it,
 *   narrowed to `studentIds` when some are selected (students of the batch enrolled in the course).
 * `professorId` null = an admin. Throws a 422 on the offending field.
 */
export async function assertPlacement(professorId, { courseId, moduleId, batchId, studentIds = [] }, db, wording = ASSIGNMENT_WORDING) {
  const { rowCount } = await db.query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  if (!rowCount) throw invalid('courseId', 'Select a valid course');
  if (moduleId) {
    const { rows } = await db.query('SELECT course_id FROM modules WHERE id = $1', [moduleId]);
    if (rows[0]?.course_id !== courseId) throw invalid('moduleId', 'The module does not belong to the selected course');
  }
  const scope = professorId ? await professorRepo.placementScope(professorId, courseId, moduleId, db) : null;
  if (scope && !scope.teaches_course) throw invalid('courseId', wording.course);

  if (!batchId) {
    if (studentIds.length) throw invalid('studentIds', wording.selected);
    if (!scope || scope.can_place) return;
    if (scope.teaches_through_batch) throw invalid('batchId', wording.throughBatch);
    throw invalid('moduleId', moduleId ? wording.module : 'Select one of the modules you teach');
  }

  const batch = await professorRepo.batchPlacement(professorId, batchId, courseId, db);
  if (!batch) throw invalid('batchId', professorId ? wording.batch : 'Select a valid batch');
  if (professorId && !batch.teaches_batch) throw invalid('batchId', wording.batch);
  if (!batch.is_active) throw invalid('batchId', wording.inactive(batch.name));
  if (!batch.takes_course) throw invalid('courseId', `"${batch.name}" does not take this course`);
  if (moduleId && !(await professorRepo.moduleAvailableToBatch(moduleId, batchId, db))) {
    throw invalid('moduleId', 'This module is not available to the selected batch');
  }
  if (studentIds.length && (await professorRepo.countBatchStudentsInCourse(batchId, courseId, studentIds, db)) !== studentIds.length) {
    throw invalid('studentIds', 'Select students of this batch who are enrolled in the course');
  }
}
