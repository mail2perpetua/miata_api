import { CERTIFICATE, ISSUER, SIGNATORIES } from '../documents.content.js';
import { C, createDocument, formatDate, hline, signatureImage } from './kit.js';

// The Professional Certificate of Course Completion: A4 landscape. MIATA's crest on the left; on the right the academy's
// name, the statement, the award and course, "upon" the student's name; the date of issue, completion date and numbers
// at the foot on the left, the signatories on the right, MIATA's notice on independently issued certificates below.

const MARGIN = 54;

/**
 * `certificate`: { certificateNumber, studentName, studentCode, courseTitle, completedOn, issuedOn } → PDF bytes.
 */
export function renderCertificatePdf(certificate) {
  const { doc, crest, finish } = createDocument({
    layout: 'landscape',
    margins: { top: MARGIN, bottom: 20, left: MARGIN, right: MARGIN },
    title: `${CERTIFICATE.title} ${CERTIFICATE.subtitle} – ${certificate.studentName}`,
    subject: `${certificate.courseTitle} (${certificate.certificateNumber})`,
  });
  const { width: W, height: H } = doc.page;

  // Frame: navy outer rule, fine gold inner rule.
  doc
    .save()
    .rect(18, 18, W - 36, H - 36)
    .lineWidth(1.4)
    .strokeColor(C.navy)
    .stroke()
    .restore();
  doc
    .save()
    .rect(25, 25, W - 50, H - 50)
    .lineWidth(0.5)
    .strokeColor(C.goldBright)
    .stroke()
    .restore();

  // Crest (left)
  const crestH = 210;
  doc.image(crest, MARGIN + 6, 70, { height: crestH });

  // Text column (right)
  const x = 300;
  const w = W - x - MARGIN - 6;
  doc
    .font('Serif-Bold')
    .fontSize(31)
    .fillColor(C.navy)
    .text(ISSUER.fullName.toUpperCase(), x, 66, { width: w, lineGap: -4, characterSpacing: 1 });
  doc.y += 12;
  doc.font('Sans').fontSize(10.2).fillColor(C.text).text(CERTIFICATE.statement, x, doc.y, { width: w, lineGap: 3 });

  doc.y += 18;
  doc.font('Serif-Bold').fontSize(30).fillColor(C.ink).text(CERTIFICATE.title.toUpperCase(), x, doc.y, { width: w, characterSpacing: 1.2 });
  doc
    .font('Serif-Italic')
    .fontSize(18)
    .fillColor(C.gold)
    .text(CERTIFICATE.subtitle, x, doc.y - 2, { width: w });
  doc.y += 6;
  doc.font('Sans-SemiBold').fontSize(13).fillColor(C.ink).text(`in ${certificate.courseTitle}`, x, doc.y, { width: w });

  doc.y += 22;
  const nameY = doc.y;
  doc
    .font('Sans-SemiBold')
    .fontSize(11)
    .fillColor(C.text)
    .text('upon', x, nameY + 12, { lineBreak: false });
  doc
    .font('Serif-Italic')
    .fontSize(30)
    .fillColor(C.navy)
    .text(certificate.studentName, x + 40, nameY, { width: w - 40, lineBreak: false, ellipsis: true });

  // Foot: issue details (left), signatories (right), notice (full width)
  const footY = H - 160;
  const leftW = 250;
  doc.font('Sans').fontSize(9).fillColor(C.text);
  doc.text(`Given under the authority of ${ISSUER.name}, Melbourne, Australia.`, x, footY, { width: leftW, lineGap: 2 });
  doc.y += 6;
  const facts = [
    ['Date of issue', formatDate(certificate.issuedOn)],
    ['Course completed', formatDate(certificate.completedOn)],
  ];
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font('Sans').fontSize(9).fillColor(C.muted).text(label, x, y, { width: 96 });
    doc
      .font('Sans-SemiBold')
      .fontSize(9)
      .fillColor(C.ink)
      .text(value, x + 96, y, { width: leftW - 96 });
    doc.y = y + 14;
  }
  doc.y += 4;
  doc
    .font('Sans-Medium')
    .fontSize(8)
    .fillColor(C.muted)
    .text(
      `Certificate No. ${certificate.certificateNumber}${certificate.studentCode ? `   ·   Student ID ${certificate.studentCode}` : ''}`,
      x,
      doc.y,
      {
        width: leftW + 60,
        lineBreak: false,
      },
    );

  // Signatories stacked on the right: signature (when configured), line, name and title under it.
  const sigX = x + leftW + 40;
  const sigW = W - MARGIN - 6 - sigX;
  let sy = footY - 30;
  for (const s of SIGNATORIES.slice(0, 2)) {
    const image = signatureImage(s.signature);
    if (image) doc.image(image, sigX, sy, { fit: [sigW, 30] });
    hline(doc, sigX, sigX + sigW, sy + 32, { color: C.goldBright, width: 0.7 });
    doc
      .font('Sans-SemiBold')
      .fontSize(8.6)
      .fillColor(C.ink)
      .text(s.name ?? s.title, sigX, sy + 36, { width: sigW, lineBreak: false, ellipsis: true });
    doc
      .font('Sans')
      .fontSize(7.8)
      .fillColor(C.muted)
      .text(s.name ? s.title : ISSUER.name, sigX, sy + 48, { width: sigW, lineBreak: false, ellipsis: true });
    sy += 56;
  }

  doc
    .font('Sans')
    .fontSize(6.2)
    .fillColor(C.faint)
    .text(CERTIFICATE.notice, MARGIN, H - 62, { width: W - MARGIN * 2, align: 'center', lineGap: 1 });

  return finish();
}
