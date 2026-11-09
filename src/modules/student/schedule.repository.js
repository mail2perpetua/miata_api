import { pool } from '../../config/db.js';
import { studentCoursePredicate, studentMeetingPredicate, studentModulePredicate } from '../../repositories/scope.js';
import { MODULE_NUMBER, professorProfile, SESSION_COLUMNS, SESSION_FROM, SESSION_ORDER } from '../../repositories/sessions.repository.js';

// Who teaches a student, and when. Every query is limited to the signed-in student ($1): courses they are enrolled in,
// modules available to their batch, online classes they are in the audience of.

/** Weekly sessions of the student's courses, in modules available to them (see repositories/sessions.repository.js). */
export async function studentSessions(studentId, { courseId = null, moduleId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT ${SESSION_COLUMNS} ${SESSION_FROM}
      WHERE l.week_number IS NOT NULL
        AND ${studentCoursePredicate('c.id', '$1')} AND ${studentModulePredicate('m.id', '$1')}
        AND ($2::bigint IS NULL OR c.id = $2) AND ($3::bigint IS NULL OR m.id = $3)
      ${SESSION_ORDER}`,
    [studentId, courseId, moduleId],
  );
  return rows;
}

const ENDS_AT = 'mt.starts_at + make_interval(mins => mt.duration_minutes)';

/**
 * Online classes the student is in the audience of, past and cancelled ones included, with their organiser and the
 * courses of the class's batch that the student studies (a class belongs to its batch, not to a module). `courseId`
 * keeps the classes of batches taking that course. The link is withheld once a class is cancelled.
 */
export async function studentOnlineClasses(studentId, { courseId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT mt.id, mt.title, mt.description, mt.platform, mt.starts_at, ${ENDS_AT} AS ends_at, mt.duration_minutes,
            mt.status, mt.cancel_reason, mt.cancelled_at,
            CASE WHEN mt.status = 'scheduled' THEN mt.meeting_url END AS meeting_url,
            b.name AS batch_name, ${professorProfile('p', 'pp')} AS professor,
            COALESCE((SELECT json_agg(json_build_object('id', c.id, 'code', c.code, 'title', c.title) ORDER BY c.title)
                        FROM batch_courses bc JOIN courses c ON c.id = bc.course_id
                       WHERE bc.batch_id = mt.batch_id AND ${studentCoursePredicate('c.id', '$1')}), '[]') AS courses
       FROM meetings mt
       JOIN batches b ON b.id = mt.batch_id
       JOIN users p ON p.id = mt.professor_id
       LEFT JOIN professor_profiles pp ON pp.user_id = p.id
      WHERE ${studentMeetingPredicate('mt', '$1')}
        AND ($2::bigint IS NULL OR EXISTS (SELECT 1 FROM batch_courses bc WHERE bc.batch_id = mt.batch_id AND bc.course_id = $2))
      ORDER BY mt.starts_at, mt.id`,
    [studentId, courseId],
  );
  return rows;
}

/** The student's courses (enrolled, course active) with the modules available to them, numbered: the timetable's filters. */
export async function studentCourseModules(studentId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.code, c.title,
            COALESCE((SELECT json_agg(json_build_object('id', m.id, 'title', m.title, 'number', ${MODULE_NUMBER}) ORDER BY m.position, m.id)
                        FROM modules m WHERE m.course_id = c.id AND ${studentModulePredicate('m.id', '$1')}), '[]') AS modules
       FROM courses c
      WHERE ${studentCoursePredicate('c.id', '$1')}
      ORDER BY c.title`,
    [studentId],
  );
  return rows;
}

/**
 * The professors who teach the student the whole course: their batch's professors when they take the course with their
 * batch (`via_batch`), otherwise the course's professors. Active accounts, with their profile.
 */
export async function courseProfessors(studentId, courseId) {
  const { rows } = await pool.query(
    `SELECT ${professorProfile('u', 'pp')} AS professor, x.batch_id IS NOT NULL AS via_batch
       FROM (SELECT enrolment_batch_id($1, $2) AS batch_id) x
       JOIN users u ON u.role = 'professor' AND u.is_active
       LEFT JOIN professor_profiles pp ON pp.user_id = u.id
      WHERE CASE WHEN x.batch_id IS NOT NULL
                 THEN EXISTS (SELECT 1 FROM batch_professors bp WHERE bp.batch_id = x.batch_id AND bp.professor_id = u.id)
                 ELSE EXISTS (SELECT 1 FROM professor_course_assignments pca WHERE pca.course_id = $2 AND pca.professor_id = u.id) END
      ORDER BY u.full_name, u.id`,
    [studentId, courseId],
  );
  return rows;
}
