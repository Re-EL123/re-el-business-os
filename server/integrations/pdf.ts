import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const NAVY = rgb(5 / 255, 11 / 255, 54 / 255);
const YELLOW = rgb(1, 213 / 255, 0);
const GREY = rgb(0.42, 0.45, 0.52);
const LIGHT = rgb(0.95, 0.96, 0.98);
const WHITE = rgb(1, 1, 1);
const BLACK = rgb(0.07, 0.09, 0.15);

export interface PdfOrg {
  name: string;
  legal_name?: string | null;
  email?: string | null;
  phone?: string | null;
  domain?: string | null;
  address_line1?: string | null;
  city?: string | null;
  province?: string | null;
  postal_code?: string | null;
  country?: string | null;
  vat_number?: string | null;
  registration_number?: string | null;
}

export interface PdfLineItem {
  description: string;
  quantity: number;
  unit_price: number;
  discount_percent?: number;
  tax_rate?: number;
  line_total: number;
}

export interface PdfDocumentInput {
  kind: 'QUOTATION' | 'INVOICE' | 'PROPOSAL';
  title: string;
  number: string | null;
  status: string;
  issueDate: string | null;
  dueDate?: string | null;
  validUntil?: string | null;
  currency: string;
  clientName?: string | null;
  clientContact?: string | null;
  clientEmail?: string | null;
  clientAddress?: string | null;
  items?: PdfLineItem[];
  subtotal?: number;
  discountTotal?: number;
  taxTotal?: number;
  taxRate?: number;
  grandTotal?: number;
  amountPaid?: number;
  balanceDue?: number;
  notes?: string | null;
  terms?: string | null;
  sections?: Array<{ title: string; content: string }>;
  org: PdfOrg;
}

