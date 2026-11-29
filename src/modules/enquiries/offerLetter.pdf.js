import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import {
  ANNEXURE,
  ANNEXURE_REFERENCE_PARAGRAPHS,
  BANK_DETAILS,
  CLOSING_PARAGRAPHS,
  CONDITIONS_MET,
  INSTITUTION,
  PAYMENT_NOTES,
  PAYMENT_WINDOW,
  SIGNATORY,
  addressLines,
  feeFigures,
  financialClauses,
  formatLetterDate,
  introParagraph,
  isUnconditional,
  unconditionalIntroParagraph,
  unconditionalParagraph,
} from './offerLetter.content.js';

// Renders a Letter of Offer as an A4 PDF (pdfkit, no browser needed): the Conditional letter (`letter.type`
// 'conditional') or the Unconditional one, which has the same design without the payment terms and the Annexure. The same
// function produces the admin preview, the e-mail attachment and downloads, so what the admin previews is exactly what
// the student receives.
//
// Assets (assets/offer-letter): the MIATA crest, the signatory's signature and two OFL fonts — Cormorant Garamond
// (display) and Plus Jakarta Sans (text, as in the portals). pdfkit embeds only the glyphs a letter uses.

const ASSETS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../assets/offer-letter');
const FONT_FILES = {
  'Serif-Bold': 'CormorantGaramond-Bold.ttf',
  'Serif-SemiBold': 'CormorantGaramond-SemiBold.ttf',
  'Serif-Italic': 'CormorantGaramond-MediumItalic.ttf',
  Sans: 'PlusJakartaSans-Regular.ttf',
  'Sans-Italic': 'PlusJakartaSans-Italic.ttf',
  'Sans-Medium': 'PlusJakartaSans-Medium.ttf',
  'Sans-SemiBold': 'PlusJakartaSans-SemiBold.ttf',
  'Sans-Bold': 'PlusJakartaSans-Bold.ttf',
};

let assets = null;
function loadAssets() {
  const read = (file) => fs.readFileSync(path.join(ASSETS_DIR, file));
  assets ??= {
    fonts: Object.entries(FONT_FILES).map(([name, file]) => [name, read(path.join('fonts', file))]),
    crest: read('crest.png'),
    signature: read('signature.png'),
  };
  return assets;
}

// ─── Design system ──────────────────────────────────────────────────────

const PAGE = { w: 595.28, h: 841.89 }; // A4 in points
const MARGIN = { top: 92, bottom: 74, left: 58, right: 58 };
const X = MARGIN.left;
const W = PAGE.w - MARGIN.left - MARGIN.right;
const BOTTOM = PAGE.h - MARGIN.bottom;

const C = {
  navy: '#0E2A54',
  navyDeep: '#0A1F40',
  navyLine: '#2B4672',
  navyText: '#B9C6DA',
  gold: '#A47F1E',
  goldBright: '#C9A033',
  goldPale: '#E8D8A8',
  goldTint: '#FBF6E8',
  ink: '#13233B',
  text: '#33415A',
  muted: '#5E6A7E',
  faint: '#8A95A7',
  rule: '#DCE3ED',
  ruleSoft: '#EAEFF5',
  panel: '#F6F8FB',
  white: '#FFFFFF',
};

const BODY = { font: 'Sans', size: 9.1, lineGap: 3.1, color: C.text };

/**
 * Render the letter. `letter`: { type, referenceNumber, letterDate, studentName, address, country, courseTitle,
 * studyMode, startDate, endDate, currency, tuitionFee, depositAmount, fullPaymentDiscount } (no deposit or discount on an
 * unconditional letter). Resolves to the PDF bytes (Buffer).
 */
