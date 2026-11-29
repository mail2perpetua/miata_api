import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../src/config/env.js';
import { pool } from '../src/config/db.js';
import { addDays, isoWeekday, today } from '../src/utils/dates.js';
import {
  api,
  assignProfessor,
  closeDatabase,
  createCourse,
  createModule,
  enrol,
  mp4Bytes,
  pdfBytes,
  resetDatabase,
  userWithToken,
} from './helpers.js';

// Migration 024: modules and topics professors add, course material (documents and links), professor-uploaded videos,
// session class links, module results (grades), admin parity with professors, and the student documents (certificate,
// transcript, clinical supervision log book).

const START = addDays(addDays(today(), 1 - isoWeekday(today())), -14); // week 1 began two Mondays ago
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const pptxBytes = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(256, 7)]);

let admin, moduleProf, courseProf, batchProf, outsider, student, batchStudent, otherStudent;
let course, otherCourse, physics, obstetrics, batch, session, topicLesson;

async function ok(res, status = 200) {
  assert.equal(res.status, status, `${res.req?.method} ${res.req?.path}: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/** POST/PUT a material as multipart: fields plus an optional file. */
function materialRequest(req, fields, file) {
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined) req.field(k, String(v));
  if (file) req.attach('file', file.bytes, { filename: file.name, contentType: file.type });
  return req;
}
const slides = { bytes: pptxBytes(), name: 'Week 1 – Physics.pptx', type: PPTX };
const addMaterial = (who, base, fields, file) => materialRequest(api().post(`/api/${base}/materials`).set(who.auth), fields, file);

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  moduleProf = await userWithToken('professor', { fullName: 'Dr. Module Professor' });
  courseProf = await userWithToken('professor', { fullName: 'Dr. Course Professor' });
  batchProf = await userWithToken('professor', { fullName: 'Dr. Batch Professor' });
  outsider = await userWithToken('professor', { fullName: 'Dr. Outsider' });
  student = await userWithToken('student', { fullName: 'Asha Student' });
  batchStudent = await userWithToken('student', { fullName: 'Batch Student' });
  otherStudent = await userWithToken('student', { fullName: 'Other Course Student' });

  course = await createCourse(admin.auth, { title: 'Postgraduate Sonography', startDate: START, endDate: addDays(START, 83) });
  otherCourse = await createCourse(admin.auth, { title: 'Other course' });
  physics = await createModule(admin.auth, course.id, 'Physics');
  obstetrics = await createModule(admin.auth, course.id, 'Obstetrics');
  await ok(await api().post(`/api/admin/modules/${physics.id}/professors`).set(admin.auth).send({ professorId: moduleProf.user.id }), 201);
  await assignProfessor(admin.auth, course.id, courseProf.user.id);
  await enrol(admin.auth, course.id, [student.user.id]);
  await enrol(admin.auth, otherCourse.id, [otherStudent.user.id]);

  batch = await ok(
    await api()
      .post('/api/admin/batches')
      .set(admin.auth)
      .send({ code: 'TC-2026', name: 'Cohort T', isActive: true, courseIds: [course.id], professorIds: [batchProf.user.id] }),
    201,
  );
  await ok(
    await api()
      .post(`/api/admin/batches/${batch.id}/students`)
      .set(admin.auth)
      .send({ studentIds: [batchStudent.user.id] }),
  );

  // A weekly session of Physics (week 3) and a curriculum topic (no week).
  session = await ok(
    await api().post(`/api/admin/modules/${physics.id}/lessons`).set(admin.auth).send({ title: 'Doppler', weekNumber: 3 }),
    201,
  );
  topicLesson = await ok(await api().post(`/api/admin/modules/${physics.id}/lessons`).set(admin.auth).send({ title: 'Sound waves' }), 201);
});
after(closeDatabase);

describe('professors add and manage modules', () => {
  let added;

  it('lets a module professor add a module to their course, making them its professor', async () => {
    added = await ok(
      await api()
        .post(`/api/professor/courses/${course.id}/modules`)
        .set(moduleProf.auth)
        .send({ title: 'Clinical skills', description: 'Hands-on' }),
      201,
    );
    assert.equal(added.title, 'Clinical skills');
    assert.equal(added.number, 3);
    const mine = await ok(await api().get('/api/professor/modules').set(moduleProf.auth));
    assert.deepEqual(mine.map((m) => m.title).sort(), ['Clinical skills', 'Physics']);
    const { rows } = await pool.query('SELECT created_by FROM modules WHERE id = $1', [added.id]);
    assert.equal(rows[0].created_by, moduleProf.user.id);
  });

  it('lets a course professor add a module without becoming a module professor', async () => {
    const m = await ok(await api().post(`/api/professor/courses/${course.id}/modules`).set(courseProf.auth).send({ title: 'Ethics' }), 201);
    const { rowCount } = await pool.query('SELECT 1 FROM professor_module_assignments WHERE module_id = $1', [m.id]);
    assert.equal(rowCount, 0);
    await ok(await api().delete(`/api/professor/modules/${m.id}`).set(courseProf.auth));
  });

  it('refuses batch-only professors (403) and outsiders (404)', async () => {
    const viaBatch = await api().post(`/api/professor/courses/${course.id}/modules`).set(batchProf.auth).send({ title: 'Nope' });
    assert.equal(viaBatch.status, 403);
    const stranger = await api().post(`/api/professor/courses/${course.id}/modules`).set(outsider.auth).send({ title: 'Nope' });
    assert.equal(stranger.status, 404);
  });

  it('edits the module and its curriculum topics', async () => {
    const renamed = await ok(
      await api().put(`/api/professor/modules/${added.id}`).set(moduleProf.auth).send({ title: 'Clinical scanning skills' }),
    );
    assert.equal(renamed.title, 'Clinical scanning skills');
    const topic = await ok(
      await api()
        .post(`/api/professor/modules/${added.id}/topics`)
        .set(moduleProf.auth)
        .send({ title: 'Probe handling', durationMinutes: 30 }),
      201,
    );
    assert.equal(topic.week_number ?? topic.weekNumber, null);
    await ok(await api().put(`/api/professor/topics/${topic.id}`).set(moduleProf.auth).send({ title: 'Probe handling and ergonomics' }));
    const detail = await ok(await api().get(`/api/professor/modules/${added.id}`).set(moduleProf.auth));
    assert.deepEqual(
      detail.topics.map((t) => t.title),
      ['Probe handling and ergonomics'],
    );
    // A weekly session is not a topic: the timetable stays with admins.
    assert.equal((await api().put(`/api/professor/topics/${session.id}`).set(moduleProf.auth).send({ title: 'X' })).status, 404);
    // Another professor's module is out of reach.
    assert.equal((await api().put(`/api/professor/modules/${obstetrics.id}`).set(moduleProf.auth).send({ title: 'X' })).status, 404);
  });

  it('deletes only modules the professor added, and only while they are empty', async () => {
    assert.equal((await api().delete(`/api/professor/modules/${physics.id}`).set(moduleProf.auth)).status, 403);
    const link = await ok(
      await addMaterial(moduleProf, 'professor', {
        courseId: course.id,
        moduleId: added.id,
        title: 'Reading',
        url: 'https://example.org/read',
      }),
      201,
    );
    const blocked = await api().delete(`/api/professor/modules/${added.id}`).set(moduleProf.auth);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 material/);
    await ok(await api().delete(`/api/professor/materials/${link.id}`).set(moduleProf.auth));
    await ok(await api().delete(`/api/professor/modules/${added.id}`).set(moduleProf.auth));
    const { rowCount } = await pool.query('SELECT 1 FROM modules WHERE id = $1', [added.id]);
    assert.equal(rowCount, 0, 'deleted with its topics');
  });
});

describe('course material: documents and links', () => {
  let deck, link, batchNote;

  it('uploads a PowerPoint to the professor’s module and shares a link', async () => {
    deck = await ok(
      await addMaterial(moduleProf, 'professor', { courseId: course.id, moduleId: physics.id, title: 'Week 1 slides' }, slides),
      201,
    );
    assert.equal(deck.kind, 'file');
    assert.equal(deck.file_name ?? deck.fileName, 'Week 1 – Physics.pptx');
    assert.equal(deck.can_manage ?? deck.canManage, true);
    link = await ok(
      await addMaterial(moduleProf, 'professor', {
        courseId: course.id,
        moduleId: physics.id,
        title: 'Physics primer',
        url: 'example.org/primer',
      }),
      201,
    );
    assert.equal(link.kind, 'link');
    assert.equal(link.url, 'https://example.org/primer');
    const { rows } = await pool.query(
      `SELECT n.title FROM notifications n WHERE n.user_id = $1 AND n.type = 'material_published' ORDER BY n.id`,
      [student.user.id],
    );
    assert.deepEqual(
      rows.slice(-2).map((r) => r.title),
      ['New course material: Week 1 slides', 'New course material: Physics primer'],
    );
  });

  it('checks placement, content and file type', async () => {
    const other = await addMaterial(moduleProf, 'professor', {
      courseId: course.id,
      moduleId: obstetrics.id,
      title: 'X',
      url: 'https://a.org',
    });
    assert.equal(other.status, 422);
    assert.ok(other.body.error.details.moduleId);
    const wide = await addMaterial(moduleProf, 'professor', { courseId: course.id, title: 'X', url: 'https://a.org' });
    assert.equal(wide.status, 422);
    const noFile = await addMaterial(moduleProf, 'professor', { courseId: course.id, moduleId: physics.id, kind: 'file', title: 'X' });
    assert.equal(noFile.status, 422);
    assert.ok(noFile.body.error.details.file);
    const badUrl = await addMaterial(moduleProf, 'professor', {
      courseId: course.id,
      moduleId: physics.id,
      title: 'X',
      url: 'javascript:alert(1)',
    });
    assert.equal(badUrl.status, 422);
    const exe = await addMaterial(
      moduleProf,
      'professor',
      { courseId: course.id, moduleId: physics.id, title: 'X' },
      {
        bytes: Buffer.from('MZ'),
        name: 'tool.exe',
        type: 'application/octet-stream',
      },
    );
    assert.equal(exe.status, 415);
    const outsiderTry = await addMaterial(outsider, 'professor', { courseId: course.id, title: 'X', url: 'https://a.org' });
    assert.equal(outsiderTry.status, 422);
  });

  it('lets a batch professor share material with their batch only', async () => {
    const wide = await addMaterial(batchProf, 'professor', { courseId: course.id, title: 'Cohort notes', url: 'https://a.org/notes' });
    assert.equal(wide.status, 422);
    assert.ok(wide.body.error.details.batchId);
    batchNote = await ok(
      await addMaterial(
        batchProf,
        'professor',
        { courseId: course.id, batchId: batch.id, title: 'Cohort notes' },
        {
          bytes: pdfBytes('notes'),
          name: 'notes.pdf',
          type: 'application/pdf',
        },
      ),
      201,
    );
    // The batch professor sees the module professor's course-wide material read-only.
    const seen = await ok(await api().get(`/api/professor/materials/${deck.id}`).set(batchProf.auth));
    assert.equal(seen.can_manage ?? seen.canManage, false);
    assert.equal((await api().delete(`/api/professor/materials/${deck.id}`).set(batchProf.auth)).status, 403);
  });

  it('shows students the published material that is for them, with downloads', async () => {
    const mine = await ok(await api().get(`/api/student/materials?courseId=${course.id}`).set(student.auth));
    assert.deepEqual(mine.map((m) => m.title).sort(), ['Physics primer', 'Week 1 slides']);
    const theirs = await ok(await api().get('/api/student/materials').set(batchStudent.auth));
    assert.ok(theirs.some((m) => m.title === 'Cohort notes'));
    const detail = await ok(await api().get(`/api/student/courses/${course.id}`).set(student.auth));
    const phys = detail.modules.find((m) => m.id === physics.id);
    assert.deepEqual(phys.materials.map((m) => m.title).sort(), ['Physics primer', 'Week 1 slides']);
    assert.deepEqual(detail.generalMaterials, []);

    const file = await api().get(`/api/student/materials/${deck.id}/file`).set(student.auth);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], PPTX);
    assert.match(file.headers['content-disposition'], /attachment/);
    assert.equal((await api().get(`/api/student/materials/${batchNote.id}/file`).set(student.auth)).status, 404, 'another batch');
    assert.equal((await api().get(`/api/student/materials/${deck.id}/file`).set(otherStudent.auth)).status, 404, 'another course');
  });

  it('unpublishes, replaces the file and deletes (with its bytes)', async () => {
    await ok(await api().patch(`/api/professor/materials/${deck.id}/publish`).set(moduleProf.auth).send({ isPublished: false }));
    assert.equal((await api().get(`/api/student/materials/${deck.id}/file`).set(student.auth)).status, 404);
    const { rows: before } = await pool.query(
      'SELECT f.storage_key FROM course_materials m JOIN files f ON f.id = m.file_id WHERE m.id = $1',
      [deck.id],
    );
    const replaced = await ok(
      await materialRequest(
        api().put(`/api/professor/materials/${deck.id}`).set(moduleProf.auth),
        { courseId: course.id, moduleId: physics.id, title: 'Week 1 slides (v2)', isPublished: true },
        { bytes: pdfBytes('v2'), name: 'week1.pdf', type: 'application/pdf' },
      ),
    );
    assert.equal(replaced.file_name ?? replaced.fileName, 'week1.pdf');
    await assert.rejects(fs.access(path.join(env.uploads.dir, before[0].storage_key)), 'old file removed');
    const toLink = await materialRequest(api().put(`/api/professor/materials/${deck.id}`).set(moduleProf.auth), {
      courseId: course.id,
      moduleId: physics.id,
      kind: 'link',
      title: 'X',
      url: 'https://a.org',
    });
    assert.equal(toLink.status, 422);

    // Admins manage any material.
    await ok(await api().delete(`/api/admin/materials/${batchNote.id}`).set(admin.auth));
    const list = await api().get(`/api/admin/materials?courseId=${course.id}`).set(admin.auth);
    assert.equal(list.status, 200);
    assert.equal(list.body.meta.total, 2);
  });
});

describe('course material as documents and images (the Documents and Images tabs of Video Upload)', () => {
  const PNG = { bytes: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]) };
  const png = { ...PNG, name: 'heart-scan.png', type: 'image/png' };
  const gif = { bytes: Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(200, 7)]), name: 'doppler.gif', type: 'image/gif' };
  const webpBytes = () => {
    const b = Buffer.alloc(64, 0);
    b.write('RIFF', 0, 'latin1');
    b.write('WEBP', 8, 'latin1');
    return b;
  };
  const webp = { bytes: webpBytes(), name: 'probe.webp', type: 'image/webp' };
  const handout = { bytes: pdfBytes('handout'), name: 'handout.pdf', type: 'application/pdf' };
  // Drafts in the other course, so no student is notified and the other suites' counts are untouched.
  const fields = (extra) => ({ courseId: otherCourse.id, isPublished: false, ...extra });
  const listed = async (query) =>
    (await ok(await api().get(`/api/admin/materials?courseId=${otherCourse.id}&${query}`).set(admin.auth))).map((m) => m.title).sort();
  const storedMaterials = async () => (await fs.readdir(path.join(env.uploads.dir, 'materials'))).length;
  let scan, docMaterial, link;

  it('uploads JPG/PNG, WebP and GIF images and documents, and lists each type on its own', async () => {
    scan = await ok(await addMaterial(admin, 'admin', fields({ title: 'Heart scan', fileType: 'image' }), png), 201);
    assert.equal(scan.kind, 'file');
    assert.equal(scan.fileType, 'image/png');
    const anim = await ok(await addMaterial(admin, 'admin', fields({ title: 'Doppler loop', fileType: 'image' }), gif), 201);
    assert.equal(anim.fileType, 'image/gif');
    const probe = await ok(await addMaterial(admin, 'admin', fields({ title: 'Probe', fileType: 'image' }), webp), 201);
    assert.equal(probe.fileType, 'image/webp');
    docMaterial = await ok(await addMaterial(admin, 'admin', fields({ title: 'Handout', fileType: 'document' }), handout), 201);
    // Course Materials uploads (no fileType) still work, and an image uploaded there is listed with the images.
    await ok(await addMaterial(admin, 'admin', fields({ title: 'Probe (from Course Materials)' }), webp), 201);
    link = await ok(await addMaterial(admin, 'admin', fields({ title: 'Reading list', url: 'https://example.org/reading' })), 201);

    assert.deepEqual(await listed('fileType=image'), ['Doppler loop', 'Heart scan', 'Probe', 'Probe (from Course Materials)']);
    assert.deepEqual(await listed('fileType=document'), ['Handout']);
    assert.deepEqual(await listed('kind=link'), ['Reading list']);
    assert.equal((await api().get('/api/admin/materials?fileType=video').set(admin.auth)).status, 422);

    const file = await api().get(`/api/admin/materials/${scan.id}/file`).set(admin.auth);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/png');
  });

  it('refuses a file of the other type, a link or no file for a tab, leaving nothing on disk', async () => {
    const before = await storedMaterials();
    const pdfAsImage = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'image' }), handout);
    assert.equal(pdfAsImage.status, 422);
    assert.match(pdfAsImage.body.error.details.file, /image/i);
    const imageAsDoc = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'document' }), png);
    assert.equal(imageAsDoc.status, 422);
    assert.ok(imageAsDoc.body.error.details.file);
    const noFile = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'image' }));
    assert.equal(noFile.status, 422);
    assert.ok(noFile.body.error.details.file);
    const linkAsDoc = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'document', kind: 'link', url: 'https://a.org' }));
    assert.equal(linkAsDoc.status, 422);
    assert.ok(linkAsDoc.body.error.details.kind);
    const fakeGif = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'image' }), {
      ...PNG,
      name: 'x.gif',
      type: 'image/gif',
    });
    assert.equal(fakeGif.status, 415);
    const svg = await addMaterial(admin, 'admin', fields({ title: 'X', fileType: 'image' }), {
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      name: 'x.svg',
      type: 'image/svg+xml',
    });
    assert.equal(svg.status, 415);
    assert.equal(await storedMaterials(), before, 'rejected uploads are removed');
  });

  it('edits and replaces an image only with an image, and deletes with the bytes', async () => {
    const edit = (m, extra, file) =>
      materialRequest(api().put(`/api/admin/materials/${m.id}`).set(admin.auth), fields({ title: m.title, ...extra }), file);
    assert.equal((await edit(scan, { fileType: 'image' }, handout)).status, 422);
    assert.equal((await edit(docMaterial, { fileType: 'image' })).status, 422, 'a document is not an image');
    assert.equal((await edit(link, { fileType: 'document', url: link.url })).status, 422, 'a link is not a document');
    const renamed = await ok(await edit(scan, { fileType: 'image', title: 'Heart scan (labelled)' }, gif));
    assert.equal(renamed.title, 'Heart scan (labelled)');
    assert.equal(renamed.fileName, 'doppler.gif');
    assert.equal(renamed.fileType, 'image/gif');

    const { rows } = await pool.query('SELECT f.storage_key FROM course_materials m JOIN files f ON f.id = m.file_id WHERE m.id = $1', [
      scan.id,
    ]);
    await ok(await api().delete(`/api/admin/materials/${scan.id}`).set(admin.auth));
    await assert.rejects(fs.access(path.join(env.uploads.dir, rows[0].storage_key)), 'file removed');
    for (const m of await ok(await api().get(`/api/admin/materials?courseId=${otherCourse.id}`).set(admin.auth))) {
      await ok(await api().delete(`/api/admin/materials/${m.id}`).set(admin.auth));
    }
    assert.deepEqual(await listed('fileType=image'), []);
  });
});

describe('professors upload videos', () => {
  const upload = (who, fields) => {
    const req = api()
      .post(`/api/${who === admin ? 'admin' : 'professor'}/videos`)
      .set(who.auth)
      .field('title', 'Lecture')
      .field('durationSeconds', '1')
      .field('isPublished', 'true')
      .attach('video', mp4Bytes(90), { filename: 'lecture.mp4', contentType: 'video/mp4' });
    for (const [k, v] of Object.entries(fields)) req.field(k, String(v));
    return req;
  };

  it('in their own module, or for their batch; not elsewhere', async () => {
    const own = await ok(await upload(moduleProf, { courseId: course.id, moduleId: physics.id }), 201);
    assert.equal(own.duration_seconds ?? own.durationSeconds, 90);
    assert.equal((await upload(moduleProf, { courseId: course.id, moduleId: obstetrics.id })).status, 422);
    assert.equal((await upload(batchProf, { courseId: course.id })).status, 422);
    const forBatch = await ok(await upload(batchProf, { courseId: course.id, batchIds: String(batch.id) }), 201);
    assert.deepEqual(
      forBatch.batches.map((b) => b.id),
      [batch.id],
    );
    assert.equal((await upload(outsider, { courseId: course.id, moduleId: physics.id })).status, 422);

    // An admin's video in Obstetrics is visible to the module professor, but not theirs to change.
    const adminVideo = await ok(await upload(admin, { courseId: course.id, moduleId: obstetrics.id }), 201);
    const patch = await api().patch(`/api/professor/videos/${adminVideo.id}/publish`).set(moduleProf.auth).send({ isPublished: false });
    assert.equal(patch.status, 403);
    await ok(await api().patch(`/api/professor/videos/${own.id}/publish`).set(moduleProf.auth).send({ isPublished: false }));
    const preview = await ok(await api().get(`/api/professor/videos/${own.id}/access`).set(moduleProf.auth));
    assert.match(preview.url, /\/api\/media\/videos\/\d+\/stream\?token=/);
    assert.equal((await api().get(`/api/professor/videos/${own.id}`).set(outsider.auth)).status, 404);
  });
});

describe('session class links', () => {
  const ZOOM = 'https://us02web.zoom.us/j/81234567890?pwd=abc';
  const links = (who, base, lessonId, body) => api().put(`/api/${base}/sessions/${lessonId}/links`).set(who.auth).send(body);

  it('lets the module professor add a class link and a recording, shown on the student’s classes', async () => {
    const res = await ok(
      await links(moduleProf, 'professor', session.id, { meetingUrl: ZOOM, recordingUrl: 'drive.google.com/file/d/rec1' }),
    );
    assert.equal(res.mode, 'online');
    assert.equal(res.platform, 'zoom');
    assert.equal(res.recording_url ?? res.recordingUrl, 'https://drive.google.com/file/d/rec1');

    const classes = await ok(await api().get(`/api/student/classes?courseId=${course.id}`).set(student.auth));
    const doppler = classes.classes.find((c) => c.key === `session-${session.id}`);
    assert.equal(doppler.mode, 'online');
    assert.equal(doppler.meetingUrl, ZOOM);
    assert.equal(doppler.recordingUrl, 'https://drive.google.com/file/d/rec1');
    const { rowCount } = await pool.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'session_links'`, [student.user.id]);
    assert.equal(rowCount, 1);
  });

  it('validates links and scope; admins may change them too; null clears', async () => {
    const bad = await links(moduleProf, 'professor', session.id, { meetingUrl: 'https://example.com/room' });
    assert.equal(bad.status, 422);
    assert.ok(bad.body.error.details.meetingUrl);
    assert.equal((await links(moduleProf, 'professor', topicLesson.id, { meetingUrl: ZOOM })).status, 422, 'topics have no class');
    assert.equal((await links(outsider, 'professor', session.id, { meetingUrl: ZOOM })).status, 404);
    assert.equal((await links(batchProf, 'professor', session.id, { meetingUrl: ZOOM })).status, 404);
    const cleared = await ok(await links(admin, 'admin', session.id, { meetingUrl: null }));
    assert.equal(cleared.mode, 'offline');
    assert.equal(cleared.recordingUrl ?? cleared.recording_url, 'https://drive.google.com/file/d/rec1', 'recording kept');
    // A session turned back into a topic loses its links.
    await ok(await api().put(`/api/admin/lessons/${session.id}`).set(admin.auth).send({ title: 'Doppler' }));
    const { rows } = await pool.query('SELECT recording_url FROM lessons WHERE id = $1', [session.id]);
    assert.equal(rows[0].recording_url, null);
    await ok(await api().put(`/api/admin/lessons/${session.id}`).set(admin.auth).send({ title: 'Doppler', weekNumber: 3 }));
  });
});

