import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { addDays, isoWeekday, today } from '../src/utils/dates.js';
import { api, assignProfessor, closeDatabase, createCourse, createModule, resetDatabase, userWithToken } from './helpers.js';

// The professor's Modules page and module page: every module whose status they keep up to date (GET /professor/modules,
// GET /professor/modules/:id) with its topics, dated sessions, faculty and cohorts, and the status they set on it.

// Week 1 began two Mondays ago: weeks 1–2 are over, week 4 is next week.
const START = addDays(addDays(today(), 1 - isoWeekday(today())), -14);

let admin, courseProf, lecturer, batchProf, outsider, student, course, physics, obstetrics, restricted, batchA, batchB;

const modulesOf = async (who) => {
  const res = await api().get('/api/professor/modules').set(who.auth);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const moduleOf = (who, id) => api().get(`/api/professor/modules/${id}`).set(who.auth);

async function post(path, body) {
  const res = await api().post(path).set(admin.auth).send(body);
  assert.ok([200, 201].includes(res.status), `${path}: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  courseProf = await userWithToken('professor', { fullName: 'Dr. Course Professor' });
  lecturer = await userWithToken('professor', { fullName: 'Dr. Lecturer' });
  batchProf = await userWithToken('professor', { fullName: 'Dr. Batch Only' });
  outsider = await userWithToken('professor', { fullName: 'Dr. Outsider' });
  student = await userWithToken('student');
  await pool.query(`UPDATE professor_profiles SET specialization = 'Physics' WHERE user_id = $1`, [lecturer.user.id]);

  course = await createCourse(admin.auth, { title: 'Sonography', startDate: START, endDate: addDays(START, 55) });
  physics = await createModule(admin.auth, course.id, 'Physics');
  obstetrics = await createModule(admin.auth, course.id, 'Obstetrics');
  restricted = await createModule(admin.auth, course.id, 'Batch B only');
  await post(`/api/admin/modules/${physics.id}/lessons`, { title: 'Sound waves (topic)', durationMinutes: 45 });
  await post(`/api/admin/modules/${physics.id}/lessons`, { title: 'Doppler (topic)' });
  await post(`/api/admin/modules/${obstetrics.id}/lessons`, { title: 'First trimester (topic)' });
  await assignProfessor(admin.auth, course.id, courseProf.user.id);

  // The lecturer's sessions make them the professor of Physics.
  const l = await post(`/api/admin/courses/${course.id}/lecturers`, {
    lecturerName: 'Dr. Lecturer',
    professorId: lecturer.user.id,
    deliveryDay: 'sunday',
    sessionMinutes: 60,
  });
  await post(`/api/admin/modules/${physics.id}/lessons`, { title: 'Wave physics', weekNumber: 1, courseLecturerId: l.id });
  await post(`/api/admin/modules/${physics.id}/lessons`, { title: 'Transducers', weekNumber: 4, courseLecturerId: l.id });

  batchA = await post('/api/admin/batches', {
    code: 'MOD-A',
    name: 'Cohort A',
    courseIds: [course.id],
    professorIds: [courseProf.user.id, batchProf.user.id],
  });
  batchB = await post('/api/admin/batches', { code: 'MOD-B', name: 'Cohort B', courseIds: [course.id] });
  await post(`/api/admin/batches/${batchA.id}/students`, { studentIds: [student.user.id] });
  const restrict = await api()
    .put(`/api/admin/modules/${restricted.id}/batches`)
    .set(admin.auth)
    .send({ batchIds: [batchB.id] });
  assert.equal(restrict.status, 200);
});
after(closeDatabase);

describe('GET /professor/modules', () => {
  it('lists every module of a course taught as a whole, with topics, sessions held and the cohorts taking each', async () => {
    const modules = await modulesOf(courseProf);
    assert.deepEqual(
      modules.map((m) => [m.title, m.number, m.wholeCourse, m.topicCount, m.sessionCount, m.sessionsCompleted, m.mySessionCount]),
      [
        ['Physics', 1, true, 2, 2, 1, 0],
        ['Obstetrics', 2, true, 1, 0, 0, 0],
        ['Batch B only', 3, true, 0, 0, 0, 0],
      ],
    );
    const [p, , r] = modules;
    assert.deepEqual(
      p.cohorts.map((c) => [c.name, c.mine, c.studentCount, c.isActive]),
      [
        ['Cohort A', true, 1, true],
        ['Cohort B', false, 0, true],
      ],
    );
    assert.deepEqual(
      r.cohorts.map((c) => c.name),
      ['Cohort B'],
      'a module restricted to some batches',
    );
    assert.equal(p.nextSession.topic, 'Transducers');
    assert.deepEqual([p.courseTitle, p.courseStartDate, p.teachingStatus], ['Sonography', START, 'not_started']);
  });

  it('lists a module professor’s own modules, with the topics of their sessions', async () => {
    const [m, ...rest] = await modulesOf(lecturer);
    assert.equal(rest.length, 0, 'only the module they teach');
    assert.deepEqual(
      [m.title, m.wholeCourse, m.mySessionCount, m.myTopics, m.sessionsCompleted],
      ['Physics', false, 2, ['Wave physics', 'Transducers'], 1],
    );
    assert.deepEqual(await modulesOf(batchProf), [], 'batch professors keep no module status');
    assert.deepEqual(await modulesOf(outsider), []);
  });
});

describe('GET /professor/modules/:id', () => {
  it('shows a module’s topics, dated sessions, faculty, cohorts and what is attached to it', async () => {
    const res = await moduleOf(lecturer, physics.id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const m = res.body.data;
    assert.deepEqual(
      m.topics.map((t) => [t.title, t.durationMinutes]),
      [
        ['Sound waves (topic)', 45],
        ['Doppler (topic)', null],
      ],
    );
    assert.deepEqual(
      m.sessions.map((s) => [s.topic, s.weekNumber, s.date, s.status, s.mine, s.lecturerName]),
      [
        ['Wave physics', 1, addDays(START, 6), 'completed', true, 'Dr. Lecturer'],
        ['Transducers', 4, addDays(START, 27), 'upcoming', true, 'Dr. Lecturer'],
      ],
    );
    assert.deepEqual(m.sessionStats, { total: 2, completed: 1, upcoming: 1, cancelled: 0 });
    assert.deepEqual(
      m.faculty.map((f) => [f.name, f.roles, f.sessionsTotal, f.professor.specialization]),
      [['Dr. Lecturer', ['lecturer', 'module_professor'], 2, 'Physics']],
    );
    assert.ok(!('email' in m.faculty[0].professor), 'no contact details');
    assert.deepEqual(
      m.cohorts.map((c) => [c.name, c.mine]),
      [
        ['Cohort A', false],
        ['Cohort B', false],
      ],
    );
    assert.deepEqual([m.videoCount, m.assignmentCount, m.description], [0, 0, null]);
  });

  it('names the course’s professors for a module nobody lectures or is assigned to', async () => {
    const m = (await moduleOf(courseProf, obstetrics.id)).body.data;
    assert.deepEqual(
      m.faculty.map((f) => [f.name, f.roles]),
      [['Dr. Course Professor', ['course_professor']]],
    );
    assert.deepEqual([m.sessions, m.nextSession], [[], null]);
  });

  it('is only open to the professors who keep the module’s status', async () => {
    assert.equal((await moduleOf(lecturer, obstetrics.id)).status, 404, 'another module of the course');
    assert.equal((await moduleOf(batchProf, physics.id)).status, 404, 'a batch professor');
    assert.equal((await moduleOf(outsider, physics.id)).status, 404);
    assert.equal((await moduleOf(courseProf, 999999)).status, 404);
    assert.equal((await moduleOf(courseProf, 'abc')).status, 422);
    assert.equal((await moduleOf(student, physics.id)).status, 403);
    assert.equal((await api().get(`/api/professor/modules/${physics.id}`)).status, 401);
  });
});

describe('module status from the module page', () => {
  it('saves the status and shows it the same way in the list, the module and the dashboard data', async () => {
    const res = await api().put(`/api/professor/modules/${physics.id}/status`).set(lecturer.auth).send({ status: 'in_progress' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(
      [res.body.data.teachingStatus, res.body.data.teachingUpdatedBy, res.body.data.sessionCount, res.body.data.cohorts.length],
      ['in_progress', 'Dr. Lecturer', 2, 2],
      'the saved module, with its progress',
    );
    assert.equal((await moduleOf(lecturer, physics.id)).body.data.teachingStatus, 'in_progress');
    assert.equal((await modulesOf(courseProf)).find((m) => m.id === physics.id).teachingStatus, 'in_progress', 'shared by its professors');

    const done = await api().put(`/api/professor/modules/${physics.id}/status`).set(courseProf.auth).send({ status: 'completed' });
    assert.equal(done.body.data.teachingStatus, 'completed');
    assert.ok(done.body.data.teachingCompletedAt);
    const back = await api().put(`/api/professor/modules/${physics.id}/status`).set(lecturer.auth).send({ status: 'not_started' });
    assert.deepEqual([back.body.data.teachingStatus, back.body.data.teachingStartedAt], ['not_started', null]);

    const bad = await api().put(`/api/professor/modules/${physics.id}/status`).set(lecturer.auth).send({ status: 'paused' });
    assert.equal(bad.status, 422);
    const notMine = await api().put(`/api/professor/modules/${obstetrics.id}/status`).set(lecturer.auth).send({ status: 'completed' });
    assert.equal(notMine.status, 404);
    const { rows } = await pool.query(
      `SELECT action FROM activity_logs
        WHERE entity_type = 'module' AND entity_id = $1 AND action IN ('module.not_started', 'module.in_progress', 'module.completed')
        ORDER BY id`,
      [physics.id],
    );
    assert.deepEqual(
      rows.map((r) => r.action),
      ['module.in_progress', 'module.completed', 'module.not_started'],
    );
  });
});
