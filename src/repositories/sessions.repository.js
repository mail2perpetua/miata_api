import { pool } from '../config/db.js';

// Weekly sessions (lessons with a week and a course lecturer, migrations 015–016) and who teaches them, read the same way
// by every portal; services/sessions.service.js dates them. Callers decide who may see what (repositories/scope.js).

/** A module's number: its place in its course (positions may have gaps after deletions). The module is aliased `m`. */
export const MODULE_NUMBER = `(SELECT count(*) FROM modules mn WHERE mn.course_id = m.course_id AND (mn.position, mn.id) <= (m.position, m.id))`;

/** A professor's name and professional profile, never account or contact details (aliases of users and professor_profiles). */
export const professorProfile = (user, profile) => `json_build_object('id', ${user}.id, 'full_name', ${user}.full_name,
  'department', ${profile}.department, 'specialization', ${profile}.specialization,
  'qualification', ${profile}.qualification, 'bio', ${profile}.bio)`;

/**
 * A weekly session row: the lesson (`l`) with its module (`m`), the course's start date (week 1 begins on it), and the
 * lecturer (`cl`) with their delivery pattern and active professor account (`professor`; `lecturer_professor_id` is the
 * account linked to the lecturer, active or not).
 */
export const SESSION_COLUMNS = `l.id, l.title, l.content, l.week_number, l.duration_minutes,
  l.meeting_url, l.meeting_platform, l.recording_url,
  c.id AS course_id, c.code AS course_code, c.title AS course_title, c.start_date AS course_start_date,
  m.id AS module_id, m.title AS module_title, ${MODULE_NUMBER} AS module_number,
  cl.id AS lecturer_id, cl.lecturer_name, cl.delivery_day, cl.start_time, cl.end_time, cl.session_minutes,
  cl.professor_id AS lecturer_professor_id,
  CASE WHEN pu.id IS NOT NULL THEN ${professorProfile('pu', 'pp')} END AS professor`;
export const SESSION_FROM = `FROM lessons l
  JOIN modules m ON m.id = l.module_id
  JOIN courses c ON c.id = m.course_id
  LEFT JOIN course_lecturers cl ON cl.id = l.course_lecturer_id
  LEFT JOIN users pu ON pu.id = cl.professor_id AND pu.is_active
  LEFT JOIN professor_profiles pp ON pp.user_id = pu.id`;
/** Week by week, in lecturer order. */
export const SESSION_ORDER = 'ORDER BY c.id, l.week_number, cl.position NULLS LAST, cl.id, m.position, l.position, l.id';

/** The weekly sessions of some modules. */
export async function moduleSessions(moduleIds, db = pool) {
  if (!moduleIds.length) return [];
  const { rows } = await db.query(
    `SELECT ${SESSION_COLUMNS} ${SESSION_FROM} WHERE l.week_number IS NOT NULL AND m.id = ANY($1::bigint[]) ${SESSION_ORDER}`,
    [moduleIds],
  );
  return rows;
}

/** Active professors assigned to the course's modules, with their profile. */
export async function moduleProfessors(courseId, db = pool) {
  const { rows } = await db.query(
    `SELECT pma.module_id, ${professorProfile('u', 'pp')} AS professor
       FROM professor_module_assignments pma
       JOIN modules m ON m.id = pma.module_id
       JOIN users u ON u.id = pma.professor_id AND u.is_active
       LEFT JOIN professor_profiles pp ON pp.user_id = u.id
      WHERE m.course_id = $1
      ORDER BY u.full_name, u.id`,
    [courseId],
  );
  return rows;
}