describe('admins make the changes professors make', () => {
  it('creates, edits and reviews assignments', async () => {
    const created = await ok(
      await api()
        .post('/api/admin/assignments')
        .set(admin.auth)
        .field('courseId', String(course.id))
        .field('moduleId', String(obstetrics.id))
        .field('title', 'Admin case study')
        .field('isPublished', 'true'),
      201,
    );
    assert.equal(created.can_manage ?? created.canManage, true);
    await ok(
      await api()
        .put(`/api/admin/assignments/${created.id}`)
        .set(admin.auth)
        .field('courseId', String(course.id))
        .field('moduleId', String(obstetrics.id))
        .field('title', 'Admin case study (edited)')
        .field('isPublished', 'true'),
    );
    const submitted = await api()
      .post(`/api/student/assignments/${created.id}/submissions`)
      .set(student.auth)
      .attach('file', pdfBytes('answer'), { filename: 'answer.pdf', contentType: 'application/pdf' });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    const subs = await ok(await api().get(`/api/admin/submissions?assignmentId=${created.id}`).set(admin.auth));
    const id = subs[0].id;
    await ok(await api().post(`/api/admin/submissions/${id}/start-review`).set(admin.auth));
    await ok(await api().post(`/api/admin/submissions/${id}/comments`).set(admin.auth).send({ body: 'Good structure' }), 201);
    const reviewed = await ok(await api().post(`/api/admin/submissions/${id}/review`).set(admin.auth).send({ decision: 'completed' }));
    assert.equal(reviewed.submission.status, 'completed');
    const del = await api().delete(`/api/admin/assignments/${created.id}`).set(admin.auth);
    assert.equal(del.status, 409, 'has submissions');
  });

  it('schedules and cancels online classes for any batch', async () => {
    const meeting = await ok(
      await api()
        .post('/api/admin/meetings')
        .set(admin.auth)
        .send({
          batchId: batch.id,
          title: 'Admin Q&A',
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
          startsAt: new Date(Date.now() + 48 * 3_600_000).toISOString(),
        }),
      201,
    );
    assert.equal(meeting.professor_id ?? meeting.professorId, admin.user.id);
    const students = await ok(await api().get(`/api/admin/meetings/batches/${batch.id}/students`).set(admin.auth));
    assert.deepEqual(
      students.map((s) => s.id),
      [batchStudent.user.id],
    );
    const cancelled = await ok(await api().post(`/api/admin/meetings/${meeting.id}/cancel`).set(admin.auth).send({ reason: 'Moved' }));
    assert.equal(cancelled.status, 'cancelled');
  });

  it('sets a module’s teaching status', async () => {
    const res = await ok(await api().put(`/api/admin/modules/${obstetrics.id}/status`).set(admin.auth).send({ status: 'in_progress' }));
    assert.equal(res.teaching_status ?? res.teachingStatus, 'in_progress');
    assert.equal((await api().put(`/api/admin/modules/${obstetrics.id}/status`).set(admin.auth).send({ status: 'done' })).status, 422);
  });
});

