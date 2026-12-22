import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { round2, type Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { env } from '../core/env.js';
import { calculateDocumentLines, deriveInvoiceStatus, addDays, isoDate, effectiveTaxRate, type RawLineInput } from './finance-calc.js';
import { sendEmail, textToHtml } from '../integrations/email.js';
import { generateBusinessPdf, loadPdfOrg } from '../integrations/pdf.js';
import { createActivity, createNotification } from './notify.js';
import { startWorkflowExecution, type WorkflowRecord } from './automation-engine.js';

async function nextNumber(key: string): Promise<string> {
  const r = await row<{ n: string }>(`select app.next_document_number($1) as n`, [key]);
  return r!.n;
}

async function defaultTaxRate(): Promise<number> {
  const t = await row<{ rate: string }>(`select rate from tax_configurations where is_default = true and is_active = true order by effective_from desc limit 1`);
  return t ? Number(t.rate) : 0;
}

function assertFinance(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

async function clientContext(clientId?: string | null, companyId?: string | null) {
  let client: any = null;
  if (clientId) client = await row<any>(`select * from clients where id = $1 and deleted_at is null`, [clientId]);
  const compId = companyId ?? client?.company_id ?? null;
  const company = compId ? await row<any>(`select * from companies where id = $1`, [compId]) : null;
  const contact = client?.primary_contact_id ? await row<any>(`select * from contacts where id = $1`, [client.primary_contact_id]) : null;
  return {
    client,
    company,
    contact,
    companyId: compId,
    clientId: client?.id ?? null,
    clientName: company?.name ?? null,
    contactName: contact ? `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() : null,
    email: client?.billing_email ?? contact?.email ?? company?.email ?? null,
    address: client?.billing_address ?? ([company?.address_line1, company?.city, company?.province, company?.postal_code].filter(Boolean).join(', ') || null),
    paymentTermsDays: Number(client?.payment_terms_days ?? 30),
    currency: env('DEFAULT_CURRENCY', 'ZAR'),
  };
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------
export interface InvoiceInput {
  client_id?: string | null;
  company_id?: string | null;
  project_id?: string | null;
  quotation_id?: string | null;
  opportunity_id?: string | null;
  issue_date?: string;
  due_date?: string;
  currency?: string;
  exchange_rate?: number;
  tax_rate?: number;
  notes?: string | null;
  terms?: string | null;
  items?: RawLineInput[];
}

export async function getInvoiceFull(id: string, opts: { clientIds?: string[] } = {}) {
  const invoice = await row<any>(
    `select i.*, co.name as company_name, co.email as company_email,
            trim(coalesce(ct.first_name,'') || ' ' || coalesce(ct.last_name,'')) as contact_name,
            c.billing_email, c.payment_terms_days, p.name as project_name, p.project_code,
            q.quotation_number, o.title as opportunity_title
     from invoices i
     left join companies co on co.id = i.company_id
     left join clients c on c.id = i.client_id
     left join contacts ct on ct.id = c.primary_contact_id
     left join projects p on p.id = i.project_id
     left join quotations q on q.id = i.quotation_id
     left join opportunities o on o.id = i.opportunity_id
     where i.id = $1 and i.deleted_at is null`,
    [id],
  );
  if (!invoice) throw ApiError.notFound('Invoice');
  if (opts.clientIds && (!invoice.company_id || !opts.clientIds.includes(invoice.company_id))) throw ApiError.notFound('Invoice');
  const items = await rows<any>(`select * from invoice_items where invoice_id = $1 order by position asc, created_at asc`, [id]);
  const payments = await rows<any>(
    `select p.*, ip.amount_applied from payments p left join invoice_payments ip on ip.payment_id = p.id and ip.invoice_id = $1 where p.invoice_id = $1 order by p.created_at desc`,
    [id],
  );
  const creditNotes = await rows<any>(`select * from credit_notes where invoice_id = $1 order by created_at desc`, [id]);
  return { ...invoice, items, payments, credit_notes: creditNotes };
}

export async function createInvoiceDraft(auth: AuthContext, input: InvoiceInput, c?: Ctx, opts: { inTx?: boolean } = {}) {
  const run = async () => {
    let items = input.items;
    let quotation: any = null;
    if ((!items || items.length === 0) && input.quotation_id) {
      quotation = await row<any>(`select * from quotations where id = $1 and deleted_at is null`, [input.quotation_id]);
      if (!quotation) throw ApiError.notFound('Quotation');
      items = (await rows<any>(`select * from quotation_items where quotation_id = $1 order by position asc`, [input.quotation_id])).map((it) => ({
        service_id: it.service_id, description: it.description, quantity: Number(it.quantity), unit_price: Number(it.unit_price), discount_percent: Number(it.discount_percent), tax_rate: Number(it.tax_rate),
      }));
    }
    const defaultRate = input.tax_rate !== undefined ? Number(input.tax_rate) : (quotation ? Number(quotation.tax_rate) : await defaultTaxRate());
    if (items && items.length > 0 && items.every((it) => it.tax_rate === undefined || it.tax_rate === null || (it.tax_rate as any) === '') && defaultRate) {
      items = items.map((it) => ({ ...it, tax_rate: defaultRate }));
    }
    const totals = calculateDocumentLines(items ?? [], defaultRate);
    const ctx = await clientContext(input.client_id ?? quotation?.client_id, input.company_id ?? quotation?.company_id);
    const issueDate = input.issue_date || isoDate(new Date());
    const dueDate = input.due_date || isoDate(addDays(new Date(`${issueDate}T00:00:00Z`), ctx.paymentTermsDays));
    const currency = input.currency || quotation?.currency || ctx.currency;
    const exchangeRate = Number(input.exchange_rate ?? 1) || 1;

    const invoice = await row<any>(
      `insert into invoices (client_id, company_id, project_id, quotation_id, opportunity_id, issue_date, due_date, currency, exchange_rate, exchange_rate_date,
         subtotal, discount_total, tax_total, grand_total, amount_paid, balance_due, tax_rate, status, notes, terms, credit_total, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$6,$10,$11,$12,$13,0,$13,$14,'Draft',$15,$16,0,$17) returning *`,
      [
        ctx.clientId, ctx.companyId, input.project_id ?? null, input.quotation_id ?? null, input.opportunity_id ?? quotation?.opportunity_id ?? null,
        issueDate, dueDate, currency, exchangeRate, totals.subtotal, totals.discount_total, totals.tax_total, totals.grand_total,
        effectiveTaxRate(totals.lines), input.notes ?? null, input.terms ?? null, auth.userId,
      ],
    );
    for (const line of totals.lines) {
      await query(
        `insert into invoice_items (invoice_id, service_id, description, quantity, unit_price, discount_percent, tax_rate, line_total, position)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [invoice.id, line.service_id, line.description, line.quantity, line.unit_price, line.discount_percent, line.tax_rate, line.line_total, line.position],
      );
    }
    await writeAudit(c, { action: 'finance.invoices.create_draft', entityType: 'invoices', entityId: invoice.id, module: 'finance', summary: `Created invoice draft for ${ctx.clientName ?? 'client'} (${currency} ${totals.grand_total})`, after: { ...invoice, items: totals.lines } });
    return getInvoiceFull(invoice.id);
  };
  return opts.inTx ? run() : withTransaction(run);
}

