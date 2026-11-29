import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { calendarDate } from '../../../utils/dates.js';
import { ISSUER } from '../documents.content.js';

// Shared by the student documents (certificate, transcript, log book): fonts, crest and colours of the offer letter
// (assets/offer-letter), page set-up and a paginating table. pdfkit embeds only the glyphs a document uses.

const ASSETS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../assets');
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
  const read = (file) => fs.readFileSync(path.join(ASSETS_DIR, 'offer-letter', file));
  assets ??= {
    fonts: Object.entries(FONT_FILES).map(([name, file]) => [name, read(path.join('fonts', file))]),
    crest: read('crest.png'),
  };
  return assets;
}

const signatures = new Map();
/** A signatory's signature image (assets/documents/<file>), or null when none is configured or the file is missing. */
export function signatureImage(file) {
  if (!file) return null;
  if (!signatures.has(file)) {
    const full = path.join(ASSETS_DIR, 'documents', path.basename(file));
    signatures.set(file, fs.existsSync(full) ? fs.readFileSync(full) : null);
  }
  return signatures.get(file);
}

export const C = Object.freeze({
  navy: '#0E2A54',
  gold: '#A47F1E',
  goldBright: '#C9A033',
  goldTint: '#FBF6E8',
  ink: '#13233B',
  text: '#33415A',
  muted: '#5E6A7E',
  faint: '#8A95A7',
  rule: '#DCE3ED',
  ruleSoft: '#EAEFF5',
  panel: '#F6F8FB',
  white: '#FFFFFF',
  pass: '#1F6B45',
  fail: '#A33A2A',
});

/**
 * A new A4 document with MIATA's fonts registered and its crest opened once. `finish()` ends it and resolves to the bytes.
 */
