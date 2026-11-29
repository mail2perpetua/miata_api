import { CATEGORY_LABELS, LOGBOOK } from '../documents.content.js';
import { brandMark, C, createDocument, detailsGrid, eyebrow, footers, formatDate, formatHours, hline, table } from './kit.js';

// The Clinical Supervision Log Book: A4 portrait. The student's details, then per logbook (practical worksheet) its
// placement details, Clinical Scan Log (with verifications, reflections and feedback), Specialty Summary and sign-off,
// with lines for wet-ink signatures; a grand total when there are several logbooks.

const M = { top: 50, bottom: 50, left: 46, right: 46 };

/**
 * `book`: { reference, issuedOn, student { fullName, studentCode, batchName }, logbooks [{ worksheetTitle, courseTitle,
 * moduleTitle, status, trainingSite, trainingStart, trainingEnd, clinicalSupervisor, modality, submittedAt, reviewedAt,
 * reviewerName, supervisorDesignation, notes, entries [...], summary { categories, totals }, reviews [...] }],
 * grandTotal { categories, totals } | null } → PDF bytes.
 */
export function renderLogbookPdf(book) {
  const { doc, crest, finish } = createDocument({
    margins: M,
    title: `${LOGBOOK.title} – ${book.student.fullName}`,
    subject: `${LOGBOOK.subtitle} (${book.reference})`,
  });
  const W = doc.page.width;
  const H = doc.page.height;
  const X = M.left;
  const CW = W - M.left - M.right;
  const BOTTOM = H - M.bottom;
  const runningHeader = () => {
    eyebrow(doc, `${LOGBOOK.title}  ·  ${book.student.fullName}  ·  ${book.reference}`, X, M.top - 22, { color: C.faint, size: 6 });
    doc.y = M.top;
  };
  const newPage = () => {
    doc.addPage();
    runningHeader();
  };
  const ensure = (h) => {
    if (doc.y + h > BOTTOM) newPage();
  };

  // ─── Header
  brandMark(doc, crest, { x: X, y: M.top - 18, height: 42 });
  eyebrow(doc, LOGBOOK.subtitle, X + CW - 220, M.top - 12, { size: 6.4, width: 220 });
  doc.y = M.top + 34;
  doc.font('Serif-Bold').fontSize(26).fillColor(C.navy).text(LOGBOOK.title, X, doc.y, { width: CW });
  doc.y += 6;
  const gridBottom = detailsGrid(
    doc,
    [
      ['Student', book.student.fullName],
      ['Student ID', book.student.studentCode],
      ['Batch', book.student.batchName],
      ['Logbooks', String(book.logbooks.length)],
      ['Date issued', formatDate(book.issuedOn)],
      ['Reference', book.reference],
    ],
    { x: X, y: doc.y, colWidth: CW / 2, columns: 2, labelWidth: 74 },
  );
  doc.y = gridBottom + 4;
  doc.font('Sans').fontSize(8).fillColor(C.muted).text(LOGBOOK.intro, X, doc.y, { width: CW, lineGap: 1.5 });
  doc.y += 8;
  hline(doc, X, X + CW, doc.y, { color: C.navy, width: 0.9 });
  doc.y += 12;

  const summaryTable = (summary) =>
    table(doc, {
      x: X,
      bottom: BOTTOM,
      newPage,
      columns: [
        { header: 'Specialty / examination', width: CW - 5 * 70 },
        { header: 'Entries', width: 70, align: 'right' },
        { header: 'Scans', width: 70, align: 'right' },
        { header: 'Hours', width: 70, align: 'right' },
        { header: 'Verified scans', width: 70, align: 'right' },
        { header: 'Verified hours', width: 70, align: 'right' },
      ],
      emptyText: 'No scan log entries.',
      rows: [
        ...summary.categories
          .filter((c) => c.entries > 0)
          .map((c) => ({
            cells: [
              CATEGORY_LABELS[c.category] ?? c.category,
              String(c.entries),
              String(c.scans),
              formatHours(c.hours),
              String(c.verified_scans),
              formatHours(c.verified_hours),
            ],
          })),
        ...(summary.totals.entries
          ? [
              {
                bold: true,
                fill: C.goldTint,
                cells: [
                  'Total',
                  String(summary.totals.entries),
                  String(summary.totals.scans),
                  formatHours(summary.totals.hours),
                  String(summary.totals.verified_scans),
                  formatHours(summary.totals.verified_hours),
                ],
              },
            ]
          : []),
      ],
    });

  const signatureLines = (labels) => {
    ensure(48);
    const w = (CW - 24 * (labels.length - 1)) / labels.length;
    const y = doc.y + 26;
    labels.forEach((label, i) => {
      const bx = X + i * (w + 24);
      hline(doc, bx, bx + w, y, { color: C.muted, width: 0.6 });
      doc
        .font('Sans')
        .fontSize(7)
        .fillColor(C.muted)
        .text(label, bx, y + 4, { width: w, lineBreak: false });
    });
    doc.y = y + 18;
  };

  // ─── Logbooks
  if (!book.logbooks.length) {
    doc.font('Sans-Italic').fontSize(9).fillColor(C.muted).text('No clinical logbook has been started yet.', X, doc.y);
  }
  book.logbooks.forEach((lb, index) => {
    if (index > 0) newPage();
    ensure(140);
    eyebrow(doc, `Logbook ${index + 1} of ${book.logbooks.length}  ·  ${LOGBOOK.statusLabels[lb.status] ?? lb.status}`, X, doc.y, {
      size: 6.6,
      color: lb.status === 'completed' ? C.pass : C.gold,
    });
    doc.y += 10;
    doc.font('Sans-Bold').fontSize(13).fillColor(C.ink).text(lb.worksheetTitle, X, doc.y, { width: CW });
    doc
      .font('Sans')
      .fontSize(8.2)
      .fillColor(C.muted)
      .text([lb.courseTitle, lb.moduleTitle].filter(Boolean).join('   ·   '), X, doc.y + 1, { width: CW });
    doc.y += 6;
    const period =
      lb.trainingStart || lb.trainingEnd
        ? `${formatDate(lb.trainingStart)} – ${lb.trainingEnd ? formatDate(lb.trainingEnd) : 'ongoing'}`
        : null;
    const signedOff =
      lb.status === 'completed' && lb.reviewerName
        ? `${lb.reviewerName}${lb.supervisorDesignation ? ` (${lb.supervisorDesignation})` : ''}, ${formatDate(lb.reviewedAt)}`
        : null;
    doc.y = detailsGrid(
      doc,
      [
        ['Training site', lb.trainingSite],
        ['Training period', period],
        ['Modality', lb.modality],
        ['Clinical supervisor', lb.clinicalSupervisor],
        ['Submitted', lb.submittedAt ? formatDate(lb.submittedAt) : 'Not yet'],
        ['Signed off by', signedOff ?? 'Not yet'],
      ],
      { x: X, y: doc.y, colWidth: CW / 2, columns: 2, labelWidth: 92, size: 8.2 },
    );
    doc.y += 8;

    eyebrow(doc, 'Clinical Scan Log', X, doc.y, { color: C.ink, size: 6.8 });
    doc.y += 11;
    table(doc, {
      x: X,
      bottom: BOTTOM,
      newPage,
      size: 7.4,
      emptyText: 'No scan log entries.',
      columns: [
        { header: 'Date', width: 58 },
        { header: 'Category', width: 78 },
        { header: 'Scan / procedure', width: CW - 58 - 78 - 36 - 36 - 82 - 96 },
        { header: 'Scans', width: 36, align: 'right' },
        { header: 'Hours', width: 36, align: 'right' },
        { header: 'Supervisor', width: 82 },
        { header: 'Verified', width: 96 },
      ],
      rows: lb.entries.map((e) => ({
        cells: [
          formatDate(e.entry_date, { short: true }),
          CATEGORY_LABELS[e.category] ?? e.category,
          e.procedure_type,
          String(e.scan_count),
          formatHours(e.duration_hours),
          e.supervisor_name ?? '—',
          e.verified_at
            ? { text: `${e.verified_by_name ?? 'Verified'}, ${formatDate(e.verified_at, { short: true })}`, color: C.pass }
            : { text: 'Not verified', color: C.faint },
        ],
        note:
          [e.reflection && `Reflection: ${e.reflection}`, e.supervisor_feedback && `Feedback: ${e.supervisor_feedback}`]
            .filter(Boolean)
            .join('   ·   ') || undefined,
      })),
    });
    doc.y += 12;

    ensure(80);
    eyebrow(doc, 'Specialty Summary', X, doc.y, { color: C.ink, size: 6.8 });
    doc.y += 11;
    summaryTable(lb.summary);
    doc.y += 10;

    if (lb.reviews.length) {
      ensure(40);
      eyebrow(doc, 'Review history', X, doc.y, { color: C.ink, size: 6.8 });
      doc.y += 11;
      for (const r of lb.reviews) {
        const text =
          `${formatDate(r.created_at, { short: true })} — ${r.decision === 'completed' ? 'Signed off' : 'Rework requested'} by ${r.reviewer_name}` +
          (r.decision === 'completed' ? ` (verified: ${r.verified_scans} scans, ${formatHours(r.verified_hours)} hours)` : '') +
          (r.feedback ? `: ${r.feedback}` : '');
        doc.font('Sans').fontSize(7.8);
        ensure(doc.heightOfString(text, { width: CW }) + 4);
        doc.fillColor(C.text).text(text, X, doc.y, { width: CW, lineGap: 1 });
        doc.y += 3;
      }
      doc.y += 6;
    }
    signatureLines(['Clinical supervisor (name and signature)', 'Professional registration / designation', 'Date']);
    signatureLines(['Student signature', 'Date']);
  });

  // ─── Grand total across logbooks
  if (book.grandTotal && book.logbooks.length > 1) {
    newPage();
    doc.font('Sans-Bold').fontSize(13).fillColor(C.ink).text('Specialty Summary — all logbooks', X, doc.y, { width: CW });
    doc.y += 8;
    summaryTable(book.grandTotal);
  }

  footers(doc, book.reference);
  return finish();
}
