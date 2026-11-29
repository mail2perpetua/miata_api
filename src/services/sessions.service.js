import { addDays, isoWeekday, today, zonedInstant } from '../utils/dates.js';

// Weekly sessions as dated classes, and who teaches a module: shared by the student and professor portals.
//
// A session's date is derived: week N runs for seven days from the course's start date + 7(N − 1), and a lecturer who
// teaches on a named day teaches on that day of the week. A lecturer on "a weekday" or "a mutually agreed day" has no
// fixed date, so the class carries the week instead (window_start … window_end). Lecturer times are wall-clock times in
// APP_TIMEZONE. A session is completed once it is over — by its end time, else its date, else its week — and is never
// cancelled (online classes are; see the student schedule). A session with a class link (migration 024) is held online,
// in that Google Meet / Zoom / Teams class; its recording link, when set, is shared with it.

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MINUTE = 60_000;

const minutesOfDay = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
const hhmm = (time) => time?.slice(0, 5) ?? null;

/** Date (when the lecturer's day fixes it), week window, start / end instants (when the time is set) and length of a session. */
export function sessionWhen(row) {
  const minutes =
    row.duration_minutes ??
    row.session_minutes ??
    (row.start_time && row.end_time ? minutesOfDay(row.end_time) - minutesOfDay(row.start_time) : null);
  const when = { date: null, window_start: null, window_end: null, starts_at: null, ends_at: null, duration_minutes: minutes };
  if (!row.course_start_date) return when;
  when.window_start = addDays(row.course_start_date, (row.week_number - 1) * 7);
  when.window_end = addDays(when.window_start, 6);
  const weekday = WEEKDAYS.indexOf(row.delivery_day) + 1;
  if (!weekday) return when;
  when.date = addDays(when.window_start, (weekday - isoWeekday(when.window_start) + 7) % 7);
  if (row.start_time) {
    when.starts_at = zonedInstant(when.date, row.start_time);
    if (row.end_time) when.ends_at = zonedInstant(when.date, row.end_time);
    else if (minutes) when.ends_at = new Date(Date.parse(when.starts_at) + minutes * MINUTE).toISOString();
  }
  return when;
}

function sessionStatus(when, now, todayIso) {
  if (when.ends_at) return Date.parse(when.ends_at) <= now ? 'completed' : 'upcoming';
  const lastDay = when.date ?? when.window_end;
  return lastDay && lastDay < todayIso ? 'completed' : 'upcoming';
}

/** A weekly session row (repositories/sessions.repository.js) as a dated class with its status at `now`. */
export function sessionClass(row, now = Date.now(), todayIso = today()) {
  const when = sessionWhen(row);
  return {
    key: `session-${row.id}`,
    id: row.id,
    kind: 'session',
    mode: row.meeting_url ? 'online' : 'offline',
    status: sessionStatus(when, now, todayIso),
    topic: row.title,
    details: row.content,
    course_id: row.course_id,
    course_code: row.course_code,
    course_title: row.course_title,
    module_id: row.module_id,
    module_title: row.module_title,
    module_number: row.module_number,
    week_number: row.week_number,
    ...when,
    delivery_day: row.delivery_day,
    start_time: hhmm(row.start_time),
    end_time: hhmm(row.end_time),
    lecturer_id: row.lecturer_id,
    lecturer_name: row.lecturer_name ?? row.professor?.full_name ?? null,
    professor: row.professor,
    platform: row.meeting_platform ?? null,
    meeting_url: row.meeting_url ?? null,
    recording_url: row.recording_url ?? null,
    cancel_reason: null,
    batch_name: null,
  };
}

// In calendar order: by day (a session without a fixed day sorts on the first day of its week), timed classes by time.
const dayOf = (c) => c.date ?? c.window_start ?? '9999-12-31';
export const byClassTime = (a, b) =>
  dayOf(a).localeCompare(dayOf(b)) ||
  (a.starts_at ? Date.parse(a.starts_at) : Infinity) - (b.starts_at ? Date.parse(b.starts_at) : Infinity) ||
  (a.module_number ?? Infinity) - (b.module_number ?? Infinity) ||
  a.key.localeCompare(b.key);

const countBy = (classes, status) => classes.filter((c) => c.status === status).length;

/** How many classes there are, and how many are done, still to come or cancelled. */
export const classStats = (classes) => ({
  total: classes.length,
  completed: countBy(classes, 'completed'),
  upcoming: countBy(classes, 'upcoming'),
  cancelled: countBy(classes, 'cancelled'),
});

function facultyEntry(base) {
  return { roles: [], topics: [], sessions_total: 0, sessions_completed: 0, next_class: null, ...base };
}

/**
 * Who teaches a module: the lecturers of its sessions (each with the topics they teach in it, their sessions and their
 * next one) and the professors assigned to the module, merged by professor account — whoever teaches most of its sessions
 * first. A module with neither is taught by the professors of the whole course (`courseProfessors`: { professor,
 * via_batch }).
 */
export function moduleFaculty(sessions, moduleProfessors, courseProfessors) {
  const people = new Map();
  for (const s of sessions) {
    const key = s.professor ? `professor-${s.professor.id}` : s.lecturer_id ? `lecturer-${s.lecturer_id}` : null;
    if (!key) continue; // a session nobody is allocated to yet
    if (!people.has(key)) {
      people.set(
        key,
        facultyEntry({
          key,
          name: s.lecturer_name,
          professor: s.professor,
          lecturer_id: s.lecturer_id,
          delivery_day: s.delivery_day,
          start_time: s.start_time,
          end_time: s.end_time,
          session_minutes: s.duration_minutes,
        }),
      );
    }
    const person = people.get(key);
    if (!person.roles.includes('lecturer')) person.roles.push('lecturer');
    if (!person.topics.includes(s.topic)) person.topics.push(s.topic);
    person.sessions_total += 1;
    if (s.status === 'completed') person.sessions_completed += 1;
    if (!person.next_class && s.status === 'upcoming') person.next_class = s;
  }
  for (const { professor } of moduleProfessors) {
    const key = `professor-${professor.id}`;
    if (!people.has(key)) people.set(key, facultyEntry({ key, name: professor.full_name, professor, lecturer_id: null }));
    people.get(key).roles.push('module_professor');
  }
  if (people.size) return [...people.values()].sort((a, b) => b.sessions_total - a.sessions_total || a.name.localeCompare(b.name));
  return courseProfessors.map(({ professor, via_batch }) =>
    facultyEntry({
      key: `professor-${professor.id}`,
      name: professor.full_name,
      professor,
      lecturer_id: null,
      roles: [via_batch ? 'batch_professor' : 'course_professor'],
    }),
  );
}
