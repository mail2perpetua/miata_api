import { GRADES } from '../../results/results.constants.js';
import { ISSUER, SIGNATORIES, TRANSCRIPT } from '../documents.content.js';
import { brandMark, C, createDocument, detailsGrid, eyebrow, footers, formatDate, hline, signatureBlocks, table } from './kit.js';

// The academic transcript (mark sheet): A4 landscape. A header with MIATA's crest and the student's details; per course
// its status and a table of its modules — attempt, grade and result of the latest attempt; the grade key, the date of
// issue and the signatories; then a page describing MIATA's programmes, assessment and certification.

const M = { top: 40, bottom: 48, left: 44, right: 44 };
const RESULT = { pass: 'Pass', fail: 'Fail' };
const STATUS = { active: 'In progress', completed: 'Completed', suspended: 'Suspended' };

/**
 * `transcript`: { reference, issuedOn, student { fullName, studentCode, dateOfBirth, email, batchName },
 * courses [{ courseTitle, courseCode, enrolmentStatus, enrolledAt, completedAt, startDate, endDate, batchName,
 * certificateNumber, modules [{ number, title, attemptNo, grade, result, recordedAt }], summary }] } → PDF bytes.
 */
export function renderTranscriptPdf(transcript) {
  const { doc, crest, finish } = createDocument({
    layout: 'landscape',
    margins: M,
    title: `${TRANSCRIPT.title} – ${transcript.student.fullName}`,
    subject: `${TRANSCRIPT.subtitle} (${transcript.reference})`,
  });
  const W = doc.page.width;
  const H = doc.page.height;
  const X = M.left;
  const CW = W - M.left - M.right;
  const BOTTOM = H - M.bottom;
  const newPage = () => {
    doc.addPage();
    runningHeader();
  };
  const runningHeader = () => {
    eyebrow(doc, `${TRANSCRIPT.title}  ·  ${transcript.student.fullName}  ·  ${transcript.reference}`, X, M.top - 14, {
      color: C.faint,
      size: 6,
    });
    doc.y = M.top + 4;
  };

  // ─── Header
  doc
    .font('Sans')
    .fontSize(7.6)
    .fillColor(C.muted)
    .text(`Contact: ${ISSUER.email}`, X, M.top - 16, { width: CW, align: 'right', lineBreak: false });
  brandMark(doc, crest, { x: X + CW, y: M.top, height: 44, align: 'right' });
  eyebrow(doc, ISSUER.name, X, M.top + 2, { size: 6.8, spacing: 2 });
  doc
    .font('Sans-Bold')
    .fontSize(17)
    .fillColor(C.navy)
    .text(`${TRANSCRIPT.title.toUpperCase()}: ${TRANSCRIPT.subtitle.toUpperCase()}`, X, M.top + 14, { width: CW - 250 });

  const { student } = transcript;
  const gridTop = Math.max(doc.y + 10, M.top + 56);
  const gridBottom = detailsGrid(
    doc,
    [
      ['Name of student', student.fullName],
      ['Student ID', student.studentCode],
      ['Batch', student.batchName],
      ['Date of birth', student.dateOfBirth ? formatDate(student.dateOfBirth) : null],
      ['Date issued', formatDate(transcript.issuedOn)],
      ['Reference', transcript.reference],
    ],
    { x: X, y: gridTop, colWidth: CW / 2, columns: 2, labelWidth: 100 },
  );
  doc.y = gridBottom + 6;
  hline(doc, X, X + CW, doc.y, { color: C.navy, width: 0.9 });
  doc.y += 10;

  if (transcript.courses.some((c) => c.enrolmentStatus !== 'completed')) {
    const y = doc.y;
    doc.font('Sans-SemiBold').fontSize(8);
    const h = doc.heightOfString(TRANSCRIPT.interim, { width: CW - 20 }) + 10;
    doc.save().rect(X, y, CW, h).fill(C.goldTint).restore();
    doc.fillColor(C.gold).text(TRANSCRIPT.interim, X + 10, y + 5, { width: CW - 20 });
    doc.y = y + h + 10;
  }

  // ─── Courses
  const columns = [
    { header: 'No.', width: 40 },
    { header: 'Module', width: CW - 40 - 60 - 52 - 110 - 70 - 96 },
    { header: 'Attempt', width: 60, align: 'center' },
    { header: 'Grade', width: 52, align: 'center' },
    { header: 'Grade description', width: 110 },
    { header: 'Result', width: 70 },
    { header: 'Date recorded', width: 96 },
  ];
  if (!transcript.courses.length) {
    doc.font('Sans-Italic').fontSize(9).fillColor(C.muted).text('No course enrolments are recorded for this student.', X, doc.y);
    doc.y += 10;
  }
  for (const course of transcript.courses) {
    if (doc.y + 90 > BOTTOM) newPage();
    doc
      .font('Sans-Bold')
      .fontSize(11)
      .fillColor(C.ink)
      .text(`${course.courseTitle}${course.courseCode ? `  (${course.courseCode})` : ''}`, X, doc.y, { width: CW });
    const facts = [
      `Status: ${course.enrolmentStatus === 'completed' ? `Completed on ${formatDate(course.completedAt)}` : (STATUS[course.enrolmentStatus] ?? course.enrolmentStatus)}`,
      `Enrolled: ${formatDate(course.enrolledAt)}`,
      course.startDate ? `Study period: ${formatDate(course.startDate)} – ${course.endDate ? formatDate(course.endDate) : 'open'}` : null,
      course.batchName ? `Batch: ${course.batchName}` : null,
    ].filter(Boolean);
    doc
      .font('Sans')
      .fontSize(8.2)
      .fillColor(C.muted)
      .text(facts.join('   ·   '), X, doc.y + 2, { width: CW });
    doc.y += 6;
    table(doc, {
      x: X,
      columns,
      bottom: BOTTOM,
      newPage,
      emptyText: 'This course has no modules.',
      rows: course.modules.map((m) => ({
        cells: [
          String(m.number),
          m.title,
          m.attemptNo ? String(m.attemptNo) : '—',
          { text: m.grade ?? '—', font: 'Sans-Bold' },
          m.grade ? (GRADES.find((g) => g.grade === m.grade)?.label ?? '') : 'Not yet graded',
          m.result ? { text: RESULT[m.result], font: 'Sans-SemiBold', color: m.result === 'pass' ? C.pass : C.fail } : '—',
          m.recordedAt ? formatDate(m.recordedAt, { short: true }) : '—',
        ],
      })),
    });
    const s = course.summary;
    const outcome = [
      `Modules: ${s.modules}`,
      `Graded: ${s.graded}`,
      `Passed: ${s.passed}`,
      `Failed: ${s.failed}`,
      course.certificateNumber ? `Professional Certificate of Course Completion No. ${course.certificateNumber}` : null,
    ].filter(Boolean);
    doc
      .font('Sans-SemiBold')
      .fontSize(8.2)
      .fillColor(C.ink)
      .text(outcome.join('   ·   '), X, doc.y + 5, { width: CW });
    doc.y += 16;
  }

  // ─── Key, date issued, signatories
  if (doc.y + 150 > BOTTOM) newPage();
  const keyY = doc.y + 4;
  eyebrow(doc, 'Grades', X, keyY, { color: C.ink, size: 6.8 });
  GRADES.forEach((g, i) => {
    const y = keyY + 12 + i * 11;
    doc.font('Sans-Bold').fontSize(7.8).fillColor(C.ink).text(`${g.grade}:`, X, y, { lineBreak: false });
    doc
      .font('Sans')
      .fontSize(7.8)
      .fillColor(C.text)
      .text(`${g.label} (${RESULT[g.result]})`, X + 14, y, { lineBreak: false });
  });
  const kx = X + 200;
  eyebrow(doc, 'Key', kx, keyY, { color: C.ink, size: 6.8 });
  TRANSCRIPT.resultKey.forEach(([term, meaning], i) => {
    const y = keyY + 12 + i * 11;
    doc.font('Sans-Bold').fontSize(7.8).fillColor(C.ink).text(`${term}:`, kx, y, { lineBreak: false });
    doc
      .font('Sans')
      .fontSize(7.8)
      .fillColor(C.text)
      .text(meaning, kx + 46, y, { lineBreak: false });
  });
  const keyBottom = keyY + 12 + Math.max(GRADES.length, TRANSCRIPT.resultKey.length) * 11;
  const sigW = 180;
  signatureBlocks(doc, SIGNATORIES.slice(0, 2), { x: X + CW - SIGNATORIES.slice(0, 2).length * (sigW + 24) + 24, y: keyY, width: sigW });
  doc
    .font('Sans-Bold')
    .fontSize(9)
    .fillColor(C.ink)
    .text(`Date issued: ${formatDate(transcript.issuedOn)}`, X, keyBottom + 14);

  // ─── Description of the programme
  doc.addPage();
  runningHeader();
  doc
    .font('Sans-Bold')
    .fontSize(17)
    .fillColor(C.navy)
    .text(`DESCRIPTION OF ${ISSUER.fullName.toUpperCase()} PROGRAMMES`, X, doc.y, { width: CW });
  doc.y += 10;
  const top = doc.y;
  const gap = 28;
  const colW = (CW - gap) / 2;
  let col = 0;
  let y = top;
  for (const section of TRANSCRIPT.description) {
    doc.font('Sans').fontSize(8.6);
    const needed = 18 + section.paragraphs.reduce((n, p) => n + doc.heightOfString(p, { width: colW, lineGap: 2 }) + 6, 0);
    if (y + needed > BOTTOM && col === 0) {
      col = 1;
      y = top;
    }
    const cx = X + col * (colW + gap);
    doc.font('Sans-Bold').fontSize(10).fillColor(C.ink).text(section.heading.toUpperCase(), cx, y, { width: colW });
    y = doc.y + 4;
    for (const p of section.paragraphs) {
      doc.font('Sans').fontSize(8.6).fillColor(C.text).text(p, cx, y, { width: colW, align: 'justify', lineGap: 2 });
      y = doc.y + 6;
    }
    y += 8;
  }

  footers(doc, transcript.reference);
  return finish();
}