export async function updateInvoiceDraft(auth: AuthContext, id: string, input: Partial<InvoiceInput>, c?: Ctx) {
  assertFinance(auth, 'finance.invoices.update');
  return withTransaction(async () => {
    const invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null for update`, [id]);
    if (!invoice) throw ApiError.notFound('Invoice');
    if (invoice.status !== 'Draft') throw ApiError.conflict('Only draft invoices can be edited. Issued invoices must be corrected with a credit note.', 'INVOICE_NOT_DRAFT');
    const patch: Record<string, unknown> = {};
    for (const k of ['client_id', 'company_id', 'project_id', 'quotation_id', 'opportunity_id', 'issue_date', 'due_date', 'currency', 'notes', 'terms'] as const) {
      if (input[k] !== undefined) patch[k] = input[k] === '' ? null : input[k];
    }
    if (input.exchange_rate !== undefined) patch.exchange_rate = Number(input.exchange_rate) || 1;

    if (input.items !== undefined) {
      const defaultRate = input.tax_rate !== undefined ? Number(input.tax_rate) : Number(invoice.tax_rate);
      const prepared = input.items.map((it) => (it.tax_rate === undefined || it.tax_rate === null || (it.tax_rate as any) === '') ? { ...it, tax_rate: defaultRate } : it);
      const totals = calculateDocumentLines(prepared, defaultRate);
      await query(`delete from invoice_items where invoice_id = $1`, [id]);
      for (const line of totals.lines) {
        await query(
          `insert into invoice_items (invoice_id, service_id, description, quantity, unit_price, discount_percent, tax_rate, line_total, position)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, line.service_id, line.description, line.quantity, line.unit_price, line.discount_percent, line.tax_rate, line.line_total, line.position],
        );
      }
      Object.assign(patch, { subtotal: totals.subtotal, discount_total: totals.discount_total, tax_total: totals.tax_total, grand_total: totals.grand_total, tax_rate: input.tax_rate !== undefined ? Number(input.tax_rate) : Number(invoice.tax_rate) });
    } else if (input.tax_rate !== undefined) {
      patch.tax_rate = Number(input.tax_rate);
    }

    const keys = Object.keys(patch);
    if (keys.length > 0) {
      const values = keys.map((k) => patch[k]);
      const sets = keys.map((k, i) => `${k} = $${i + 1}`);
      values.push(id);
      await query(`update invoices set ${sets.join(', ')} where id = $${values.length}`, values);
    }
    const fresh = await row<any>(`select * from invoices where id = $1`, [id]);
    const newBalance = round2(Number(fresh.grand_total) - Number(fresh.credit_total) - Number(fresh.amount_paid));
    await query(`update invoices set balance_due = $2 where id = $1`, [id, Math.max(0, newBalance)]);
    await writeAudit(c, { action: 'finance.invoices.update_draft', entityType: 'invoices', entityId: id, module: 'finance', summary: 'Updated invoice draft', before: invoice, after: fresh });
    return getInvoiceFull(id);
  });
}

