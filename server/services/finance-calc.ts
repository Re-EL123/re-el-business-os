import { ApiError } from '../core/errors.js';
import { round2 } from '../core/http.js';

export interface RawLineInput {
  service_id?: string | null;
  description?: string | null;
  quantity?: number | string;
  unit_price?: number | string;
  discount_percent?: number | string;
  tax_rate?: number | string;
}

export interface CalculatedLine {
  service_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  discount_percent: number;
  tax_rate: number;
  line_total: number;
  gross_total: number;
  discount_amount: number;
  tax_amount: number;
  position: number;
}

export interface DocumentTotals {
  lines: CalculatedLine[];
  subtotal: number;
  discount_total: number;
  tax_total: number;
  grand_total: number;
}

/**
 * Server-authoritative financial maths (never trust client-computed totals):
 *   line gross  = quantity × unit_price
 *   line total  = quantity × unit_price × (1 − discount_percent / 100)   (excluding tax)
 *   subtotal    = Σ line gross
 *   discount    = Σ line gross × discount_percent / 100
 *   tax         = Σ line_total × tax_rate / 100  (per line)
 *   grand total = subtotal − discount + tax
 */
export function calculateDocumentLines(rawItems: RawLineInput[], defaultTaxRate = 0): DocumentTotals {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw ApiError.validation('At least one line item is required.', [{ field: 'items', message: 'Add at least one line item.' }]);
  }
  if (rawItems.length > 200) {
    throw ApiError.validation('Too many line items (maximum 200).', [{ field: 'items', message: 'Maximum 200 line items.' }]);
  }
  const errors: Array<{ field: string; message: string }> = [];
  const lines: CalculatedLine[] = rawItems.map((raw, index) => {
    const quantity = Number(raw.quantity ?? 1);
    const unitPrice = Number(raw.unit_price ?? 0);
    const discount = Number(raw.discount_percent ?? 0);
    const taxRate = raw.tax_rate === undefined || raw.tax_rate === null || (raw.tax_rate as any) === '' ? Number(defaultTaxRate) : Number(raw.tax_rate);
    const description = String(raw.description ?? '').trim();
    if (!description) errors.push({ field: `items.${index}.description`, message: 'Description is required.' });
    if (!Number.isFinite(quantity) || quantity <= 0) errors.push({ field: `items.${index}.quantity`, message: 'Quantity must be greater than 0.' });
    if (!Number.isFinite(unitPrice) || unitPrice < 0) errors.push({ field: `items.${index}.unit_price`, message: 'Unit price cannot be negative.' });
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) errors.push({ field: `items.${index}.discount_percent`, message: 'Discount must be between 0 and 100.' });
    if (!Number.isFinite(taxRate) || taxRate < 0) errors.push({ field: `items.${index}.tax_rate`, message: 'Tax rate cannot be negative.' });
    const gross = round2(quantity * unitPrice);
    const discountAmount = round2(gross * (discount / 100));
    const lineTotal = round2(gross - discountAmount);
    const taxAmount = round2(lineTotal * (taxRate / 100));
    return {
      service_id: raw.service_id ?? null,
      description,
      quantity: round2(quantity),
      unit_price: round2(unitPrice),
      discount_percent: round2(discount),
      tax_rate: round2(taxRate),
      line_total: lineTotal,
      gross_total: gross,
      discount_amount: discountAmount,
      tax_amount: taxAmount,
      position: index + 1,
    };
  });
  if (errors.length > 0) throw ApiError.validation('Please correct the highlighted line items.', errors);

  const subtotal = round2(lines.reduce((s, l) => s + l.gross_total, 0));
  const discount_total = round2(lines.reduce((s, l) => s + l.discount_amount, 0));
  const tax_total = round2(lines.reduce((s, l) => s + l.tax_amount, 0));
  const grand_total = round2(subtotal - discount_total + tax_total);
  return { lines, subtotal, discount_total, tax_total, grand_total };
}

export function effectiveTaxRate(lines: CalculatedLine[]): number {
  const taxable = lines.reduce((s, l) => s + l.line_total, 0);
  if (taxable <= 0) return lines[0]?.tax_rate ?? 0;
  const rate = lines.reduce((s, l) => s + l.tax_rate * l.line_total, 0) / taxable;
  return round2(rate);
}

/** Compute invoice status from balances (excluding cancelled/draft-locked cases). */
export function deriveInvoiceStatus(opts: { currentStatus: string; grandTotal: number; amountPaid: number; creditTotal: number; dueDate: string }): string {
  if (['Draft', 'Cancelled'].includes(opts.currentStatus)) return opts.currentStatus;
  const outstanding = round2(Number(opts.grandTotal) - Number(opts.creditTotal) - Number(opts.amountPaid));
  if (outstanding <= 0.004) return 'Paid';
  if (Number(opts.amountPaid) > 0) return 'Partially paid';
  const due = new Date(`${opts.dueDate}T23:59:59`);
  if (!Number.isNaN(due.getTime()) && due.getTime() < Date.now()) return 'Overdue';
  return opts.currentStatus === 'Overdue' ? 'Sent' : opts.currentStatus;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
