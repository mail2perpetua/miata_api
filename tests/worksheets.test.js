import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { addDays, today } from '../src/utils/dates.js';
import {
  api,
  assignProfessor,
  closeDatabase,
  createCourse,
  createModule,
  enrol,
  pdfBytes,
  resetDatabase,
  userWithToken,
} from './helpers.js';

let admin, courseProf, moduleProf, batchProf, outsider, student, otherStudent, batchStudent, outsiderStudent;
let course, otherCourse, moduleA, moduleB, batch, worksheet;

const day = (offset) => addDays(today(), offset);

/** Create a worksheet as a professor or admin (multipart, optional template file). */
function postWorksheet(who, base, fields, template) {
  const req = api().post(`/api/${base}/worksheets`).set(who.auth);
  for (const [k, v] of Object.entries({ title: 'Clinical placement logbook', isPublished: 'true', ...fields })) {
    if (v !== null && v !== undefined) req.field(k, String(v));
  }
  if (template) req.attach('template', pdfBytes('template'), { filename: 'logbook.pdf', contentType: 'application/pdf' });
  return req;
}

const entry = (overrides = {}) => ({
  entryDate: day(-3),
  category: 'abdominal',
  procedureType: 'Liver and gallbladder',
  scanCount: 4,
  durationHours: 2.5,
  supervisorName: 'Dr. Site Supervisor',
  reflection: 'Improved liver window technique',
  ...overrides,
});

const studentGet = (who, id) => api().get(`/api/student/worksheets/${id}`).set(who.auth);
const addEntry = (who, id, body = entry()) => api().post(`/api/student/worksheets/${id}/entries`).set(who.auth).send(body);
const submit = (who, id, notes = 'Ready for review') => api().post(`/api/student/worksheets/${id}/submit`).set(who.auth).send({ notes });

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  courseProf = await userWithToken('professor');
  moduleProf = await userWithToken('professor');
  batchProf = await userWithToken('professor');
  outsider = await userWithToken('professor');
  student = await userWithToken('student');
  otherStudent = await userWithToken('student');
  batchStudent = await userWithToken('student');
  outsiderStudent = await userWithToken('student');

  course = await createCourse(admin.auth);
  otherCourse = await createCourse(admin.auth);
  moduleA = await createModule(admin.auth, course.id, 'Abdomen');
  moduleB = await createModule(admin.auth, course.id, 'Obstetrics');
  await assignProfessor(admin.auth, course.id, courseProf.user.id);
  const mod = await api().post(`/api/admin/modules/${moduleB.id}/professors`).set(admin.auth).send({ professorId: moduleProf.user.id });
  assert.equal(mod.status, 201);
  await enrol(admin.auth, course.id, [student.user.id, otherStudent.user.id]);

  const b = await api()
    .post('/api/admin/batches')
    .set(admin.auth)
    .send({ code: 'WS-2026', name: 'Worksheet batch', isActive: true, courseIds: [course.id], professorIds: [batchProf.user.id] });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  batch = b.body.data;
  const join = await api()
    .post(`/api/admin/batches/${batch.id}/students`)
    .set(admin.auth)
    .send({ studentIds: [batchStudent.user.id] });
  assert.ok(join.status < 300, JSON.stringify(join.body));
});
after(closeDatabase);