describe('module results (the mark sheet)', () => {
  const grade = (who, base, moduleId, studentId, body) =>
    api().put(`/api/${base}/modules/${moduleId}/results/${studentId}`).set(who.auth).send(body);

  it('lets the module professor grade their students; others cannot', async () => {
    const roster = await ok(await api().get(`/api/professor/modules/${physics.id}/results`).set(moduleProf.auth));
    assert.deepEqual(
      roster.students.map((s) => s.studentId),
      [student.user.id],
      'the batch student belongs to the batch professor',
    );
    const res = await ok(await grade(moduleProf, 'professor', physics.id, student.user.id, { grade: 'e', remarks: 'Resit needed' }));
    assert.equal(res.attempts[0].grade, 'E');
    assert.equal(res.attempts[0].result, 'fail');
    assert.equal((await grade(moduleProf, 'professor', obstetrics.id, student.user.id, { grade: 'A' })).status, 404);
    assert.equal((await grade(moduleProf, 'professor', physics.id, batchStudent.user.id, { grade: 'A' })).status, 404);
    assert.equal((await grade(moduleProf, 'professor', physics.id, student.user.id, { grade: 'Z' })).status, 422);
    await ok(await grade(batchProf, 'professor', physics.id, batchStudent.user.id, { grade: 'B' }));
  });

  it('records a resit only after a fail, and the student sees their results', async () => {
    const resit = await ok(
      await api()
        .post(`/api/professor/modules/${physics.id}/results/${student.user.id}/attempts`)
        .set(moduleProf.auth)
        .send({ grade: 'C' }),
      201,
    );
    assert.deepEqual(
      resit.attempts.map((a) => [a.attemptNo, a.grade]),
      [
        [2, 'C'],
        [1, 'E'],
      ],
    );
    const again = await api()
      .post(`/api/professor/modules/${physics.id}/results/${student.user.id}/attempts`)
      .set(moduleProf.auth)
      .send({ grade: 'B' });
    assert.equal(again.status, 409);
    await ok(await grade(admin, 'admin', obstetrics.id, student.user.id, { grade: 'A' }));

    const mine = await ok(await api().get('/api/student/results').set(student.auth));
    const c = mine.courses.find((x) => x.courseId === course.id);
    const byTitle = Object.fromEntries(c.modules.map((m) => [m.title, m]));
    assert.equal(byTitle.Physics.grade, 'C');
    assert.equal(byTitle.Physics.attemptNo, 2);
    assert.equal(byTitle.Obstetrics.grade, 'A');
    assert.deepEqual(c.summary, { modules: 2, graded: 2, passed: 2, failed: 0 });
    const detail = await ok(await api().get(`/api/student/courses/${course.id}`).set(student.auth));
    assert.deepEqual(detail.modules.find((m) => m.id === physics.id).result, { grade: 'C', result: 'pass', attemptNo: 2 });
  });

  it('keeps results with their module and student', async () => {
    assert.equal((await api().delete(`/api/admin/modules/${physics.id}`).set(admin.auth)).status, 409);
    const del = await api().delete(`/api/admin/students/${student.user.id}`).set(admin.auth);
    assert.equal(del.status, 409);
    assert.match(del.body.error.message, /module result/);
  });
});

