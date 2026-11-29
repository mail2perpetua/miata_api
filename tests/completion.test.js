import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { addDays, calendarDate, today } from '../src/utils/dates.js';
import {
  ageHeartbeat,
  api,
  assignProfessor,
  closeDatabase,
  createAssignment,
  createCourse,
  enrol,
  login,
  pdfBytes,
  resetDatabase,
  userWithToken,
  uploadVideo,
  watchVideo,
} from './helpers.js';

const XHR = { 'X-Requested-With': 'XMLHttpRequest' };
let admin, professor;

async function setPolicy(overrides) {
  const res = await api()
    .put('/api/admin/settings/completion-policy')
    .set(admin.auth)
    .send({
      requireAllVideos: true,
      requireAllAssignments: true,
      videoWatchThreshold: 90,
      logoutOnCompletion: true,
      passwordResetOnCompletion: 'next_login',
      ...overrides,
    });
  assert.equal(res.status, 200);
}

/** A course with one 60-second video and one assignment, and an enrolled student. */
async function scenario() {
  const course = await createCourse(admin.auth);
  await assignProfessor(admin.auth, course.id, professor.user.id);
  const video = await uploadVideo(admin.auth, { courseId: course.id, seconds: 60 });
  const assignment = await createAssignment(professor.auth, { courseId: course.id });
  const student = await userWithToken('student');
  await enrol(admin.auth, course.id, [student.user.id]);
  return { course, video, assignment, student };
}

async function submitAndApprove(student, assignment) {
  const sub = await api()
    .post(`/api/student/assignments/${assignment.id}/submissions`)
    .set(student.auth)
    .attach('file', pdfBytes(), { filename: 'work.pdf', contentType: 'application/pdf' });
  assert.equal(sub.status, 201);
  return api()
    .post(`/api/professor/submissions/${sub.body.data.latestSubmissionId}/review`)
    .set(professor.auth)
    .send({ decision: 'completed' });
}

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  professor = await userWithToken('professor');
});
beforeEach(() => setPolicy({}));
after(closeDatabase);

describe('video progress is credited server-side', () => {
  it('does not complete a video when the student skips to the end', async () => {
    const { video, student } = await scenario();
    await api().post(`/api/student/videos/${video.id}/progress`).set(student.auth).send({ position: 0 }).expect(200);
    await ageHeartbeat(video.id, student.user.id, 10);
    const res = await api().post(`/api/student/videos/${video.id}/progress`).set(student.auth).send({ position: 60 });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.videoCompleted, false);
    assert.equal(res.body.data.watchedSeconds, 0);
  });

  it('completes a video watched in real time', async () => {
    const { video, student } = await scenario();
    const res = await watchVideo(student.auth, student.user.id, video);
    assert.equal(res.body.data.videoCompleted, true);
  });

  it('records no progress for unpublished videos', async () => {
    const { course, student } = await scenario();
    const draft = await uploadVideo(admin.auth, { courseId: course.id, published: false });
    const res = await api().post(`/api/student/videos/${draft.id}/progress`).set(student.auth).send({ position: 5 });
    assert.equal(res.status, 404);
  });
});