export async function issueInvoice(auth: AuthContext, id: string, c?: Ctx) {
  assertFinance(auth, 'finance.invoices.issue');
  return withTransaction(async () => {
    const invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null for update`, [id]);
    if (!invoice) throw ApiError.notFound('Invoice');
    if (invoice.status !== 'Draft') throw ApiError.conflict(`Invoice is already ${invoice.status}.`, 'INVOICE_NOT_DRAFT');
    if (invoice.invoice_number) throw ApiError.conflict('Invoice has already been numbered.', 'INVOICE_ALREADY_NUMBERED');
    const items = await rows<any>(`select * from invoice_items where invoice_id = $1 order by position asc`, [id]);
    if (items.length === 0) throw ApiError.validation('Cannot issue an invoice without line items.', [{ field: 'items', message: 'Add at least one line item.' }]);
    const number = await nextNumber('INVOICE');
    const balance = round2(Number(invoice.grand_total) - Number(invoice.credit_total) - Number(invoice.amount_paid));
    const updated = await row<any>(`update invoices set invoice_number = $2, status = 'Issued', balance_due = $3 where id = $1 returning *`, [id, number, Math.max(0, balance)]);
    await query(
      `insert into financial_transactions (transaction_type, reference_type, reference_id, client_id, project_id, direction, amount, currency, exchange_rate, reporting_amount, transaction_date, description, created_by)
       values ('invoice','invoice',$1,$2,$3,'inflow',$4,$5,$6,$7,$8,$9,$10)`,
      [id, invoice.client_id, invoice.project_id, invoice.grand_total, invoice.currency, invoice.exchange_rate, round2(Number(invoice.grand_total) * Number(invoice.exchange_rate || 1)), invoice.issue_date, `Invoice ${number} issued`, auth.userId],
    );
    await writeAudit(c, { action: 'finance.invoices.issue', entityType: 'invoices', entityId: id, module: 'finance', summary: `Issued invoice ${number}`, before: invoice, after: updated });
    return getInvoiceFull(id);
  });
}

export async function sendInvoice(auth: AuthContext, id: string, input: { method?: 'email' | 'manual'; email?: string; note?: string }, c?: Ctx) {
  assertFinance(auth, 'finance.invoices.send');
  const invoice = await getInvoiceFull(id);
  if (invoice.status === 'Draft') throw ApiError.badRequest('INVOICE_NOT_ISSUED', 'Issue the invoice before sending it.');
  if (invoice.status === 'Cancelled') throw ApiError.badRequest('INVOICE_CANCELLED', 'Cancelled invoices cannot be sent.');
  const method = input.method ?? 'email';
  if (method === 'manual') {
    const updated = await row<any>(
      `update invoices set status = case when status in ('Issued','Overdue') then 'Sent' else status end, sent_at = coalesce(sent_at, now()) where id = $1 returning *`,
      [id],
    );
    await query(
      `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, occurred_at, status, direction_source, created_by)
       values ('email','outbound',$1,$2,'invoice',$3,$4,now(),'recorded_manual','manual',$5)`,
      [`Invoice ${invoice.invoice_number}`, `Invoice marked as manually delivered. ${input.note ?? ''}`.trim(), id, invoice.client_id, auth.userId],
    );
    await writeAudit(c, { action: 'finance.invoices.mark_sent_manual', entityType: 'invoices', entityId: id, module: 'finance', summary: `Recorded manual delivery of invoice ${invoice.invoice_number}`, after: { note: input.note ?? null } });
    return { invoice: await getInvoiceFull(id), delivery: 'manual' as const };
  }

  const to = input.email || invoice.billing_email || invoice.company_email;
  if (!to) throw ApiError.badRequest('RECIPIENT_REQUIRED', 'No billing email is available. Add an email or use manual delivery recording.');
  const subject = `Invoice ${invoice.invoice_number} from Re-EL Branding & Technologies`;
  const text = [
    `Dear ${invoice.contact_name || invoice.company_name || 'Client'},`, '',
    `Please find invoice ${invoice.invoice_number} for ${invoice.currency} ${Number(invoice.balance_due).toFixed(2)}, due on ${invoice.due_date}.`,
    `View and download it in the client portal: ${env('APP_URL', 'http://localhost:5173')}/portal/invoices`, '',
    'Kind regards,', 'Re-EL Branding & Technologies',
  ].join('\n');
  const result = await sendEmail({ to, subject, text, html: textToHtml(text) });
  // Only reached when the provider confirmed acceptance with a message id.
  const emailRow = await row<any>(
    `insert into email_messages (direction, provider, provider_message_id, from_email, from_name, to_emails, subject, body_text, status, related_type, related_id, contact_id, company_id, prepared_by, approved_by, approved_at, sent_at, created_by)
     values ('outbound',$1,$2,$3,$4,$5,$6,$7,'sent','invoice',$8,$9,$10,$11,$11,now(),now(),$11) returning *`,
    [result.provider, result.providerMessageId, env('REEL_MAILER_FROM') || env('EMAIL_FROM_ADDRESS', ''), env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'), [to], subject, text, id, invoice.client_id ? null : null, invoice.company_id, auth.userId],
  );
  const updated = await row<any>(
    `update invoices set status = case when status in ('Issued','Overdue') then 'Sent' else status end, sent_at = coalesce(sent_at, now()) where id = $1 returning *`,
    [id],
  );
  await query(
    `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, occurred_at, status, provider, provider_message_id, created_by)
     values ('email','outbound',$1,$2,'invoice',$3,$4,now(),'sent',$5,$6,$7)`,
    [subject, `Invoice ${invoice.invoice_number} sent to ${to}`, id, invoice.client_id, result.provider, result.providerMessageId, auth.userId],
  );
  await writeAudit(c, { action: 'finance.invoices.send', entityType: 'invoices', entityId: id, module: 'finance', summary: `Sent invoice ${invoice.invoice_number} to ${to} via ${result.provider}`, after: { provider_message_id: result.providerMessageId, email_message_id: emailRow?.id } });
  return { invoice: await getInvoiceFull(id), delivery: result.provider, providerMessageId: result.providerMessageId };
}

export async function cancelInvoice(auth: AuthContext, id: string, reason: string, c?: Ctx) {
  assertFinance(auth, 'finance.invoices.update');
  return withTransaction(async () => {
    const invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null for update`, [id]);
    if (!invoice) throw ApiError.notFound('Invoice');
    if (invoice.status === 'Cancelled') throw ApiError.conflict('Invoice is already cancelled.', 'INVOICE_ALREADY_CANCELLED');
    if (Number(invoice.amount_paid) > 0) throw ApiError.conflict('Invoices with verified payments cannot be cancelled. Issue a credit note instead.', 'INVOICE_HAS_PAYMENTS');
    const updated = await row<any>(`update invoices set status = 'Cancelled', cancelled_at = now(), balance_due = 0, notes = coalesce(notes, '') || $2 where id = $1 returning *`, [id, `\nCancelled: ${reason}`]);
    if (invoice.invoice_number) {
      await query(
        `insert into financial_transactions (transaction_type, reference_type, reference_id, client_id, project_id, direction, amount, currency, exchange_rate, reporting_amount, transaction_date, description, created_by)
         values ('adjustment','invoice_cancellation',$1,$2,$3,'outflow',$4,$5,$6,$7,current_date,$8,$9)
         on conflict (transaction_type, reference_type, reference_id) do nothing`,
        [id, invoice.client_id, invoice.project_id, invoice.grand_total, invoice.currency, invoice.exchange_rate, round2(Number(invoice.grand_total) * Number(invoice.exchange_rate || 1)), `Invoice ${invoice.invoice_number} cancelled: ${reason}`, auth.userId],
      );
    }
    await writeAudit(c, { action: 'finance.invoices.cancel', entityType: 'invoices', entityId: id, module: 'finance', summary: `Cancelled invoice ${invoice.invoice_number ?? '(draft)'}`, before: invoice, after: updated });
    return getInvoiceFull(id);
  });
}