describe('authoring', () => {
  it('lets a course professor create a draft with a template that students cannot see', async () => {
    const res = await postWorksheet(courseProf, 'professor', { courseId: course.id, moduleId: moduleA.id, isPublished: 'false' }, true);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    worksheet = res.body.data;
    assert.equal(worksheet.isPublished, false);
    assert.equal(worksheet.templateName, 'logbook.pdf');
    assert.equal(worksheet.canManage, true);
    assert.equal(worksheet.studentCount, 2, 'counted over the students the professor teaches (not the batch’s)');
    const asAdmin = await api().get(`/api/admin/worksheets/${worksheet.id}`).set(admin.auth);
    assert.equal(asAdmin.body.data.studentCount, 3, 'course-wide: every enrolled student, batch students included');
    assert.equal((await studentGet(student, worksheet.id)).status, 404);
    assert.equal((await api().get('/api/student/worksheets').set(student.auth)).body.data.length, 0);
  });

  it('publishing assigns the worksheet and notifies its students', async () => {
    const res = await api()
      .put(`/api/professor/worksheets/${worksheet.id}`)
      .set(courseProf.auth)
      .field('courseId', String(course.id))
      .field('moduleId', String(moduleA.id))
      .field('title', 'Abdominal placement logbook')
      .field('isPublished', 'true');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.templateName, 'logbook.pdf', 'the template is kept');
    const notes = await api().get('/api/notifications').set(student.auth);
    assert.ok(notes.body.data.some((n) => n.type === 'worksheet_published' && n.link === `/student/worksheets/${worksheet.id}`));
    const list = await api().get('/api/student/worksheets').set(student.auth);
    assert.deepEqual(
      list.body.data.map((w) => [w.id, w.status]),
      [[worksheet.id, 'not_started']],
    );
  });

  it('keeps module professors inside their module and refuses outsiders', async () => {
    const wholeCourse = await postWorksheet(moduleProf, 'professor', { courseId: course.id });
    assert.equal(wholeCourse.status, 422);
    assert.ok(wholeCourse.body.error.details.moduleId);
    const own = await postWorksheet(moduleProf, 'professor', { courseId: course.id, moduleId: moduleB.id, isPublished: 'false' });
    assert.equal(own.status, 201);
    const intruder = await postWorksheet(outsider, 'professor', { courseId: course.id });
    assert.equal(intruder.status, 422);
    assert.ok(intruder.body.error.details.courseId);
    assert.equal((await api().get(`/api/professor/worksheets/${worksheet.id}`).set(outsider.auth)).status, 404);
    assert.equal((await api().delete(`/api/professor/worksheets/${worksheet.id}`).set(moduleProf.auth)).status, 404);
    // Batch professors see course-wide work in their batch's course, but only its own professors change it.
    const seen = await api().get(`/api/professor/worksheets/${worksheet.id}`).set(batchProf.auth);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.data.canManage, false);
    assert.equal(seen.body.data.studentCount, 1, 'counted over the students they teach');
    assert.equal((await api().delete(`/api/professor/worksheets/${worksheet.id}`).set(batchProf.auth)).status, 403);
  });

  it('lets admins set worksheets for any course or batch, with the same placement rules', async () => {
    const noBatch = await postWorksheet(admin, 'admin', { courseId: course.id, studentIds: String(batchStudent.user.id) });
    assert.equal(noBatch.status, 422);
    assert.ok(noBatch.body.error.details.studentIds);
    const wrongCourse = await postWorksheet(admin, 'admin', { courseId: otherCourse.id, batchId: batch.id });
    assert.equal(wrongCourse.status, 422);
    assert.ok(wrongCourse.body.error.details.courseId);
    const notInBatch = await postWorksheet(admin, 'admin', { courseId: course.id, batchId: batch.id, studentIds: String(student.user.id) });
    assert.equal(notInBatch.status, 422);

    const res = await postWorksheet(admin, 'admin', {
      courseId: course.id,
      batchId: batch.id,
      studentIds: String(batchStudent.user.id),
      title: 'Batch logbook',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.createdByName, admin.user.full_name);
    assert.equal(res.body.data.recipientCount, 1);
    assert.equal((await studentGet(batchStudent, res.body.data.id)).status, 200);
    assert.equal((await studentGet(student, res.body.data.id)).status, 404, 'other students do not see batch work');
    const options = await api().get(`/api/admin/worksheet-options/students?courseId=${course.id}&batchId=${batch.id}`).set(admin.auth);
    assert.deepEqual(
      options.body.data.map((s) => s.id),
      [batchStudent.user.id],
    );
  });
});

