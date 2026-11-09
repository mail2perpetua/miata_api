import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { addDays, isoWeekday, today, zonedInstant } from '../src/utils/dates.js';
import { api, assignProfessor, closeDatabase, createCourse, createModule, enrol, resetDatabase, userWithToken } from './helpers.js';

// A student's classes (GET /student/classes) and who teaches each module (GET /student/courses/:id): weekly timetable
// sessions dated from the course's start and the lecturer's day, online classes of the student's batch, and the faculty
// of each module — its lecturers and module professors, else the professors who teach the student the whole course.

// Week 1 began two Mondays ago: weeks 1–2 are over, week 3 is this week, week 4 is next week.
const monday = addDays(today(), 1 - isoWeekday(today()));
const START = addDays(monday, -14);
const weekStart = (n) => addDays(START, (n - 1) * 7);
const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();

let admin, asha, ben, batchProf, courseProf, student, unbatched, otherStudent, outsider;
let course, otherCourse, physics, obstetrics, noTimetable, restricted, batchA;
const lesson = {};

async function post(path, body) {
  const res = await api().post(path).set(admin.auth).send(body);
  assert.ok([200, 201].includes(res.status), `${path}: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

async function addMeeting(batchId, { title, startsAt, minutes = 60, status = 'scheduled', audience = 'batch' }) {
  const { rows } = await pool.query(
    `INSERT INTO meetings (batch_id, professor_id, title, platform, meeting_url, starts_at, duration_minutes, audience, status,
                           cancel_reason, cancelled_at)
     VALUES ($1, $2, $3, 'zoom', 'https://zoom.us/j/123456', $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      batchId,
      batchProf.user.id,
      title,
      startsAt,
      minutes,
      audience,
      status,
      status === 'cancelled' ? 'Professor unwell' : null,
      status === 'cancelled' ? new Date() : null,
    ],
  );
  return rows[0].id;
}

const classesOf = async (who, query = {}) => {
  const res = await api().get('/api/student/classes').query(query).set(who.auth);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const byKey = (classes, key) => classes.find((c) => c.key === key);
const courseOf = async (who) => (await api().get(`/api/student/courses/${course.id}`).set(who.auth)).body.data;

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  asha = await userWithToken('professor', { fullName: 'Dr. Asha Rao' });
  ben = await userWithToken('professor', { fullName: 'Ben Thomas' });
  batchProf = await userWithToken('professor', { fullName: 'Dr. Batch Professor' });
  courseProf = await userWithToken('professor', { fullName: 'Dr. Course Professor' });
  student = await userWithToken('student');
  unbatched = await userWithToken('student');
  otherStudent = await userWithToken('student');
  outsider = await userWithToken('student');
  await pool.query(`UPDATE professor_profiles SET specialization = 'Ultrasound physics', department = 'Sonography' WHERE user_id = $1`, [
    asha.user.id,
  ]);

  course = await createCourse(admin.auth, { startDate: START, endDate: addDays(START, 55) });
  otherCourse = await createCourse(admin.auth);
  physics = await createModule(admin.auth, course.id, 'Physics');
  obstetrics = await createModule(admin.auth, course.id, 'Obstetrics');
  noTimetable = await createModule(admin.auth, course.id, 'Cardiac');
  restricted = await createModule(admin.auth, course.id, 'Other batch only');

  // Asha teaches on Sundays 6–7 pm; Ben on a mutually agreed day, for an hour.
  const ashaL = await post(`/api/admin/courses/${course.id}/lecturers`, {
    lecturerName: 'Dr. Asha Rao',
    professorId: asha.user.id,
    deliveryDay: 'sunday',
    startTime: '18:00',
    endTime: '19:00',
    sessionMinutes: 60,
  });
  const benL = await post(`/api/admin/courses/${course.id}/lecturers`, {
    lecturerName: 'Ben Thomas',
    professorId: ben.user.id,
    deliveryDay: 'agreed',
    sessionMinutes: 60,
  });
  const session = (module, key, title, week, lecturer) =>
    post(`/api/admin/modules/${module.id}/lessons`, { title, weekNumber: week, courseLecturerId: lecturer.id }).then((l) => {
      lesson[key] = l;
    });
  await post(`/api/admin/modules/${physics.id}/lessons`, { title: 'Curriculum topic' });
  await session(physics, 'waves', 'Sound waves', 1, ashaL);
  await session(physics, 'doppler', 'Doppler', 4, ashaL);
  await session(obstetrics, 'obPhysics', 'Obstetric physics', 2, ashaL);
  await session(obstetrics, 'pelvis', 'Pelvic anatomy', 2, benL);
  await session(obstetrics, 'trimester', 'First trimester', 4, benL);
  await session(restricted, 'hidden', 'Hidden session', 3, benL);

  batchA = await post('/api/admin/batches', {
    code: 'CLS-A',
    name: 'Classes batch A',
    courseIds: [course.id],
    professorIds: [batchProf.user.id],
  });
  await post(`/api/admin/batches/${batchA.id}/students`, { studentIds: [student.user.id] });
  const batchB = await post('/api/admin/batches', { code: 'CLS-B', name: 'Classes batch B', courseIds: [course.id] });
  await post(`/api/admin/batches/${batchB.id}/students`, { studentIds: [otherStudent.user.id] });
  const restrict = await api()
    .put(`/api/admin/modules/${restricted.id}/batches`)
    .set(admin.auth)
    .send({ batchIds: [batchB.id] });
  assert.equal(restrict.status, 200);
  await enrol(admin.auth, course.id, [unbatched.user.id]);
  await assignProfessor(admin.auth, course.id, courseProf.user.id);

  lesson.past = await addMeeting(batchA.id, { title: 'Revision', startsAt: inHours(-72) });
  lesson.live = await addMeeting(batchA.id, { title: 'Case discussion', startsAt: inHours(48), minutes: 90 });
  lesson.cancelled = await addMeeting(batchA.id, { title: 'Cancelled tutorial', startsAt: inHours(24), status: 'cancelled' });
  await addMeeting(batchB.id, { title: 'Batch B only', startsAt: inHours(24) });
  await addMeeting(batchA.id, { title: 'Selected students only', startsAt: inHours(24), audience: 'selected' });
});
after(closeDatabase);