export async function invoicePdf(id: string, clientIds?: string[]): Promise<{ bytes: Uint8Array; fileName: string }> {
  const invoice = await getInvoiceFull(id, { clientIds });
  const org = await loadPdfOrg();
  const bytes = await generateBusinessPdf({
    kind: 'INVOICE', title: invoice.title ?? `Invoice for ${invoice.company_name ?? invoice.contact_name ?? 'client'}`, number: invoice.invoice_number,
    status: invoice.status, issueDate: invoice.issue_date, dueDate: invoice.due_date, currency: invoice.currency,
    clientName: invoice.company_name, clientContact: invoice.contact_name, clientEmail: invoice.billing_email ?? invoice.company_email, clientAddress: invoice.billing_address,
    items: invoice.items.map((it: any) => ({ description: it.description, quantity: Number(it.quantity), unit_price: Number(it.unit_price), discount_percent: Number(it.discount_percent), tax_rate: Number(it.tax_rate), line_total: Number(it.line_total) })),
    subtotal: Number(invoice.subtotal), discountTotal: Number(invoice.discount_total), taxTotal: Number(invoice.tax_total), taxRate: Number(invoice.tax_rate),
    grandTotal: Number(invoice.grand_total), amountPaid: Number(invoice.amount_paid), balanceDue: Number(invoice.balance_due),
    notes: invoice.notes, terms: invoice.terms, org,
  });
  return { bytes, fileName: `Invoice-${invoice.invoice_number ?? 'draft'}.pdf` };
}