describe('student logbook', () => {
  it('hides the worksheet from students outside the course and serves the template to its students', async () => {
    assert.equal((await studentGet(outsiderStudent, worksheet.id)).status, 404);
    const file = await api().get(`/api/student/worksheets/${worksheet.id}/template`).set(student.auth);
    assert.equal(file.status, 200);
    assert.match(file.headers['content-disposition'], /attachment/);
  });

  it('refuses an empty submission without starting a logbook', async () => {
    const res = await submit(student, worksheet.id);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'WORKSHEET_EMPTY');
    const { rows } = await pool.query('SELECT 1 FROM worksheet_submissions WHERE student_id = $1', [student.user.id]);
    assert.equal(rows.length, 0);
  });

  it('validates scan log entries', async () => {
    const future = await addEntry(student, worksheet.id, entry({ entryDate: day(2) }));
    assert.equal(future.status, 422);
    assert.ok(future.body.error.details.entryDate);
    const category = await addEntry(student, worksheet.id, entry({ category: 'astrology' }));
    assert.equal(category.status, 422);
    const nothing = await addEntry(student, worksheet.id, entry({ scanCount: 0, durationHours: 0 }));
    assert.equal(nothing.status, 422);
    assert.ok(nothing.body.error.details.scanCount);
    const badDay = await addEntry(student, worksheet.id, entry({ entryDate: '2026-02-31' }));
    assert.equal(badDay.status, 422);
  });

  it('records details and entries, and summarises them by specialty', async () => {
    const period = await api()
      .put(`/api/student/worksheets/${worksheet.id}/details`)
      .set(student.auth)
      .send({ trainingSite: 'City Hospital', trainingStart: day(-10), trainingEnd: day(-20) });
    assert.equal(period.status, 422);
    assert.ok(period.body.error.details.trainingEnd);

    const details = await api()
      .put(`/api/student/worksheets/${worksheet.id}/details`)
      .set(student.auth)
      .send({
        trainingSite: 'City Hospital',
        trainingStart: day(-20),
        trainingEnd: day(10),
        clinicalSupervisor: 'Dr. Lee',
        modality: 'Ultrasound',
      });
    assert.equal(details.status, 200, JSON.stringify(details.body));
    assert.equal(details.body.data.status, 'draft');
    assert.equal(details.body.data.submission.trainingSite, 'City Hospital');

    assert.equal((await addEntry(student, worksheet.id)).status, 201);
    const res = await addEntry(
      student,
      worksheet.id,
      entry({ category: 'obstetrics', procedureType: 'Growth scan', scanCount: 2, durationHours: 1.25 }),
    );
    assert.equal(res.status, 201);
    const { submission, canSubmit } = res.body.data;
    assert.equal(canSubmit, true);
    assert.equal(submission.entries.length, 2);
    assert.deepEqual(submission.summary.totals, {
      entries: 2,
      scans: 6,
      hours: 3.75,
      verifiedEntries: 0,
      verifiedScans: 0,
      verifiedHours: 0,
    });
    assert.equal(submission.summary.categories.length, 12, 'every specialty is listed, as in the logbook');
    assert.deepEqual(
      submission.summary.categories.filter((c) => c.entries).map((c) => [c.category, c.scans, c.hours]),
      [
        ['abdominal', 4, 2.5],
        ['obstetrics', 2, 1.25],
      ],
    );
  });

  it('attaches a completed worksheet file that only its owner and reviewers can download', async () => {
    const res = await api()
      .put(`/api/student/worksheets/${worksheet.id}/file`)
      .set(student.auth)
      .attach('file', pdfBytes('signed logbook'), { filename: 'signed.pdf', contentType: 'application/pdf' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.submission.fileName, 'signed.pdf');
    assert.equal(res.body.data.submission.storageKey, undefined, 'storage paths are never exposed');
    const replaced = await api()
      .put(`/api/student/worksheets/${worksheet.id}/file`)
      .set(student.auth)
      .attach('file', pdfBytes('v2'), { filename: 'signed-v2.pdf', contentType: 'application/pdf' });
    assert.equal(replaced.body.data.submission.fileName, 'signed-v2.pdf');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM files WHERE kind = 'submission' AND uploaded_by = $1`, [
      student.user.id,
    ]);
    assert.equal(rows[0].n, 1, 'the replaced file is removed');
    assert.equal((await api().get(`/api/student/worksheets/${worksheet.id}/file`).set(student.auth)).status, 200);
    assert.equal((await api().get(`/api/student/worksheets/${worksheet.id}/file`).set(otherStudent.auth)).status, 404);
  });

  it('submits the logbook, locks it and notifies the reviewers', async () => {
    const res = await submit(student, worksheet.id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'submitted');
    assert.equal(res.body.data.canEdit, false);
    assert.equal(res.body.data.submission.notes, 'Ready for review');
    const locked = await addEntry(student, worksheet.id);
    assert.equal(locked.status, 409);
    assert.equal(locked.body.error.code, 'WORKSHEET_LOCKED');
    const notes = await api().get('/api/notifications').set(courseProf.auth);
    const note = notes.body.data.find((n) => n.type === 'worksheet_submitted');
    assert.ok(note);
    assert.match(note.link, /^\/professor\/worksheets\/submissions\/\d+$/);
  });
});

describe('review and sign-off', () => {
  let submissionId, entryIds;
  const review = (who, body, base = 'professor') =>
    api().post(`/api/${base}/worksheet-submissions/${submissionId}/review`).set(who.auth).send(body);

  before(async () => {
    const list = await api().get(`/api/professor/worksheet-submissions?status=pending&worksheetId=${worksheet.id}`).set(courseProf.auth);
    assert.equal(list.body.meta.total, 1);
    submissionId = list.body.data[0].id;
    assert.equal(list.body.data[0].entryCount, 2);
    const detail = await api().get(`/api/professor/worksheet-submissions/${submissionId}`).set(courseProf.auth);
    entryIds = detail.body.data.entries.map((e) => e.id);
  });

  it('keeps logbooks inside the reviewer’s scope', async () => {
    for (const who of [outsider, moduleProf, batchProf]) {
      assert.equal((await api().get(`/api/professor/worksheet-submissions/${submissionId}`).set(who.auth)).status, 404);
    }
    assert.equal((await api().get(`/api/professor/worksheet-submissions/${submissionId}/file`).set(outsider.auth)).status, 404);
    assert.equal((await review(outsider, { decision: 'completed' })).status, 404);
    const file = await api().get(`/api/professor/worksheet-submissions/${submissionId}/file`).set(courseProf.auth);
    assert.equal(file.status, 200);
  });

  it('moves to In Review, verifies entries and records entry feedback', async () => {
    const started = await api().post(`/api/professor/worksheet-submissions/${submissionId}/start-review`).set(courseProf.auth);
    assert.equal(started.body.data.status, 'in_review');
    const res = await api()
      .put(`/api/professor/worksheet-submissions/${submissionId}/entries/${entryIds[0]}`)
      .set(courseProf.auth)
      .send({ verified: true, feedback: 'Good images' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const verified = res.body.data.entries.find((e) => e.id === entryIds[0]);
    assert.ok(verified.verifiedAt);
    assert.equal(verified.verifiedByName, courseProf.user.full_name);
    assert.equal(verified.supervisorFeedback, 'Good images');
    assert.deepEqual([res.body.data.summary.totals.verifiedScans, res.body.data.summary.totals.verifiedHours], [4, 2.5]);
  });

  it('requires feedback for rework, then returns the logbook to the student', async () => {
    assert.equal((await review(courseProf, { decision: 'rework' })).status, 422);
    const res = await review(courseProf, { decision: 'rework', feedback: 'Add the growth scan reflection' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'rework');
    assert.equal(res.body.data.reviews[0].feedback, 'Add the growth scan reflection');
    const notes = await api().get('/api/notifications').set(student.auth);
    assert.ok(notes.body.data.some((n) => n.type === 'worksheet_rework'));
    assert.equal((await review(courseProf, { decision: 'completed' })).status, 409, 'nothing to review until resubmitted');
    const annotate = await api()
      .put(`/api/professor/worksheet-submissions/${submissionId}/entries/${entryIds[0]}`)
      .set(courseProf.auth)
      .send({ verified: false });
    assert.equal(annotate.status, 409);
  });

  it('keeps a verified entry verified until the student changes it', async () => {
    const view = await studentGet(student, worksheet.id);
    assert.equal(view.body.data.canEdit, true);
    const [first] = view.body.data.submission.entries;
    const body = {
      entryDate: first.entryDate,
      category: first.category,
      procedureType: first.procedureType,
      scanCount: first.scanCount,
      durationHours: first.durationHours,
      supervisorName: first.supervisorName,
      reflection: first.reflection,
    };
    const same = await api().put(`/api/student/worksheets/${worksheet.id}/entries/${first.id}`).set(student.auth).send(body);
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.ok(same.body.data.submission.entries[0].verifiedAt, 'saving the same values keeps the signature');
    const changed = await api()
      .put(`/api/student/worksheets/${worksheet.id}/entries/${first.id}`)
      .set(student.auth)
      .send({ ...body, scanCount: 5 });
    assert.equal(changed.body.data.submission.entries[0].verifiedAt, null, 'a changed entry must be verified again');
    assert.equal(changed.body.data.submission.entries[0].supervisorFeedback, 'Good images', 'feedback stays');

    const resubmitted = await submit(student, worksheet.id, 'Reflection added');
    assert.equal(resubmitted.body.data.status, 'submitted');
    assert.equal(resubmitted.body.data.submission.submitCount, 2);
  });

  it('signs off: verifies every entry, records the totals and closes the logbook', async () => {
    const res = await review(courseProf, { decision: 'completed', feedback: 'Well documented', designation: 'Senior Sonographer' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const s = res.body.data;
    assert.equal(s.status, 'completed');
    assert.equal(s.supervisorDesignation, 'Senior Sonographer');
    assert.ok(s.entries.every((e) => e.verifiedAt));
    assert.deepEqual([s.reviews[0].verifiedScans, s.reviews[0].verifiedHours], [7, 3.75]);
    assert.equal(s.canReview, false);
    assert.equal(s.canReopen, true);
    assert.equal((await review(courseProf, { decision: 'completed' })).status, 409);

    const view = await studentGet(student, worksheet.id);
    assert.equal(view.body.data.status, 'completed');
    assert.equal(view.body.data.canEdit, false);
    assert.equal((await addEntry(student, worksheet.id)).status, 409);
  });

  it('rejects status changes outside the lifecycle at the database level', async () => {
    const setStatus = (status) => pool.query('UPDATE worksheet_submissions SET status = $2 WHERE id = $1', [submissionId, status]);
    for (const target of ['draft', 'submitted', 'in_review']) {
      await assert.rejects(setStatus(target), /cannot change from completed/);
    }
  });

  it('lets a reviewer reopen a signed-off logbook with feedback', async () => {
    assert.equal((await review(courseProf, { decision: 'rework' })).status, 422);
    const res = await review(courseProf, { decision: 'rework', feedback: 'Please add the site supervisor names' });
    assert.equal(res.body.data.status, 'rework');
    const { rows } = await pool.query(`SELECT 1 FROM activity_logs WHERE action = 'worksheet_submission.reopened' AND entity_id = $1`, [
      submissionId,
    ]);
    assert.equal(rows.length, 1);
    assert.equal((await studentGet(student, worksheet.id)).body.data.canEdit, true);
  });

  it('lets admins see every logbook and review it', async () => {
    assert.equal((await submit(student, worksheet.id)).status, 200);
    const list = await api().get(`/api/admin/worksheet-submissions?studentId=${student.user.id}`).set(admin.auth);
    assert.equal(list.body.meta.total, 1);
    const res = await review(admin, { decision: 'completed' }, 'admin');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.reviewerName, admin.user.full_name);
  });
});

describe('batch students', () => {
  it('are reviewed by their batch professors, who are notified', async () => {
    const add = await addEntry(batchStudent, worksheet.id);
    assert.equal(add.status, 201);
    assert.equal(add.body.data.student.batchName, 'Worksheet batch');
    assert.equal((await submit(batchStudent, worksheet.id)).status, 200);

    const mine = await api().get(`/api/professor/worksheet-submissions?worksheetId=${worksheet.id}`).set(batchProf.auth);
    assert.equal(mine.body.meta.total, 1);
    const submissionId = mine.body.data[0].id;
    assert.equal((await api().get(`/api/professor/worksheet-submissions/${submissionId}`).set(courseProf.auth)).status, 404);
    const notes = await api().get('/api/notifications').set(batchProf.auth);
    assert.ok(notes.body.data.some((n) => n.type === 'worksheet_submitted'));

    const roster = await api().get(`/api/professor/worksheets/${worksheet.id}/students`).set(courseProf.auth);
    assert.deepEqual(
      roster.body.data.map((r) => [r.studentId, r.status]).sort((a, b) => a[0] - b[0]),
      [
        [student.user.id, 'completed'],
        [otherStudent.user.id, 'not_started'],
      ],
      'the course professor’s roster holds the students they teach',
    );
  });
});

describe('records are kept', () => {
  it('refuses to delete a worksheet students have started, but deletes an unused one with its template', async () => {
    assert.equal((await api().delete(`/api/professor/worksheets/${worksheet.id}`).set(courseProf.auth)).status, 409);
    const draft = await postWorksheet(courseProf, 'professor', { courseId: course.id, isPublished: 'false', title: 'Spare' }, true);
    const fileId = draft.body.data.templateFileId;
    assert.equal((await api().delete(`/api/professor/worksheets/${draft.body.data.id}`).set(courseProf.auth)).status, 200);
    const { rows } = await pool.query('SELECT 1 FROM files WHERE id = $1', [fileId]);
    assert.equal(rows.length, 0);
  });

  it('names worksheets among the reasons a course, batch or student cannot be deleted', async () => {
    const courseDelete = await api().delete(`/api/admin/courses/${course.id}`).set(admin.auth);
    assert.equal(courseDelete.status, 409);
    assert.ok(courseDelete.body.error.details.blockers.some((b) => /practical worksheet/.test(b)));
    const studentDelete = await api().delete(`/api/admin/students/${student.user.id}`).set(admin.auth);
    assert.equal(studentDelete.status, 409);
    assert.ok(studentDelete.body.error.details.blockers.some((b) => /practical worksheet logbook/.test(b)));
    const reviewerDelete = await api().delete(`/api/admin/professors/${courseProf.user.id}`).set(admin.auth);
    assert.equal(reviewerDelete.status, 409);
    assert.ok(reviewerDelete.body.error.details.blockers.some((b) => /worksheet review/.test(b)));
  });
});
