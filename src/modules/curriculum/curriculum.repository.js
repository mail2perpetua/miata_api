import { pool } from '../../config/db.js';
import { TEACHING_STATUS_COLUMNS, TEACHING_STATUS_JOIN } from '../../repositories/moduleStatus.repository.js';
import { professorCoursePredicate, professorPlacementPredicate } from '../../repositories/scope.js';
import { SESSION_COLUMNS, SESSION_FROM } from '../../repositories/sessions.repository.js';

/**
 * A course as seen by a professor adding a module to it: whether they see it at all, teach it as a whole or one of its
 * modules, and (for the lecturer rule) whether it has lecturers and they are one of them.
 */
export async function courseForProfessor(professorId, courseId, db = pool) {
  const { rows } = await db.query(
    `SELECT c.id, c.title, c.is_active,
            ${professorCoursePredicate('c.id', '$2')} AS visible,
            EXISTS (SELECT 1 FROM professor_course_assignments pca WHERE pca.course_id = c.id AND pca.professor_id = $2) AS course_professor,
            EXISTS (SELECT 1 FROM professor_module_assignments pma JOIN modules pm ON pm.id = pma.module_id
                     WHERE pm.course_id = c.id AND pma.professor_id = $2) AS module_professor,
            EXISTS (SELECT 1 FROM course_lecturers cl WHERE cl.course_id = c.id) AS has_lecturers,
            EXISTS (SELECT 1 FROM course_lecturers cl WHERE cl.course_id = c.id AND cl.professor_id = $2) AS is_lecturer
       FROM courses c WHERE c.id = $1`,
    [courseId, professorId],
  );
  return rows[0] || null;
}

export async function assignModuleProfessor(moduleId, professorId, db) {
  await db.query(
    `INSERT INTO professor_module_assignments (professor_id, module_id, assigned_by) VALUES ($1, $2, $1)
     ON CONFLICT (professor_id, module_id) DO NOTHING`,
    [professorId, moduleId],
  );
}

/** Who added a module, and what is attached to it (anything but curriculum topics keeps a professor from deleting it). */
export async function moduleUsage(moduleId, db = pool) {
  const { rows } = await db.query(
    `SELECT m.created_by,
            (SELECT count(*) FROM lessons l WHERE l.module_id = m.id AND l.week_number IS NOT NULL)::int AS sessions,
            (SELECT count(*) FROM videos v WHERE v.module_id = m.id)::int AS videos,
            (SELECT count(*) FROM course_materials cm WHERE cm.module_id = m.id)::int AS materials,
            (SELECT count(*) FROM assignments a WHERE a.module_id = m.id)::int AS assignments,
            (SELECT count(*) FROM practical_worksheets w WHERE w.module_id = m.id)::int AS worksheets,
            (SELECT count(*) FROM module_results r WHERE r.module_id = m.id)::int AS results
       FROM modules m WHERE m.id = $1`,
    [moduleId],
  );
  return rows[0];
}

/** Any module with its course and teaching status (for admins). */
export async function moduleWithStatus(moduleId, db = pool) {
  const { rows } = await db.query(
    `SELECT m.id, m.title, m.description, m.position, m.course_id, c.title AS course_title, c.code AS course_code,
            ${TEACHING_STATUS_COLUMNS}
       FROM modules m JOIN courses c ON c.id = m.course_id ${TEACHING_STATUS_JOIN}
      WHERE m.id = $1`,
    [moduleId],
  );
  return rows[0] || null;
}

/**
 * A lesson whose class links are about to change (row-locked), and whether `professorId` may change them: they teach
 * its module, or a lecturer linked to them teaches the session. `professorId` null (an admin): in_scope is false.
 */
export async function sessionForLinks(lessonId, professorId, db) {
  const { rows } = await db.query(
    `SELECT l.id, l.title, l.week_number, l.module_id, l.meeting_url, l.recording_url, m.title AS module_title, m.course_id,
            ($2::bigint IS NOT NULL AND (${professorPlacementPredicate('m.course_id', 'm.id', '$2::bigint')}
              OR EXISTS (SELECT 1 FROM course_lecturers cl WHERE cl.id = l.course_lecturer_id AND cl.professor_id = $2))) AS in_scope
       FROM lessons l JOIN modules m ON m.id = l.module_id
      WHERE l.id = $1
      FOR UPDATE OF l`,
    [lessonId, professorId],
  );
  return rows[0] || null;
}

export async function updateSessionLinks(lessonId, { meetingUrl, recordingUrl, platform }, userId, db) {
  await db.query(
    `UPDATE lessons SET meeting_url = $2, meeting_platform = $3, recording_url = $4, links_updated_by = $5, links_updated_at = now()
      WHERE id = $1`,
    [lessonId, meetingUrl, platform, recordingUrl, userId],
  );
}

/** Students actively studying a module: active enrolments in its course, the module available to them. */
export async function moduleStudentIds(moduleId, db = pool) {
  const { rows } = await db.query(
    `SELECT e.student_id FROM modules m
       JOIN course_enrolments e ON e.course_id = m.course_id AND e.status = 'active'
      WHERE m.id = $1 AND module_available_to(m.id, e.student_id)`,
    [moduleId],
  );
  return rows.map((r) => r.student_id);
}

/** One weekly session as the timetable reads it, with who last changed its links. */
export async function sessionRow(lessonId) {
  const { rows } = await pool.query(
    `SELECT ${SESSION_COLUMNS}, l.links_updated_at, lu.full_name AS links_updated_by_name
       ${SESSION_FROM} LEFT JOIN users lu ON lu.id = l.links_updated_by
      WHERE l.id = $1`,
    [lessonId],
  );
  return rows[0];
}
