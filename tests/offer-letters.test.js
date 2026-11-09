import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { closeSmtpSink, mailFor, rejectRecipients, startSmtpSink } from './smtp-sink.js';

// Conditional offer letters (Admin → Enquiries): prefill, generate, PDF, e-mail with the PDF attached, status tracking.
// E-mail goes through the real nodemailer transport to a local SMTP sink.
await startSmtpSink();
const { pool } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { api, closeDatabase, resetDatabase, userWithToken } = await import('./helpers.js');
const { addDuration, offerLetterFileName } = await import('../src/modules/enquiries/offerLetter.service.js');
const { financialClauses, unconditionalParagraph, addressLines } = await import('../src/modules/enquiries/offerLetter.content.js');

let admin, student, course, enquiryId;
const EMAIL = 'mohamed.muneer@example.com';
const base = (id) => `/api/admin/enquiries/${id}/offer-letter`;
const details = (fields = {}) => ({
  studentName: 'MOHAMED MUNEER SULAYMAN AHAMED',
  address: '179, Kivulakade,\nHorowpothana,\nAnuradhapura,',
  country: 'Sri Lanka',
  courseId: course.id,
  courseTitle: 'Professional Diploma in Medical Imaging (Sonography)',
  studyMode: 'On Shore (1 year, full-time)',
  startDate: '2030-10-15',
  endDate: '2031-10-15',
  currency: 'AUD',
  tuitionFee: 36000,
  depositAmount: 10000,
  fullPaymentDiscount: 6000,
  ...fields,
});
const offerStatusInList = async (id) => {
  const res = await api().get('/api/admin/enquiries?pageSize=100').set(admin.auth);
  return res.body.data.find((e) => e.id === id)?.offerStatus;
};

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  student = await userWithToken('student', { email: EMAIL });
  await pool.query(`UPDATE student_profiles SET address = '179, Kivulakade', city = 'Anuradhapura', country = 'Sri Lanka' WHERE user_id = $1`, [
    student.user.id,
  ]);
  const { rows } = await pool.query(
    `INSERT INTO courses (code, title, duration_value, duration_unit, fee_amount, start_date)
     VALUES ('PGDU', 'PG Diploma in Ultrasound', 12, 'months', 36000, '2030-10-15') RETURNING *`,
  );
  course = rows[0];
  await pool.query(`INSERT INTO courses (code, title, duration_value, duration_unit, fee_amount) VALUES ('CLIN', 'Clinical Training', 3, 'months', 8000)`);
  const res = await api()
    .post('/api/enquiries')
    .send({ name: 'Mohamed Muneer', email: EMAIL, message: 'I would like to join.', subject: 'Admission', phone: '+94 77 123 4567' });
  enquiryId = res.body.data.id;
});
after(async () => {
  await closeDatabase();
  await closeSmtpSink();
});

describe('offer letter content', () => {
  it('adds course durations by calendar month, keeping the day where it exists', () => {
    assert.equal(addDuration('2026-10-15', 12, 'months'), '2027-10-15');
    assert.equal(addDuration('2026-10-15', 1, 'years'), '2027-10-15');
    assert.equal(addDuration('2027-01-31', 1, 'months'), '2027-02-28');
    assert.equal(addDuration('2026-10-19', 26, 'weeks'), '2027-04-19');
    assert.equal(addDuration(null, 12, 'months'), null);
  });

  it('leaves out the discount wording when there is no full-payment discount', () => {
    const letter = { currency: 'AUD', tuitionFee: 36000, depositAmount: 10000, fullPaymentDiscount: 0, courseTitle: 'X' };
    const clauses = financialClauses(letter);
    assert.deepEqual(
      clauses.map((c) => c.title),
      ['Initial Deposit: AUD 10,000 (non-refundable)', 'Remaining Balance (Instalment Option): AUD 26,000'],
    );
    assert.doesNotMatch(clauses[1].text, /discount/);
    assert.doesNotMatch(unconditionalParagraph(letter), /discount/);
    assert.match(financialClauses({ ...letter, fullPaymentDiscount: 6000 })[2].text, /will therefore be AUD 30,000/);
  });

  it('prints the address one line per row and the country once', () => {
    assert.deepEqual(addressLines({ address: '12 Main St\n\n Colombo ', country: 'Sri Lanka' }), ['12 Main St', 'Colombo', 'Sri Lanka']);
    assert.deepEqual(addressLines({ address: 'Colombo\nSri Lanka.', country: 'sri lanka' }), ['Colombo', 'Sri Lanka.']);
  });

  it('names the PDF with the reference and an ASCII version of the student name', () => {
    assert.equal(
      offerLetterFileName({ reference_number: 'MIATA-2026-1001', student_name: 'Renée D’Souza' }),
      'MIATA_Offer_Letter_MIATA-2026-1001_Renee_D_Souza.pdf',
    );
  });
});