describe('course completion workflow', () => {
  it('is never completed by a student request', async () => {
    const { course, student } = await scenario();
    for (const path of [`/api/student/courses/${course.id}/complete`, `/api/student/completion`]) {
      const res = await api().post(path).set(student.auth);
      assert.equal(res.status, 404, path);
    }
  });

  it('does not complete until every requirement is met', async () => {
    const { course, assignment, student } = await scenario();
    const res = await submitAndApprove(student, assignment);
    assert.equal(res.body.data.courseCompleted, false, 'the video has not been watched yet');
    const completion = await api().get('/api/student/completion').set(student.auth);
    const entry = completion.body.data.courses.find((c) => c.courseId === course.id);
    assert.equal(entry.status, 'active');
    assert.equal(entry.progress.percent, 50);
  });

  it('completes the course, logs the student out and forces a password reset at next login', async () => {
    const { course, video, assignment, student } = await scenario();
    const before = await login(student.user.email);

    await submitAndApprove(student, assignment);
    const res = await watchVideo(student.auth, student.user.id, video);
    assert.equal(res.body.data.courseCompleted, true);
    assert.equal(res.body.data.sessionEnded, true);
    assert.equal(res.body.data.passwordResetRequired, true);

    // Every existing access token and refresh token is dead.
    const me = await api().get('/api/auth/me').set(student.auth);
    assert.equal(me.status, 401);
    const refresh = await api()
      .post('/api/auth/refresh')
      .set(XHR)
      .set(
        'Cookie',
        before.cookie.map((c) => c.split(';')[0]),
      );
    assert.equal(refresh.status, 401);

    // The correct password yields a reset token only; the reset cannot be skipped.
    const loginRes = await api().post('/api/auth/login').send({ email: student.user.email, password: 'Testing123' });
    assert.equal(loginRes.body.data.passwordResetRequired, true);
    assert.equal(loginRes.body.data.reason, 'course_completed');
    assert.equal(loginRes.body.data.accessToken, undefined);

    const reset = await api().post('/api/auth/reset-password').send({ token: loginRes.body.data.resetToken, password: 'AfterCourse123' });
    assert.equal(reset.status, 200);

    // Completion records stay available after the reset.
    const fresh = await login(student.user.email, 'AfterCourse123');
    const completion = await api().get('/api/student/completion').set('Authorization', `Bearer ${fresh.token}`);
    const entry = completion.body.data.courses.find((c) => c.courseId === course.id);
    assert.equal(entry.status, 'completed');
    assert.ok(entry.completedAt);
    assert.equal(entry.progress.percent, 100);

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM activity_logs WHERE action = 'course.completed' AND entity_id = $1`, [
      course.id,
    ]);
    assert.equal(rows[0].n, 1, 'the completion event is recorded once');
  });

  it('keeps the session when the policy disables logout and reset', async () => {
    await setPolicy({ logoutOnCompletion: false, passwordResetOnCompletion: 'none', requireAllVideos: false });
    const { assignment, student } = await scenario();
    const res = await submitAndApprove(student, assignment);
    assert.equal(res.body.data.courseCompleted, true);
    assert.equal((await api().get('/api/auth/me').set(student.auth)).status, 200);
  });

  it('never auto-completes a course without requirements', async () => {
    await setPolicy({ requireAllAssignments: false });
    const course = await createCourse(admin.auth);
    const student = await userWithToken('student');
    await enrol(admin.auth, course.id, [student.user.id]);
    const completion = await api().get('/api/student/completion').set(student.auth);
    assert.equal(completion.body.data.courses[0].progress.criteriaMet, false);
  });

  it('validates the policy', async () => {
    const res = await api().put('/api/admin/settings/completion-policy').set(admin.auth).send({
      requireAllVideos: false,
      requireAllAssignments: false,
      videoWatchThreshold: 90,
      logoutOnCompletion: true,
      passwordResetOnCompletion: 'next_login',
    });
    assert.equal(res.status, 422);
  });
});

describe('admins mark a course completed and correct its dates', () => {
  const enrolmentOf = async (student, course) =>
    (await pool.query('SELECT * FROM course_enrolments WHERE student_id = $1 AND course_id = $2', [student.user.id, course.id])).rows[0];
  const complete = (e, body = {}) => api().post(`/api/admin/enrolments/${e.id}/complete`).set(admin.auth).send(body);
  const setDates = (e, body) => api().put(`/api/admin/enrolments/${e.id}/dates`).set(admin.auth).send(body);

  it('completes an enrolment by hand — today by default — with the completion policy, once', async () => {
    await setPolicy({});
    const { course, student } = await scenario();
    const e = await enrolmentOf(student, course);
    assert.equal((await api().post(`/api/admin/enrolments/${e.id}/complete`).set(student.auth).send({})).status, 403);
    const future = await complete(e, { completedOn: addDays(today(), 1) });
    assert.equal(future.status, 422);
    assert.match(future.body.error.details.completedOn, /future/);

    const res = await complete(e);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { completed: true, sessionEnded: true, resetRequired: true });
    const done = await enrolmentOf(student, course);
    assert.equal(done.status, 'completed');
    assert.equal(calendarDate(done.completed_at), today());
    assert.equal((await api().get('/api/auth/me').set(student.auth)).status, 401, 'the policy signed the student out');
    const { rows } = await pool.query(`SELECT metadata FROM activity_logs WHERE action = 'course.completed' AND entity_id = $1`, [
      course.id,
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].metadata.manual, true);

    const again = await complete(e);
    assert.equal(again.status, 409);
    await setPolicy({});
  });

  it('refuses a suspended enrolment', async () => {
    const { course, student } = await scenario();
    const e = await enrolmentOf(student, course);
    await api().patch(`/api/admin/enrolments/${e.id}`).set(admin.auth).send({ status: 'suspended' });
    const res = await complete(e);
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /suspended/);
  });

  it('dates the completion as given, and corrects the joining and completion dates (the certificate follows)', async () => {
    await setPolicy({ logoutOnCompletion: false, passwordResetOnCompletion: 'none' });
    const { course, student } = await scenario();
    let e = await enrolmentOf(student, course);
    const joined = addDays(today(), -30);

    assert.equal((await setDates(e, { enrolledOn: addDays(today(), 1) })).status, 422, 'no joining date in the future');
    let res = await setDates(e, { enrolledOn: joined });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(calendarDate((await enrolmentOf(student, course)).enrolled_at), joined);
    res = await setDates(e, { enrolledOn: joined, completedOn: today() });
    assert.equal(res.status, 422);
    assert.match(res.body.error.details.completedOn, /not completed yet/);

    res = await complete(e, { completedOn: addDays(joined, -1) });
    assert.equal(res.status, 422);
    assert.match(res.body.error.details.completedOn, /before the joining date/);
    assert.equal((await complete(e, { completedOn: addDays(today(), -10) })).status, 200);
    e = await enrolmentOf(student, course);
    assert.equal(calendarDate(e.completed_at), addDays(today(), -10));

    res = await setDates(e, { enrolledOn: joined, completedOn: addDays(today(), -5) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await setDates(e, { enrolledOn: addDays(today(), -4), completedOn: addDays(today(), -5) });
    assert.equal(res.status, 422);
    assert.match(res.body.error.details.completedOn, /before the joining date/);

    // The certificate states the completion date; correcting either keeps both in line.
    assert.equal((await api().get(`/api/admin/students/${student.user.id}/certificates/${course.id}`).set(admin.auth)).status, 200);
    const certificateOf = async () => (await pool.query('SELECT * FROM course_certificates WHERE enrolment_id = $1', [e.id])).rows[0];
    assert.equal((await certificateOf()).completed_on, addDays(today(), -5));
    assert.equal((await setDates(e, { enrolledOn: joined, completedOn: addDays(today(), -6) })).status, 200);
    assert.equal((await certificateOf()).completed_on, addDays(today(), -6));
    res = await api()
      .put(`/api/admin/students/${student.user.id}/certificates/${course.id}/details`)
      .set(admin.auth)
      .send({ completedOn: addDays(today(), -8), issuedOn: addDays(today(), -7) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(calendarDate((await enrolmentOf(student, course)).completed_at), addDays(today(), -8));
    res = await setDates(e, { enrolledOn: joined, completedOn: addDays(today(), -6) });
    assert.equal(res.status, 422);
    assert.match(res.body.error.details.completedOn, /Certificate .* is dated .*cannot be after it/);

    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM activity_logs WHERE action = 'enrolment.dates_updated' AND entity_id = $1`,
      [e.id],
    );
    assert.equal(rows[0].n, 3);
    await setPolicy({});
  });
});
