import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, periodFromQuery, type AppEnv } from '../core/http.js';
import { row, rows, query } from '../core/db.js';
import { env } from '../core/env.js';
import { writeAudit } from '../core/audit.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody, pdfResponse } from './helpers.js';
import {
  createInvoiceDraft, updateInvoiceDraft, issueInvoice, sendInvoice, cancelInvoice, getInvoiceFull, invoicePdf,
  recordPayment, verifyPayment, failPayment, createCreditNote, issueCreditNote, approveExpense, runRecurringBilling,
  financeDashboard, agedReceivables, profitAndLoss, vatReport,
} from '../services/finance-service.js';
import { buildPayfastPayment, createYocoCheckout, paymentsStatus, verifyPayfastItn, verifyYocoWebhook } from '../integrations/payments.js';

export function createFinanceRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // -------------------------------------------------------------------------
  // Public payment provider webhooks (no user session; signatures verified).
  // A webhook can only create a PENDING payment, which a human must verify.
  // -------------------------------------------------------------------------
  app.post('/webhooks/payfast', async (c) => {
    const raw = await c.req.text();
    const result = await verifyPayfastItn(raw);
    const event = await row<{ id: string }>(
      `insert into webhook_events (source, event_type, provider_event_id, signature_valid, status, payload, headers)
       values ('payfast',$1,$2,$3,$4,$5::jsonb,$6::jsonb) returning id`,
      [result.data.payment_status ?? 'itn', result.data.pf_payment_id ?? result.data.m_payment_id ?? null, result.valid, result.valid ? 'received' : 'rejected', JSON.stringify(result.data), JSON.stringify({ 'content-type': c.req.header('content-type') })],
    );
    if (!result.valid) {
      await query(`update webhook_events set status = 'rejected', error = $2, processed_at = now() where id = $1`, [event?.id, result.reason ?? 'Invalid signature']);
      return c.text('INVALID', 400);
    }
    const paymentStatus = String(result.data.payment_status ?? '').toUpperCase();
    if (paymentStatus === 'COMPLETE') {
      const invoiceId = result.data.m_payment_id ?? null;
      const invoice = invoiceId ? await row<any>(`select * from invoices where id = $1 or invoice_number = $2 limit 1`, [invoiceId, invoiceId]) : null;
      const amount = Number(result.data.amount_gross ?? 0);
      if (invoice && amount > 0) {
        const reference = await row<{ n: string }>(`select app.next_document_number('PAYMENT') as n`);
        await row(
          `insert into payments (payment_reference, invoice_id, client_id, amount, currency, exchange_rate, reporting_amount, payment_date, payment_method, provider, transaction_id, verification_status, notes)
           values ($1,$2,$3,$4,'ZAR',1,$4,current_date,'payfast','payfast',$5,'pending',$6) returning id`,
          [reference?.n, invoice.id, invoice.client_id, amount, result.data.pf_payment_id ?? null, `PayFast ITN received for invoice ${invoice.invoice_number ?? invoice.id}. Verify before it affects balances.`],
        );
      }
    }
    await query(`update webhook_events set status = 'processed', processed_at = now() where id = $1`, [event?.id]);
    return c.text('OK');
  });

  app.post('/webhooks/yoco', async (c) => {
    const raw = await c.req.text();
    const signature = c.req.header('x-yoco-signature') ?? c.req.header('webhook-signature');
    const valid = verifyYocoWebhook(raw, signature);
    let payload: any = {};
    try { payload = JSON.parse(raw); } catch { /* ignore */ }
    const event = await row<{ id: string }>(
      `insert into webhook_events (source, event_type, provider_event_id, signature_valid, status, payload, headers)
       values ('yoco',$1,$2,$3,$4,$5::jsonb,$6::jsonb) returning id`,
      [payload?.type ?? 'checkout', payload?.id ?? payload?.payload?.id ?? null, valid, valid ? 'received' : 'rejected', JSON.stringify(payload), JSON.stringify({ signature: signature ? '[present]' : '[missing]' })],
    );
    if (!valid) {
      await query(`update webhook_events set status = 'rejected', error = 'Invalid signature', processed_at = now() where id = $1`, [event?.id]);
      return c.text('INVALID', 400);
    }
    if (String(payload?.type ?? '').includes('succeeded') || payload?.payload?.status === 'succeeded') {
      const meta = payload?.payload?.metadata ?? {};
      const invoiceId = meta.invoice_id ?? null;
      const invoice = invoiceId ? await row<any>(`select * from invoices where id = $1`, [invoiceId]) : null;
      const amount = Number(payload?.payload?.amount ?? 0) / 100;
      if (invoice && amount > 0) {
        const reference = await row<{ n: string }>(`select app.next_document_number('PAYMENT') as n`);
        await row(
          `insert into payments (payment_reference, invoice_id, client_id, amount, currency, exchange_rate, reporting_amount, payment_date, payment_method, provider, transaction_id, verification_status, notes)
           values ($1,$2,$3,$4,$5,1,$4,current_date,'card','yoco',$6,'pending',$7) returning id`,
          [reference?.n, invoice.id, invoice.client_id, amount, invoice.currency, payload?.payload?.id ?? null, `Yoco checkout succeeded for invoice ${invoice.invoice_number ?? invoice.id}. Verify before it affects balances.`],
        );
      }
    }
    await query(`update webhook_events set status = 'processed', processed_at = now() where id = $1`, [event?.id]);
    return c.text('OK');
  });

  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('finance.invoices.read', 'finance.payments.read', 'finance.*'), async (c) => ok(c, await financeDashboard()));

  // ----- Invoices -----
  app.post('/invoices', requirePermission('finance.invoices.create', 'finance.*'), async (c) => {
    const created = await createInvoiceDraft(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, {}, 201);
  });
  app.get('/invoices/:id/full', requirePermission('finance.invoices.read', 'finance.*'), async (c) => ok(c, await getInvoiceFull(idParam(c))));
  app.patch('/invoices/:id', requirePermission('finance.invoices.update', 'finance.*'), async (c) => ok(c, await updateInvoiceDraft(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.put('/invoices/:id', requirePermission('finance.invoices.update', 'finance.*'), async (c) => ok(c, await updateInvoiceDraft(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.post('/invoices/:id/issue', requirePermission('finance.invoices.issue', 'finance.*'), async (c) => ok(c, await issueInvoice(c.get('auth'), idParam(c), c)));
  app.post('/invoices/:id/send', requirePermission('finance.invoices.send', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await sendInvoice(c.get('auth'), idParam(c), { method: body.method === 'manual' ? 'manual' : 'email', email: body.email, note: body.note }, c));
  });
  app.post('/invoices/:id/cancel', requirePermission('finance.invoices.update', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await cancelInvoice(c.get('auth'), idParam(c), String(body.reason ?? ''), c));
  });
  app.get('/invoices/:id/pdf', requirePermission('finance.invoices.read', 'finance.*'), async (c) => pdfResponse(c, await invoicePdf(idParam(c)), c.req.query('download') === '1' ? 'attachment' : 'inline'));

  /** PayFast / Yoco checkout link for an issued invoice. */
  app.post('/invoices/:id/payment-link', requirePermission('finance.invoices.read', 'finance.*'), async (c) => {
    const invoice = await getInvoiceFull(idParam(c));
    if (!invoice.invoice_number) throw ApiError.badRequest('INVOICE_NOT_ISSUED', 'Issue the invoice before requesting a payment link.');
    if (Number(invoice.balance_due) <= 0) throw ApiError.conflict('This invoice has no outstanding balance.', 'INVOICE_PAID');
    const provider = c.req.query('provider') === 'yoco' ? 'yoco' : 'payfast';
    const appUrl = env('APP_URL', 'http://localhost:5173').replace(/\/$/, '');
    if (provider === 'yoco') {
      const checkout = await createYocoCheckout({
        amountCents: Math.round(Number(invoice.balance_due) * 100), currency: invoice.currency,
        successUrl: `${appUrl}/portal/invoices/${invoice.id}?paid=1`, cancelUrl: `${appUrl}/portal/invoices/${invoice.id}`, failureUrl: `${appUrl}/portal/invoices/${invoice.id}?failed=1`,
        metadata: { invoice_id: invoice.id },
      });
      return ok(c, { provider, ...checkout });
    }
    const link = buildPayfastPayment({
      amount: Number(invoice.balance_due), itemName: `Invoice ${invoice.invoice_number}`, invoiceId: invoice.id, email: invoice.billing_email ?? invoice.company_email,
      returnUrl: `${appUrl}/portal/invoices/${invoice.id}`, cancelUrl: `${appUrl}/portal/invoices/${invoice.id}`, notifyUrl: `${appUrl}/api/v1/finance/webhooks/payfast`,
    });
    return ok(c, { provider, ...link });
  });

  // ----- Payments -----
  app.post('/payments', requirePermission('finance.payments.record', 'finance.*'), async (c) => {
    const created = await recordPayment(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, { note: 'The payment is pending until a user with verification permission confirms it. Verification updates the invoice, issues a receipt and writes the ledger entry.' }, 201);
  });
  app.get('/payments/:id/full', requirePermission('finance.payments.read', 'finance.*'), async (c) => {
    const id = idParam(c);
    const payment = await row<any>(
      `select p.*, i.invoice_number, co.name as company_name, r.receipt_number, u.full_name as recorded_by_name, v.full_name as verified_by_name
       from payments p left join invoices i on i.id = p.invoice_id left join companies co on co.id = i.company_id
       left join receipts r on r.payment_id = p.id left join profiles u on u.id = p.recorded_by left join profiles v on v.id = p.verified_by where p.id = $1`, [id],
    );
    if (!payment) throw ApiError.notFound('Payment');
    const allocations = await rows<any>(`select * from invoice_payments where payment_id = $1`, [id]);
    return ok(c, { ...payment, allocations });
  });
  app.post('/payments/:id/verify', requirePermission('finance.payments.verify', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await verifyPayment(c.get('auth'), idParam(c), { notes: body.notes }, c));
  });
  app.post('/payments/:id/fail', requirePermission('finance.payments.verify', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await failPayment(c.get('auth'), idParam(c), String(body.reason ?? 'Not specified'), c));
  });

  // ----- Credit notes -----
  app.post('/credit-notes', requirePermission('finance.creditnotes.create', 'finance.*'), async (c) => {
    const created = await createCreditNote(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, {}, 201);
  });
  app.post('/credit-notes/:id/issue', requirePermission('finance.creditnotes.issue', 'finance.*'), async (c) => ok(c, await issueCreditNote(c.get('auth'), idParam(c), c)));

  // ----- Expenses -----
  app.post('/expenses/:id/approve', requirePermission('finance.expenses.approve', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    return ok(c, await approveExpense(c.get('auth'), idParam(c), decision, body.notes ?? null, c));
  });

  // ----- Recurring billing -----
  app.post('/recurring-billing/run', requirePermission('finance.invoices.create', 'finance.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await runRecurringBilling(c.get('auth'), { billing_id: body.billing_id, as_of: body.as_of }, c));
  });

  // ----- Reports -----
  app.get('/reports/aged-receivables', requirePermission('finance.reports.read', 'finance.*'), async (c) => ok(c, await agedReceivables()));
  app.get('/reports/profit-loss', requirePermission('finance.reports.read', 'finance.*'), async (c) => {
    const period = periodFromQuery(c, 30);
    return ok(c, await profitAndLoss(period.from, period.to));
  });
  app.get('/reports/vat', requirePermission('finance.reports.read', 'finance.*'), async (c) => {
    const period = periodFromQuery(c, 60);
    return ok(c, await vatReport(period.from, period.to));
  });
  app.get('/reports/overview', requirePermission('finance.reports.read', 'finance.*'), async (c) => {
    const period = periodFromQuery(c, 30);
    const [dashboard, aged, pl, vat] = await Promise.all([financeDashboard(), agedReceivables(), profitAndLoss(period.from, period.to), vatReport(period.from, period.to)]);
    return ok(c, { dashboard, aged, profit_and_loss: pl, vat });
  });

  app.get('/payments/gateway-status', requirePermission('finance.payments.read', 'finance.*'), async (c) => ok(c, paymentsStatus()));

  app.post('/webhooks/events/:id/reprocess', requirePermission('finance.payments.record', 'finance.*'), async (c) => {
    const id = idParam(c);
    const event = await row<any>(`select * from webhook_events where id = $1`, [id]);
    if (!event) throw ApiError.notFound('Webhook event');
    await query(`update webhook_events set status = 'received', error = null, processed_at = null where id = $1`, [id]);
    await writeAudit(c, { action: 'finance.webhooks.reprocess', entityType: 'webhook_events', entityId: id, module: 'finance', summary: `Queued webhook event ${event.event_type} for review` });
    return ok(c, { id, status: 'received' });
  });

  mountResourceRoutes(app, 'finance');
  return app;
}
