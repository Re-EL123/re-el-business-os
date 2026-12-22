import { describe, expect, it } from 'vitest';
import { calculateDocumentLines, deriveInvoiceStatus, effectiveTaxRate, addDays, isoDate } from '../server/services/finance-calc';

describe('Server-authoritative financial calculations', () => {
  it('calculates line totals, discounts and per-line tax', () => {
    const totals = calculateDocumentLines([
      { description: 'Design', quantity: 2, unit_price: 1000, discount_percent: 10, tax_rate: 15 },
      { description: 'Hosting', quantity: 1, unit_price: 500, discount_percent: 0, tax_rate: 0 },
    ], 15);
    // line 1: gross 2000, discount 200, net 1800, tax 270
    // line 2: gross 500, discount 0, net 500, tax 0
    expect(totals.subtotal).toBe(2500);
    expect(totals.discount_total).toBe(200);
    expect(totals.tax_total).toBe(270);
    expect(totals.grand_total).toBe(2570);
    expect(totals.lines[0].line_total).toBe(1800);
    expect(totals.lines[1].tax_rate).toBe(0);
  });

  it('applies the default tax rate when a line omits it', () => {
    const totals = calculateDocumentLines([{ description: 'Service', quantity: 1, unit_price: 100 }], 15);
    expect(totals.lines[0].tax_rate).toBe(15);
    expect(totals.tax_total).toBe(15);
    expect(totals.grand_total).toBe(115);
  });

  it('rejects invalid line items', () => {
    expect(() => calculateDocumentLines([{ description: 'Bad', quantity: -1, unit_price: 100 }])).toThrow();
    expect(() => calculateDocumentLines([{ description: 'Bad', quantity: 1, unit_price: -5 }])).toThrow();
    expect(() => calculateDocumentLines([{ description: 'Bad', quantity: 1, unit_price: 10, discount_percent: 120 }])).toThrow();
  });

  it('rounds money to two decimals', () => {
    const totals = calculateDocumentLines([{ description: 'Odd', quantity: 3, unit_price: 33.333, discount_percent: 33.33, tax_rate: 15 }]);
    expect(totals.grand_total).toBe(76.67);
  });

  it('derives invoice status from balances, credits and due date', () => {
    const future = isoDate(addDays(new Date(), 10));
    const past = isoDate(addDays(new Date(), -10));
    expect(deriveInvoiceStatus({ currentStatus: 'Issued', grandTotal: 100, amountPaid: 100, creditTotal: 0, dueDate: future })).toBe('Paid');
    expect(deriveInvoiceStatus({ currentStatus: 'Issued', grandTotal: 100, amountPaid: 40, creditTotal: 0, dueDate: future })).toBe('Partially paid');
    expect(deriveInvoiceStatus({ currentStatus: 'Issued', grandTotal: 100, amountPaid: 0, creditTotal: 0, dueDate: past })).toBe('Overdue');
    expect(deriveInvoiceStatus({ currentStatus: 'Issued', grandTotal: 100, amountPaid: 60, creditTotal: 40, dueDate: future })).toBe('Paid');
    expect(deriveInvoiceStatus({ currentStatus: 'Draft', grandTotal: 100, amountPaid: 0, creditTotal: 0, dueDate: past })).toBe('Draft');
    expect(deriveInvoiceStatus({ currentStatus: 'Cancelled', grandTotal: 100, amountPaid: 0, creditTotal: 0, dueDate: past })).toBe('Cancelled');
  });

  it('computes the effective (weighted) tax rate', () => {
    const totals = calculateDocumentLines([
      { description: 'A', quantity: 1, unit_price: 100, tax_rate: 15 },
      { description: 'B', quantity: 1, unit_price: 100, tax_rate: 0 },
    ], 0);
    expect(effectiveTaxRate(totals.lines)).toBe(7.5);
  });
});