describe('wall-clock times', () => {
  it('turns a date and time in a time zone into an instant, across daylight-saving changes', () => {
    assert.equal(zonedInstant('2026-11-08', '18:00', 'Australia/Melbourne'), '2026-11-08T07:00:00.000Z');
    assert.equal(zonedInstant('2026-07-05', '18:00:00', 'Australia/Melbourne'), '2026-07-05T08:00:00.000Z');
    assert.equal(zonedInstant('2026-10-04', '02:30', 'Australia/Melbourne'), '2026-10-03T16:30:00.000Z', 'skipped: moves forward');
    assert.equal(zonedInstant('2027-04-04', '02:30', 'Australia/Melbourne'), '2027-04-03T15:30:00.000Z', 'repeated: the first');
    assert.equal(zonedInstant('2026-03-08', '02:30', 'America/New_York'), '2026-03-08T07:30:00.000Z');
    assert.equal(zonedInstant('2026-11-08', '18:00', 'Asia/Kolkata'), '2026-11-08T12:30:00.000Z');
  });
});

describe('GET /student/classes', () => {
  it('lists the weekly sessions and online classes of the student, dated and in order', async () => {
    const data = await classesOf(student);
    assert.equal(data.today, today());
    assert.deepEqual(
      data.courses.map((c) => [c.id, c.modules.map((m) => [m.title, m.number])]),
      [
        [
          course.id,
          [
            ['Physics', 1],
            ['Obstetrics', 2],
            ['Cardiac', 3],
          ],
        ],
      ],
      'the restricted module is not offered',
    );
    assert.deepEqual(
      data.classes.map((c) => c.key).sort(),
      [
        `online-${lesson.cancelled}`,
        `online-${lesson.live}`,
        `online-${lesson.past}`,
        `session-${lesson.doppler.id}`,
        `session-${lesson.obPhysics.id}`,
        `session-${lesson.pelvis.id}`,
        `session-${lesson.trimester.id}`,
        `session-${lesson.waves.id}`,
      ].sort(),
    );
    const days = data.classes.map((c) => c.date ?? c.windowStart);
    assert.deepEqual(days, [...days].sort(), 'in calendar order');
  });

  it('dates a session on its lecturer’s day and time, and completes it once over', async () => {
    const { classes } = await classesOf(student);
    const waves = byKey(classes, `session-${lesson.waves.id}`);
    const sunday = addDays(weekStart(1), 6);
    assert.equal(waves.kind, 'session');
    assert.equal(waves.mode, 'offline');
    assert.equal(waves.status, 'completed');
    assert.deepEqual(
      [waves.courseId, waves.moduleId, waves.moduleTitle, waves.moduleNumber, waves.weekNumber, waves.topic],
      [course.id, physics.id, 'Physics', 1, 1, 'Sound waves'],
    );
    assert.deepEqual([waves.date, waves.windowStart, waves.windowEnd], [sunday, weekStart(1), addDays(weekStart(1), 6)]);
    assert.equal(waves.startsAt, zonedInstant(sunday, '18:00'));
    assert.equal(waves.endsAt, zonedInstant(sunday, '19:00'));
    assert.deepEqual([waves.startTime, waves.endTime, waves.durationMinutes], ['18:00', '19:00', 60]);
    assert.equal(waves.lecturerName, 'Dr. Asha Rao');
    assert.deepEqual(waves.professor, {
      id: asha.user.id,
      fullName: 'Dr. Asha Rao',
      department: 'Sonography',
      specialization: 'Ultrasound physics',
      qualification: null,
      bio: null,
    });
    assert.equal(waves.meetingUrl, null);
    assert.equal(byKey(classes, `session-${lesson.doppler.id}`).status, 'upcoming');
  });

  it('gives a session on a day still to be agreed its week instead of a date', async () => {
    const { classes } = await classesOf(student);
    const trimester = byKey(classes, `session-${lesson.trimester.id}`);
    assert.deepEqual(
      [trimester.date, trimester.windowStart, trimester.windowEnd, trimester.startsAt, trimester.deliveryDay, trimester.durationMinutes],
      [null, weekStart(4), addDays(weekStart(4), 6), null, 'agreed', 60],
    );
    assert.equal(trimester.status, 'upcoming');
    assert.equal(byKey(classes, `session-${lesson.pelvis.id}`).status, 'completed', 'its week is over');
  });

  it('shows online classes with their link, organiser and course, and cancelled ones without the link', async () => {
    const { classes } = await classesOf(student);
    const live = byKey(classes, `online-${lesson.live}`);
    assert.deepEqual(
      [live.kind, live.mode, live.status, live.platform, live.meetingUrl, live.durationMinutes],
      ['online', 'online', 'upcoming', 'zoom', 'https://zoom.us/j/123456', 90],
    );
    assert.deepEqual([live.courseId, live.moduleId, live.batchName], [course.id, null, 'Classes batch A']);
    assert.equal(live.lecturerName, 'Dr. Batch Professor');
    assert.equal(Date.parse(live.endsAt) - Date.parse(live.startsAt), 90 * 60_000);
    const cancelled = byKey(classes, `online-${lesson.cancelled}`);
    assert.deepEqual([cancelled.status, cancelled.meetingUrl, cancelled.cancelReason], ['cancelled', null, 'Professor unwell']);
    assert.equal(byKey(classes, `online-${lesson.past}`).status, 'completed');
    assert.ok(!classes.some((c) => ['Batch B only', 'Selected students only'].includes(c.topic)), 'not in their audience');
  });

  it('filters by course and module (online classes belong to no module)', async () => {
    assert.equal((await classesOf(student, { courseId: course.id })).classes.length, 8);
    const physicsOnly = await classesOf(student, { moduleId: physics.id });
    assert.deepEqual(
      physicsOnly.classes.map((c) => c.topic),
      ['Sound waves', 'Doppler'],
    );
    assert.equal(physicsOnly.courses.length, 1, 'filters are always offered in full');
    assert.deepEqual((await classesOf(student, { courseId: otherCourse.id })).classes, []);
    assert.deepEqual((await classesOf(student, { moduleId: restricted.id })).classes, [], 'restricted to another batch');
    const bad = await api().get('/api/student/classes').query({ moduleId: 'abc' }).set(student.auth);
    assert.equal(bad.status, 422);
  });

  it('shows each student only their own courses, modules and batch', async () => {
    const other = await classesOf(otherStudent);
    assert.ok(
      other.classes.some((c) => c.topic === 'Hidden session'),
      'their batch’s module',
    );
    assert.ok(other.classes.some((c) => c.topic === 'Batch B only'));
    assert.ok(!other.classes.some((c) => c.kind === 'online' && c.batchName === 'Classes batch A'));
    const direct = await classesOf(unbatched);
    assert.equal(direct.classes.filter((c) => c.kind === 'online').length, 0, 'no batch, no online classes');
    assert.deepEqual(await classesOf(outsider), { today: today(), timeZone: direct.timeZone, courses: [], classes: [] });
    assert.equal((await api().get('/api/student/classes').set(asha.auth)).status, 403);
    assert.equal((await api().get('/api/student/classes')).status, 401);
  });
});