export function renderOfferLetterPdf(letter) {
  const { fonts, crest: crestBytes, signature: signatureBytes } = loadAssets();
  const unconditional = isUnconditional(letter);
  const doc = new PDFDocument({
    size: 'A4',
    margins: MARGIN,
    bufferPages: true,
    lang: 'en-AU',
    displayTitle: true,
    info: {
      Title: `Letter of Offer – ${letter.studentName}`,
      Author: INSTITUTION.name,
      Subject: `${unconditional ? 'Unconditional' : 'Conditional'} Offer of Admission – ${letter.courseTitle} (${letter.referenceNumber})`,
      Keywords: `MIATA, ${unconditional ? 'unconditional' : 'conditional'} offer, ${letter.referenceNumber}`,
      Creator: INSTITUTION.name,
    },
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  for (const [name, bytes] of fonts) doc.registerFont(name, bytes);
  // Opened once so every page reuses one embedded copy of each image.
  const crest = doc.openImage(crestBytes);
  const signature = doc.openImage(signatureBytes);
  const ctx = { doc, letter, crest, signature };

  // A faint crest behind the text of every page, drawn as each page starts (before its content).
  const watermark = () => {
    const { x, y } = doc;
    const height = 300;
    const width = (height * crest.width) / crest.height;
    doc
      .save()
      .opacity(0.028)
      .image(crest, (PAGE.w - width) / 2, (PAGE.h - height) / 2 + 30, { height })
      .restore();
    doc.x = x;
    doc.y = y;
  };
  watermark();
  doc.on('pageAdded', watermark);

  letterhead(ctx);
  titleBlock(ctx);
  addresseeBlock(ctx);
  if (unconditional) {
    unconditionalBody(ctx);
  } else {
    letterBody(ctx);
    annexure(ctx);
  }

  // Running header (pages 2+), footer and "Page x of y" once the page count is known.
  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i += 1) {
    doc.switchToPage(i);
    pageFrame(ctx, i, count);
  }
  doc.end();
  return finished;
}

// ─── Layout helpers ─────────────────────────────────────────────────────

/** Start a new page unless `height` points still fit above the bottom margin. */
function ensure(doc, height) {
  if (doc.y + height > BOTTOM) doc.addPage();
}

function eyebrow(doc, text, x, y, { color = C.gold, size = 6.6, spacing = 1.8, width } = {}) {
  doc
    .font('Sans-SemiBold')
    .fontSize(size)
    .fillColor(color)
    .text(text.toUpperCase(), x, y, { characterSpacing: spacing, lineBreak: Boolean(width), width });
}

/** A body paragraph. Short paragraphs are kept on one page; long ones may break, never leaving a single line behind. */
function paragraph(doc, text, { x = X, width = W, gap = 8.5, align = 'justify', ...style } = {}) {
  const s = { ...BODY, ...style };
  doc.font(s.font).fontSize(s.size);
  const height = doc.heightOfString(text, { width, lineGap: s.lineGap, align });
  const line = doc.currentLineHeight(true) + s.lineGap;
  ensure(doc, height <= line * 4 ? height : line * 2);
  doc.fillColor(s.color).text(text, x, doc.y, { width, align, lineGap: s.lineGap });
  doc.y += gap;
}

/** Numbered section heading: gold index, display title and a hairline running to the right margin. */
function sectionHeading(doc, index, title, { minFollowing = 70 } = {}) {
  ensure(doc, 34 + minFollowing);
  doc.y += 6;
  const y = doc.y;
  const label = String(index).padStart(2, '0');
  doc
    .font('Sans-Bold')
    .fontSize(7.4)
    .fillColor(C.goldBright)
    .text(label, X, y + 6.2, { characterSpacing: 1, lineBreak: false });
  doc
    .font('Serif-Bold')
    .fontSize(17)
    .fillColor(C.navy)
    .text(title, X + 20, y, { lineBreak: false });
  const end = X + 20 + doc.widthOfString(title) + 12;
  doc
    .save()
    .moveTo(end, y + 11)
    .lineTo(X + W, y + 11)
    .lineWidth(0.6)
    .strokeColor(C.rule)
    .stroke()
    .restore();
  doc.y = y + 30;
}

// ─── Page 1: letterhead, title and addressee ────────────────────────────

function letterhead({ doc, crest }) {
  const crestH = 74;
  const crestW = (crestH * crest.width) / crest.height;
  doc.image(crest, X - 4, 24, { height: crestH });

  const tx = X + crestW + 10;
  doc.font('Serif-Bold').fontSize(31).fillColor(C.navy).text(INSTITUTION.shortName, tx, 28, { characterSpacing: 5, lineBreak: false });
  eyebrow(doc, INSTITUTION.subtitle, tx + 1, 66, { size: 7, spacing: 2.6 });
  doc
    .font('Serif-Italic')
    .fontSize(11)
    .fillColor(C.muted)
    .text(INSTITUTION.fullName, tx + 1, 77, { lineBreak: false });

  const lines = [...INSTITUTION.addressLines, INSTITUTION.email, INSTITUTION.phone, INSTITUTION.website];
  doc.font('Sans').fontSize(7.6).fillColor(C.muted);
  let y = 32;
  for (const line of lines) {
    doc.text(line, X + W - 220, y, { width: 220, align: 'right', lineBreak: false });
    y += 11.2;
  }

  // Double rule: navy hairline over a finer gold one.
  doc
    .save()
    .moveTo(X, 112)
    .lineTo(X + W, 112)
    .lineWidth(0.9)
    .strokeColor(C.navy)
    .stroke();
  doc
    .moveTo(X, 114.6)
    .lineTo(X + W, 114.6)
    .lineWidth(0.5)
    .strokeColor(C.goldBright)
    .stroke()
    .restore();
}

function titleBlock({ doc, letter }) {
  // The Unconditional letter has no "… Offer of Admission" eyebrow: its title moves up into that space.
  const shift = isUnconditional(letter) ? 8 : 0;
  if (!shift) eyebrow(doc, 'Conditional Offer of Admission', X, 136, { spacing: 2.6, size: 7.2 });
  doc
    .font('Serif-Bold')
    .fontSize(34)
    .fillColor(C.navy)
    .text('Letter of Offer', X, 146 - shift, { lineBreak: false });
  doc
    .font('Serif-Italic')
    .fontSize(13.5)
    .fillColor(C.muted)
    .text(letter.courseTitle, X, 188 - shift, { width: W });
  doc.y = Math.max(doc.y, 204 - shift);
}

function addresseeBlock({ doc, letter }) {
  const top = doc.y + 12;

  // Reference card (right). The Unconditional letter states its offer type but no deposit.
  const cardW = 214;
  const cardX = X + W - cardW;
  const rows = [
    ['Reference No.', letter.referenceNumber],
    ['Date of Issue', formatLetterDate(letter.letterDate)],
    ...(isUnconditional(letter)
      ? [['Offer Type', 'Unconditional']]
      : [
          ['Offer Type', 'Conditional'],
          ['Deposit Due', `Within ${PAYMENT_WINDOW.days} days of receipt`],
        ]),
  ];
  const rowH = 21;
  const cardH = rows.length * rowH + 14;
  doc.save().roundedRect(cardX, top, cardW, cardH, 6).fill(C.panel).restore();
  doc.save().roundedRect(cardX, top, cardW, cardH, 6).lineWidth(0.6).stroke(C.rule).restore();
  doc
    .save()
    .rect(cardX, top + 10, 2.4, cardH - 20)
    .fill(C.goldBright)
    .restore();
  rows.forEach(([label, value], i) => {
    const y = top + 7 + i * rowH;
    if (i > 0) {
      doc
        .save()
        .moveTo(cardX + 14, y)
        .lineTo(cardX + cardW - 14, y)
        .lineWidth(0.5)
        .strokeColor(C.ruleSoft)
        .stroke()
        .restore();
    }
    eyebrow(doc, label, cardX + 16, y + 7.6, { color: C.faint, size: 6, spacing: 1.2 });
    doc
      .font(i === 0 ? 'Sans-Bold' : 'Sans-SemiBold')
      .fontSize(8.4)
      .fillColor(i === 0 ? C.navy : C.ink)
      .text(value, cardX + 84, y + 6, { width: cardW - 98, align: 'right', lineBreak: false });
  });

  // Addressee (left)
  const leftW = W - cardW - 28;
  eyebrow(doc, 'Addressed to', X, top + 3, { color: C.faint, size: 6.2, spacing: 1.8 });
  doc
    .font('Sans-Bold')
    .fontSize(10.6)
    .fillColor(C.ink)
    .text(letter.studentName, X, top + 16, { width: leftW, lineGap: 1 });
  doc.y += 3;
  doc.font('Sans').fontSize(9).fillColor(C.text);
  for (const line of addressLines(letter)) doc.text(line, X, doc.y, { width: leftW, lineGap: 1.6 });

  doc.y = Math.max(doc.y, top + cardH) + 18;
}

// ─── Letter body ────────────────────────────────────────────────────────

function letterBody(ctx) {
  const { doc, letter } = ctx;
  const f = feeFigures(letter);

  doc.font('Sans-SemiBold').fontSize(9.6).fillColor(C.ink).text(`Dear ${letter.studentName},`, X, doc.y, { width: W });
  doc.y += 7;
  paragraph(doc, introParagraph(letter), { gap: 6 });

  sectionHeading(doc, 1, 'Programme Details', { minFollowing: 150 });
  detailsTable(doc, [
    ['Reference Number', letter.referenceNumber],
    ['Course Title', letter.courseTitle],
    ...(letter.studyMode ? [['Mode of Study', letter.studyMode]] : []),
    ['Course Start Date', formatLetterDate(letter.startDate)],
    ['Expected Course End Date', formatLetterDate(letter.endDate)],
    ['Total Tuition Fees', f.money(f.fee), { highlight: true }],
  ]);

  sectionHeading(doc, 2, 'Financial Conditions', { minFollowing: 130 });
  feeOptions(doc, letter);
  for (const clause of financialClauses(letter)) conditionClause(doc, clause);

  sectionHeading(doc, 3, 'Payment Information', { minFollowing: 120 });
  bankDetails(doc, letter);
  for (const note of PAYMENT_NOTES) noteLine(doc, note);
  doc.y += 4;

  sectionHeading(doc, 4, 'Unconditional Offer', { minFollowing: 50 });
  paragraph(doc, unconditionalParagraph(letter));

  sectionHeading(doc, 5, 'Attached Annexure', { minFollowing: 50 });
  for (const text of ANNEXURE_REFERENCE_PARAGRAPHS) paragraph(doc, text);

  closing(ctx);
}

/**
 * The Unconditional letter's body: the confirmation, the programme details, the conditions (all met), the Attached
 * Annexure section (as in the Conditional letter) and the closing. No payment terms, bank details or Annexure pages.
 */
function unconditionalBody(ctx) {
  const { doc, letter } = ctx;
  const f = feeFigures(letter);

  doc.font('Sans-SemiBold').fontSize(9.6).fillColor(C.ink).text(`Dear ${letter.studentName},`, X, doc.y, { width: W });
  doc.y += 7;
  paragraph(doc, unconditionalIntroParagraph(letter), { gap: 6 });

  sectionHeading(doc, 1, 'Programme Details', { minFollowing: 150 });
  detailsTable(doc, [
    ['Reference Number', letter.referenceNumber],
    ['Course Title', letter.courseTitle],
    ...(letter.studyMode ? [['Mode of Study', letter.studyMode]] : []),
    ['Course Start Date', formatLetterDate(letter.startDate)],
    ['Expected Course End Date', formatLetterDate(letter.endDate)],
    ['Total Tuition Fees', f.money(f.fee), { highlight: true }],
  ]);

  sectionHeading(doc, 2, 'Conditions', { minFollowing: 40 });
  conditionStatement(doc, CONDITIONS_MET);

  sectionHeading(doc, 3, 'Attached Annexure', { minFollowing: 50 });
  for (const text of ANNEXURE_REFERENCE_PARAGRAPHS) paragraph(doc, text);

  closing(ctx);
}

/** The closing paragraphs and the signature, kept together so the signature never stands alone at the top of a page. */
function closing(ctx) {
  const { doc } = ctx;
  doc.y += 4;
  doc.font(BODY.font).fontSize(BODY.size);
  const closingH = CLOSING_PARAGRAPHS.reduce(
    (h, text) => h + doc.heightOfString(text, { width: W, lineGap: BODY.lineGap, align: 'justify' }) + 6,
    0,
  );
  ensure(doc, closingH + SIGNATURE_HEIGHT);
  for (const text of CLOSING_PARAGRAPHS) paragraph(doc, text, { gap: 6 });
  signatureBlock(ctx);
}

/** Two-column details table in a rounded frame; the highlighted row (total fee) is set in the display face. */
function detailsTable(doc, rows) {
  const labelW = 168;
  const padX = 14;
  const padY = 6.5;
  const valueW = W - labelW - padX * 2;
  const heights = rows.map(([, value, opts]) => {
    doc.font(opts?.highlight ? 'Serif-Bold' : 'Sans-SemiBold').fontSize(opts?.highlight ? 14 : 9.2);
    return Math.max(doc.heightOfString(value, { width: valueW }), 11) + padY * 2;
  });
  const total = heights.reduce((a, b) => a + b, 0);
  ensure(doc, total);
  const top = doc.y;

  doc.save().roundedRect(X, top, W, total, 6).clip();
  let y = top;
  rows.forEach(([, , opts], i) => {
    if (opts?.highlight) doc.rect(X, y, W, heights[i]).fill(C.goldTint);
    else if (i % 2 === 0) doc.rect(X, y, W, heights[i]).fill(C.panel);
    y += heights[i];
  });
  doc.restore();

  y = top;
  rows.forEach(([label, value, opts], i) => {
    const h = heights[i];
    if (i > 0) {
      doc
        .save()
        .moveTo(X, y)
        .lineTo(X + W, y)
        .lineWidth(0.5)
        .strokeColor(C.ruleSoft)
        .stroke()
        .restore();
    }
    const labelY = y + h / 2 - 5;
    doc
      .font('Sans-Medium')
      .fontSize(8.5)
      .fillColor(C.muted)
      .text(label, X + padX, labelY, { width: labelW - padX, lineBreak: false });
    if (opts?.highlight) {
      doc
        .font('Serif-Bold')
        .fontSize(14.5)
        .fillColor(C.navy)
        .text(value, X + labelW, y + h / 2 - 9.5, { width: valueW });
    } else {
      doc
        .font('Sans-SemiBold')
        .fontSize(9.2)
        .fillColor(C.ink)
        .text(value, X + labelW, y + padY, { width: valueW });
    }
    y += h;
  });
  doc.save().roundedRect(X, top, W, total, 6).lineWidth(0.7).stroke(C.rule).restore();
  doc.y = top + total + 12;
}

/** The payment options side by side: instalments (light) and pay-in-full (navy, the better value). */
function feeOptions(doc, letter) {
  const f = feeFigures(letter);
  const cards = [];
  if (f.balance > 0) {
    cards.push({
      featured: false,
      eyebrow: 'Instalment option',
      amount: f.money(f.fee),
      caption: 'Total programme fee',
      rows: [
        ['Initial deposit (non-refundable)', f.money(f.deposit)],
        ['Remaining balance', f.money(f.balance)],
      ],
    });
  }
  if (f.discount > 0) {
    cards.push({
      featured: true,
      eyebrow: 'Full payment option',
      badge: `Save ${f.money(f.discount)}`,
      amount: f.money(f.fullPayment),
      caption: `One upfront payment within ${PAYMENT_WINDOW.days} days`,
      rows: [
        ['Total tuition fee', f.money(f.fee)],
        ['Full-payment discount', `– ${f.money(f.discount)}`],
      ],
    });
  }
  if (!cards.length) {
    cards.push({
      featured: false,
      eyebrow: 'Amount payable',
      amount: f.money(f.fee),
      caption: 'Total programme fee',
      rows: [['Initial deposit (non-refundable)', f.money(f.deposit)]],
    });
  }

  if (cards.length === 1) {
    singleFeeCard(doc, cards[0]);
    return;
  }
  const gap = 14;
  const cardW = (W - gap * (cards.length - 1)) / cards.length;
  const cardH = 112;
  ensure(doc, cardH + 10);
  const top = doc.y;
  cards.forEach((card, i) => {
    const x = X + i * (cardW + gap);
    const pad = 15;
    const ink = card.featured ? C.white : C.navy;
    const sub = card.featured ? C.navyText : C.muted;
    if (card.featured) {
      doc.save().roundedRect(x, top, cardW, cardH, 7).fill(C.navy).restore();
      doc.save().roundedRect(x, top, cardW, cardH, 7).clip().rect(x, top, cardW, 3).fill(C.goldBright).restore();
    } else {
      doc.save().roundedRect(x, top, cardW, cardH, 7).fill(C.white).restore();
      doc.save().roundedRect(x, top, cardW, cardH, 7).lineWidth(0.8).stroke(C.rule).restore();
    }
    eyebrow(doc, card.eyebrow, x + pad, top + 14, { color: card.featured ? C.goldBright : C.gold, size: 6.5, spacing: 1.6 });
    if (card.badge) {
      doc.font('Sans-Bold').fontSize(6.4);
      const text = card.badge.toUpperCase();
      const bw = doc.widthOfString(text, { characterSpacing: 0.8 }) + 12;
      doc
        .save()
        .roundedRect(x + cardW - pad - bw, top + 10.5, bw, 13, 6.5)
        .fill(C.goldBright)
        .restore();
      doc.fillColor(C.navyDeep).text(text, x + cardW - pad - bw + 6, top + 14, { characterSpacing: 0.8, lineBreak: false });
    }
    doc
      .font('Serif-Bold')
      .fontSize(25)
      .fillColor(ink)
      .text(card.amount, x + pad, top + 25, { lineBreak: false });
    doc
      .font('Sans')
      .fontSize(7.6)
      .fillColor(sub)
      .text(card.caption, x + pad, top + 55, { lineBreak: false });
    doc
      .save()
      .moveTo(x + pad, top + 70)
      .lineTo(x + cardW - pad, top + 70)
      .lineWidth(0.5)
      .strokeColor(card.featured ? C.navyLine : C.ruleSoft)
      .stroke()
      .restore();
    card.rows.forEach(([label, value], r) => {
      const y = top + 77 + r * 14;
      doc
        .font('Sans')
        .fontSize(7.8)
        .fillColor(sub)
        .text(label, x + pad, y, { lineBreak: false });
      doc
        .font('Sans-SemiBold')
        .fontSize(8.2)
        .fillColor(ink)
        .text(value, x + pad, y - 0.3, { width: cardW - pad * 2, align: 'right', lineBreak: false });
    });
  });
  doc.y = top + cardH + 14;
}

/** A lone payment option spans the width: the amount on the left, its breakdown on the right. */
function singleFeeCard(doc, card) {
  const pad = 16;
  const rowH = 15;
  const height = Math.max(80, card.rows.length * rowH + 36);
  ensure(doc, height + 10);
  const top = doc.y;
  const split = X + W * 0.46;
  doc.save().roundedRect(X, top, W, height, 7).fill(C.white).restore();
  doc.save().roundedRect(X, top, W, height, 7).lineWidth(0.8).stroke(C.rule).restore();
  doc.save().roundedRect(X, top, W, height, 7).clip().rect(X, top, 3, height).fill(C.goldBright).restore();
  eyebrow(doc, card.eyebrow, X + pad + 2, top + 15, { size: 6.5, spacing: 1.6 });
  doc
    .font('Serif-Bold')
    .fontSize(25)
    .fillColor(C.navy)
    .text(card.amount, X + pad + 2, top + 26, { lineBreak: false });
  doc
    .font('Sans')
    .fontSize(7.6)
    .fillColor(C.muted)
    .text(card.caption, X + pad + 2, top + 56, { lineBreak: false });
  doc
    .save()
    .moveTo(split, top + 14)
    .lineTo(split, top + height - 14)
    .lineWidth(0.5)
    .strokeColor(C.ruleSoft)
    .stroke()
    .restore();
  const rx = split + 18;
  const rw = X + W - pad - rx;
  const rowsTop = top + (height - card.rows.length * rowH) / 2 + 2;
  card.rows.forEach(([label, value], r) => {
    const y = rowsTop + r * rowH;
    doc.font('Sans').fontSize(8).fillColor(C.muted).text(label, rx, y, { lineBreak: false });
    doc
      .font('Sans-SemiBold')
      .fontSize(8.4)
      .fillColor(C.navy)
      .text(value, rx, y - 0.3, { width: rw, align: 'right', lineBreak: false });
  });
  doc.y = top + height + 14;
}

/** One financial condition: bold title and text, marked by a gold rule at the left. */
function conditionClause(doc, { title, text }) {
  const indent = 13;
  const width = W - indent;
  doc.font('Sans-Bold').fontSize(9.2);
  const titleH = doc.heightOfString(title, { width });
  doc.font(BODY.font).fontSize(BODY.size);
  const textH = doc.heightOfString(text, { width, lineGap: BODY.lineGap, align: 'justify' });
  ensure(doc, titleH + textH + 4);
  const top = doc.y;
  doc
    .font('Sans-Bold')
    .fontSize(9.2)
    .fillColor(C.navy)
    .text(title, X + indent, top, { width });
  doc.y += 2.5;
  doc
    .font(BODY.font)
    .fontSize(BODY.size)
    .fillColor(BODY.color)
    .text(text, X + indent, doc.y, { width, align: 'justify', lineGap: BODY.lineGap });
  const bottom = doc.y - BODY.lineGap;
  doc
    .save()
    .roundedRect(X, top + 1, 2.2, Math.max(bottom - top - 1, 8), 1.1)
    .fill(C.goldBright)
    .restore();
  doc.y += 10;
}

/** A one-line condition (the Unconditional letter's "All conditions are met."), marked like a financial condition. */
function conditionStatement(doc, text) {
  const indent = 13;
  const width = W - indent;
  doc.font('Sans-Bold').fontSize(9.6);
  ensure(doc, doc.heightOfString(text, { width }) + 4);
  const top = doc.y;
  doc.fillColor(C.navy).text(text, X + indent, top, { width });
  doc
    .save()
    .roundedRect(X, top + 1, 2.2, Math.max(doc.y - top - 2, 8), 1.1)
    .fill(C.goldBright)
    .restore();
  doc.y += 10;
}

/** Bank details as a labelled grid: bank and account name, then number, BSB, SWIFT and the reference to quote. */
function bankDetails(doc, letter) {
  const details = Object.fromEntries(BANK_DETAILS);
  const grid = [
    [
      ['Bank name', details['Bank name']],
      ['Account name', details['Account name']],
    ],
    [
      ['Account number', details['Account number']],
      ['BSB', details.BSB],
      ['SWIFT / BIC', details['SWIFT / BIC']],
      ['Payment reference', letter.referenceNumber],
    ],
  ];
  const pad = 16;
  const rowH = 38;
  const height = grid.length * rowH + pad;
  ensure(doc, height + 8);
  const top = doc.y;
  doc.save().roundedRect(X, top, W, height, 6).fill(C.panel).restore();
  doc.save().roundedRect(X, top, W, height, 6).lineWidth(0.6).stroke(C.rule).restore();
  grid.forEach((cells, r) => {
    const y = top + pad / 2 + r * rowH + 5;
    if (r > 0) {
      doc
        .save()
        .moveTo(X + pad, y - 6)
        .lineTo(X + W - pad, y - 6)
        .lineWidth(0.5)
        .strokeColor(C.rule)
        .stroke()
        .restore();
    }
    const cellW = (W - pad * 2) / cells.length;
    cells.forEach(([label, value], c) => {
      const x = X + pad + c * cellW;
      eyebrow(doc, label, x, y, { color: C.faint, size: 6, spacing: 1.3 });
      doc
        .font(label === 'Payment reference' ? 'Sans-Bold' : 'Sans-SemiBold')
        .fontSize(9.4)
        .fillColor(label === 'Payment reference' ? C.navy : C.ink)
        .text(value, x, y + 10.5, { width: cellW - 8, lineBreak: false, ellipsis: true });
    });
  });
  doc.y = top + height + 12;
}

/** A short note with a gold square bullet. */
function noteLine(doc, text) {
  const indent = 13;
  doc.font(BODY.font).fontSize(8.6);
  const height = doc.heightOfString(text, { width: W - indent, lineGap: 2.4 });
  ensure(doc, height);
  const y = doc.y;
  doc
    .save()
    .rect(X + 1, y + 4.2, 3.4, 3.4)
    .fill(C.goldBright)
    .restore();
  doc.fillColor(C.muted).text(text, X + indent, y, { width: W - indent, lineGap: 2.4 });
  doc.y += 4;
}

const SIGNATURE_HEIGHT = 142;

function signatureBlock({ doc, signature }) {
  ensure(doc, SIGNATURE_HEIGHT);
  doc.y += 6;
  doc.font('Sans').fontSize(BODY.size).fillColor(C.text).text('Yours sincerely,', X, doc.y);
  const sigTop = doc.y + 4;
  const sigH = 46;
  doc.image(signature, X, sigTop, { height: sigH });
  const lineY = sigTop + sigH + 4;
  doc
    .save()
    .moveTo(X, lineY)
    .lineTo(X + 170, lineY)
    .lineWidth(0.6)
    .strokeColor(C.goldBright)
    .stroke()
    .restore();
  doc
    .font('Serif-Bold')
    .fontSize(16)
    .fillColor(C.navy)
    .text(SIGNATORY.name, X, lineY + 6, { lineBreak: false });
  doc
    .font('Sans-SemiBold')
    .fontSize(8.6)
    .fillColor(C.ink)
    .text(SIGNATORY.title, X, lineY + 26, { lineBreak: false });
  doc
    .font('Sans')
    .fontSize(8.4)
    .fillColor(C.muted)
    .text(INSTITUTION.name, X, lineY + 38, { lineBreak: false });
  doc.text(`${SIGNATORY.email}   ·   ${SIGNATORY.phone}`, X, lineY + 50, { lineBreak: false });
  doc.y = lineY + 66;
}

// ─── Annexure ───────────────────────────────────────────────────────────

function annexure({ doc, letter }) {
  doc.addPage();
  eyebrow(doc, `Annexure to Letter of Offer  ·  Ref. ${letter.referenceNumber}`, X, doc.y, { spacing: 2, size: 6.8 });
  doc
    .font('Serif-Bold')
    .fontSize(23)
    .fillColor(C.navy)
    .text(ANNEXURE.title, X, doc.y + 9, { width: W - 40, lineGap: -2 });
  doc.y += 1;
  doc.font('Serif-Italic').fontSize(12).fillColor(C.muted).text(ANNEXURE.issuer, X, doc.y, { width: W });
  doc.y += 8;
  doc
    .save()
    .moveTo(X, doc.y)
    .lineTo(X + 44, doc.y)
    .lineWidth(1.6)
    .strokeColor(C.goldBright)
    .stroke()
    .restore();
  doc.y += 12;
  paragraph(doc, ANNEXURE.intro, { size: 8.8, lineGap: 2.6, gap: 10 });

  ANNEXURE.sections.forEach((section, i) => {
    annexureHeading(doc, i + 1, section.title);
    for (const [number, text, opts] of section.clauses) annexureClause(doc, number, text, opts);
    doc.y += 3;
  });

  declaration(doc, letter);
}

function annexureHeading(doc, number, title) {
  ensure(doc, 60);
  doc.y += 4;
  const y = doc.y;
  doc
    .save()
    .circle(X + 8, y + 6.4, 8)
    .fill(C.navy)
    .restore();
  doc
    .font('Sans-Bold')
    .fontSize(7.6)
    .fillColor(C.white)
    .text(String(number), X, y + 2.4, { width: 16, align: 'center', lineBreak: false });
  doc
    .font('Sans-Bold')
    .fontSize(9.8)
    .fillColor(C.navy)
    .text(title, X + 24, y + 0.6, { width: W - 24, lineBreak: false });
  doc.y = y + 21;
}

const CLAUSE = { size: 8.6, lineGap: 2.3, number: 24 };

function annexureClause(doc, number, text, { bullets = [], columns = 1 } = {}) {
  const x = X + 24;
  const width = W - 24 - CLAUSE.number;
  doc.font('Sans').fontSize(CLAUSE.size);
  const height = doc.heightOfString(text, { width, lineGap: CLAUSE.lineGap, align: 'justify' });
  ensure(doc, Math.min(height, 40) + (bullets.length ? 14 : 0));
  const y = doc.y;
  doc.font('Sans-SemiBold').fontSize(CLAUSE.size).fillColor(C.gold).text(number, x, y, { width: CLAUSE.number, lineBreak: false });
  doc
    .font('Sans')
    .fontSize(CLAUSE.size)
    .fillColor(C.text)
    .text(text, x + CLAUSE.number, y, { width, align: 'justify', lineGap: CLAUSE.lineGap });
  doc.y += 3;
  if (bullets.length) bulletList(doc, bullets, { x: x + CLAUSE.number + 2, width: width - 2, columns });
}

function bulletList(doc, items, { x, width, columns }) {
  const perColumn = Math.ceil(items.length / columns);
  const colGap = 16;
  const colW = (width - colGap * (columns - 1)) / columns;
  const textW = colW - 11;
  doc.font('Sans').fontSize(CLAUSE.size - 0.2);
  const heights = items.map((t) => doc.heightOfString(t, { width: textW, lineGap: 1.6 }) + 2.2);
  const colHeights = Array.from({ length: columns }, (_, c) =>
    heights.slice(c * perColumn, (c + 1) * perColumn).reduce((a, b) => a + b, 0),
  );
  ensure(doc, Math.max(...colHeights));
  const top = doc.y;
  let bottom = top;
  for (let c = 0; c < columns; c += 1) {
    let y = top;
    items.slice(c * perColumn, (c + 1) * perColumn).forEach((item, k) => {
      const cx = x + c * (colW + colGap);
      doc
        .save()
        .rect(cx, y + 3.9, 3, 3)
        .fill(C.goldBright)
        .restore();
      doc
        .font('Sans')
        .fontSize(CLAUSE.size - 0.2)
        .fillColor(C.text)
        .text(item, cx + 11, y, { width: textW, lineGap: 1.6 });
      y += heights[c * perColumn + k];
    });
    bottom = Math.max(bottom, y);
  }
  doc.y = bottom + 4;
}

function declaration(doc, letter) {
  const pad = 18;
  const innerW = W - pad * 2;
  doc.font('Sans').fontSize(8.7);
  const textH = doc.heightOfString(ANNEXURE.declaration, { width: innerW, lineGap: 2.4, align: 'justify' });
  const height = pad + 22 + textH + 14 + 46 + pad - 6;
  ensure(doc, height + 14);
  doc.y += 8;
  const top = doc.y;
  doc.save().roundedRect(X, top, W, height, 7).fill(C.goldTint).restore();
  doc.save().roundedRect(X, top, W, height, 7).lineWidth(0.7).stroke(C.goldPale).restore();
  doc
    .font('Serif-Bold')
    .fontSize(15)
    .fillColor(C.navy)
    .text('Declaration by Student', X + pad, top + pad - 3, { lineBreak: false });
  doc
    .font('Sans')
    .fontSize(8.7)
    .fillColor(C.text)
    .text(ANNEXURE.declaration, X + pad, top + pad + 20, { width: innerW, lineGap: 2.4, align: 'justify' });

  const fieldsTop = top + pad + 22 + textH + 14;
  const fields = [
    ['Student name', letter.studentName],
    ['Student signature', ''],
    ['Date', ''],
  ];
  const gap = 18;
  const widths = [innerW * 0.42, innerW * 0.34, innerW * 0.24 - gap * 2];
  let x = X + pad;
  fields.forEach(([label, value], i) => {
    const w = widths[i];
    const lineY = fieldsTop + 22;
    if (value) {
      doc
        .font('Sans-SemiBold')
        .fontSize(8.8)
        .fillColor(C.ink)
        .text(value, x, lineY - 13, { width: w, lineBreak: false, ellipsis: true });
    }
    doc
      .save()
      .moveTo(x, lineY)
      .lineTo(x + w, lineY)
      .lineWidth(0.7)
      .strokeColor(C.navy)
      .stroke()
      .restore();
    eyebrow(doc, label, x, lineY + 6, { color: C.muted, size: 6, spacing: 1.3 });
    x += w + gap;
  });
  doc.y = top + height + 10;
}

// ─── Page frame: header bands, running header and footer ────────────────

function pageFrame({ doc, letter, crest }, index, count) {
  const bottomMargin = doc.page.margins.bottom;
  doc.page.margins.bottom = 0; // writing in the footer area must not start a new page

  // Top band: navy with a fine gold edge; slim navy band at the foot.
  doc.save().rect(0, 0, PAGE.w, 5).fill(C.navy).rect(0, 5, PAGE.w, 1.3).fill(C.goldBright).restore();
  doc
    .save()
    .rect(0, PAGE.h - 5, PAGE.w, 5)
    .fill(C.navy)
    .restore();

  if (index > 0) {
    const h = 32;
    doc.image(crest, X - 2, 20, { height: h });
    const tx = X + (h * crest.width) / crest.height + 6;
    doc.font('Serif-Bold').fontSize(15).fillColor(C.navy).text(INSTITUTION.shortName, tx, 22, { characterSpacing: 2.4, lineBreak: false });
    eyebrow(doc, INSTITUTION.subtitle, tx + 1, 41, { size: 5.6, spacing: 1.6 });
    doc
      .font('Serif-Italic')
      .fontSize(11.5)
      .fillColor(C.navy)
      .text('Letter of Offer', X + W - 220, 23, { width: 220, align: 'right', lineBreak: false });
    doc
      .font('Sans-Medium')
      .fontSize(7)
      .fillColor(C.muted)
      .text(`${letter.studentName}  ·  Ref. ${letter.referenceNumber}`, X + W - 300, 39, {
        width: 300,
        align: 'right',
        lineBreak: false,
        ellipsis: true,
      });
    doc
      .save()
      .moveTo(X, 62)
      .lineTo(X + W, 62)
      .lineWidth(0.5)
      .strokeColor(C.rule)
      .stroke()
      .restore();
  }

  const fy = PAGE.h - 44;
  doc
    .save()
    .moveTo(X, fy)
    .lineTo(X + W, fy)
    .lineWidth(0.5)
    .strokeColor(C.rule)
    .stroke()
    .restore();
  doc
    .font('Sans')
    .fontSize(6.6)
    .fillColor(C.faint)
    .text(`${INSTITUTION.name}   ·   ${INSTITUTION.addressOneLine}   ·   ${INSTITUTION.email}   ·   ${INSTITUTION.phone}`, X, fy + 9, {
      width: W - 70,
      lineBreak: false,
    });
  doc
    .font('Sans-SemiBold')
    .fontSize(6.6)
    .fillColor(C.muted)
    .text(`Page ${index + 1} of ${count}`, X + W - 70, fy + 9, { width: 70, align: 'right', lineBreak: false });

  doc.page.margins.bottom = bottomMargin;
}
