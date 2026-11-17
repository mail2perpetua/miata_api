import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { closeSmtpSink, mailFor, startSmtpSink } from './smtp-sink.js';

// Online applications: the website's Apply Now form (details + documents) and Students → Online Applications.
await startSmtpSink();
const { pool } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { api, closeDatabase, createCourse, pdfBytes, resetDatabase, userWithToken } = await import('./helpers.js');

let admin, agent, existingStudent;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const details = {
  fullName: 'Priya Sharma',
  email: 'priya.sharma@example.com',
  phone: '+91 99278 29520',
  country: 'India',
  agentName: '',
  agentContact: '',
  studyMode: 'on_shore',
  statement: 'I am a radiographer with three years of clinical experience and want to become an ARDMS-certified sonographer.',
  acceptTerms: 'true',
};
const DOCS = {
  degreeCertificates: [['degree.pdf', pdfBytes('degree')]],
  transcripts: [
    ['transcript-1.pdf', pdfBytes('t1')],
    ['transcript-2.png', PNG],
  ],
  passport: [['passport.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)])]],
  cv: [['cv.pdf', pdfBytes('cv')]],
  englishProficiency: [['ielts.pdf', pdfBytes('ielts')]],
  referenceLetters: [['reference.pdf', pdfBytes('ref')]],
};

/** POST the Apply Now form as multipart. `docs` maps field → [[filename, bytes]]. */
function apply(fields = {}, docs = DOCS) {
  const req = api().post('/api/applications');
  for (const [k, v] of Object.entries({ ...details, ...fields })) if (v !== undefined) req.field(k, v);
  for (const [field, files] of Object.entries(docs)) for (const [name, bytes] of files) req.attach(field, bytes, name);
  return req;
}
const storedApplicationFiles = () => fs.readdirSync(path.join(env.uploads.dir, 'applications'));

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  agent = await userWithToken('agent', { email: 'ramesh.agent@example.com', fullName: 'Ramesh Kumar' });
  existingStudent = await userWithToken('student', { email: 'already.student@example.com' });
});
after(async () => {
  await closeDatabase();
  await closeSmtpSink();
});

describe('Apply Now form', () => {
  it('stores the application with its documents, notifies admins and acknowledges the applicant', async () => {
    const res = await apply();
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.data.referenceNumber, /^APP-\d{4}-1001$/);
    const { rows } = await pool.query('SELECT * FROM online_applications WHERE id = $1', [res.body.data.id]);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].study_mode, 'on_shore');
    assert.ok(rows[0].terms_accepted_at);
    const docs = await pool.query(
      `SELECT d.category, f.kind, f.mime_type FROM application_documents d JOIN files f ON f.id = d.file_id WHERE d.application_id = $1 ORDER BY d.id`,
      [res.body.data.id],
    );
    assert.deepEqual(
      docs.rows.map((d) => d.category),
      ['degree_certificate', 'transcript', 'transcript', 'passport', 'cv', 'english_proficiency', 'reference_letter'],
    );
    assert.ok(docs.rows.every((d) => d.kind === 'application_document'));
    assert.equal(storedApplicationFiles().length, 7);

    const notes = await api().get('/api/notifications').set(admin.auth);
    assert.ok(notes.body.data.some((n) => n.type === 'application_received'));
    for (let i = 0; i < 50 && !mailFor(details.email).length; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(mailFor(details.email).length, 1);
    assert.match(mailFor(details.email)[0].text, /APP-\d{4}-1001/);
  });

  it('needs only full name, e-mail, phone and country: mode of study, statement and documents are optional', async () => {
    const before = storedApplicationFiles().length;
    const res = await apply({ email: 'minimal.applicant@example.com', studyMode: '', statement: '' }, {});
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { rows } = await pool.query('SELECT study_mode, statement FROM online_applications WHERE id = $1', [res.body.data.id]);
    assert.deepEqual(rows[0], { study_mode: null, statement: null });
    assert.equal(storedApplicationFiles().length, before);

    const one = await api().get(`/api/admin/applications/${res.body.data.id}`).set(admin.auth);
    assert.equal(one.body.data.studyModeLabel, null);
    assert.deepEqual(one.body.data.documents, []);
    await api().delete(`/api/admin/applications/${res.body.data.id}`).set(admin.auth);
  });

  it('validates the applicant details and the terms, and keeps nothing on disk when refused', async () => {
    const before = storedApplicationFiles().length;
    const res = await apply({
      fullName: '',
      email: 'nope',
      phone: '',
      country: '',
      studyMode: 'part_time',
      statement: '',
      acceptTerms: 'false',
    });
    assert.equal(res.status, 422);
    assert.deepEqual(Object.keys(res.body.error.details).sort(), ['acceptTerms', 'country', 'email', 'fullName', 'phone', 'studyMode']);
    assert.equal(storedApplicationFiles().length, before);
  });

  it('refuses files whose content does not match their type, and too many files for a document', async () => {
    const before = storedApplicationFiles().length;
    const fake = await apply({}, { ...DOCS, cv: [['cv.pdf', Buffer.from('MZ this is not a pdf')]] });
    assert.equal(fake.status, 415);
    const exe = await apply({}, { ...DOCS, cv: [['cv.exe', Buffer.from('MZ')]] });
    assert.equal(exe.status, 415);
    const many = await apply(
      {},
      {
        ...DOCS,
        cv: [
          ['cv1.pdf', pdfBytes()],
          ['cv2.pdf', pdfBytes()],
        ],
      },
    );
    assert.equal(many.status, 400);
    assert.deepEqual(Object.keys(many.body.error.details), ['cv']);
    assert.equal(storedApplicationFiles().length, before);
  });
});