describe('GET /student/courses/:id — who teaches each module', () => {
  it('names each module’s lecturers with their topics, sessions done and next class', async () => {
    const c = await courseOf(student);
    const m = c.modules.find((x) => x.id === physics.id);
    assert.deepEqual(
      m.lessons.map((l) => [l.title, l.weekNumber]),
      [
        ['Curriculum topic', null],
        ['Sound waves', 1],
        ['Doppler', 4],
      ],
    );
    assert.equal(m.faculty.length, 1);
    const [person] = m.faculty;
    assert.deepEqual(
      [person.name, person.roles, person.topics, person.sessionsTotal, person.sessionsCompleted],
      ['Dr. Asha Rao', ['lecturer', 'module_professor'], ['Sound waves', 'Doppler'], 2, 1],
    );
    assert.equal(person.professor.specialization, 'Ultrasound physics');
    assert.deepEqual([person.deliveryDay, person.startTime, person.endTime, person.sessionMinutes], ['sunday', '18:00', '19:00', 60]);
    assert.equal(person.nextClass.key, `session-${lesson.doppler.id}`);
    assert.deepEqual(m.sessionStats, { total: 2, completed: 1, upcoming: 1, cancelled: 0 });
    assert.deepEqual(
      m.sessions.map((s) => s.topic),
      ['Sound waves', 'Doppler'],
    );
    assert.equal(m.nextClass.key, `session-${lesson.doppler.id}`);
  });

  it('lists every professor of a module taught by several, whoever teaches most first', async () => {
    const c = await courseOf(student);
    const m = c.modules.find((x) => x.id === obstetrics.id);
    assert.deepEqual(
      m.faculty.map((f) => [f.name, f.roles, f.topics, f.sessionsTotal, f.sessionsCompleted, f.nextClass?.topic ?? null]),
      [
        ['Ben Thomas', ['lecturer', 'module_professor'], ['Pelvic anatomy', 'First trimester'], 2, 1, 'First trimester'],
        ['Dr. Asha Rao', ['lecturer', 'module_professor'], ['Obstetric physics'], 1, 1, null],
      ],
    );
    assert.deepEqual(m.sessionStats, { total: 3, completed: 2, upcoming: 1, cancelled: 0 });
  });

  it('falls back to the student’s batch professors, or the course professors, for a module nobody is allocated to', async () => {
    const batched = (await courseOf(student)).modules.find((x) => x.id === noTimetable.id);
    assert.deepEqual(
      batched.faculty.map((f) => [f.name, f.roles, f.sessionsTotal]),
      [['Dr. Batch Professor', ['batch_professor'], 0]],
    );
    assert.deepEqual([batched.sessions, batched.nextClass], [[], null]);
    const direct = (await courseOf(unbatched)).modules.find((x) => x.id === noTimetable.id);
    assert.deepEqual(
      direct.faculty.map((f) => [f.name, f.roles]),
      [['Dr. Course Professor', ['course_professor']]],
    );
  });

  it('adds the course’s next classes, online ones included, and hides other batches’ modules', async () => {
    const c = await courseOf(student);
    assert.ok(!c.modules.some((x) => x.id === restricted.id));
    assert.ok(c.upcomingClasses.length > 0 && c.upcomingClasses.length <= 5);
    assert.ok(c.upcomingClasses.every((x) => x.status === 'upcoming'));
    assert.ok(c.upcomingClasses.some((x) => x.key === `online-${lesson.live}`));
  });
});