function money(value: number | undefined | null, currency: string): string {
  const n = Number(value ?? 0);
  return `${currency} ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-ZA', { year: 'numeric', month: 'short', day: '2-digit' });
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of String(text ?? '').split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) { lines.push(''); continue; }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) <= maxWidth) {
        line = test;
      } else {
        if (line) lines.push(line);
        if (font.widthOfTextAtSize(word, size) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth) { lines.push(chunk); chunk = ch; } else chunk += ch;
          }
          line = chunk;
        } else line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

async function loadLogo(doc: PDFDocument) {
  try {
    const logoPath = path.join(process.cwd(), 'public', 'assets', 'branding', 'reel-business-os-logo.png');
    const bytes = await readFile(logoPath);
    return await doc.embedPng(bytes);
  } catch {
    return null;
  }
}

interface Cursor {
  page: PDFPage;
  y: number;
}

export async function generateBusinessPdf(input: PdfDocumentInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${input.kind} ${input.number ?? ''} — ${input.title}`.trim());
  doc.setAuthor(input.org.name || 'Re-EL Branding & Technologies');
  doc.setSubject(`${input.kind} document`);
  doc.setCreationDate(new Date());

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await loadLogo(doc);
  const W = 595.28;
  const H = 841.89;
  const M = 44;
  const contentWidth = W - M * 2;

  let page = doc.addPage([W, H]);
  let y = H;

  const drawHeader = (isFirst: boolean) => {
    page.drawRectangle({ x: 0, y: H - 96, width: W, height: 96, color: NAVY });
    page.drawRectangle({ x: 0, y: H - 101, width: W, height: 5, color: YELLOW });
    if (logo) {
      const dim = logo.scale(1);
      const size = 72 / Math.max(dim.width, dim.height);
      page.drawImage(logo, { x: W - M - 72, y: H - 86, width: dim.width * size, height: dim.height * size });
    } else {
      page.drawText('Re-EL', { x: W - M - 66, y: H - 64, size: 26, font: bold, color: YELLOW });
    }
    page.drawText(isFirst ? input.kind : `${input.kind} (continued)`, { x: M, y: H - 46, size: 11, font: bold, color: YELLOW });
    page.drawText(isFirst ? input.title.slice(0, 64) : `${input.number ?? ''}`, { x: M, y: H - 68, size: 17, font: bold, color: WHITE });
    if (isFirst && input.number) page.drawText(input.number, { x: M, y: H - 86, size: 9.5, font, color: rgb(0.82, 0.85, 0.95) });
    y = H - 124;
  };

  const drawFooter = () => {
    const pages = doc.getPages();
    pages.forEach((p, i) => {
      p.drawRectangle({ x: 0, y: 0, width: W, height: 30, color: NAVY });
      p.drawText(`${input.org.name}  •  ${input.org.email ?? ''}  ${input.org.phone ?? ''}  ${input.org.domain ?? ''}`.trim(), { x: M, y: 11, size: 7.5, font, color: WHITE });
      const label = `Page ${i + 1} of ${pages.length}`;
      p.drawText(label, { x: W - M - font.widthOfTextAtSize(label, 7.5), y: 11, size: 7.5, font, color: WHITE });
    });
  };

  const ensureSpace = (needed: number, first = false) => {
    if (y - needed < 48) {
      page = doc.addPage([W, H]);
      drawHeader(first);
    }
  };

  const drawTextBlock = (text: string | null | undefined, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; x?: number; width?: number; lineGap?: number; maxLines?: number } = {}) => {
    if (!text) return;
    const size = opts.size ?? 9.5;
    const f = opts.font ?? font;
    const color = opts.color ?? BLACK;
    const x = opts.x ?? M;
    const width = opts.width ?? contentWidth;
    const lineH = size * (opts.lineGap ?? 1.45);
    const lines = wrapText(text, f, size, width);
    const limited = opts.maxLines ? lines.slice(0, opts.maxLines) : lines;
    for (const line of limited) {
      ensureSpace(lineH + 4);
      page.drawText(line, { x, y, size, font: f, color });
      y -= lineH;
    }
  };

  drawHeader(true);

  // Meta block: two columns (recipient on the left, document facts on the right)
  const topY = y;
  const colLeft = M;
  const colRight = M + contentWidth * 0.58;
  const rightWidth = contentWidth * 0.42;
  page.drawText('PREPARED FOR', { x: colLeft, y, size: 7.5, font: bold, color: GREY });
  y -= 14;
  drawTextBlock(input.clientName || 'Valued client', { font: bold, size: 11, x: colLeft, width: contentWidth * 0.54 });
  drawTextBlock(input.clientContact ?? '', { size: 9, x: colLeft, width: contentWidth * 0.54, color: GREY });
  drawTextBlock(input.clientEmail ?? '', { size: 9, x: colLeft, width: contentWidth * 0.54, color: GREY });
  drawTextBlock(input.clientAddress ?? '', { size: 9, x: colLeft, width: contentWidth * 0.54, color: GREY });
  const leftEndY = y;

  // Right facts
  y = topY;
  const facts: Array<[string, string]> = [];
  facts.push(['Status', input.status]);
  if (input.issueDate) facts.push([input.kind === 'QUOTATION' ? 'Issue date' : 'Invoice date', fmtDate(input.issueDate)]);
  if (input.dueDate) facts.push(['Due date', fmtDate(input.dueDate)]);
  if (input.validUntil) facts.push(['Valid until', fmtDate(input.validUntil)]);
  if (input.number) facts.push(['Document no.', input.number]);
  if (input.grandTotal !== undefined) facts.push(['Total', money(input.grandTotal, input.currency)]);
  for (const [label, value] of facts) {
    page.drawText(label, { x: colRight, y, size: 8, font, color: GREY });
    page.drawText(value, { x: colRight + 70, y, size: 9, font: bold, color: NAVY });
    y -= 14;
  }
  y = Math.min(leftEndY, y) - 12;

  page.drawRectangle({ x: M, y: y - 1, width: contentWidth, height: 0.8, color: rgb(0.85, 0.87, 0.92) });
  y -= 16;

  if (input.sections && input.sections.length > 0) {
    for (const section of input.sections) {
      if (!section.content) continue;
      ensureSpace(40);
      page.drawText((section.title || 'Section').toUpperCase(), { x: M, y, size: 8.5, font: bold, color: NAVY });
      y -= 5;
      page.drawRectangle({ x: M, y, width: 36, height: 2, color: YELLOW });
      y -= 14;
      drawTextBlock(section.content, { size: 9.5 });
      y -= 10;
    }
  }

  if (input.items && input.items.length > 0) {
    const cols = { desc: M + 6, qty: M + 300, price: M + 372, disc: M + 432, total: W - M - 6 };
    ensureSpace(60);
    page.drawRectangle({ x: M, y: y - 18, width: contentWidth, height: 22, color: NAVY });
    page.drawText('DESCRIPTION', { x: cols.desc, y: y - 11, size: 7.5, font: bold, color: WHITE });
    page.drawText('QTY', { x: cols.qty, y: y - 11, size: 7.5, font: bold, color: WHITE });
    page.drawText('UNIT PRICE', { x: cols.price, y: y - 11, size: 7.5, font: bold, color: WHITE });
    page.drawText('DISC.', { x: cols.disc, y: y - 11, size: 7.5, font: bold, color: WHITE });
    const totalLabel = 'LINE TOTAL';
    page.drawText(totalLabel, { x: cols.total - bold.widthOfTextAtSize(totalLabel, 7.5), y: y - 11, size: 7.5, font: bold, color: WHITE });
    y -= 26;

    let rowIndex = 0;
    for (const item of input.items) {
      const descLines = wrapText(item.description || 'Item', font, 9, 250);
      const rowH = Math.max(18, descLines.length * 12 + 8);
      ensureSpace(rowH + 4);
      if (rowIndex % 2 === 0) page.drawRectangle({ x: M, y: y - rowH + 9, width: contentWidth, height: rowH, color: LIGHT });
      let ly = y;
      for (const line of descLines) {
        page.drawText(line, { x: cols.desc, y: ly, size: 9, font, color: BLACK });
        ly -= 12;
      }
      page.drawText(String(Number(item.quantity)), { x: cols.qty, y, size: 9, font, color: BLACK });
      page.drawText(money(item.unit_price, input.currency), { x: cols.price, y, size: 8.5, font, color: BLACK });
      page.drawText(`${Number(item.discount_percent ?? 0)}%`, { x: cols.disc, y, size: 8.5, font, color: BLACK });
      const lineTotal = money(item.line_total, input.currency);
      page.drawText(lineTotal, { x: cols.total - font.widthOfTextAtSize(lineTotal, 9), y, size: 9, font: bold, color: NAVY });
      y -= rowH;
      rowIndex++;
    }
    y -= 10;

    // Totals box
    ensureSpace(110);
    const boxW = 220;
    const boxX = W - M - boxW;
    const rows: Array<[string, string, boolean?]> = [];
    rows.push(['Subtotal', money(input.subtotal ?? 0, input.currency)]);
    if ((input.discountTotal ?? 0) > 0) rows.push(['Discount', `- ${money(input.discountTotal, input.currency)}`]);
    rows.push([`Tax${input.taxRate ? ` (${input.taxRate}%)` : ''}`, money(input.taxTotal ?? 0, input.currency)]);
    rows.push([input.kind === 'INVOICE' ? 'Total due' : 'Grand total', money(input.grandTotal ?? 0, input.currency), true]);
    if (input.kind === 'INVOICE') {
      rows.push(['Amount paid', `- ${money(input.amountPaid ?? 0, input.currency)}`]);
      rows.push(['Balance due', money(input.balanceDue ?? 0, input.currency), true]);
    }
    for (const [label, value, strong] of rows) {
      ensureSpace(22);
      if (strong) page.drawRectangle({ x: boxX - 8, y: y - 6, width: boxW + 8, height: 20, color: strong && label.toLowerCase().includes('balance') ? YELLOW : NAVY });
      const color = strong ? (label.toLowerCase().includes('balance') ? NAVY : WHITE) : BLACK;
      page.drawText(label, { x: boxX, y, size: 9, font: strong ? bold : font, color });
      page.drawText(value, { x: boxX - 8 + boxW - (strong ? bold : font).widthOfTextAtSize(value, 9), y, size: 9, font: strong ? bold : font, color });
      y -= strong ? 24 : 16;
    }
    y -= 8;
  }

  if (input.notes) {
    ensureSpace(50);
    page.drawText('NOTES', { x: M, y, size: 8, font: bold, color: NAVY });
    y -= 14;
    drawTextBlock(input.notes, { size: 9, color: BLACK });
    y -= 8;
  }
  if (input.terms) {
    ensureSpace(50);
    page.drawText('TERMS & CONDITIONS', { x: M, y, size: 8, font: bold, color: NAVY });
    y -= 14;
    drawTextBlock(input.terms, { size: 8.5, color: GREY });
  }

  drawFooter();
  return doc.save();
}

/** Load organisation branding/contact details for PDF headers. */
export async function loadPdfOrg(): Promise<PdfOrg> {
  const { row } = await import('../core/db.js');
  const org = await row<PdfOrg>(`select * from organisations order by created_at asc limit 1`).catch(() => null);
  return {
    name: org?.name || 'Re-EL Branding & Technologies',
    legal_name: org?.legal_name ?? null,
    email: org?.email || 'info@re-el.co.za',
    phone: org?.phone ?? null,
    domain: org?.domain ?? null,
    address_line1: org?.address_line1 ?? null,
    city: org?.city ?? null,
    province: org?.province ?? null,
    postal_code: org?.postal_code ?? null,
    country: org?.country ?? null,
    vat_number: org?.vat_number ?? null,
    registration_number: org?.registration_number ?? null,
  };
}