describe('student documents', () => {
  const isPdf = (res) => {
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.ok(Buffer.from(res.body).subarray(0, 5).toString('latin1') === '%PDF-');
  };
  const binary = (req) =>
    req.buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('downloads an interim transcript while the course is in progress', async () => {
    const res = await binary(api().get('/api/student/transcript').set(student.auth));
    isPdf(res);
    assert.match(res.headers['content-disposition'], /^attachment; filename\*=UTF-8''MIATA-Transcript-STU\d+\.pdf$/);
    const inline = await binary(api().get(`/api/student/transcript?courseId=${course.id}&inline=true`).set(student.auth));
    isPdf(inline);
    assert.match(inline.headers['content-disposition'], /^inline/);
    assert.equal((await api().get(`/api/student/transcript?courseId=${otherCourse.id}`).set(student.auth)).status, 404);
  });

  it('withholds the certificate until the course is completed with no failed module', async () => {
    const early = await api().get(`/api/student/courses/${course.id}/certificate`).set(student.auth);
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'CERTIFICATE_NOT_AVAILABLE');
    const pending = (await ok(await api().get('/api/student/documents').set(student.auth))).certificates.find(
      (c) => c.courseId === course.id,
    );
    assert.equal(pending.available, false);
    assert.equal(pending.courseCompleted, false);
    assert.equal(pending.paymentCompleted, true, 'no fee is charged on the course');
    assert.equal(pending.issuedOn, null);

    // Joined two months ago (completion dates corrected below may not be before the joining date).
    await pool.query(
      `UPDATE course_enrolments SET status = 'completed', completed_at = now(), enrolled_at = now() - interval '60 days'
        WHERE student_id = $1 AND course_id = $2`,
      [student.user.id, course.id],
    );
    const first = await binary(api().get(`/api/student/courses/${course.id}/certificate`).set(student.auth));
    isPdf(first);
    const number = first.headers['content-disposition'].match(/MIATA-Certificate-(MIATA-C\d{4}-\d{5})\.pdf/)[1];
    const again = await binary(api().get(`/api/admin/students/${student.user.id}/certificates/${course.id}`).set(admin.auth));
    isPdf(again);
    assert.ok(again.headers['content-disposition'].includes(number), 'the same certificate number');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM activity_logs WHERE action = 'certificate.issued'`);
    assert.equal(rows[0].n, 1);

    const docs = await ok(await api().get('/api/student/documents').set(student.auth));
    const cert = docs.certificates.find((c) => c.courseId === course.id);
    assert.equal(cert.available, true);
    assert.equal(cert.certificateNumber, number);
    assert.equal(docs.transcript.interim, false);
  });

  it('withholds the certificate from the student while course fees are owed (admins may still download it)', async () => {
    await pool.query('UPDATE course_enrolments SET fee_amount = 500 WHERE student_id = $1 AND course_id = $2', [
      student.user.id,
      course.id,
    ]);
    const owed = await api().get(`/api/student/courses/${course.id}/certificate`).set(student.auth);
    assert.equal(owed.status, 409);
    assert.equal(owed.body.error.code, 'CERTIFICATE_NOT_AVAILABLE');
    assert.match(owed.body.error.message, /fees are paid in full .*500\.00 outstanding/);
    const docs = await ok(await api().get('/api/student/documents').set(student.auth));
    const cert = docs.certificates.find((c) => c.courseId === course.id);
    assert.equal(cert.available, false);
    assert.equal(cert.courseCompleted, true);
    assert.equal(cert.paymentCompleted, false);
    assert.equal(cert.feeBalance, 500);
    assert.equal(cert.feePending, 0);
    isPdf(await binary(api().get(`/api/admin/students/${student.user.id}/certificates/${course.id}`).set(admin.auth)));
    await pool.query('UPDATE course_enrolments SET fee_amount = 0 WHERE student_id = $1 AND course_id = $2', [student.user.id, course.id]);
    const paid = (await ok(await api().get('/api/student/documents').set(student.auth))).certificates.find((c) => c.courseId === course.id);
    assert.equal(paid.paymentCompleted, true);
    assert.equal(paid.available, true);
    isPdf(await binary(api().get(`/api/student/courses/${course.id}/certificate`).set(student.auth)));
  });

  it('refuses a certificate while a module’s latest result is a fail', async () => {
    await ok(await api().put(`/api/admin/modules/${obstetrics.id}/results/${student.user.id}`).set(admin.auth).send({ grade: 'F' }));
    const res = await api().get(`/api/admin/students/${student.user.id}/certificates/${course.id}`).set(admin.auth);
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /Obstetrics/);
    await ok(await api().put(`/api/admin/modules/${obstetrics.id}/results/${student.user.id}`).set(admin.auth).send({ grade: 'A' }));
  });

  describe('certificate details an admin corrects', () => {
    const detailsPath = (who, c) => `/api/admin/students/${who.user.id}/certificates/${c.id}/details`;
    const completedOn = addDays(today(), -10);

    it('prints the corrected number, name, course title and dates on the student’s certificate', async () => {
      const path = detailsPath(student, course);
      const before = await ok(await api().get(path).set(admin.auth));
      assert.equal(before.issued, true);
      assert.equal(before.editable, true);
      assert.equal(before.values.studentName, null);
      assert.equal(before.defaults.studentName, 'Asha Student');
      assert.equal(before.defaults.courseTitle, 'Postgraduate Sonography');

      const saved = await ok(
        await api()
          .put(path)
          .set(admin.auth)
          .send({
            certificateNumber: 'miata-legacy-0042',
            studentName: 'Dr. Asha K. Student',
            courseTitle: 'Postgraduate Diploma in Sonography',
            completedOn,
            issuedOn: addDays(today(), -3),
          }),
      );
      assert.deepEqual(saved.values, {
        certificateNumber: 'MIATA-LEGACY-0042',
        studentName: 'Dr. Asha K. Student',
        courseTitle: 'Postgraduate Diploma in Sonography',
        completedOn,
        issuedOn: addDays(today(), -3),
      });
      assert.equal(saved.editedByName, admin.user.full_name);
      const { rows: logs } = await pool.query(`SELECT metadata FROM activity_logs WHERE action = 'certificate.updated'`);
      assert.equal(logs.length, 1);
      assert.deepEqual(logs[0].metadata.changes.student_name, { from: null, to: 'Dr. Asha K. Student' });

      const pdf = await binary(api().get(`/api/student/courses/${course.id}/certificate`).set(student.auth));
      isPdf(pdf);
      assert.match(pdf.headers['content-disposition'], /MIATA-Certificate-MIATA-LEGACY-0042\.pdf/);
      assert.ok(pdf.body.includes(Buffer.from('Dr. Asha K. Student', 'utf16le').swap16()), 'the corrected name (PDF title)');
      assert.ok(pdf.body.includes('Postgraduate Diploma in Sonography'), 'the corrected course title (PDF subject)');
      const docs = await ok(await api().get('/api/student/documents').set(student.auth));
      const cert = docs.certificates.find((c) => c.courseId === course.id);
      assert.equal(cert.certificateNumber, 'MIATA-LEGACY-0042');
      assert.equal(cert.issuedOn, addDays(today(), -3));

      // Saving a default (or a blank) back removes the correction.
      const reset = await ok(
        await api()
          .put(path)
          .set(admin.auth)
          .send({ studentName: 'Asha Student', courseTitle: '', completedOn, issuedOn: before.defaults.issuedOn }),
      );
      assert.equal(reset.values.certificateNumber, 'MIATA-LEGACY-0042', 'a blank number keeps the current one');
      assert.equal(reset.values.studentName, null);
      assert.equal(reset.values.courseTitle, null);
      assert.equal(reset.values.issuedOn, null);
    });

    it('validates corrections and is for admins only', async () => {
      const path = detailsPath(student, course);
      const put = (body) =>
        api()
          .put(path)
          .set(admin.auth)
          .send({ completedOn, ...body });
      const fieldError = async (body, field, pattern) => {
        const res = await put(body);
        assert.equal(res.status, 422, JSON.stringify(res.body));
        assert.match(res.body.error.details[field], pattern);
      };
      await fieldError({ completedOn: addDays(today(), 1) }, 'completedOn', /future/);
      await fieldError({ completedOn: '2026-02-31' }, 'completedOn', /valid date/);
      await fieldError({ issuedOn: addDays(completedOn, -1) }, 'issuedOn', /before the completion date/);
      await fieldError({ certificateNumber: 'has spaces' }, 'certificateNumber', /letters, digits and hyphens/);
      await fieldError({ studentName: 'A' }, 'studentName', /at least 2/);

      assert.equal((await api().get(path).set(student.auth)).status, 403);
      assert.equal((await api().put(path).set(moduleProf.auth).send({ completedOn })).status, 403);

      // Not before the certificate could be issued: the batch student has not completed the course.
      const early = await ok(await api().get(detailsPath(batchStudent, course)).set(admin.auth));
      assert.equal(early.editable, false);
      assert.match(early.reason, /completed the course/);
      const refused = await api().put(detailsPath(batchStudent, course)).set(admin.auth).send({ completedOn });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.code, 'CERTIFICATE_NOT_AVAILABLE');
    });

    it('issues a certificate when its details are first saved, skipping a number already given by hand', async () => {
      await pool.query(`UPDATE course_enrolments SET status = 'completed', completed_at = now() WHERE student_id = $1 AND course_id = $2`, [
        otherStudent.user.id,
        otherCourse.id,
      ]);
      const path = detailsPath(otherStudent, otherCourse);
      const fresh = await ok(await api().get(path).set(admin.auth));
      assert.equal(fresh.issued, false);
      assert.equal(fresh.editable, true);
      assert.equal(fresh.values.certificateNumber, null);

      // Asha's certificate takes the number the sequence would generate next.
      const { rows } = await pool.query('SELECT last_value, is_called FROM course_certificate_number_seq');
      const n = rows[0].is_called ? rows[0].last_value + 1 : rows[0].last_value;
      const next = `MIATA-C${today().slice(0, 4)}-${String(n).padStart(5, '0')}`;
      await ok(await api().put(detailsPath(student, course)).set(admin.auth).send({ certificateNumber: next, completedOn }));

      const taken = await api().put(path).set(admin.auth).send({ certificateNumber: next, completedOn: today() });
      assert.equal(taken.status, 422);
      assert.match(taken.body.error.details.certificateNumber, /already used/);
      assert.equal((await ok(await api().get(path).set(admin.auth))).issued, false, 'a refused save issues nothing');

      const issued = await ok(await api().put(path).set(admin.auth).send({ studentName: 'Other C. Student', completedOn: today() }));
      assert.equal(issued.issued, true);
      assert.match(issued.values.certificateNumber, /^MIATA-C\d{4}-\d{5}$/);
      assert.notEqual(issued.values.certificateNumber, next);
      assert.equal(issued.values.studentName, 'Other C. Student');
      const { rows: issuedLogs } = await pool.query(`SELECT 1 FROM activity_logs WHERE action = 'certificate.issued' AND actor_id = $1`, [
        admin.user.id,
      ]);
      assert.equal(issuedLogs.length, 1);
    });
  });

  describe('transcript details an admin corrects', () => {
    const path = () => `/api/admin/students/${student.user.id}/transcript/details`;
    const resultLogs = async (moduleId) =>
      (await pool.query(`SELECT 1 FROM activity_logs WHERE action LIKE 'module_result.%' AND entity_id = $1`, [moduleId])).rowCount;

    it('prints the corrected name and course title, and corrects grades in the student’s results', async () => {
      const before = await ok(await api().get(path()).set(admin.auth));
      assert.equal(before.studentName, null);
      assert.equal(before.defaults.studentName, 'Asha Student');
      assert.match(before.studentCode, /^STU\d+$/);
      const c = before.courses.find((x) => x.courseId === course.id);
      assert.equal(c.courseTitle, null);
      assert.equal(c.defaultCourseTitle, 'Postgraduate Sonography');
      const physicsBefore = c.modules.find((m) => m.id === physics.id);
      assert.equal(physicsBefore.grade, 'C');
      assert.equal(physicsBefore.attemptNo, 2);
      assert.deepEqual(
        before.grades.map((g) => g.grade),
        ['A', 'B', 'C', 'D', 'E', 'F'],
      );

      const obstetricsLogs = await resultLogs(obstetrics.id);
      const saved = await ok(
        await api()
          .put(path())
          .set(admin.auth)
          .send({
            studentName: 'Dr. Asha K. Student',
            courses: [
              {
                courseId: course.id,
                courseTitle: 'Postgraduate Diploma in Sonography',
                grades: [
                  { moduleId: physics.id, grade: 'b' },
                  { moduleId: obstetrics.id, grade: 'A' },
                ],
              },
            ],
          }),
      );
      assert.equal(saved.studentName, 'Dr. Asha K. Student');
      assert.equal(saved.editedByName, admin.user.full_name);
      const sc = saved.courses.find((x) => x.courseId === course.id);
      assert.equal(sc.courseTitle, 'Postgraduate Diploma in Sonography');
      const physicsNow = sc.modules.find((m) => m.id === physics.id);
      assert.equal(physicsNow.grade, 'B');
      assert.equal(physicsNow.attemptNo, 2, 'the latest attempt is corrected, not a new one');
      assert.equal(await resultLogs(obstetrics.id), obstetricsLogs, 'an unchanged grade is not recorded again');
      const { rows: logs } = await pool.query(`SELECT metadata FROM activity_logs WHERE action = 'transcript.updated'`);
      assert.equal(logs.length, 1);
      assert.deepEqual(
        logs[0].metadata.changes.map((ch) => ch.field),
        ['student_name', 'course_title'],
      );

      const mine = await ok(await api().get('/api/student/results').set(student.auth));
      assert.equal(mine.courses.find((x) => x.courseId === course.id).modules.find((m) => m.id === physics.id).grade, 'B');
      const pdf = await binary(api().get('/api/student/transcript').set(student.auth));
      isPdf(pdf);
      assert.ok(pdf.body.includes(Buffer.from('Dr. Asha K. Student', 'utf16le').swap16()), 'the corrected name (PDF title)');
      isPdf(await binary(api().get(`/api/admin/students/${student.user.id}/transcript?courseId=${course.id}`).set(admin.auth)));

      // The defaults (or blanks) sent back remove the corrections.
      const reset = await ok(
        await api()
          .put(path())
          .set(admin.auth)
          .send({ studentName: '', courses: [{ courseId: course.id, courseTitle: 'Postgraduate Sonography', grades: [] }] }),
      );
      assert.equal(reset.studentName, null);
      assert.equal(reset.courses.find((x) => x.courseId === course.id).courseTitle, null);
    });

    it('validates corrections, refuses modules and courses outside the transcript, and is for admins only', async () => {
      const put = (body) => api().put(path()).set(admin.auth).send(body);
      const bad = await put({ courses: [{ courseId: course.id, grades: [{ moduleId: physics.id, grade: 'Z' }] }] });
      assert.equal(bad.status, 422);
      assert.match(bad.body.error.details['courses.0.grades.0.grade'], /A to F/);
      const short = await put({ studentName: 'A' });
      assert.equal(short.status, 422);
      assert.match(short.body.error.details.studentName, /at least 2/);

      const elsewhere = await createModule(admin.auth, otherCourse.id, 'Elsewhere');
      const wrongModule = await put({ courses: [{ courseId: course.id, grades: [{ moduleId: elsewhere.id, grade: 'A' }] }] });
      assert.equal(wrongModule.status, 404);
      assert.equal((await put({ courses: [{ courseId: otherCourse.id }] })).status, 404, 'not enrolled');
      assert.equal(await resultLogs(elsewhere.id), 0);

      assert.equal((await api().get(path()).set(student.auth)).status, 403);
      assert.equal((await api().put(path()).set(moduleProf.auth).send({})).status, 403);
    });
  });

  it('downloads the clinical supervision log book', async () => {
    assert.equal((await api().get('/api/student/logbook').set(batchStudent.auth)).status, 404, 'no logbook yet');
    const ws = await ok(
      await api()
        .post('/api/professor/worksheets')
        .set(batchProf.auth)
        .field('courseId', String(course.id))
        .field('batchId', String(batch.id))
        .field('title', 'Abdominal placement')
        .field('isPublished', 'true'),
      201,
    );
    await ok(
      await api()
        .post(`/api/student/worksheets/${ws.id}/entries`)
        .set(batchStudent.auth)
        .send({
          entryDate: addDays(today(), -2),
          category: 'abdominal',
          procedureType: 'Liver',
          scanCount: 5,
          durationHours: 2,
          reflection: 'Good',
        }),
      201,
    );
    const book = await binary(api().get('/api/student/logbook').set(batchStudent.auth));
    isPdf(book);
    assert.match(book.headers['content-disposition'], /MIATA-Clinical-Log-Book-STU\d+\.pdf/);
    await ok(await api().post(`/api/student/worksheets/${ws.id}/submit`).set(batchStudent.auth).send({}));
    const subs = await ok(await api().get('/api/professor/worksheet-submissions').set(batchProf.auth));
    isPdf(await binary(api().get(`/api/professor/worksheet-submissions/${subs[0].id}/pdf`).set(batchProf.auth)));
    assert.equal((await api().get(`/api/professor/worksheet-submissions/${subs[0].id}/pdf`).set(moduleProf.auth)).status, 404);
    isPdf(await binary(api().get(`/api/admin/students/${batchStudent.user.id}/logbook?worksheetId=${ws.id}`).set(admin.auth)));
    isPdf(await binary(api().get(`/api/admin/students/${batchStudent.user.id}/transcript`).set(admin.auth)));
    assert.equal((await api().get(`/api/admin/students/${moduleProf.user.id}/transcript`).set(admin.auth)).status, 404, 'not a student');
  });
});
