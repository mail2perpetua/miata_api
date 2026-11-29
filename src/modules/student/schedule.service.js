import { env } from '../../config/env.js';
import { calendarDate, today } from '../../utils/dates.js';
import { moduleProfessors } from '../../repositories/sessions.repository.js';
import { byClassTime, classStats, moduleFaculty, sessionClass } from '../../services/sessions.service.js';
import * as repo from './schedule.repository.js';

// A student's classes come from two places: the weekly sessions of their courses' timetables (lessons with a week and a
// lecturer, migrations 015–016; dated by services/sessions.service.js) and the online classes of their batch (meetings,
// 012). Both become one dated class with its course, module, topic, lecturer, type (offline / online) and status, for
// the timetable and the course page. An online class is completed once it ends, and cancelled when its professor
// cancels it.

function onlineStatus(row, now) {
  if (row.status === 'cancelled') return 'cancelled';
  return new Date(row.ends_at).getTime() <= now ? 'completed' : 'upcoming';
}

function onlineClass(row, now) {
  const date = calendarDate(row.starts_at);
  // A class is for its batch; its course is known when the batch takes exactly one of the student's courses.
  const course = row.courses.length === 1 ? row.courses[0] : null;
  return {
    key: `online-${row.id}`,
    id: row.id,
    kind: 'online',
    mode: 'online',
    status: onlineStatus(row, now),
    topic: row.title,
    details: row.description,
    course_id: course?.id ?? null,
    course_code: course?.code ?? null,
    course_title: course?.title ?? null,
    module_id: null,
    module_title: null,
    module_number: null,
    week_number: null,
    date,
    window_start: date,
    window_end: date,
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(row.ends_at).toISOString(),
    duration_minutes: row.duration_minutes,
    delivery_day: null,
    start_time: null,
    end_time: null,
    lecturer_id: null,
    lecturer_name: row.professor.full_name,
    professor: row.professor,
    platform: row.platform,
    meeting_url: row.meeting_url,
    recording_url: null,
    cancel_reason: row.cancel_reason,
    batch_name: row.batch_name,
  };
}

/** The student's classes, optionally of one course or one module (online classes belong to no module). */
export async function studentClasses(studentId, { courseId = null, moduleId = null } = {}) {
  const [sessions, online] = await Promise.all([
    repo.studentSessions(studentId, { courseId, moduleId }),
    moduleId ? [] : repo.studentOnlineClasses(studentId, { courseId }),
  ]);
  const now = Date.now();
  const todayIso = today();
  return [...sessions.map((s) => sessionClass(s, now, todayIso)), ...online.map((o) => onlineClass(o, now))].sort(byClassTime);
}

/** GET /student/classes: the classes, with the student's courses and modules to filter them by. */
export async function classSchedule(studentId, filters) {
  const [courses, classes] = await Promise.all([repo.studentCourseModules(studentId), studentClasses(studentId, filters)]);
  return { today: today(), time_zone: env.timeZone, courses, classes };
}

/**
 * A course's teaching for the course page: per module its faculty, its sessions with their counts and the next one;
 * and the course's next classes (online classes included).
 */
export async function courseSchedule(studentId, courseId) {
  const [classes, professors, courseProfessors] = await Promise.all([
    studentClasses(studentId, { courseId }),
    moduleProfessors(courseId),
    repo.courseProfessors(studentId, courseId),
  ]);
  return {
    forModule(moduleId) {
      const sessions = classes.filter((c) => c.module_id === moduleId);
      return {
        faculty: moduleFaculty(
          sessions,
          professors.filter((p) => p.module_id === moduleId),
          courseProfessors,
        ),
        sessions,
        session_stats: classStats(sessions),
        next_class: sessions.find((c) => c.status === 'upcoming') ?? null,
      };
    },
    upcoming: classes.filter((c) => c.status === 'upcoming').slice(0, 5),
  };
}
