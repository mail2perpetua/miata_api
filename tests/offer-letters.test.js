import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { closeSmtpSink, mailFor, rejectRecipients, startSmtpSink } from './smtp-sink.js';

// Offer letters (Admin → Enquiries), conditional and unconditional: prefill, generate, PDF, e-mail with the PDF
// attached, status tracking. E-mail goes through the real nodemailer transport to a local SMTP sink.
await startSmtpSink();
const { pool } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { api, closeDatabase, resetDatabase, userWithToken } = await import('./helpers.js');
const { addDuration, offerLetterFileName } = await import('../src/modules/enquiries/offerLetter.service.js');
const { financialClauses, unconditionalParagraph, unconditionalIntroParagraph, addressLines } =
  await import('../src/modules/enquiries/offerLetter.content.js');

let admin, student, course, enquiryId;
const EMAIL = 'mohamed.muneer@example.com';
const base = (id) => `/api/admin/enquiries/${id}/offer-letters/conditional`;
const unconditionalBase = (id) => `/api/admin/enquiries/${id}/offer-letters/unconditional`;
/** Pages of a PDF (each page object is "/Type /Page"; the page tree is "/Type /Pages"). */
const pageCount = (pdf) => pdf.toString('latin1').match(/\/Type \/Page(?![s\w])/g).length;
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
/** The status of the enquiry's letters in the list: { conditional, unconditional }. */
const offerStatusesInList = async (id) => {
  const res = await api().get('/api/admin/enquiries?pageSize=100').set(admin.auth);
  return res.body.data.find((e) => e.id === id)?.offerStatuses;
};
const offerStatusInList = async (id) => (await offerStatusesInList(id))?.conditional;
const listedIds = async (query) => {
  const res = await api().get(`/api/admin/enquiries?pageSize=100&${query}`).set(admin.auth);
  return res.body.data.map((e) => e.id).sort((a, b) => a - b);
};

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  student = await userWithToken('student', { email: EMAIL });
  await pool.query(
    `UPDATE student_profiles SET address = '179, Kivulakade', city = 'Anuradhapura', country = 'Sri Lanka' WHERE user_id = $1`,
    [student.user.id],
  );
  const { rows } = await pool.query(
    `INSERT INTO courses (code, title, duration_value, duration_unit, fee_amount, start_date)
     VALUES ('PGDU', 'PG Diploma in Ultrasound', 12, 'months', 36000, '2030-10-15') RETURNING *`,
  );
  course = rows[0];
  await pool.query(
    `INSERT INTO courses (code, title, duration_value, duration_unit, fee_amount) VALUES ('CLIN', 'Clinical Training', 3, 'months', 8000)`,
  );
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
    assert.equal(
      offerLetterFileName({ letter_type: 'unconditional', reference_number: 'MIATA-2026-1002', student_name: 'Renée D’Souza' }),
      'MIATA_Unconditional_Offer_Letter_MIATA-2026-1002_Renee_D_Souza.pdf',
    );
  });

  it('states an unconditional offer without making it depend on a payment', () => {
    const intro = unconditionalIntroParagraph({ courseTitle: 'PG Diploma in Ultrasound' });
    assert.match(intro, /you have received an Unconditional Offer of Admission to the PG Diploma in Ultrasound programme\./);
    assert.doesNotMatch(intro, /become unconditional|deposit|payment/i);
  });
});

