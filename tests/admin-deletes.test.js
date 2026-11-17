import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { api, closeDatabase, createCourse, enrol, resetDatabase, userWithToken } from './helpers.js';

// Admin View / Edit / Delete actions: deletes are refused (409, with the reason) while other people's records depend on
// the item; otherwise the item and what it owns are removed.
let admin;

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
});
after(closeDatabase);

const del = (path) => api().delete(`/api/admin${path}`).set(admin.auth);

async function addPayment(studentId, courseId) {
  const { rows: files } = await pool.query(
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, kind) VALUES ($1, 'proof.png', 'image/png', 10, 'payment_proof') RETURNING id`,
    [`payment-proofs/${studentId}-${courseId}.png`],
  );
  await pool.query(
    `INSERT INTO fee_payments (enrolment_id, amount, paid_on, proof_file_id)
     SELECT id, 1000, CURRENT_DATE, $3 FROM course_enrolments WHERE student_id = $1 AND course_id = $2`,
    [studentId, courseId, files[0].id],
  );
}

describe('deleting accounts', () => {
  it('deletes a student with no payments, submissions or completed courses, with their open enrolments', async () => {
    const student = await userWithToken('student');
    const course = await createCourse(admin.auth);
    await enrol(admin.auth, course.id, [student.user.id]);
    const res = await del(`/students/${student.user.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await api().get(`/api/admin/students/${student.user.id}`).set(admin.auth)).status, 404);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM course_enrolments WHERE student_id = $1', [student.user.id]);
    assert.equal(rows[0].n, 0);
    const log = await pool.query(`SELECT 1 FROM activity_logs WHERE action = 'student.deleted' AND entity_id = $1`, [student.user.id]);
    assert.equal(log.rowCount, 1);
  });

  it('refuses to delete a student who has made a payment, and says why', async () => {
    const student = await userWithToken('student', { fullName: 'Arun Kumar' });
    const course = await createCourse(admin.auth);
    await enrol(admin.auth, course.id, [student.user.id]);
    await addPayment(student.user.id, course.id);
    const res = await del(`/students/${student.user.id}`);
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /Arun Kumar cannot be deleted because they have 1 fee payment\. Deactivate/);
    assert.deepEqual(res.body.error.details.blockers, ['1 fee payment']);
  });

  it('refuses to delete an agent with referred students, and deletes one without', async () => {
    const agent = await userWithToken('agent');
    const student = await userWithToken('student');
    await api().put(`/api/admin/students/${student.user.id}/referral`).set(admin.auth).send({ agentId: agent.user.id });
    const refused = await del(`/agents/${agent.user.id}`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error.message, /1 referred student\. Reassign/);
    await api().put(`/api/admin/students/${student.user.id}/referral`).set(admin.auth).send({ agentId: null });
    assert.equal((await del(`/agents/${agent.user.id}`)).status, 200);
  });

  it('refuses to delete a professor who has online classes, and deletes one with only teaching assignments', async () => {
    const busy = await userWithToken('professor');
    const free = await userWithToken('professor');
    const course = await createCourse(admin.auth);
    await api().post(`/api/admin/courses/${course.id}/professors`).set(admin.auth).send({ professorId: free.user.id });
    const { rows } = await pool.query(`INSERT INTO batches (code, name) VALUES ('DEL-B1', 'Batch') RETURNING id`);
    await pool.query('INSERT INTO batch_professors (batch_id, professor_id) VALUES ($1, $2)', [rows[0].id, busy.user.id]);
    await pool.query(
      `INSERT INTO meetings (batch_id, professor_id, title, platform, meeting_url, starts_at)
       VALUES ($1, $2, 'Q&A', 'zoom', 'https://zoom.us/j/1', now() + interval '1 day')`,
      [rows[0].id, busy.user.id],
    );
    const refused = await del(`/professors/${busy.user.id}`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error.message, /1 online class\./);
    assert.equal((await del(`/professors/${free.user.id}`)).status, 200);

    // The batch with the class cannot be deleted either (online classes are part of its records).
    await pool.query('DELETE FROM batch_professors WHERE batch_id = $1', [rows[0].id]);
    const batch = await del(`/batches/${rows[0].id}`);
    assert.equal(batch.status, 409);
    assert.match(batch.body.error.message, /online classes/);
  });

  it('only deletes accounts of the role the route is for', async () => {
    const professor = await userWithToken('professor');
    assert.equal((await del(`/students/${professor.user.id}`)).status, 404);
  });
});

describe('deleting courses', () => {
  it('refuses while students are enrolled, and deletes an unused course with its curriculum', async () => {
    const used = await createCourse(admin.auth, { title: 'Used course' });
    const student = await userWithToken('student');
    await enrol(admin.auth, used.id, [student.user.id]);
    const refused = await del(`/courses/${used.id}`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error.message, /"Used course" cannot be deleted because it has 1 enrolment\. Deactivate/);

    const unused = await createCourse(admin.auth, { title: 'Draft course' });
    await api().post(`/api/admin/courses/${unused.id}/modules`).set(admin.auth).send({ title: 'Module 1' });
    assert.equal((await del(`/courses/${unused.id}`)).status, 200);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM modules WHERE course_id = $1', [unused.id]);
    assert.equal(rows[0].n, 0);
  });
});

describe('editing and deleting enquiries', () => {
  it('edits the enquirer’s details and deletes the enquiry with its notes', async () => {
    const created = await api()
      .post('/api/admin/enquiries')
      .set(admin.auth)
      .send({ name: 'Deepa', email: 'deepa@exmaple.com', message: 'Scholarships?', phone: null });
    const id = created.body.data.id;
    await api().post(`/api/admin/enquiries/${id}/notes`).set(admin.auth).send({ note: 'Called' });

    const edited = await api()
      .put(`/api/admin/enquiries/${id}`)
      .set(admin.auth)
      .send({ name: 'Deepa Narayanan', email: 'deepa@example.com', message: 'Scholarships?', phone: '+91 94440 71263' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.email, 'deepa@example.com');
    assert.equal(edited.body.data.status, 'new', 'status and timeline are untouched');

    assert.equal((await del(`/enquiries/${id}`)).status, 200);
    assert.equal((await api().get(`/api/admin/enquiries/${id}`).set(admin.auth)).status, 404);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM enquiry_notes WHERE enquiry_id = $1', [id]);
    assert.equal(rows[0].n, 0);
  });
});