describe('conditional offer letters', () => {
  it('starts as pending, with a draft prefilled from the enquiry, the student profile and the course catalogue', async () => {
    const enquiry = await api().get(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    assert.equal(enquiry.body.data.offerLetter, null);
    assert.equal(await offerStatusInList(enquiryId), 'pending');

    const res = await api().get(base(enquiryId)).set(admin.auth);
    assert.equal(res.status, 200);
    const { draft, offerLetter, prefilledFrom, email, courses } = res.body.data;
    assert.equal(offerLetter, null);
    assert.equal(draft.studentName, 'Mohamed Muneer');
    assert.equal(draft.address, '179, Kivulakade\nAnuradhapura');
    assert.equal(draft.country, 'Sri Lanka');
    assert.equal(draft.courseId, course.id, 'the highest-fee active course by default');
    assert.deepEqual([draft.startDate, draft.endDate], ['2030-10-15', '2031-10-15']);
    assert.deepEqual([draft.currency, draft.tuitionFee, draft.depositAmount, draft.fullPaymentDiscount], ['AUD', 36000, 10000, 6000]);
    assert.deepEqual(prefilledFrom, ['enquiry', 'student profile', 'course catalogue']);
    assert.equal(email.to, EMAIL);
    assert.equal(email.configured, true);
    assert.equal(courses.length, 2);
  });

  it('validates the letter details', async () => {
    const res = await api()
      .put(base(enquiryId))
      .set(admin.auth)
      .send(details({ studentName: ' ', depositAmount: 40000, fullPaymentDiscount: 36000, startDate: '2030-02-30' }));
    assert.equal(res.status, 422);
    assert.deepEqual(Object.keys(res.body.error.details).sort(), ['depositAmount', 'fullPaymentDiscount', 'startDate', 'studentName']);
    const backwards = await api().put(base(enquiryId)).set(admin.auth).send(details({ endDate: '2030-01-01' }));
    assert.deepEqual(Object.keys(backwards.body.error.details), ['endDate']);
  });

  it('cannot be sent before it is generated', async () => {
    const res = await api().post(`${base(enquiryId)}/send`).set(admin.auth);
    assert.equal(res.status, 409);
  });

  it('generates the letter with a reference number, a timeline note and a PDF preview', async () => {
    const res = await api().put(base(enquiryId)).set(admin.auth).send(details());
    assert.equal(res.status, 200);
    const letter = res.body.data.offerLetter;
    assert.equal(letter.status, 'generated');
    assert.match(letter.referenceNumber, /^MIATA-\d{4}-1001$/);
    assert.equal(letter.tuitionFee, 36000);
    assert.equal(letter.sentPdfKey, undefined, 'storage keys stay internal');
    assert.match(res.body.data.email.subject, /Conditional Offer of Admission – Professional Diploma .* \(Ref\. MIATA-\d{4}-1001\)/);
    assert.equal(await offerStatusInList(enquiryId), 'generated');

    const enquiry = await api().get(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    assert.equal(enquiry.body.data.offerLetter.status, 'generated');
    assert.match(enquiry.body.data.notes[0].note, /Conditional offer letter MIATA-\d{4}-1001 generated/);

    const pdf = await api().get(`${base(enquiryId)}/pdf`).set(admin.auth).buffer(true);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.match(pdf.headers['content-disposition'], /^inline; filename\*=UTF-8''MIATA_Offer_Letter_MIATA-\d{4}-1001_MOHAMED_MUNEER_SULAYMAN_AHAMED\.pdf$/);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    const download = await api().get(`${base(enquiryId)}/pdf?download=1`).set(admin.auth);
    assert.match(download.headers['content-disposition'], /^attachment;/);
  });

  it('keeps the reference number and the saved details when the letter is edited', async () => {
    const res = await api().put(base(enquiryId)).set(admin.auth).send(details({ studyMode: null }));
    assert.match(res.body.data.offerLetter.referenceNumber, /-1001$/);
    assert.equal(res.body.data.offerLetter.studyMode, null);
    assert.deepEqual(res.body.data.prefilledFrom, []);
    assert.equal(res.body.data.draft.studentName, 'MOHAMED MUNEER SULAYMAN AHAMED');
  });

  it('e-mails the PDF to the enquirer and marks the letter as sent', async () => {
    const res = await api().post(`${base(enquiryId)}/send`).set(admin.auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.delivery, { status: 'sent', error: null });
    const letter = res.body.data.offerLetter;
    assert.equal(letter.status, 'sent');
    assert.equal(letter.emailStatus, 'sent');
    assert.equal(letter.sentTo, EMAIL);
    assert.equal(letter.sentCount, 1);
    assert.ok(letter.sentAt);
    assert.equal(await offerStatusInList(enquiryId), 'sent');

    const mails = mailFor(EMAIL);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /Subject: =\?UTF-8\?Q\?Conditional_Offer_of_Admission_/);
    assert.match(mails[0].text, /Reply-To: info@miataedu\.org/);
    assert.match(mails[0].text, /Content-Type: application\/pdf;\s+name=MIATA_Offer_Letter_MIATA-\d{4}-1001_MOHAMED/);
    assert.match(mails[0].text, /Pay the initial deposit of AUD 10,000 within 14 days/);
    assert.match(mails[0].raw, /JVBERi0/, 'the attachment is a PDF (base64 of "%PDF-")');

    // The exact PDF that was sent is kept, and served while the letter stays "sent".
    const { rows } = await pool.query('SELECT sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1', [enquiryId]);
    assert.match(rows[0].sent_pdf_key, /^offer-letters\/[0-9a-f-]{36}\.pdf$/);
    assert.ok(fs.existsSync(`${env.uploads.dir}/${rows[0].sent_pdf_key}`));

    const enquiry = await api().get(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    assert.match(enquiry.body.data.notes[0].note, new RegExp(`e-mailed to ${EMAIL.replace('.', '\\.')}`));
    const filtered = await api().get('/api/admin/enquiries?offerStatus=sent').set(admin.auth);
    assert.deepEqual(
      filtered.body.data.map((e) => e.id),
      [enquiryId],
    );
  });

  it('goes back to generated when a sent letter is changed, and can be sent again', async () => {
    const edited = await api().put(base(enquiryId)).set(admin.auth).send(details({ fullPaymentDiscount: 0 }));
    assert.equal(edited.body.data.offerLetter.status, 'generated');
    assert.equal(edited.body.data.offerLetter.sentCount, 1, 'the earlier send stays on record');
    assert.match(edited.body.data.offerLetter.referenceNumber, /-1001$/);

    const { rows: before } = await pool.query('SELECT sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1', [enquiryId]);
    const resent = await api().post(`${base(enquiryId)}/send`).set(admin.auth);
    assert.equal(resent.body.data.offerLetter.status, 'sent');
    assert.equal(resent.body.data.offerLetter.sentCount, 2);
    assert.equal(mailFor(EMAIL).length, 2);
    assert.doesNotMatch(mailFor(EMAIL)[1].text, /instant AUD 6,000 discount/);
    assert.ok(!fs.existsSync(`${env.uploads.dir}/${before[0].sent_pdf_key}`), 'the superseded copy is removed');
  });

  it('records a failed delivery without marking the letter as sent', async () => {
    const res = await api()
      .post('/api/enquiries')
      .send({ name: 'Zara Khan', email: 'zara.khan@example.com', message: 'Can international students join?' });
    const id = res.body.data.id;
    await api().put(base(id)).set(admin.auth).send(details({ studentName: 'Zara Khan', courseId: null }));
    rejectRecipients.add('zara.khan@example.com');
    try {
      const sent = await api().post(`${base(id)}/send`).set(admin.auth);
      assert.equal(sent.status, 200);
      assert.equal(sent.body.data.delivery.status, 'failed');
      assert.equal(sent.body.data.offerLetter.status, 'generated');
      assert.equal(sent.body.data.offerLetter.emailStatus, 'failed');
      assert.ok(sent.body.data.offerLetter.emailError);
      assert.equal(await offerStatusInList(id), 'generated');
    } finally {
      rejectRecipients.delete('zara.khan@example.com');
    }
    assert.match((await api().get(base(id)).set(admin.auth)).body.data.offerLetter.referenceNumber, /-1002$/);
  });

  it('sends only once when Send is clicked twice', async () => {
    const res = await api().post('/api/enquiries').send({ name: 'Arjun Pillai', email: 'arjun@example.com', message: 'Online class timings?' });
    const id = res.body.data.id;
    await api().put(base(id)).set(admin.auth).send(details({ studentName: 'Arjun Pillai' }));
    const results = await Promise.all([1, 2].map(() => api().post(`${base(id)}/send`).set(admin.auth)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(mailFor('arjun@example.com').length, 1);
  });

  it('is for admins only', async () => {
    for (const req of [
      api().get(base(enquiryId)),
      api().put(base(enquiryId)).send(details()),
      api().get(`${base(enquiryId)}/pdf`),
      api().post(`${base(enquiryId)}/send`),
    ]) {
      assert.equal((await req.set(student.auth)).status, 403);
    }
    assert.equal((await api().get(base(999999)).set(admin.auth)).status, 404);
  });
});