describe('conditional offer letters', () => {
  it('starts as pending, with a draft prefilled from the enquiry, the student profile and the course catalogue', async () => {
    const enquiry = await api().get(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    assert.deepEqual(enquiry.body.data.offerLetters, { conditional: null, unconditional: null });
    assert.deepEqual(await offerStatusesInList(enquiryId), { conditional: 'pending', unconditional: 'pending' });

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
    const backwards = await api()
      .put(base(enquiryId))
      .set(admin.auth)
      .send(details({ endDate: '2030-01-01' }));
    assert.deepEqual(Object.keys(backwards.body.error.details), ['endDate']);
  });

  it('cannot be sent before it is generated', async () => {
    const res = await api()
      .post(`${base(enquiryId)}/send`)
      .set(admin.auth);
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
    assert.equal(enquiry.body.data.offerLetters.conditional.status, 'generated');
    assert.equal(enquiry.body.data.offerLetters.conditional.letterType, 'conditional');
    assert.equal(enquiry.body.data.offerLetters.unconditional, null);
    assert.match(enquiry.body.data.notes[0].note, /Conditional offer letter MIATA-\d{4}-1001 generated/);

    const pdf = await api()
      .get(`${base(enquiryId)}/pdf`)
      .set(admin.auth)
      .buffer(true);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.match(
      pdf.headers['content-disposition'],
      /^inline; filename\*=UTF-8''MIATA_Offer_Letter_MIATA-\d{4}-1001_MOHAMED_MUNEER_SULAYMAN_AHAMED\.pdf$/,
    );
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pageCount(pdf.body), 6, 'the letter (3 pages) and its Annexure (3 pages)');
    const download = await api()
      .get(`${base(enquiryId)}/pdf?download=1`)
      .set(admin.auth);
    assert.match(download.headers['content-disposition'], /^attachment;/);
  });

  it('keeps the reference number and the saved details when the letter is edited', async () => {
    const res = await api()
      .put(base(enquiryId))
      .set(admin.auth)
      .send(details({ studyMode: null }));
    assert.match(res.body.data.offerLetter.referenceNumber, /-1001$/);
    assert.equal(res.body.data.offerLetter.studyMode, null);
    assert.deepEqual(res.body.data.prefilledFrom, []);
    assert.equal(res.body.data.draft.studentName, 'MOHAMED MUNEER SULAYMAN AHAMED');
  });

  it('e-mails the PDF to the enquirer and marks the letter as sent', async () => {
    const res = await api()
      .post(`${base(enquiryId)}/send`)
      .set(admin.auth);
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
    const { rows } = await pool.query(
      `SELECT sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1 AND letter_type = 'conditional'`,
      [enquiryId],
    );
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
    const edited = await api()
      .put(base(enquiryId))
      .set(admin.auth)
      .send(details({ fullPaymentDiscount: 0 }));
    assert.equal(edited.body.data.offerLetter.status, 'generated');
    assert.equal(edited.body.data.offerLetter.sentCount, 1, 'the earlier send stays on record');
    assert.match(edited.body.data.offerLetter.referenceNumber, /-1001$/);

    const { rows: before } = await pool.query(
      `SELECT sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1 AND letter_type = 'conditional'`,
      [enquiryId],
    );
    const resent = await api()
      .post(`${base(enquiryId)}/send`)
      .set(admin.auth);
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
    await api()
      .put(base(id))
      .set(admin.auth)
      .send(details({ studentName: 'Zara Khan', courseId: null }));
    rejectRecipients.add('zara.khan@example.com');
    try {
      const sent = await api()
        .post(`${base(id)}/send`)
        .set(admin.auth);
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
    const res = await api()
      .post('/api/enquiries')
      .send({ name: 'Arjun Pillai', email: 'arjun@example.com', message: 'Online class timings?' });
    const id = res.body.data.id;
    await api()
      .put(base(id))
      .set(admin.auth)
      .send(details({ studentName: 'Arjun Pillai' }));
    const results = await Promise.all(
      [1, 2].map(() =>
        api()
          .post(`${base(id)}/send`)
          .set(admin.auth),
      ),
    );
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

describe('unconditional offer letters', () => {
  /** The letter details without payment terms (the unconditional letter has none). */
  const unconditional = (fields = {}) => {
    const { depositAmount: _deposit, fullPaymentDiscount: _discount, ...rest } = details(fields);
    return rest;
  };
  const enquiryIdOf = async (email) => (await pool.query('SELECT id FROM enquiries WHERE email = $1', [email])).rows[0].id;

  it('starts from the conditional letter, without its payment terms', async () => {
    const res = await api().get(unconditionalBase(enquiryId)).set(admin.auth);
    assert.equal(res.status, 200);
    const { type, offerLetter, draft, prefilledFrom, email } = res.body.data;
    assert.equal(type, 'unconditional');
    assert.equal(offerLetter, null);
    assert.equal(draft.studentName, 'MOHAMED MUNEER SULAYMAN AHAMED', 'the details the student was offered');
    assert.deepEqual([draft.courseId, draft.startDate, draft.tuitionFee], [course.id, '2030-10-15', 36000]);
    assert.deepEqual([draft.depositAmount, draft.fullPaymentDiscount], [null, null]);
    assert.deepEqual(prefilledFrom, ['conditional offer letter']);
    assert.equal(email.subject, null);
  });

  it('is prefilled like a conditional letter when the enquiry has none', async () => {
    const res = await api()
      .post('/api/enquiries')
      .send({ name: 'Leena Joseph', email: 'leena@example.com', message: 'Admission for 2030?' });
    const draft = await api().get(unconditionalBase(res.body.data.id)).set(admin.auth);
    assert.equal(draft.body.data.draft.studentName, 'Leena Joseph');
    assert.equal(draft.body.data.draft.tuitionFee, 36000);
    assert.equal(draft.body.data.draft.depositAmount, null);
    assert.deepEqual(draft.body.data.prefilledFrom, ['enquiry', 'course catalogue']);
  });

  it('needs no deposit, and ignores payment terms sent with it', async () => {
    const invalid = await api()
      .put(unconditionalBase(enquiryId))
      .set(admin.auth)
      .send(unconditional({ endDate: '2030-01-01', tuitionFee: 0 }));
    assert.equal(invalid.status, 422);
    assert.deepEqual(Object.keys(invalid.body.error.details).sort(), ['endDate', 'tuitionFee']);

    const res = await api()
      .put(unconditionalBase(enquiryId))
      .set(admin.auth)
      .send({ ...unconditional(), depositAmount: 40000, fullPaymentDiscount: 99999 });
    assert.equal(res.status, 200);
    const letter = res.body.data.offerLetter;
    assert.equal(letter.letterType, 'unconditional');
    assert.equal(letter.status, 'generated');
    assert.deepEqual([letter.depositAmount, letter.fullPaymentDiscount], [null, null]);
    assert.match(letter.referenceNumber, /^MIATA-\d{4}-1004$/, 'its own reference number');
  });

  it('is generated next to the conditional letter, which stays as it was', async () => {
    const res = await api().put(unconditionalBase(enquiryId)).set(admin.auth).send(unconditional());
    assert.match(res.body.data.offerLetter.referenceNumber, /-1004$/, 'kept on edits');
    assert.match(res.body.data.email.subject, /^Unconditional Offer of Admission – Professional Diploma .* \(Ref\. MIATA-\d{4}-1004\)$/);
    assert.match(res.body.data.email.fileName, /^MIATA_Unconditional_Offer_Letter_MIATA-\d{4}-1004_MOHAMED_MUNEER_SULAYMAN_AHAMED\.pdf$/);
    assert.deepEqual(await offerStatusesInList(enquiryId), { conditional: 'sent', unconditional: 'generated' });

    const enquiry = await api().get(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    const { conditional, unconditional: letter } = enquiry.body.data.offerLetters;
    assert.equal(conditional.status, 'sent');
    assert.match(conditional.referenceNumber, /-1001$/);
    assert.equal(conditional.depositAmount, 10000);
    assert.equal(letter.status, 'generated');
    assert.match(enquiry.body.data.notes[0].note, /^Unconditional offer letter MIATA-\d{4}-1004 generated$/);
  });

  it('prints only the letter: no payment terms and no Annexure', async () => {
    const pdf = await api()
      .get(`${unconditionalBase(enquiryId)}/pdf`)
      .set(admin.auth)
      .buffer(true);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers['content-disposition'], /^inline; filename\*=UTF-8''MIATA_Unconditional_Offer_Letter_MIATA-\d{4}-1004_/);
    assert.equal(pageCount(pdf.body), 2, 'the 6-page conditional letter without its payment pages and Annexure');
    assert.match(pdf.body.toString('latin1'), /\(MIATA, unconditional offer, MIATA-\d{4}-1004\)/, 'the Keywords metadata');

    const conditional = await api()
      .get(`${base(enquiryId)}/pdf`)
      .set(admin.auth)
      .buffer(true);
    assert.equal(pageCount(conditional.body), 6, 'the conditional letter is unchanged');
  });

  it('is e-mailed on its own, without payment steps', async () => {
    const before = mailFor(EMAIL).length;
    const res = await api()
      .post(`${unconditionalBase(enquiryId)}/send`)
      .set(admin.auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.delivery, { status: 'sent', error: null });
    assert.equal(res.body.data.offerLetter.status, 'sent');
    assert.deepEqual(await offerStatusesInList(enquiryId), { conditional: 'sent', unconditional: 'sent' });

    const mails = mailFor(EMAIL);
    assert.equal(mails.length, before + 1);
    const mail = mails.at(-1);
    assert.match(mail.text, /Subject: =\?UTF-8\?Q\?Unconditional_Offer_of_Admission_/);
    assert.match(mail.text, /Content-Type: application\/pdf;\s+name=MIATA_Unconditional_Offer_Letter_MIATA-\d{4}-1004_MOHAMED/);
    assert.match(mail.text, /All conditions are met\./);
    assert.doesNotMatch(mail.text, /deposit|bank details|instalment/i);

    const { rows } = await pool.query(
      'SELECT letter_type, sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1 ORDER BY letter_type',
      [enquiryId],
    );
    assert.deepEqual(
      rows.map((r) => r.letter_type),
      ['conditional', 'unconditional'],
    );
    assert.notEqual(rows[0].sent_pdf_key, rows[1].sent_pdf_key);
    for (const r of rows) assert.ok(fs.existsSync(`${env.uploads.dir}/${r.sent_pdf_key}`));
  });

  it('filters the enquiries by letter type and status', async () => {
    const [zara, arjun, leena] = await Promise.all(['zara.khan@example.com', 'arjun@example.com', 'leena@example.com'].map(enquiryIdOf));
    const sorted = (...ids) => ids.sort((a, b) => a - b);
    assert.deepEqual(await listedIds('offerType=unconditional'), [enquiryId]);
    assert.deepEqual(await listedIds('offerType=unconditional&offerStatus=pending'), sorted(zara, arjun, leena));
    assert.deepEqual(await listedIds('offerType=conditional&offerStatus=sent'), sorted(enquiryId, arjun));
    assert.deepEqual(await listedIds('offerStatus=generated'), [zara]);
    assert.deepEqual(await listedIds('offerStatus=pending'), [leena]);
    assert.equal((await api().get('/api/admin/enquiries?offerType=other').set(admin.auth)).status, 422);
  });

  it('is for admins only, and only for the two letter types', async () => {
    for (const req of [
      api().get(unconditionalBase(enquiryId)),
      api().put(unconditionalBase(enquiryId)).send(unconditional()),
      api().get(`${unconditionalBase(enquiryId)}/pdf`),
      api().post(`${unconditionalBase(enquiryId)}/send`),
    ]) {
      assert.equal((await req.set(student.auth)).status, 403);
    }
    const other = `/api/admin/enquiries/${enquiryId}/offer-letters/provisional`;
    assert.equal((await api().get(other).set(admin.auth)).status, 422);
    assert.equal((await api().put(other).set(admin.auth).send(details())).status, 422);
  });

  it('deletes both letters and their stored PDFs with the enquiry', async () => {
    const { rows } = await pool.query('SELECT sent_pdf_key FROM enquiry_offer_letters WHERE enquiry_id = $1', [enquiryId]);
    assert.equal(rows.length, 2);
    const res = await api().delete(`/api/admin/enquiries/${enquiryId}`).set(admin.auth);
    assert.equal(res.status, 200);
    for (const r of rows) assert.ok(!fs.existsSync(`${env.uploads.dir}/${r.sent_pdf_key}`));
    const { rows: log } = await pool.query(`SELECT metadata FROM activity_logs WHERE action = 'enquiry.deleted' AND entity_id = $1`, [
      enquiryId,
    ]);
    assert.match(log[0].metadata.offerLetter, /-1001$/);
    assert.match(log[0].metadata.unconditionalOfferLetter, /-1004$/);
  });
});