// ---------------------------------------------------------------------------
// Payments & receipts
// ---------------------------------------------------------------------------
export async function recordPayment(auth: AuthContext, input: { invoice_id?: string | null; client_id?: string | null; amount: number; currency?: string; exchange_rate?: number; payment_date?: string; payment_method?: string; provider?: string | null; transaction_id?: string | null; notes?: string | null }, c?: Ctx) {
  assertFinance(auth, 'finance.payments.record');
  const amount = round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw ApiError.validation('Payment amount must be greater than zero.', [{ field: 'amount', message: 'Enter an amount greater than 0.' }]);
  return withTransaction(async () => {
    let invoice: any = null;
    if (input.invoice_id) {
      invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null`, [input.invoice_id]);
      if (!invoice) throw ApiError.notFound('Invoice');
      if (invoice.status === 'Draft') throw ApiError.badRequest('INVOICE_NOT_ISSUED', 'Payments can only be recorded against issued invoices.');
      if (invoice.status === 'Cancelled') throw ApiError.badRequest('INVOICE_CANCELLED', 'Payments cannot be recorded against a cancelled invoice.');
      if (input.currency && input.currency !== invoice.currency) {
        throw ApiError.validation(`Payment currency (${input.currency}) must match the invoice currency (${invoice.currency}).`, [{ field: 'currency', message: 'Currency must match the invoice.' }]);
      }
    }
    const currency = invoice?.currency ?? input.currency ?? env('DEFAULT_CURRENCY', 'ZAR');
    const exchangeRate = Number(input.exchange_rate ?? invoice?.exchange_rate ?? 1) || 1;
    const reference = await nextNumber('PAYMENT');
    const payment = await row<any>(
      `insert into payments (payment_reference, invoice_id, client_id, amount, currency, exchange_rate, exchange_rate_date, reporting_amount, payment_date, payment_method, provider, transaction_id, verification_status, recorded_by, notes)
       values ($1,$2,$3,$4,$5,$6,coalesce($7, current_date),$8,coalesce($9, current_date),$10,$11,$12,'pending',$13,$14) returning *`,
      [reference, invoice?.id ?? null, invoice?.client_id ?? input.client_id ?? null, amount, currency, exchangeRate, input.payment_date ?? null, round2(amount * exchangeRate), input.payment_date ?? null, input.payment_method ?? 'eft', input.provider ?? null, input.transaction_id ?? null, auth.userId, input.notes ?? null],
    );
    await createNotification({ category: 'finance', title: `Payment ${reference} awaiting verification`, body: `${currency} ${amount.toFixed(2)} recorded${invoice ? ` for invoice ${invoice.invoice_number ?? invoice.id}` : ''}. Verify before it affects balances.`, priority: 'normal', relatedType: 'payment', relatedId: payment.id, actionUrl: `/app/finance/payments`, createdBy: auth.userId });
    await writeAudit(c, { action: 'finance.payments.record', entityType: 'payments', entityId: payment.id, module: 'finance', summary: `Recorded pending payment ${reference} (${currency} ${amount})`, after: payment });
    return payment;
  });
}

export async function verifyPayment(auth: AuthContext, id: string, input: { notes?: string } = {}, c?: Ctx) {
  assertFinance(auth, 'finance.payments.verify');
  return withTransaction(async () => {
    const payment = await row<any>(`select * from payments where id = $1 for update`, [id]);
    if (!payment) throw ApiError.notFound('Payment');
    if (payment.verification_status !== 'pending') throw ApiError.conflict(`This payment is already ${payment.verification_status}.`, 'PAYMENT_NOT_PENDING');
    const amount = round2(Number(payment.amount));
    const exchangeRate = Number(payment.exchange_rate || 1);
    const reporting = round2(amount * exchangeRate);
    let invoice: any = null;

    if (payment.invoice_id) {
      invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null for update`, [payment.invoice_id]);
      if (!invoice) throw ApiError.notFound('Invoice');
      if (invoice.status === 'Cancelled') throw ApiError.badRequest('INVOICE_CANCELLED', 'Cannot verify a payment for a cancelled invoice.');
      const outstanding = round2(Number(invoice.grand_total) - Number(invoice.credit_total) - Number(invoice.amount_paid));
      if (amount > outstanding + 0.004) {
        throw ApiError.validation(`Payment exceeds the outstanding balance of ${invoice.currency} ${outstanding.toFixed(2)}.`, [{ field: 'amount', message: `Maximum outstanding balance is ${outstanding.toFixed(2)}.` }], 'OVERPAYMENT');
      }
      const newPaid = round2(Number(invoice.amount_paid) + amount);
      const status = deriveInvoiceStatus({ currentStatus: invoice.status, grandTotal: Number(invoice.grand_total), amountPaid: newPaid, creditTotal: Number(invoice.credit_total), dueDate: invoice.due_date });
      const balance = round2(Number(invoice.grand_total) - Number(invoice.credit_total) - newPaid);
      await query(
        `update invoices set amount_paid = $2, balance_due = $3, status = $4, paid_at = case when $4 = 'Paid' then now() else paid_at end where id = $1`,
        [invoice.id, newPaid, Math.max(0, balance), status],
      );
      await query(`insert into invoice_payments (invoice_id, payment_id, amount_applied) values ($1,$2,$3)`, [invoice.id, id, amount]);
    }

    const updated = await row<any>(
      `update payments set verification_status = 'verified', verified_at = now(), verified_by = $2, reporting_amount = $3, notes = case when $4 <> '' then coalesce(notes, '') || $4 else notes end where id = $1 returning *`,
      [id, auth.userId, reporting, input.notes ? `\nVerification: ${input.notes}` : ''],
    );
    const receiptNumber = await nextNumber('RECEIPT');
    const receipt = await row<any>(
      `insert into receipts (receipt_number, payment_id, invoice_id, client_id, amount, currency, issued_by, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [receiptNumber, id, payment.invoice_id, invoice?.client_id ?? payment.client_id, amount, payment.currency, auth.userId, input.notes ?? null],
    );
    await query(
      `insert into financial_transactions (transaction_type, reference_type, reference_id, client_id, project_id, direction, amount, currency, exchange_rate, reporting_amount, transaction_date, description, created_by)
       values ('payment','payment',$1,$2,$3,'inflow',$4,$5,$6,$7,$8,$9,$10)`,
      [id, invoice?.client_id ?? payment.client_id, invoice?.project_id ?? null, amount, payment.currency, exchangeRate, reporting, payment.payment_date, `Payment ${payment.payment_reference} received — receipt ${receiptNumber}`, auth.userId],
    );
    await writeAudit(c, { action: 'finance.payments.verify', entityType: 'payments', entityId: id, module: 'finance', summary: `Verified payment ${payment.payment_reference}; receipt ${receiptNumber} issued`, before: payment, after: updated });
    return { payment: updated, receipt, invoice: payment.invoice_id ? await getInvoiceFull(payment.invoice_id) : null };
  });
}

export async function failPayment(auth: AuthContext, id: string, reason: string, c?: Ctx) {
  assertFinance(auth, 'finance.payments.verify');
  const payment = await row<any>(`select * from payments where id = $1 for update`, [id]);
  if (!payment) throw ApiError.notFound('Payment');
  if (payment.verification_status !== 'pending') throw ApiError.conflict(`This payment is already ${payment.verification_status}.`, 'PAYMENT_NOT_PENDING');
  const updated = await row<any>(`update payments set verification_status = 'failed', notes = coalesce(notes, '') || $2 where id = $1 returning *`, [id, `\nFailed: ${reason}`]);
  await writeAudit(c, { action: 'finance.payments.fail', entityType: 'payments', entityId: id, module: 'finance', summary: `Marked payment ${payment.payment_reference} as failed`, before: payment, after: updated });
  return updated;
}

export async function listPaymentsForInvoice(invoiceId: string) {
  return rows(`select p.*, ip.amount_applied from payments p join invoice_payments ip on ip.payment_id = p.id where ip.invoice_id = $1 order by p.created_at desc`, [invoiceId]);
}

// ---------------------------------------------------------------------------
// Credit notes
// ---------------------------------------------------------------------------
export async function createCreditNote(auth: AuthContext, input: { invoice_id: string; reason: string; items?: RawLineInput[]; issue_date?: string }, c?: Ctx) {
  assertFinance(auth, 'finance.creditnotes.create');
  return withTransaction(async () => {
    const invoice = await row<any>(`select * from invoices where id = $1 and deleted_at is null for update`, [input.invoice_id]);
    if (!invoice) throw ApiError.notFound('Invoice');
    if (!invoice.invoice_number) throw ApiError.badRequest('INVOICE_NOT_ISSUED', 'Credit notes can only be raised against issued invoices.');
    if (invoice.status === 'Cancelled') throw ApiError.badRequest('INVOICE_CANCELLED', 'Cancelled invoices cannot be credited.');
    const remainingCreditable = round2(Number(invoice.grand_total) - Number(invoice.credit_total));
    if (remainingCreditable <= 0) throw ApiError.conflict('This invoice has already been fully credited.', 'INVOICE_FULLY_CREDITED');
    const reason = String(input.reason ?? '').trim();
    if (!reason) throw ApiError.validation('A reason is required for a credit note.', [{ field: 'reason', message: 'Reason is required.' }]);

    let items = input.items;
    if (!items || items.length === 0) {
      // Default: credit a single line equal to remaining creditable amount (VAT inclusive if invoice tax rate > 0).
      const rate = Number(invoice.tax_rate || 0);
      const net = round2(remainingCreditable / (1 + rate / 100));
      items = [{ description: reason, quantity: 1, unit_price: net, tax_rate: rate }];
    }
    const totals = calculateDocumentLines(items, Number(invoice.tax_rate || 0));
    if (totals.grand_total > remainingCreditable + 0.004) {
      throw ApiError.validation(`Credit note total exceeds the remaining creditable amount of ${invoice.currency} ${remainingCreditable.toFixed(2)}.`, [{ field: 'items', message: 'Reduce the credit note value.' }]);
    }
    const cn = await row<any>(
      `insert into credit_notes (invoice_id, client_id, issue_date, reason, subtotal, tax_total, grand_total, currency, status, created_by)
       values ($1,$2,coalesce($3, current_date),$4,$5,$6,$7,$8,'draft',$9) returning *`,
      [invoice.id, invoice.client_id, input.issue_date ?? null, reason, totals.subtotal, totals.tax_total, totals.grand_total, invoice.currency, auth.userId],
    );
    for (const line of totals.lines) {
      await query(
        `insert into credit_note_items (credit_note_id, description, quantity, unit_price, tax_rate, line_total) values ($1,$2,$3,$4,$5,$6)`,
        [cn.id, line.description, line.quantity, line.unit_price, line.tax_rate, line.line_total],
      );
    }
    await writeAudit(c, { action: 'finance.creditnotes.create', entityType: 'credit_notes', entityId: cn.id, module: 'finance', summary: `Created credit note draft for invoice ${invoice.invoice_number}`, after: cn });
    return { ...cn, items: await rows(`select * from credit_note_items where credit_note_id = $1`, [cn.id]) };
  });
}

export async function issueCreditNote(auth: AuthContext, id: string, c?: Ctx) {
  assertFinance(auth, 'finance.creditnotes.issue');
  return withTransaction(async () => {
    const cn = await row<any>(`select * from credit_notes where id = $1 for update`, [id]);
    if (!cn) throw ApiError.notFound('Credit note');
    if (cn.status !== 'draft') throw ApiError.conflict(`Credit note is already ${cn.status}.`, 'CREDIT_NOTE_NOT_DRAFT');
    const invoice = await row<any>(`select * from invoices where id = $1 for update`, [cn.invoice_id]);
    if (!invoice) throw ApiError.notFound('Invoice');
    const remaining = round2(Number(invoice.grand_total) - Number(invoice.credit_total));
    if (Number(cn.grand_total) > remaining + 0.004) {
      throw ApiError.validation(`Credit note exceeds the remaining creditable amount of ${invoice.currency} ${remaining.toFixed(2)}.`, []);
    }
    const number = await nextNumber('CREDIT_NOTE');
    const newCredit = round2(Number(invoice.credit_total) + Number(cn.grand_total));
    const newPaid = Number(invoice.amount_paid);
    const balance = round2(Number(invoice.grand_total) - newCredit - newPaid);
    const status = deriveInvoiceStatus({ currentStatus: invoice.status, grandTotal: Number(invoice.grand_total), amountPaid: newPaid, creditTotal: newCredit, dueDate: invoice.due_date });
    const updatedCn = await row<any>(`update credit_notes set credit_note_number = $2, status = 'applied', applied_at = now() where id = $1 returning *`, [id, number]);
    await query(`update invoices set credit_total = $2, balance_due = $3, status = $4, paid_at = case when $4 = 'Paid' then coalesce(paid_at, now()) else paid_at end where id = $1`, [invoice.id, newCredit, Math.max(0, balance), status]);
    await query(
      `insert into financial_transactions (transaction_type, reference_type, reference_id, client_id, project_id, direction, amount, currency, exchange_rate, reporting_amount, transaction_date, description, created_by)
       values ('credit_note','credit_note',$1,$2,$3,'outflow',$4,$5,$6,$7,coalesce($8, current_date),$9,$10)`,
      [id, invoice.client_id, invoice.project_id, cn.grand_total, cn.currency, invoice.exchange_rate, round2(Number(cn.grand_total) * Number(invoice.exchange_rate || 1)), cn.issue_date, `Credit note ${number} applied to invoice ${invoice.invoice_number}`, auth.userId],
    );
    await writeAudit(c, { action: 'finance.creditnotes.issue', entityType: 'credit_notes', entityId: id, module: 'finance', summary: `Issued credit note ${number} for invoice ${invoice.invoice_number}`, before: cn, after: updatedCn });
    return { credit_note: { ...updatedCn, items: await rows(`select * from credit_note_items where credit_note_id = $1`, [id]) }, invoice: await getInvoiceFull(invoice.id) };
  });
}

// ---------------------------------------------------------------------------
// Expenses & recurring billing
// ---------------------------------------------------------------------------
export async function approveExpense(auth: AuthContext, id: string, decision: 'approved' | 'rejected', notes: string | null, c?: Ctx) {
  assertFinance(auth, 'finance.expenses.approve');
  return withTransaction(async () => {
    const expense = await row<any>(`select * from expenses where id = $1 and deleted_at is null for update`, [id]);
    if (!expense) throw ApiError.notFound('Expense');
    if (!['draft', 'submitted'].includes(expense.status)) throw ApiError.conflict(`Expense is already ${expense.status}.`, 'EXPENSE_ALREADY_DECIDED');
    const updated = await row<any>(
      `update expenses set status = $2, approved_by = $3, approved_at = now(), notes = case when $4 <> '' then coalesce(notes, '') || $4 else notes end where id = $1 returning *`,
      [id, decision, auth.userId, notes ? `\nApproval: ${notes}` : ''],
    );
    if (decision === 'approved') {
      const reporting = round2(Number(expense.reporting_amount ?? Number(expense.amount) * Number(expense.exchange_rate || 1)));
      await query(
        `insert into financial_transactions (transaction_type, reference_type, reference_id, client_id, project_id, direction, amount, currency, exchange_rate, reporting_amount, transaction_date, description, created_by)
         values ('expense','expense',$1,$2,$3,'outflow',$4,$5,$6,$7,coalesce($8, current_date),$9,$10)`,
        [id, expense.client_id, expense.project_id, expense.amount, expense.currency, expense.exchange_rate, reporting, expense.expense_date, `Expense ${expense.expense_number} approved`, auth.userId],
      );
    }
    await writeAudit(c, { action: `finance.expenses.${decision === 'approved' ? 'approve' : 'reject'}`, entityType: 'expenses', entityId: id, module: 'finance', summary: `Expense ${expense.expense_number} ${decision}`, before: expense, after: updated });
    return updated;
  });
}

function advanceDate(dateStr: string, frequency: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (frequency === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else if (frequency === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else if (frequency === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  else if (frequency === 'annual') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return isoDate(d);
}

export async function runRecurringBilling(auth: AuthContext, input: { billing_id?: string; as_of?: string } = {}, c?: Ctx) {
  assertFinance(auth, 'finance.invoices.create');
  const asOf = input.as_of || isoDate(new Date());
  const due = input.billing_id
    ? await rows<any>(`select * from recurring_billing where id = $1`, [input.billing_id])
    : await rows<any>(`select * from recurring_billing where status = 'active' and next_billing_date is not null and next_billing_date <= $1 order by next_billing_date asc limit 100`, [asOf]);
  const results: Array<{ billing_id: string; status: string; invoice_id?: string; message?: string }> = [];
  if (due.length === 0) return { processed: 0, results };

  for (const billing of due) {
    if (billing.status !== 'active') {
      results.push({ billing_id: billing.id, status: 'skipped', message: `Billing is ${billing.status}.` });
      continue;
    }
    if (!billing.next_billing_date || String(billing.next_billing_date).slice(0, 10) > asOf) {
      results.push({ billing_id: billing.id, status: 'skipped', message: 'Not due yet.' });
      continue;
    }
    const period = String(billing.next_billing_date).slice(0, 10);
    const billingPeriod = `${billing.id}:${period}`;
    try {
      const result = await withTransaction(async () => {
        const existing = await row(`select id from invoices where recurring_billing_id = $1 and billing_period = $2`, [billing.id, billingPeriod]);
        if (existing) return { existing: true };
        const taxRate = await defaultTaxRate();
        const draft = await createInvoiceDraft(auth, {
          client_id: billing.client_id, currency: billing.currency, issue_date: period, due_date: isoDate(addDays(new Date(`${period}T00:00:00Z`), 7)),
          notes: `Recurring billing: ${billing.description}`,
          items: [{ service_id: billing.service_id, description: billing.description, quantity: 1, unit_price: Number(billing.amount), discount_percent: 0, tax_rate: taxRate }],
        }, c, { inTx: true });
        // Assign the recurring linkage and advance the schedule only after the invoice draft exists.
        await query(`update invoices set recurring_billing_id = $2, billing_period = $3 where id = $1`, [draft.id, billing.id, billingPeriod]);
        return { invoiceId: draft.id, invoiceNumber: draft.invoice_number };
      }, );
      if ('existing' in result && result.existing) {
        results.push({ billing_id: billing.id, status: 'skipped', message: 'Invoice already generated for this period.' });
        continue;
      }
      const next = advanceDate(period, billing.billing_frequency);
      await query(
        `update recurring_billing set next_billing_date = $2, last_billed_at = now(), invoices_generated = invoices_generated + 1 where id = $1`,
        [billing.id, next],
      );
      await writeAudit(c, { action: 'finance.recurring.generate', entityType: 'recurring_billing', entityId: billing.id, module: 'finance', summary: `Generated invoice draft for recurring billing "${billing.description}"`, after: { invoice_id: result.invoiceId, period } });
      await createActivity({ activityType: 'system', subject: `Recurring invoice draft generated`, description: `Recurring billing "${billing.description}" generated an invoice draft for the period starting ${period}. Review and issue it in Finance.`, actorId: auth.userId });
      results.push({ billing_id: billing.id, status: 'generated', invoice_id: result.invoiceId });
    } catch (err) {
      results.push({ billing_id: billing.id, status: 'failed', message: (err as Error).message });
    }
  }
  return { processed: results.length, results };
}

// ---------------------------------------------------------------------------
// Dashboard & reports
// ---------------------------------------------------------------------------
export async function financeDashboard() {
  const totals = await row<any>(
    `select
       coalesce(sum(case when status not in ('Draft','Cancelled','Paid') then balance_due else 0 end),0) as outstanding,
       coalesce(sum(case when status not in ('Draft','Cancelled','Paid') then 1 else 0 end),0) as open_invoices,
       coalesce(sum(case when status = 'Overdue' then balance_due else 0 end),0) as overdue_amount,
       coalesce(sum(case when status = 'Overdue' then 1 else 0 end),0) as overdue_count,
       coalesce(sum(case when status = 'Paid' then 1 else 0 end),0) as paid_invoices,
       coalesce(sum(case when status = 'Draft' then 1 else 0 end),0) as draft_invoices
     from invoices where deleted_at is null`,
  );
  const monthStart = isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const cash = await row<any>(
    `select
       coalesce(sum(case when direction = 'inflow' then reporting_amount else 0 end),0) as inflow,
       coalesce(sum(case when direction = 'outflow' then reporting_amount else 0 end),0) as outflow
     from financial_transactions where transaction_date >= $1`,
    [monthStart],
  );
  const pending = await row<any>(`select count(*)::int as count, coalesce(sum(amount),0) as amount from payments where verification_status = 'pending'`);
  const expenseMonth = await row<any>(`select coalesce(sum(reporting_amount),0) as total from expenses where deleted_at is null and status in ('approved','recorded') and expense_date >= $1`, [monthStart]);
  const monthly = await rows<any>(
    `select to_char(date_trunc('month', transaction_date), 'YYYY-MM') as month,
            coalesce(sum(case when direction = 'inflow' then reporting_amount else 0 end),0) as inflow,
            coalesce(sum(case when direction = 'outflow' then reporting_amount else 0 end),0) as outflow
     from financial_transactions
     where transaction_date >= date_trunc('month', current_date) - interval '5 months'
     group by 1 order by 1 asc`,
  );
  const topDebtors = await rows<any>(
    `select coalesce(co.name, 'Unassigned') as name, coalesce(sum(i.balance_due),0) as balance, count(*)::int as invoices
     from invoices i left join companies co on co.id = i.company_id
     where i.deleted_at is null and i.status not in ('Draft','Cancelled','Paid')
     group by 1 order by balance desc limit 5`,
  );
  return {
    outstanding: Number(totals?.outstanding ?? 0), openInvoices: Number(totals?.open_invoices ?? 0),
    overdueAmount: Number(totals?.overdue_amount ?? 0), overdueCount: Number(totals?.overdue_count ?? 0),
    paidInvoices: Number(totals?.paid_invoices ?? 0), draftInvoices: Number(totals?.draft_invoices ?? 0),
    monthInflow: Number(cash?.inflow ?? 0), monthOutflow: Number(cash?.outflow ?? 0), monthExpenses: Number(expenseMonth?.total ?? 0),
    pendingPayments: Number(pending?.count ?? 0), pendingPaymentsAmount: Number(pending?.amount ?? 0),
    monthly: monthly.map((m) => ({ month: m.month, inflow: Number(m.inflow), outflow: Number(m.outflow) })),
    topDebtors: topDebtors.map((d) => ({ name: d.name, balance: Number(d.balance), invoices: Number(d.invoices) })),
    currency: env('DEFAULT_CURRENCY', 'ZAR'),
  };
}

export async function agedReceivables() {
  const list = await rows<any>(
    `select i.id, i.invoice_number, i.due_date, i.balance_due, i.currency, i.status, co.name as client_name,
            greatest(0, current_date - i.due_date) as days_overdue
     from invoices i left join companies co on co.id = i.company_id
     where i.deleted_at is null and i.status not in ('Draft','Cancelled','Paid') and i.balance_due > 0
     order by i.due_date asc`,
  );
  const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  for (const inv of list) {
    const days = Number(inv.days_overdue ?? 0);
    const bal = Number(inv.balance_due);
    if (days === 0) buckets.current += bal;
    else if (days <= 30) buckets.d1_30 += bal;
    else if (days <= 60) buckets.d31_60 += bal;
    else if (days <= 90) buckets.d61_90 += bal;
    else buckets.d90_plus += bal;
  }
  return { buckets, invoices: list.map((i) => ({ ...i, balance_due: Number(i.balance_due), days_overdue: Number(i.days_overdue) })) };
}

export async function profitAndLoss(from: string, to: string) {
  const income = await row<any>(
    `select coalesce(sum(reporting_amount),0) as total from financial_transactions where direction = 'inflow' and transaction_date between $1 and $2`,
    [from, to],
  );
  const expenseRows = await rows<any>(
    `select coalesce(ec.name, 'Uncategorised') as category, coalesce(sum(e.reporting_amount),0) as total
     from expenses e left join expense_categories ec on ec.id = e.category_id
     where e.deleted_at is null and e.status in ('approved','recorded') and e.expense_date between $1 and $2
     group by 1 order by total desc`,
    [from, to],
  );
  const expenses = round2(expenseRows.reduce((s, r) => s + Number(r.total), 0));
  const incomeTotal = round2(Number(income?.total ?? 0));
  return {
    from, to, basis: 'Cash basis — verified payments/credits in the ledger and approved expenses.',
    income: incomeTotal, expenses, net: round2(incomeTotal - expenses),
    expenseBreakdown: expenseRows.map((r) => ({ category: r.category, total: Number(r.total) })),
  };
}

export async function vatReport(from: string, to: string) {
  const output = await row<any>(
    `select coalesce(sum(tax_total),0) as vat, coalesce(sum(grand_total),0) as sales
     from invoices where invoice_number is not null and status <> 'Cancelled' and issue_date between $1 and $2 and deleted_at is null`,
    [from, to],
  );
  const input = await row<any>(
    `select coalesce(sum(tax_amount),0) as vat from expenses where deleted_at is null and status in ('approved','recorded') and expense_date between $1 and $2`,
    [from, to],
  );
  const outVat = round2(Number(output?.vat ?? 0));
  const inVat = round2(Number(input?.vat ?? 0));
  return { from, to, outputVat: outVat, inputVat: inVat, netVatPayable: round2(outVat - inVat), taxableSales: round2(Number(output?.sales ?? 0)), note: 'Prepared from issued invoices and approved expenses. Confirm with your accountant before submission.' };
}

/** Used by workflow/invoice overdue scan when an invoice becomes overdue. */
export async function notifyOverdueInvoices(c: Ctx) {
  const wfs = await rows<WorkflowRecord>(`select * from workflows where status = 'active' and trigger_type = 'invoice_overdue'`);
  for (const wf of wfs) {
    const overdue = await rows<any>(`select * from invoices where deleted_at is null and balance_due > 0 and status in ('Issued','Sent','Partially paid','Overdue') and due_date < current_date`);
    for (const inv of overdue) {
      const today = isoDate(new Date());
      await startWorkflowExecution(wf, { triggerType: 'invoice_overdue', payload: inv, idempotencyKey: `invoice_overdue:${wf.id}:${inv.id}:${today}` });
    }
  }
}