export function createDocument({ layout = 'portrait', margins, title, subject }) {
  const { fonts, crest } = loadAssets();
  const doc = new PDFDocument({
    size: 'A4',
    layout,
    margins,
    bufferPages: true,
    lang: 'en-AU',
    displayTitle: true,
    info: { Title: title, Subject: subject, Author: ISSUER.name, Creator: ISSUER.name },
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  for (const [name, bytes] of fonts) doc.registerFont(name, bytes);
  return {
    doc,
    crest: doc.openImage(crest),
    finish() {
      doc.end();
      return finished;
    },
  };
}

// ─── Formatting ─────────────────────────────────────────────────────────

const longDay = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 'YYYY-MM-DD' (or an instant, taken in APP_TIMEZONE) → '27 November 2026' / '27 Nov 2026'; null → '—'. */
export function formatDate(value, { short = false } = {}) {
  if (!value) return '—';
  const iso = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : calendarDate(value);
  return (short ? shortDay : longDay).format(new Date(`${iso}T00:00:00Z`));
}

export const formatHours = (hours) => (Math.round(Number(hours) * 100) / 100).toString();

// ─── Drawing ────────────────────────────────────────────────────────────

export function eyebrow(doc, text, x, y, { color = C.gold, size = 6.6, spacing = 1.6, width } = {}) {
  doc
    .font('Sans-SemiBold')
    .fontSize(size)
    .fillColor(color)
    .text(text.toUpperCase(), x, y, { characterSpacing: spacing, lineBreak: Boolean(width), width });
}

export function hline(doc, x1, x2, y, { color = C.rule, width = 0.5 } = {}) {
  doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(width).strokeColor(color).stroke().restore();
}

/** Label / value pairs in `columns` columns from (x, y), each column `colWidth` wide. Returns the y below the grid. */
export function detailsGrid(doc, pairs, { x, y, colWidth, columns = 2, labelWidth = 92, rowGap = 4, size = 8.6 }) {
  const rows = Math.ceil(pairs.length / columns);
  let bottom = y;
  for (let c = 0; c < columns; c += 1) {
    let cy = y;
    for (let r = 0; r < rows; r += 1) {
      const pair = pairs[c * rows + r];
      if (!pair) continue;
      const [label, value] = pair;
      const cx = x + c * colWidth;
      doc
        .font('Sans')
        .fontSize(size)
        .fillColor(C.muted)
        .text(label, cx, cy, { width: labelWidth - 6 });
      doc.font('Sans-SemiBold').fontSize(size).fillColor(C.ink);
      const h = doc.heightOfString(value || '—', { width: colWidth - labelWidth - 8 });
      doc.text(value || '—', cx + labelWidth, cy, { width: colWidth - labelWidth - 8 });
      cy += Math.max(h, size + 2) + rowGap;
    }
    bottom = Math.max(bottom, cy);
  }
  return bottom;
}

/**
 * A table from doc.y. `columns`: [{ header, width, align }] (widths in points, summing to the table width). `rows`:
 * [{ cells: [string | { text, font, color }], note?, bold? }] — `note` is a line of smaller text spanning the row. A row
 * that does not fit above `bottom` starts a new page (`newPage()` must add it and set doc.y), and the header repeats.
 */
export function table(doc, { x, columns, rows, bottom, newPage, size = 7.8, padX = 4, padY = 3.6, emptyText = 'Nothing recorded.' }) {
  const width = columns.reduce((n, c) => n + c.width, 0);
  const header = () => {
    doc.font('Sans-SemiBold').fontSize(size - 0.6);
    const h =
      Math.max(...columns.map((c) => doc.heightOfString(c.header.toUpperCase(), { width: c.width - padX * 2, characterSpacing: 0.4 }))) +
      padY * 2;
    const hy = doc.y;
    doc.save().rect(x, hy, width, h).fill(C.navy).restore();
    let cx = x;
    for (const c of columns) {
      doc
        .font('Sans-SemiBold')
        .fontSize(size - 0.6)
        .fillColor(C.white)
        .text(c.header.toUpperCase(), cx + padX, hy + padY, {
          width: c.width - padX * 2,
          align: c.align ?? 'left',
          characterSpacing: 0.4,
          lineBreak: true,
        });
      cx += c.width;
    }
    doc.y = hy + h;
  };
  const cellOf = (cell) => (typeof cell === 'object' && cell !== null ? cell : { text: cell });
  const measure = (row) => {
    let h = 0;
    row.cells.forEach((cell, i) => {
      const { text, font } = cellOf(cell);
      doc.font(font ?? (row.bold ? 'Sans-SemiBold' : 'Sans')).fontSize(size);
      h = Math.max(h, doc.heightOfString(String(text ?? '—'), { width: columns[i].width - padX * 2 }));
    });
    let noteH = 0;
    if (row.note) {
      doc.font('Sans-Italic').fontSize(size - 0.6);
      noteH = doc.heightOfString(row.note, { width: width - padX * 2 - 12 }) + 2;
    }
    return { h: h + padY * 2 + noteH, noteH };
  };

  if (doc.y + 40 > bottom) newPage();
  const top = doc.y;
  header();
  if (!rows.length) {
    doc
      .font('Sans-Italic')
      .fontSize(size)
      .fillColor(C.muted)
      .text(emptyText, x + padX, doc.y + padY, { width: width - padX * 2 });
    doc.y += padY;
    hline(doc, x, x + width, doc.y);
    return doc.y - top;
  }
  rows.forEach((row, index) => {
    const { h, noteH } = measure(row);
    if (doc.y + h > bottom) {
      newPage();
      header();
    }
    const y = doc.y;
    if (row.fill || index % 2 === 1) {
      doc
        .save()
        .rect(x, y, width, h)
        .fill(row.fill ?? C.panel)
        .restore();
    }
    let cx = x;
    row.cells.forEach((cell, i) => {
      const { text, font, color } = cellOf(cell);
      doc
        .font(font ?? (row.bold ? 'Sans-SemiBold' : 'Sans'))
        .fontSize(size)
        .fillColor(color ?? C.ink)
        .text(String(text ?? '—'), cx + padX, y + padY, { width: columns[i].width - padX * 2, align: columns[i].align ?? 'left' });
      cx += columns[i].width;
    });
    if (row.note) {
      doc
        .font('Sans-Italic')
        .fontSize(size - 0.6)
        .fillColor(C.muted)
        .text(row.note, x + padX + 12, y + h - padY - noteH + 1, { width: width - padX * 2 - 12 });
    }
    hline(doc, x, x + width, y + h, { color: C.ruleSoft });
    doc.y = y + h;
  });
  return doc.y - top;
}

/** Signature blocks side by side from (x, y), each `width` wide: signature image (when configured), line, name, title. */
export function signatureBlocks(doc, signatories, { x, y, width, gap = 24 }) {
  signatories.forEach((s, i) => {
    const bx = x + i * (width + gap);
    const image = signatureImage(s.signature);
    if (image) doc.image(image, bx, y, { height: 34 });
    const lineY = y + 38;
    hline(doc, bx, bx + width, lineY, { color: C.goldBright, width: 0.7 });
    doc
      .font('Sans-SemiBold')
      .fontSize(8.4)
      .fillColor(C.ink)
      .text(s.name ?? s.title, bx, lineY + 5, { width, lineBreak: false, ellipsis: true });
    doc
      .font('Sans')
      .fontSize(7.6)
      .fillColor(C.muted)
      .text(s.name ? s.title : ISSUER.name, bx, lineY + 17, { width, lineBreak: false, ellipsis: true });
  });
  return y + 66;
}

/** Footer on every page: the issuer, the document's reference and "Page x of y". Call once all pages exist. */
export function footers(doc, reference) {
  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i += 1) {
    doc.switchToPage(i);
    const { width, height, margins } = doc.page;
    const bottomMargin = margins.bottom;
    doc.page.margins.bottom = 0; // writing in the footer area must not start a new page
    const fy = height - 30;
    hline(doc, margins.left, width - margins.right, fy - 6);
    doc
      .font('Sans')
      .fontSize(6.4)
      .fillColor(C.faint)
      .text(`${ISSUER.name}   ·   ${ISSUER.addressOneLine}   ·   ${ISSUER.email}   ·   ${reference}`, margins.left, fy, {
        width: width - margins.left - margins.right - 70,
        lineBreak: false,
        ellipsis: true,
      });
    doc
      .font('Sans-SemiBold')
      .fontSize(6.4)
      .fillColor(C.muted)
      .text(`Page ${i - start + 1} of ${count}`, width - margins.right - 70, fy, { width: 70, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottomMargin;
  }
}

/** Crest and MIATA's name as a compact heading at (x, y); `align: 'right'` ends it at x. Returns its height. */
export function brandMark(doc, crest, { x, y, height = 40, align = 'left' }) {
  const crestW = (height * crest.width) / crest.height;
  doc.font('Serif-Bold').fontSize(height * 0.42);
  const shortW = doc.widthOfString(ISSUER.shortName, { characterSpacing: 2.4 });
  doc.font('Sans-SemiBold').fontSize(5.8);
  const nameW = Math.max(shortW, doc.widthOfString(ISSUER.fullName.toUpperCase(), { characterSpacing: 1.2 }) + 2);
  const left = align === 'right' ? x - crestW - 8 - nameW : x;
  doc.image(crest, left, y, { height });
  const tx = left + crestW + 8;
  doc
    .font('Serif-Bold')
    .fontSize(height * 0.42)
    .fillColor(C.navy)
    .text(ISSUER.shortName, tx, y + height * 0.12, { characterSpacing: 2.4, lineBreak: false });
  eyebrow(doc, ISSUER.fullName, tx + 1, y + height * 0.62, { size: 5.8, spacing: 1.2 });
  return height;
}
