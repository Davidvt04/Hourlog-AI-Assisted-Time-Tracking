import PDFDocument from 'pdfkit';
import type { Block } from '../core/report.ts';

const BRAND = 'Hourlog: AI-Assisted Time Tracking';
const INK = '#1e1b4b';
const ACCENT = '#4338ca';
const MUTED = '#6b7280';
const LINE = '#e0e7ff';
const MARGIN = 48;

export interface PdfOptions {
  /** PNG of the logo, shown in the header and in the footer of every page. */
  logo?: Buffer;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ');

/** Writes text where `**...**` is bold. */
function richText(doc: PDFKit.PDFDocument, text: string, font = 'Helvetica', options: PDFKit.Mixins.TextOptions = {}) {
  const parts = text.split('**');
  parts.forEach((part, i) => {
    if (!part) return;
    doc.font(i % 2 ? 'Helvetica-Bold' : font).text(part, { ...options, continued: i < parts.length - 1 });
  });
  if (parts[parts.length - 1] === '') doc.text('', { continued: false });
  doc.font(font);
}

/** Keeps a heading from being left alone at the bottom of a page. */
function room(doc: PDFKit.PDFDocument, needed: number) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - needed) doc.addPage();
}

function drawTable(doc: PDFKit.PDFDocument, headers: string[], rows: string[][]) {
  const width = doc.page.width - MARGIN * 2;
  const weight = headers.map((_, c) => Math.min(60, Math.max(headers[c].length, ...rows.map((r) => oneLine(r[c] ?? '').length))) + 4);
  const sum = weight.reduce((a, b) => a + b, 0);
  const columnStyles = weight.map((w) => (w / sum) * width);
  const header = headers.map((h) => ({
    text: h,
    font: { family: 'Helvetica-Bold' },
    backgroundColor: '#eef2ff',
    textColor: INK,
  }));
  const body = rows.map((r) => r.map((c) => oneLine(c)));
  doc.fontSize(9).font('Helvetica');
  doc.table({
    columnStyles,
    defaultStyle: { padding: [4, 6], borderColor: LINE, textColor: '#111827' },
    data: [header, ...body],
  });
  doc.moveDown(0.8);
}

/** Draws the report blocks as a PDF and returns its bytes. */
export function renderPdf(blocks: Block[], options: PdfOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: MARGIN, bottom: MARGIN + 14, left: MARGIN, right: MARGIN },
      bufferPages: true,
      info: { Title: 'Hours log', Creator: BRAND, Producer: BRAND },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header with the source of the report
    const top = doc.y;
    if (options.logo) doc.image(options.logo, MARGIN, top, { width: 40 });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(15).text('Hourlog', MARGIN + 52, top + 6);
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('AI-Assisted Time Tracking', MARGIN + 52, top + 25);
    doc.moveTo(MARGIN, top + 52).lineTo(doc.page.width - MARGIN, top + 52).strokeColor(LINE).lineWidth(1).stroke();
    doc.x = MARGIN;
    doc.y = top + 68;

    for (const b of blocks) {
      doc.x = MARGIN;
      switch (b.type) {
        case 'title':
          doc.fillColor(INK).font('Helvetica-Bold').fontSize(22).text(b.text);
          doc.moveDown(0.2);
          break;
        case 'meta':
          doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9.5).text(b.text);
          doc.moveDown(0.8);
          break;
        case 'text':
          doc.fillColor('#111827').fontSize(11);
          for (const line of b.lines) richText(doc, line);
          doc.moveDown(0.6);
          break;
        case 'note': {
          doc.fontSize(10);
          const h = doc.heightOfString(b.text, { width: doc.page.width - MARGIN * 2 - 14 });
          room(doc, h + 12);
          const y = doc.y;
          doc.rect(MARGIN, y, 3, h + 8).fill('#f59e0b');
          doc.fillColor('#92400e').font('Helvetica').text(b.text, MARGIN + 12, y + 4, { width: doc.page.width - MARGIN * 2 - 14 });
          doc.x = MARGIN;
          doc.y = y + h + 18;
          break;
        }
        case 'heading':
          room(doc, 90);
          doc.moveDown(b.level === 2 ? 0.8 : 0.3);
          doc.fillColor(b.level === 2 ? INK : ACCENT).font('Helvetica-Bold').fontSize(b.level === 2 ? 16 : 12.5).text(b.text);
          doc.moveDown(0.4);
          break;
        case 'table':
          drawTable(doc, b.headers, b.rows);
          break;
        case 'bullets':
          doc.fillColor('#111827').fontSize(10);
          for (const item of b.items) {
            richText(doc, '•  ' + oneLine(item), 'Helvetica', { indent: 0, lineGap: 2 });
          }
          doc.moveDown(0.6);
          break;
      }
    }

    // Footer on every page: logo, source and page number
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const y = doc.page.height - MARGIN + 4;
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // writing in the margin must not open a new page
      doc.moveTo(MARGIN, y - 8).lineTo(doc.page.width - MARGIN, y - 8).strokeColor(LINE).lineWidth(0.7).stroke();
      let x = MARGIN;
      if (options.logo) {
        doc.image(options.logo, MARGIN, y - 2, { width: 14 });
        x += 20;
      }
      doc.fillColor(MUTED).font('Helvetica').fontSize(8);
      doc.text(`Generated with ${BRAND}`, x, y + 1, { lineBreak: false });
      doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN, y + 1, { width: doc.page.width - MARGIN * 2, align: 'right', lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
    doc.end();
  });
}
