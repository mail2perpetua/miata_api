import { pool } from '../../config/db.js';
import { professorCoursePredicate, professorGradesPredicate } from '../../repositories/scope.js';
import { MODULE_NUMBER } from '../../repositories/sessions.repository.js';

// Module results (grades, migration 024). Manager queries take `professorId`: a professor sees and grades only the
// students they teach in the module (repositories/scope.js, professorGradesPredicate); null means an admin.

/** The latest attempt of a student's result in module `m` (aliases: module `m`, student expression). */
const LATEST = (studentExpr) => `LEFT JOIN LATERAL (
    SELECT r.* FROM module_results r WHERE r.module_id = m.id AND r.student_id = ${studentExpr}
     ORDER BY r.attempt_no DESC LIMIT 1) lr ON TRUE
  LEFT JOIN users lru ON lru.id = lr.recorded_by`;

const LATEST_COLUMNS = `lr.id AS result_id, lr.attempt_no, lr.grade, lr.result, lr.remarks, lr.recorded_at, lru.full_name AS recorded_by_name`;

/** A module with its course and number, if the manager may see it (professors: a course they see). */
export async function findModule(professorId, moduleId) {
  const { rows } = await pool.query(
    `SELECT m.id, m.title, m.course_id, c.title AS course_title, c.code AS course_code, ${MODULE_NUMBER} AS number
       FROM modules m JOIN courses c ON c.id = m.course_id
      WHERE m.id = $1 AND ($2::bigint IS NULL OR ${professorCoursePredicate('m.course_id', '$2::bigint')})`,
    [moduleId, professorId],
  );
  return rows[0] || null;
}

/** Students studying the module (enrolment active or completed, module available to them) whom the manager grades. */
export async function roster(professorId, moduleId, { batchId = null, search = null } = {}) {
  const { rows } = await pool.query(
    `SELECT e.student_id, u.full_name, sp.student_code, e.status AS enrolment_status,
            eb.id AS batch_id, eb.name AS batch_name, ${LATEST_COLUMNS},
            (SELECT count(*) FROM module_results x WHERE x.module_id = m.id AND x.student_id = e.student_id)::int AS attempt_count
       FROM modules m
       JOIN course_enrolments e ON e.course_id = m.course_id AND e.status IN ('active', 'completed')
       JOIN users u ON u.id = e.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN batches eb ON eb.id = enrolment_batch_id(e.student_id, e.course_id)
       ${LATEST('e.student_id')}
      WHERE m.id = $1 AND module_available_to(m.id, e.student_id)
        AND ($2::bigint IS NULL OR ${professorGradesPredicate('e.student_id', 'm.course_id', 'm.id', '$2::bigint')})
        AND ($3::bigint IS NULL OR eb.id = $3)
        AND ($4::text IS NULL OR u.full_name ILIKE '%' || $4 || '%' OR sp.student_code ILIKE '%' || $4 || '%')
      ORDER BY u.full_name, u.id`,
    [moduleId, professorId, batchId, search],
  );
  return rows;
}

/** One student of the roster (null when the manager does not grade them in this module), with the student's details. */
export async function gradable(professorId, moduleId, studentId, db = pool) {
  const { rows } = await db.query(
    `SELECT e.student_id, u.full_name, m.id AS module_id, m.title AS module_title, m.course_id, c.title AS course_title
       FROM modules m
       JOIN courses c ON c.id = m.course_id
       JOIN course_enrolments e ON e.course_id = m.course_id AND e.student_id = $2 AND e.status IN ('active', 'completed')
       JOIN users u ON u.id = e.student_id
      WHERE m.id = $1 AND module_available_to(m.id, e.student_id)
        AND ($3::bigint IS NULL OR ${professorGradesPredicate('e.student_id', 'm.course_id', 'm.id', '$3::bigint')})`,
    [moduleId, studentId, professorId],
  );
  return rows[0] || null;
}

/** The student's attempts in the module, newest first. */
export async function attempts(moduleId, studentId, db = pool) {
  const { rows } = await db.query(
    `SELECT r.id, r.attempt_no, r.grade, r.result, r.remarks, r.recorded_at, r.updated_at, ru.full_name AS recorded_by_name
       FROM module_results r LEFT JOIN users ru ON ru.id = r.recorded_by
      WHERE r.module_id = $1 AND r.student_id = $2
      ORDER BY r.attempt_no DESC`,
    [moduleId, studentId],
  );
  return rows;
}

export async function insertAttempt({ moduleId, studentId, attemptNo, grade, remarks }, userId, db) {
  await db.query(
    `INSERT INTO module_results (module_id, student_id, attempt_no, grade, remarks, recorded_by) VALUES ($1, $2, $3, $4, $5, $6)`,
    [moduleId, studentId, attemptNo, grade, remarks, userId],
  );
}

export async function updateAttempt(id, { grade, remarks }, userId, db) {
  await db.query(`UPDATE module_results SET grade = $2, remarks = $3, recorded_by = $4, recorded_at = now() WHERE id = $1`, [
    id,
    grade,
    remarks,
    userId,
  ]);
}

/**
 * The mark sheet: per enrolment of the student (any status), the modules of the course available to them in order, each
 * with its latest result and every attempt. `courseId` narrows to one course.
 */
export async function studentResults(studentId, courseId = null) {
  const { rows } = await pool.query(
    `SELECT e.id AS enrolment_id, e.course_id, e.status AS enrolment_status, e.enrolled_at, e.completed_at, e.start_date, e.end_date,
            c.title AS course_title, c.code AS course_code, c.category AS course_category,
            c.duration_value, c.duration_unit, eb.name AS batch_name,
            COALESCE((SELECT json_agg(x ORDER BY x.position, x.id) FROM (
               SELECT m.id, m.title, m.position, ${MODULE_NUMBER} AS number,
                      lr.attempt_no, lr.grade, lr.result, lr.remarks, lr.recorded_at,
                      COALESCE((SELECT json_agg(json_build_object('attempt_no', r.attempt_no, 'grade', r.grade, 'result', r.result,
                                                                  'recorded_at', r.recorded_at) ORDER BY r.attempt_no)
                                  FROM module_results r WHERE r.module_id = m.id AND r.student_id = e.student_id), '[]') AS attempts
                 FROM modules m
                 ${LATEST('e.student_id')}
                WHERE m.course_id = e.course_id AND module_available_to(m.id, e.student_id)) x), '[]') AS modules
       FROM course_enrolments e
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN batches eb ON eb.id = enrolment_batch_id(e.student_id, e.course_id)
      WHERE e.student_id = $1 AND ($2::bigint IS NULL OR e.course_id = $2)
      ORDER BY e.enrolled_at, e.id`,
    [studentId, courseId],
  );
  return rows;
}