describe('Students → Online Applications', () => {
  let applicationId;

  it('lists and counts applications for review, with documents to view', async () => {
    const res = await apply({
      fullName: 'Kevin DSouza',
      email: 'kevin@example.com',
      agentName: 'Ramesh Kumar',
      agentContact: agent.user.email,
    });
    applicationId = res.body.data.id;
    const list = await api().get('/api/admin/applications?status=pending&search=kevin').set(admin.auth);
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].documentCount, 7);
    const counts = await api().get('/api/admin/applications/counts').set(admin.auth);
    assert.equal(counts.body.data.pending, 2);

    const one = await api().get(`/api/admin/applications/${applicationId}`).set(admin.auth);
    assert.equal(one.body.data.studyModeLabel, 'On Shore (1 year, full-time)');
    assert.equal(one.body.data.documents.length, 7);
    assert.equal(one.body.data.existingAccount, null);
    assert.equal(one.body.data.matchedAgent.id, agent.user.id, 'the agent named on the form is recognised');

    const doc = one.body.data.documents.find((d) => d.category === 'cv');
    const file = await api().get(`/api/admin/applications/${applicationId}/documents/${doc.id}`).set(admin.auth).buffer(true);
    assert.equal(file.headers['content-type'], 'application/pdf');
    assert.match(file.headers['content-disposition'], /^inline;/);
    const download = await api().get(`/api/admin/applications/${applicationId}/documents/${doc.id}?download=1`).set(admin.auth);
    assert.match(download.headers['content-disposition'], /^attachment;/);
  });

  it('lets an admin correct the details of a pending application', async () => {
    const res = await api()
      .put(`/api/admin/applications/${applicationId}`)
      .set(admin.auth)
      .send({
        ...details,
        fullName: 'Kevin D’Souza',
        email: 'kevin.dsouza@example.com',
        agentName: 'Ramesh Kumar',
        agentContact: agent.user.email,
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.fullName, 'Kevin D’Souza');
  });

  it('approving adds the applicant to the student list, with courses and the referring agent', async () => {
    const course = await createCourse(admin.auth, { title: 'PG Diploma in Ultrasound' });
    const res = await api()
      .post(`/api/admin/applications/${applicationId}/approve`)
      .set(admin.auth)
      .send({ courseIds: [course.id], agentId: agent.user.id, note: 'Documents verified' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const app = res.body.data;
    assert.equal(app.status, 'approved');
    assert.ok(app.studentId);
    assert.match(app.studentCode, /^STU\d+$/);
    assert.equal(app.reviewNote, 'Documents verified');
    assert.equal(app.welcomeEmail.status, 'sent');
    assert.equal(mailFor('kevin.dsouza@example.com').filter((m) => /set your password/i.test(m.text)).length, 1);

    const student = await api().get(`/api/admin/students/${app.studentId}`).set(admin.auth);
    assert.equal(student.body.data.fullName, 'Kevin D’Souza');
    assert.equal(student.body.data.profile.country, 'India');
    assert.equal(student.body.data.enrolments.length, 1);
    assert.equal(student.body.data.referral.agentId, agent.user.id);

    // It stays listed, as approved, with its student.
    const list = await api().get('/api/admin/applications?status=approved').set(admin.auth);
    assert.deepEqual(
      list.body.data.map((a) => [a.id, a.studentId]),
      [[applicationId, app.studentId]],
    );
  });

  it('keeps approved applications as approved', async () => {
    for (const req of [
      api().post(`/api/admin/applications/${applicationId}/approve`).send({}),
      api().post(`/api/admin/applications/${applicationId}/reject`).send({}),
      api().put(`/api/admin/applications/${applicationId}`).send(details),
    ]) {
      assert.equal((await req.set(admin.auth)).status, 409);
    }
  });

  it('links an applicant who already has a student account instead of creating a second one', async () => {
    const res = await apply({ email: existingStudent.user.email });
    const approved = await api().post(`/api/admin/applications/${res.body.data.id}/approve`).set(admin.auth).send({});
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.studentId, existingStudent.user.id);
    assert.equal(approved.body.data.linkedExistingStudent, true);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM users WHERE lower(email) = $1`, [existingStudent.user.email]);
    assert.equal(rows[0].n, 1);
  });

  it('cannot approve an e-mail that belongs to another kind of account', async () => {
    const res = await apply({ email: agent.user.email });
    const approved = await api().post(`/api/admin/applications/${res.body.data.id}/approve`).set(admin.auth).send({});
    assert.equal(approved.status, 409);
    assert.match(approved.body.error.message, /agent account/);
  });

  it('rejects with a note, and a rejected application can still be approved later', async () => {
    const res = await apply({ email: 'zara.khan@example.com', fullName: 'Zara Khan' });
    const id = res.body.data.id;
    const rejected = await api().post(`/api/admin/applications/${id}/reject`).set(admin.auth).send({ note: 'Transcripts missing a page' });
    assert.equal(rejected.body.data.status, 'rejected');
    assert.equal(rejected.body.data.reviewNote, 'Transcripts missing a page');
    const approved = await api().post(`/api/admin/applications/${id}/approve`).set(admin.auth).send({});
    assert.equal(approved.body.data.status, 'approved');
  });

  it('deletes an application and its documents', async () => {
    const res = await apply({ email: 'spam@example.com' });
    const id = res.body.data.id;
    const before = storedApplicationFiles().length;
    const deleted = await api().delete(`/api/admin/applications/${id}`).set(admin.auth);
    assert.equal(deleted.status, 200);
    assert.equal(storedApplicationFiles().length, before - 7);
    assert.equal((await api().get(`/api/admin/applications/${id}`).set(admin.auth)).status, 404);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM files f WHERE kind = 'application_document' AND NOT EXISTS
                                         (SELECT 1 FROM application_documents d WHERE d.file_id = f.id)`);
    assert.equal(rows[0].n, 0, 'no orphaned file records');
  });

  it('is for admins only', async () => {
    for (const req of [
      api().get('/api/admin/applications'),
      api().get(`/api/admin/applications/${applicationId}`),
      api().post(`/api/admin/applications/${applicationId}/approve`).send({}),
      api().delete(`/api/admin/applications/${applicationId}`),
    ]) {
      assert.equal((await req.set(existingStudent.auth)).status, 403);
    }
  });
});
