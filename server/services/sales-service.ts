import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { round2, type Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { env } from '../core/env.js';
import { calculateDocumentLines, addDays, isoDate, effectiveTaxRate, type RawLineInput } from './finance-calc.js';
import { createInvoiceDraft } from './finance-service.js';
import { sendEmail, textToHtml } from '../integrations/email.js';
import { generateBusinessPdf, loadPdfOrg } from '../integrations/pdf.js';
import { createActivity, createNotification, createTaskRecord } from './notify.js';
import { buildContext, startWorkflowExecution, type WorkflowRecord } from './automation-engine.js';

function assertPerm(auth: AuthContext | null, perm: string): void {
  if (auth && !hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

async function nextNumber(key: string): Promise<string> {
  const r = await row<{ n: string }>(`select app.next_document_number($1) as n`, [key]);
  return r!.n;
}

async function defaultTaxRate(): Promise<number> {
  const t = await row<{ rate: string }>(`select rate from tax_configurations where is_default = true and is_active = true order by effective_from desc limit 1`);
  return t ? Number(t.rate) : 0;
}

async function partyDetails(input: { client_id?: string | null; company_id?: string | null; contact_id?: string | null }) {
  let client: any = null, company: any = null, contact: any = null;
  if (input.client_id) client = await row<any>(`select * from clients where id = $1 and deleted_at is null`, [input.client_id]);
  const companyId = input.company_id ?? client?.company_id ?? null;
  if (companyId) company = await row<any>(`select * from companies where id = $1`, [companyId]);
  const contactId = input.contact_id ?? client?.primary_contact_id ?? null;
  if (contactId) contact = await row<any>(`select * from contacts where id = $1`, [contactId]);
  const org = await row<any>(`select * from organisations order by created_at asc limit 1`);
  return {
    client, company, contact,
    clientId: client?.id ?? null,
    companyId: company?.id ?? null,
    contactId: contact?.id ?? null,
    clientDetails: { name: company?.name ?? null, contact: contact ? `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() : null, email: client?.billing_email ?? contact?.email ?? company?.email ?? null, phone: company?.phone ?? contact?.phone ?? null, address: client?.billing_address ?? ([company?.address_line1, company?.city, company?.province, company?.postal_code].filter(Boolean).join(', ') || null) },
    companyDetails: org ? { name: org.name, legal_name: org.legal_name, email: org.email, phone: org.phone, address: [org.address_line1, org.city, org.province, org.postal_code].filter(Boolean).join(', '), vat_number: org.vat_number, registration_number: org.registration_number } : { name: 'Re-EL Branding & Technologies' },
  };
}

// ===========================================================================
// QUOTATIONS
// ===========================================================================
export async function getQuotationFull(id: string, clientIds?: string[]) {
  const quotation = await row<any>(
    `select q.*, co.name as company_name, co.email as company_email, c.billing_email, c.payment_terms_days,
            trim(coalesce(ct.first_name,'') || ' ' || coalesce(ct.last_name,'')) as contact_name, ct.email as contact_email,
            o.title as opportunity_title
     from quotations q
     left join clients c on c.id = q.client_id
     left join companies co on co.id = q.company_id
     left join contacts ct on ct.id = q.contact_id
     left join opportunities o on o.id = q.opportunity_id
     where q.id = $1 and q.deleted_at is null`,
    [id],
  );
  if (!quotation) throw ApiError.notFound('Quotation');
  if (clientIds && (!quotation.company_id || !clientIds.includes(quotation.company_id))) throw ApiError.notFound('Quotation');
  const items = await rows<any>(`select * from quotation_items where quotation_id = $1 order by position asc, created_at asc`, [id]);
  const versions = await rows<any>(`select id, quotation_id, revision, change_notes, created_by, created_at from quotation_versions where quotation_id = $1 order by revision desc`, [id]);
  return { ...quotation, items, versions };
}

export interface QuotationInput {
  title: string;
  client_id?: string | null;
  company_id?: string | null;
  contact_id?: string | null;
  opportunity_id?: string | null;
  issue_date?: string;
  valid_until?: string | null;
  currency?: string;
  tax_rate?: number;
  payment_terms?: string | null;
  terms_and_conditions?: string | null;
  notes?: string | null;
  items: RawLineInput[];
}

async function insertQuotationItems(quotationId: string, rawItems: RawLineInput[], defaultRate: number) {
  const prepared = rawItems.map((it) => (it.tax_rate === undefined || it.tax_rate === null || (it.tax_rate as any) === '') ? { ...it, tax_rate: defaultRate } : it);
  const totals = calculateDocumentLines(prepared, defaultRate);
  for (const line of totals.lines) {
    await query(
      `insert into quotation_items (quotation_id, service_id, description, quantity, unit_price, discount_percent, tax_rate, line_total, position)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [quotationId, line.service_id, line.description, line.quantity, line.unit_price, line.discount_percent, line.tax_rate, line.line_total, line.position],
    );
  }
  return totals;
}

export async function createQuotation(auth: AuthContext, input: QuotationInput, c?: Ctx) {
  assertPerm(auth, 'sales.quotations.create');
  return withTransaction(async () => {
    if (!input.title || !input.title.trim()) throw ApiError.validation('A quotation title is required.', [{ field: 'title', message: 'Title is required.' }]);
    const defaultRate = input.tax_rate !== undefined ? Number(input.tax_rate) : await defaultTaxRate();
    const party = await partyDetails(input);
    const issueDate = input.issue_date || isoDate(new Date());
    const quotation = await row<any>(
      `insert into quotations (client_id, company_id, contact_id, opportunity_id, title, status, revision, issue_date, valid_until, currency, tax_rate, payment_terms, terms_and_conditions, notes, client_details, company_details, created_by)
       values ($1,$2,$3,$4,$5,'Draft',1,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15) returning *`,
      [
        party.clientId, party.companyId, party.contactId, input.opportunity_id ?? null, input.title.trim(), issueDate,
        input.valid_until || isoDate(addDays(new Date(`${issueDate}T00:00:00Z`), 30)), input.currency || env('DEFAULT_CURRENCY', 'ZAR'), defaultRate,
        input.payment_terms ?? null, input.terms_and_conditions ?? null, input.notes ?? null,
        JSON.stringify(party.clientDetails), JSON.stringify(party.companyDetails), auth.userId,
      ],
    );
    const totals = await insertQuotationItems(quotation.id, input.items, defaultRate);
    await query(
      `update quotations set subtotal = $2, discount_total = $3, tax_total = $4, grand_total = $5, tax_rate = $6 where id = $1`,
      [quotation.id, totals.subtotal, totals.discount_total, totals.tax_total, totals.grand_total, effectiveTaxRate(totals.lines)],
    );
    if (input.opportunity_id) {
      await createActivity({ activityType: 'quotation', subject: `Quotation ${quotation.quotation_number} drafted`, description: `${input.title} — ${quotation.currency} ${totals.grand_total}`, actorId: auth.userId, opportunityId: input.opportunity_id, companyId: party.companyId, contactId: party.contactId, clientId: party.clientId });
    }
    const full = await getQuotationFull(quotation.id);
    await writeAudit(c, { action: 'sales.quotations.create', entityType: 'quotations', entityId: quotation.id, module: 'sales', summary: `Created quotation ${quotation.quotation_number} (${quotation.currency} ${totals.grand_total})`, after: full });
    return full;
  });
}

export async function updateQuotation(auth: AuthContext, id: string, input: Partial<QuotationInput>, c?: Ctx) {
  assertPerm(auth, 'sales.quotations.update');
  return withTransaction(async () => {
    const quotation = await row<any>(`select * from quotations where id = $1 and deleted_at is null for update`, [id]);
    if (!quotation) throw ApiError.notFound('Quotation');
    if (!['Draft', 'Revised'].includes(quotation.status)) {
      throw ApiError.conflict('Only draft quotations can be edited. Use "Revise" to create a new revision of a sent or accepted quotation.', 'QUOTATION_LOCKED');
    }
    const patch: Record<string, unknown> = {};
    for (const k of ['title', 'client_id', 'company_id', 'contact_id', 'opportunity_id', 'issue_date', 'valid_until', 'currency', 'payment_terms', 'terms_and_conditions', 'notes'] as const) {
      if ((input as any)[k] !== undefined) patch[k] = (input as any)[k] === '' ? null : (input as any)[k];
    }
    if (input.tax_rate !== undefined) patch.tax_rate = Number(input.tax_rate);
    if (patch.client_id !== undefined || patch.company_id !== undefined || patch.contact_id !== undefined) {
      const party = await partyDetails({ client_id: (patch.client_id as string) ?? quotation.client_id, company_id: (patch.company_id as string) ?? quotation.company_id, contact_id: (patch.contact_id as string) ?? quotation.contact_id });
      patch.client_details = JSON.stringify(party.clientDetails);
      patch.company_details = JSON.stringify(party.companyDetails);
    }
    const keys = Object.keys(patch);
    if (keys.length > 0) {
      const values = keys.map((k) => patch[k]);
      const sets = keys.map((k, i) => `${k} = $${i + 1}${['client_details', 'company_details'].includes(k) ? '::jsonb' : ''}`);
      values.push(id);
      await query(`update quotations set ${sets.join(', ')} where id = $${values.length}`, values);
    }
    if (input.items !== undefined) {
      const rate = input.tax_rate !== undefined ? Number(input.tax_rate) : Number(quotation.tax_rate);
      await query(`delete from quotation_items where quotation_id = $1`, [id]);
      const totals = await insertQuotationItems(id, input.items, rate);
      await query(`update quotations set subtotal = $2, discount_total = $3, tax_total = $4, grand_total = $5, tax_rate = $6 where id = $1`, [id, totals.subtotal, totals.discount_total, totals.tax_total, totals.grand_total, effectiveTaxRate(totals.lines)]);
    }
    const full = await getQuotationFull(id);
    await writeAudit(c, { action: 'sales.quotations.update', entityType: 'quotations', entityId: id, module: 'sales', summary: `Updated quotation ${quotation.quotation_number}`, before: quotation, after: full });
    return full;
  });
}

export async function reviseQuotation(auth: AuthContext, id: string, input: { change_notes?: string; items?: RawLineInput[]; valid_until?: string; notes?: string }, c?: Ctx) {
  assertPerm(auth, 'sales.quotations.create');
  return withTransaction(async () => {
    const original = await row<any>(`select * from quotations where id = $1 and deleted_at is null for update`, [id]);
    if (!original) throw ApiError.notFound('Quotation');
    const originalItems = await rows<any>(`select * from quotation_items where quotation_id = $1 order by position asc`, [id]);
    const existingSnapshot = await row(`select id from quotation_versions where quotation_id = $1 and revision = $2`, [id, original.revision]);
    if (!existingSnapshot) {
      await query(
        `insert into quotation_versions (quotation_id, revision, snapshot, change_notes, created_by) values ($1,$2,$3::jsonb,$4,$5)`,
        [id, original.revision, JSON.stringify({ quotation: original, items: originalItems }), input.change_notes ?? 'Snapshot before revision', auth.userId],
      );
    }
    const newRevision = Number(original.revision) + 1;
    const issueDate = isoDate(new Date());
    const created = await row<any>(
      `insert into quotations (client_id, company_id, contact_id, opportunity_id, title, status, revision, issue_date, valid_until, currency, tax_rate, payment_terms, terms_and_conditions, notes, client_details, company_details, revised_from_id, created_by)
       values ($1,$2,$3,$4,$5,'Draft',$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17) returning *`,
      [
        original.client_id, original.company_id, original.contact_id, original.opportunity_id, original.title, newRevision, issueDate,
        input.valid_until || original.valid_until, original.currency, original.tax_rate, original.payment_terms, original.terms_and_conditions,
        input.notes ?? original.notes, JSON.stringify(original.client_details ?? {}), JSON.stringify(original.company_details ?? {}), original.id, auth.userId,
      ],
    );
    const sourceItems: RawLineInput[] = input.items && input.items.length > 0
      ? input.items
      : originalItems.map((it: any) => ({ service_id: it.service_id, description: it.description, quantity: Number(it.quantity), unit_price: Number(it.unit_price), discount_percent: Number(it.discount_percent), tax_rate: Number(it.tax_rate) }));
    const totals = await insertQuotationItems(created.id, sourceItems, Number(original.tax_rate));
    await query(`update quotations set subtotal = $2, discount_total = $3, tax_total = $4, grand_total = $5, tax_rate = $6 where id = $1`, [created.id, totals.subtotal, totals.discount_total, totals.tax_total, totals.grand_total, effectiveTaxRate(totals.lines)]);
    await query(`update quotations set status = 'Revised' where id = $1 and status in ('Draft','Sent','Viewed')`, [id]);
    await query(`update quotations set revised_from_id = $2 where id = $1 and revised_from_id is null`, [created.id, original.id]);
    const full = await getQuotationFull(created.id);
    await writeAudit(c, { action: 'sales.quotations.revise', entityType: 'quotations', entityId: created.id, module: 'sales', summary: `Revised quotation ${original.quotation_number} → ${created.quotation_number} (revision ${newRevision})`, before: { id: original.id, revision: original.revision }, after: { id: created.id, revision: newRevision } });
    return full;
  });
}

export async function sendQuotation(auth: AuthContext, id: string, input: { method?: 'email' | 'manual'; email?: string; note?: string }, c?: Ctx) {
  assertPerm(auth, 'sales.quotations.send');
  const quotation = await getQuotationFull(id);
  if (!['Draft', 'Revised', 'Sent', 'Viewed'].includes(quotation.status)) {
    throw ApiError.badRequest('QUOTATION_NOT_SENDABLE', `A quotation with status "${quotation.status}" cannot be sent.`);
  }
  const method = input.method ?? 'email';
  if (method === 'manual') {
    const updated = await row<any>(`update quotations set status = 'Sent', sent_at = coalesce(sent_at, now()) where id = $1 returning *`, [id]);
    await query(
      `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, company_id, occurred_at, status, direction_source, created_by)
       values ('email','outbound',$1,$2,'quotation',$3,$4,$5,now(),'recorded_manual','manual',$6)`,
      [`Quotation ${quotation.quotation_number}`, `Quotation marked as manually delivered. ${input.note ?? ''}`.trim(), id, quotation.client_id, quotation.company_id, auth.userId],
    );
    await writeAudit(c, { action: 'sales.quotations.mark_sent_manual', entityType: 'quotations', entityId: id, module: 'sales', summary: `Recorded manual delivery of quotation ${quotation.quotation_number}` });
    return { quotation: await getQuotationFull(id), delivery: 'manual' };
  }
  const to = input.email || quotation.contact_email || quotation.billing_email || quotation.company_email;
  if (!to) throw ApiError.badRequest('RECIPIENT_REQUIRED', 'No client email is available. Add a contact email or use manual delivery recording.');
  const subject = `Quotation ${quotation.quotation_number} from Re-EL Branding & Technologies`;
  const text = [
    `Dear ${quotation.contact_name || quotation.company_name || 'Client'}`, '',
    `Please review quotation ${quotation.quotation_number} — ${quotation.title} — for ${quotation.currency} ${Number(quotation.grand_total).toFixed(2)}, valid until ${quotation.valid_until ?? 'further notice'}.`,
    `View, download and accept it securely in the client portal: ${env('APP_URL', 'http://localhost:5173')}/portal/quotations`, '',
    'Kind regards,', 'Re-EL Branding & Technologies',
  ].join('\n');
  const result = await sendEmail({ to, subject, text, html: textToHtml(text) });
  const emailRow = await row<any>(
    `insert into email_messages (direction, provider, provider_message_id, from_email, from_name, to_emails, subject, body_text, status, related_type, related_id, company_id, prepared_by, approved_by, approved_at, sent_at, created_by)
     values ('outbound',$1,$2,$3,$4,$5,$6,$7,'sent','quotation',$8,$9,$10,$10,now(),now(),$10) returning id`,
    [result.provider, result.providerMessageId, env('REEL_MAILER_FROM') || env('EMAIL_FROM_ADDRESS', ''), env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'), [to], subject, text, id, quotation.company_id, auth.userId],
  );
  await row(`update quotations set status = case when status in ('Draft','Revised') then 'Sent' else status end, sent_at = coalesce(sent_at, now()) where id = $1 returning *`, [id]);
  await query(
    `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, company_id, occurred_at, status, provider, provider_message_id, created_by)
     values ('email','outbound',$1,$2,'quotation',$3,$4,$5,now(),'sent',$6,$7,$8)`,
    [subject, `Quotation ${quotation.quotation_number} sent to ${to}`, id, quotation.client_id, quotation.company_id, result.provider, result.providerMessageId, auth.userId],
  );
  await writeAudit(c, { action: 'sales.quotations.send', entityType: 'quotations', entityId: id, module: 'sales', summary: `Sent quotation ${quotation.quotation_number} to ${to} via ${result.provider}`, after: { provider_message_id: result.providerMessageId, email_message_id: emailRow?.id } });
  return { quotation: await getQuotationFull(id), delivery: result.provider, providerMessageId: result.providerMessageId };
}

/** Record acceptance of a quotation (staff endpoint or client portal). Only sent/viewed quotations may be accepted by clients. */
export async function acceptQuotation(id: string, input: { accepted_by_name: string; accepted_by_email?: string; note?: string }, ctx: { auth: AuthContext; c?: Ctx; clientIds?: string[]; source: 'staff' | 'portal' }) {
  return withTransaction(async () => {
    const quotation = await row<any>(`select * from quotations where id = $1 and deleted_at is null for update`, [id]);
    if (!quotation) throw ApiError.notFound('Quotation');
    if (ctx.clientIds && (!quotation.company_id || !ctx.clientIds.includes(quotation.company_id))) throw ApiError.notFound('Quotation');
    if (quotation.status === 'Accepted') return getQuotationFull(id); // idempotent acceptance
    if (quotation.status === 'Revised') throw ApiError.conflict('This quotation was superseded by a newer revision. Accept the latest revision instead.', 'QUOTATION_REVISED');
    if (ctx.source === 'portal' && !['Sent', 'Viewed'].includes(quotation.status)) {
      throw ApiError.badRequest('QUOTATION_NOT_ACCEPTABLE', `Quotations with status "${quotation.status}" cannot be accepted.`);
    }
    if (ctx.source === 'staff' && ['Rejected', 'Expired'].includes(quotation.status)) {
      throw ApiError.conflict(`A ${quotation.status.toLowerCase()} quotation cannot be accepted.`, 'QUOTATION_NOT_ACCEPTABLE');
    }
    const name = String(input.accepted_by_name ?? '').trim();
    if (!name) throw ApiError.validation('Please enter the full name of the person accepting.', [{ field: 'accepted_by_name', message: 'Name is required.' }]);
    const updated = await row<any>(
      `update quotations set status = 'Accepted', accepted_at = now(), accepted_by_name = $2, accepted_by_email = $3, acceptance_note = $4 where id = $1 returning *`,
      [id, name, input.accepted_by_email ?? ctx.auth.email ?? null, input.note ?? null],
    );
    await query(`update proposals set status = 'Accepted', accepted_at = coalesce(accepted_at, now()) where quotation_id = $1 and status in ('Draft','In Review','Sent')`, [id]);
    if (quotation.opportunity_id) {
      await query(`update opportunities set probability = greatest(probability, 90), next_action = 'Convert accepted quotation to project' where id = $1`, [quotation.opportunity_id]);
      await createActivity({ activityType: 'quotation', subject: `Quotation ${quotation.quotation_number} accepted`, description: `Accepted by ${name} (${input.accepted_by_email ?? ctx.auth.email}). ${input.note ?? ''}`.trim(), actorId: ctx.auth.userId, opportunityId: quotation.opportunity_id, companyId: quotation.company_id, clientId: quotation.client_id });
    }
    const owner = await row<{ owner_id: string | null }>(`select owner_id from opportunities where id = $1`, [quotation.opportunity_id]).catch(() => null);
    await createNotification({ userId: owner?.owner_id ?? null, fallbackRole: 'Sales Manager', category: 'sales', title: `Quotation ${quotation.quotation_number} accepted`, body: `${name} accepted "${quotation.title}" (${quotation.currency} ${Number(quotation.grand_total).toFixed(2)}). Mark the opportunity as won to create the project and invoice draft.`, priority: 'high', relatedType: 'quotation', relatedId: id, actionUrl: `/app/sales/opportunities`, createdBy: ctx.auth.userId });
    await writeAudit(ctx.c, { action: 'sales.quotations.accept', entityType: 'quotations', entityId: id, module: 'sales', summary: `Quotation ${quotation.quotation_number} accepted by ${name} (${ctx.source})`, before: { status: quotation.status }, after: updated });
    return getQuotationFull(id);
  });
}

export async function markQuotationViewed(id: string, clientIds: string[]) {
  const q = await row<any>(`select * from quotations where id = $1 and deleted_at is null`, [id]);
  if (!q || !q.company_id || !clientIds.includes(q.company_id)) throw ApiError.notFound('Quotation');
  if (q.status === 'Sent' && !q.viewed_at) {
    await query(`update quotations set status = 'Viewed', viewed_at = now() where id = $1 and status = 'Sent'`, [id]);
    await createActivity({ activityType: 'quotation', subject: `Quotation ${q.quotation_number} viewed by client`, actorId: null, opportunityId: q.opportunity_id, companyId: q.company_id, clientId: q.client_id });
  }
}

export async function quotationPdf(id: string, clientIds?: string[]) {
  const q = await getQuotationFull(id, clientIds);
  const org = await loadPdfOrg();
  const bytes = await generateBusinessPdf({
    kind: 'QUOTATION', title: q.title, number: `${q.quotation_number} (Rev ${q.revision})`, status: q.status,
    issueDate: q.issue_date, validUntil: q.valid_until, currency: q.currency,
    clientName: q.company_name ?? q.client_details?.name, clientContact: q.contact_name, clientEmail: q.contact_email ?? q.billing_email, clientAddress: q.client_details?.address,
    items: q.items.map((it: any) => ({ description: it.description, quantity: Number(it.quantity), unit_price: Number(it.unit_price), discount_percent: Number(it.discount_percent), tax_rate: Number(it.tax_rate), line_total: Number(it.line_total) })),
    subtotal: Number(q.subtotal), discountTotal: Number(q.discount_total), taxTotal: Number(q.tax_total), taxRate: Number(q.tax_rate), grandTotal: Number(q.grand_total),
    notes: q.notes, terms: q.terms_and_conditions, org,
  });
  return { bytes, fileName: `Quotation-${q.quotation_number}.pdf` };
}

// ===========================================================================
// PROPOSALS
// ===========================================================================
export async function getProposalFull(id: string, clientIds?: string[]) {
  const proposal = await row<any>(
    `select p.*, co.name as company_name, co.email as company_email, c.billing_email,
            trim(coalesce(ct.first_name,'') || ' ' || coalesce(ct.last_name,'')) as contact_name, ct.email as contact_email,
            q.quotation_number, q.grand_total as quotation_total
     from proposals p left join clients c on c.id = p.client_id left join companies co on co.id = p.company_id
     left join contacts ct on ct.id = p.contact_id left join quotations q on q.id = p.quotation_id
     where p.id = $1 and p.deleted_at is null`,
    [id],
  );
  if (!proposal) throw ApiError.notFound('Proposal');
  if (clientIds && (!proposal.company_id || !clientIds.includes(proposal.company_id))) throw ApiError.notFound('Proposal');
  const sections = await rows<any>(`select * from proposal_sections where proposal_id = $1 order by position asc, created_at asc`, [id]);
  const acceptances = await rows<any>(`select * from proposal_acceptances where proposal_id = $1 order by accepted_at desc`, [id]);
  return { ...proposal, sections, acceptances };
}

export interface ProposalInput {
  title: string;
  client_id?: string | null; company_id?: string | null; contact_id?: string | null; opportunity_id?: string | null; quotation_id?: string | null;
  executive_summary?: string | null; client_requirements?: string | null; proposed_solution?: string | null; scope_of_work?: string | null;
  deliverables?: string | null; timeline?: string | null; pricing_summary?: string | null; payment_terms?: string | null;
  exclusions?: string | null; assumptions?: string | null; valid_until?: string | null; currency?: string; total_value?: number;
  sections?: Array<{ section_type?: string; title: string; content: string }>;
}

export async function createProposal(auth: AuthContext, input: ProposalInput, c?: Ctx) {
  assertPerm(auth, 'sales.proposals.create');
  return withTransaction(async () => {
    if (!input.title?.trim()) throw ApiError.validation('A proposal title is required.', [{ field: 'title', message: 'Title is required.' }]);
    const party = await partyDetails(input);
    let total = input.total_value;
    if (total === undefined && input.quotation_id) {
      const q = await row<any>(`select grand_total, currency from quotations where id = $1`, [input.quotation_id]);
      if (q) { total = Number(q.grand_total); input.currency = input.currency || q.currency; }
    }
    const proposal = await row<any>(
      `insert into proposals (client_id, company_id, contact_id, opportunity_id, quotation_id, title, status, executive_summary, client_requirements, proposed_solution, scope_of_work, deliverables, timeline, pricing_summary, payment_terms, exclusions, assumptions, valid_until, currency, total_value, created_by)
       values ($1,$2,$3,$4,$5,$6,'Draft',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning *`,
      [
        party.clientId, party.companyId, party.contactId, input.opportunity_id ?? null, input.quotation_id ?? null, input.title.trim(),
        input.executive_summary ?? null, input.client_requirements ?? null, input.proposed_solution ?? null, input.scope_of_work ?? null,
        input.deliverables ?? null, input.timeline ?? null, input.pricing_summary ?? null, input.payment_terms ?? null,
        input.exclusions ?? null, input.assumptions ?? null, input.valid_until ?? null, input.currency || env('DEFAULT_CURRENCY', 'ZAR'), Number(total ?? 0), auth.userId,
      ],
    );
    for (const [i, sec] of (input.sections ?? []).entries()) {
      await query(`insert into proposal_sections (proposal_id, section_type, title, content, position) values ($1,$2,$3,$4,$5)`, [proposal.id, sec.section_type ?? 'custom', sec.title, sec.content, i + 1]);
    }
    await query(`update proposals set proposal_number = coalesce(proposal_number, $2) where id = $1`, [proposal.id, proposal.proposal_number]);
    const full = await getProposalFull(proposal.id);
    await writeAudit(c, { action: 'sales.proposals.create', entityType: 'proposals', entityId: proposal.id, module: 'sales', summary: `Created proposal ${proposal.proposal_number}`, after: full });
    return full;
  });
}

export async function updateProposal(auth: AuthContext, id: string, input: Partial<ProposalInput>, c?: Ctx) {
  assertPerm(auth, 'sales.proposals.update');
  return withTransaction(async () => {
    const proposal = await row<any>(`select * from proposals where id = $1 and deleted_at is null for update`, [id]);
    if (!proposal) throw ApiError.notFound('Proposal');
    if (!['Draft', 'In Review'].includes(proposal.status)) throw ApiError.conflict('Only draft or in-review proposals can be edited.', 'PROPOSAL_LOCKED');
    const allowed = ['title', 'client_id', 'company_id', 'contact_id', 'opportunity_id', 'quotation_id', 'executive_summary', 'client_requirements', 'proposed_solution', 'scope_of_work', 'deliverables', 'timeline', 'pricing_summary', 'payment_terms', 'exclusions', 'assumptions', 'valid_until', 'currency', 'total_value', 'status'] as const;
    const patch: Record<string, unknown> = {};
    for (const k of allowed) {
      if ((input as any)[k] !== undefined) {
        if (k === 'status' && !['Draft', 'In Review'].includes((input as any)[k])) continue;
        patch[k] = (input as any)[k] === '' ? null : (input as any)[k];
      }
    }
    const keys = Object.keys(patch);
    if (keys.length > 0) {
      const values = keys.map((k) => patch[k]);
      values.push(id);
      await query(`update proposals set ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} where id = $${values.length}`, values);
    }
    if (input.sections !== undefined) {
      await query(`delete from proposal_sections where proposal_id = $1`, [id]);
      for (const [i, sec] of input.sections.entries()) {
        await query(`insert into proposal_sections (proposal_id, section_type, title, content, position) values ($1,$2,$3,$4,$5)`, [id, sec.section_type ?? 'custom', sec.title, sec.content, i + 1]);
      }
    }
    const full = await getProposalFull(id);
    await writeAudit(c, { action: 'sales.proposals.update', entityType: 'proposals', entityId: id, module: 'sales', summary: `Updated proposal ${proposal.proposal_number}`, before: proposal, after: full });
    return full;
  });
}

export async function sendProposal(auth: AuthContext, id: string, input: { method?: 'email' | 'manual'; email?: string; note?: string }, c?: Ctx) {
  assertPerm(auth, 'sales.proposals.send');
  const proposal = await getProposalFull(id);
  if (!['Draft', 'In Review', 'Sent'].includes(proposal.status)) throw ApiError.badRequest('PROPOSAL_NOT_SENDABLE', `A proposal with status "${proposal.status}" cannot be sent.`);
  if (proposal.status === 'Sent' && (input.method ?? 'email') === 'manual') return { proposal, delivery: 'manual' };
  const method = input.method ?? 'email';
  if (method === 'manual') {
    await query(`update proposals set status = 'Sent', sent_at = coalesce(sent_at, now()) where id = $1`, [id]);
    await query(`insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, company_id, occurred_at, status, direction_source, created_by) values ('email','outbound',$1,$2,'proposal',$3,$4,$5,now(),'recorded_manual','manual',$6)`, [`Proposal ${proposal.proposal_number}`, `Proposal marked as manually delivered. ${input.note ?? ''}`.trim(), id, proposal.client_id, proposal.company_id, auth.userId]);
    await writeAudit(c, { action: 'sales.proposals.mark_sent_manual', entityType: 'proposals', entityId: id, module: 'sales', summary: `Recorded manual delivery of proposal ${proposal.proposal_number}` });
    return { proposal: await getProposalFull(id), delivery: 'manual' };
  }
  const to = input.email || proposal.contact_email || proposal.billing_email || proposal.company_email;
  if (!to) throw ApiError.badRequest('RECIPIENT_REQUIRED', 'No client email is available.');
  const subject = `Proposal ${proposal.proposal_number}: ${proposal.title}`;
  const text = [`Dear ${proposal.contact_name || proposal.company_name || 'Client'}`, '', `Please review our proposal "${proposal.title}" (${proposal.currency} ${Number(proposal.total_value).toFixed(2)}).`, `You can review and accept it in the client portal: ${env('APP_URL', 'http://localhost:5173')}/portal/proposals`, '', 'Kind regards,', 'Re-EL Branding & Technologies'].join('\n');
  const result = await sendEmail({ to, subject, text, html: textToHtml(text) });
  await query(`update proposals set status = 'Sent', sent_at = coalesce(sent_at, now()) where id = $1`, [id]);
  await query(`insert into communication_logs (channel, direction, subject, summary, related_type, related_id, client_id, company_id, occurred_at, status, provider, provider_message_id, created_by) values ('email','outbound',$1,$2,'proposal',$3,$4,$5,now(),'sent',$6,$7,$8)`, [subject, `Proposal ${proposal.proposal_number} sent to ${to}`, id, proposal.client_id, proposal.company_id, result.provider, result.providerMessageId, auth.userId]);
  await writeAudit(c, { action: 'sales.proposals.send', entityType: 'proposals', entityId: id, module: 'sales', summary: `Sent proposal ${proposal.proposal_number} to ${to} via ${result.provider}` });
  return { proposal: await getProposalFull(id), delivery: result.provider, providerMessageId: result.providerMessageId };
}

export async function acceptProposal(id: string, input: { accepted_by_name: string; accepted_by_email?: string; signature_text?: string; notes?: string }, ctx: { auth: AuthContext; c?: Ctx; clientIds?: string[]; source: 'staff' | 'portal'; ip?: string }) {
  return withTransaction(async () => {
    const proposal = await row<any>(`select * from proposals where id = $1 and deleted_at is null for update`, [id]);
    if (!proposal) throw ApiError.notFound('Proposal');
    if (ctx.clientIds && (!proposal.company_id || !ctx.clientIds.includes(proposal.company_id))) throw ApiError.notFound('Proposal');
    if (proposal.status === 'Accepted') return getProposalFull(id);
    if (ctx.source === 'portal' && !['Sent'].includes(proposal.status)) throw ApiError.badRequest('PROPOSAL_NOT_ACCEPTABLE', `Proposals with status "${proposal.status}" cannot be accepted.`);
    if (['Rejected', 'Expired'].includes(proposal.status)) throw ApiError.conflict(`A ${proposal.status.toLowerCase()} proposal cannot be accepted.`, 'PROPOSAL_NOT_ACCEPTABLE');
    const name = String(input.accepted_by_name ?? '').trim();
    if (!name) throw ApiError.validation('Please enter the full name of the person accepting.', [{ field: 'accepted_by_name', message: 'Name is required.' }]);
    await query(
      `insert into proposal_acceptances (proposal_id, accepted_by_name, accepted_by_email, signature_text, ip_address, notes) values ($1,$2,$3,$4,$5,$6)`,
      [id, name, input.accepted_by_email ?? ctx.auth.email ?? null, input.signature_text ?? name, ctx.ip ?? null, input.notes ?? null],
    );
    await query(`update proposals set status = 'Accepted', accepted_at = now() where id = $1`, [id]);
    if (proposal.quotation_id) {
      const q = await row<any>(`select * from quotations where id = $1 and deleted_at is null`, [proposal.quotation_id]);
      if (q && q.status !== 'Accepted' && q.status !== 'Revised') {
        await query(`update quotations set status = 'Accepted', accepted_at = coalesce(accepted_at, now()), accepted_by_name = coalesce(accepted_by_name, $2), accepted_by_email = coalesce(accepted_by_email, $3) where id = $1`, [q.id, name, input.accepted_by_email ?? ctx.auth.email ?? null]);
      }
    }
    if (proposal.opportunity_id) {
      await query(`update opportunities set probability = greatest(probability, 90), next_action = 'Convert accepted proposal to project' where id = $1`, [proposal.opportunity_id]);
      await createActivity({ activityType: 'proposal', subject: `Proposal ${proposal.proposal_number} accepted`, description: `Accepted by ${name}`, actorId: ctx.auth.userId, opportunityId: proposal.opportunity_id, companyId: proposal.company_id, clientId: proposal.client_id });
    }
    await createNotification({ fallbackRole: 'Sales Manager', category: 'sales', title: `Proposal ${proposal.proposal_number} accepted`, body: `${name} accepted "${proposal.title}".`, priority: 'high', relatedType: 'proposal', relatedId: id, actionUrl: '/app/sales/opportunities', createdBy: ctx.auth.userId });
    await writeAudit(ctx.c, { action: 'sales.proposals.accept', entityType: 'proposals', entityId: id, module: 'sales', summary: `Proposal ${proposal.proposal_number} accepted by ${name} (${ctx.source})` });
    return getProposalFull(id);
  });
}

export async function proposalPdf(id: string, clientIds?: string[]) {
  const p = await getProposalFull(id, clientIds);
  const org = await loadPdfOrg();
  const sections = [
    { title: 'Executive summary', content: p.executive_summary },
    { title: 'Client requirements', content: p.client_requirements },
    { title: 'Proposed solution', content: p.proposed_solution },
    { title: 'Scope of work', content: p.scope_of_work },
    { title: 'Deliverables', content: p.deliverables },
    { title: 'Timeline', content: p.timeline },
    { title: 'Pricing summary', content: p.pricing_summary },
    { title: 'Payment terms', content: p.payment_terms },
    { title: 'Exclusions', content: p.exclusions },
    { title: 'Assumptions', content: p.assumptions },
    ...p.sections.map((s: any) => ({ title: s.title, content: s.content })),
  ].filter((s) => s.content && String(s.content).trim().length > 0);
  const bytes = await generateBusinessPdf({
    kind: 'PROPOSAL', title: p.title, number: p.proposal_number, status: p.status, issueDate: p.created_at, validUntil: p.valid_until,
    currency: p.currency, clientName: p.company_name, clientContact: p.contact_name, clientEmail: p.contact_email ?? p.billing_email,
    grandTotal: Number(p.total_value || 0), sections, notes: p.notes, org,
  });
  return { bytes, fileName: `Proposal-${p.proposal_number}.pdf` };
}

// ===========================================================================
// OPPORTUNITIES
// ===========================================================================
export async function moveOpportunityStage(auth: AuthContext, id: string, stageId: string, c?: Ctx) {
  assertPerm(auth, 'sales.opportunities.update');
  return withTransaction(async () => {
    const opp = await row<any>(`select * from opportunities where id = $1 and deleted_at is null for update`, [id]);
    if (!opp) throw ApiError.notFound('Opportunity');
    if (opp.status !== 'open') throw ApiError.conflict('Closed opportunities cannot be moved between stages.', 'OPPORTUNITY_CLOSED');
    const stage = await row<any>(`select * from pipeline_stages where id = $1`, [stageId]);
    if (!stage) throw ApiError.validation('The selected pipeline stage does not exist.', [{ field: 'pipeline_stage_id', message: 'Invalid stage.' }]);
    if (stage.is_won) throw ApiError.badRequest('USE_WIN_ENDPOINT', 'Use the "Mark as won" action so the project and invoice are created in one transaction.');
    if (stage.is_lost) throw ApiError.badRequest('USE_LOSE_ENDPOINT', 'Use the "Mark as lost" action and record a loss reason.');
    const updated = await row<any>(`update opportunities set pipeline_stage_id = $2, pipeline_stage = $3, probability = $4, pipeline_id = coalesce($5, pipeline_id) where id = $1 returning *`, [id, stage.id, stage.name, stage.probability, stage.pipeline_id]);
    await createActivity({ activityType: 'status_change', subject: `Stage changed to ${stage.name}`, description: `Opportunity "${opp.title}" moved from "${opp.pipeline_stage}" to "${stage.name}".`, actorId: auth.userId, opportunityId: id, companyId: opp.organisation_id, contactId: opp.primary_contact_id });
    await writeAudit(c, { action: 'sales.opportunities.stage', entityType: 'opportunities', entityId: id, module: 'sales', summary: `Moved opportunity "${opp.title}" to ${stage.name}`, before: { stage: opp.pipeline_stage }, after: { stage: stage.name } });
    return updated;
  });
}

export async function loseOpportunity(auth: AuthContext, id: string, input: { loss_reason: string; competitor?: string | null; notes?: string | null }, c?: Ctx) {
  assertPerm(auth, 'sales.opportunities.update');
  return withTransaction(async () => {
    const opp = await row<any>(`select * from opportunities where id = $1 and deleted_at is null for update`, [id]);
    if (!opp) throw ApiError.notFound('Opportunity');
    if (opp.status === 'won') throw ApiError.conflict('A won opportunity cannot be marked as lost.', 'OPPORTUNITY_ALREADY_WON');
    if (opp.status === 'lost') throw ApiError.conflict('This opportunity is already marked as lost.', 'OPPORTUNITY_ALREADY_LOST');
    const reason = String(input.loss_reason ?? '').trim();
    if (!reason) throw ApiError.validation('A loss reason is required.', [{ field: 'loss_reason', message: 'Loss reason is required.' }]);
    const lostStage = await row<any>(`select * from pipeline_stages where is_lost = true order by position limit 1`);
    const updated = await row<any>(
      `update opportunities set status = 'lost', lost_at = now(), loss_reason = $2, probability = 0, competitor = coalesce($3, competitor), pipeline_stage = coalesce($4, pipeline_stage), pipeline_stage_id = coalesce($5, pipeline_stage_id) where id = $1 returning *`,
      [id, reason, input.competitor ?? null, lostStage?.name ?? null, lostStage?.id ?? null],
    );
    await query(`insert into deal_losses (opportunity_id, reason, competitor, notes, recorded_by) values ($1,$2,$3,$4,$5)`, [id, reason, input.competitor ?? null, input.notes ?? null, auth.userId]);
    await createActivity({ activityType: 'status_change', subject: 'Opportunity marked lost', description: `Reason: ${reason}${input.competitor ? ` (competitor: ${input.competitor})` : ''}`, actorId: auth.userId, opportunityId: id, companyId: opp.organisation_id, contactId: opp.primary_contact_id });
    await writeAudit(c, { action: 'sales.opportunities.lose', entityType: 'opportunities', entityId: id, module: 'sales', summary: `Marked opportunity "${opp.title}" as lost: ${reason}`, before: { status: opp.status }, after: { status: 'lost', loss_reason: reason } });
    return updated;
  });
}

export interface WinInput {
  quotation_id?: string | null;
  project_template_id?: string | null;
  project_manager_id?: string | null;
  project_name?: string | null;
  due_date?: string | null;
  create_invoice?: boolean;
  invoice_due_days?: number;
  payment_terms?: string | null;
  onboarding_notes?: string | null;
}

/**
 * Atomic deal closure. In ONE database transaction:
 *  - accepts the quotation (if any) and marks the opportunity won
 *  - creates/reuses the company, contact, client and portal linkage prerequisites
 *  - creates the project from the chosen template with tasks, milestones and QA checklist
 *  - creates a draft invoice from the accepted quotation
 *  - records activity, audit, and notifies the owner
 */
export async function winOpportunity(auth: AuthContext, id: string, input: WinInput, c?: Ctx) {
  assertPerm(auth, 'sales.opportunities.update');
  const result = await withTransaction(async () => {
    const opp = await row<any>(`select * from opportunities where id = $1 and deleted_at is null for update`, [id]);
    if (!opp) throw ApiError.notFound('Opportunity');
    if (opp.status === 'won') throw ApiError.conflict('This opportunity has already been marked as won.', 'OPPORTUNITY_ALREADY_WON');
    if (opp.status === 'lost') throw ApiError.conflict('A lost opportunity cannot be marked as won. Reopen it first.', 'OPPORTUNITY_LOST');

    const lead = opp.lead_id ? await row<any>(`select * from leads where id = $1`, [opp.lead_id]) : null;
    let companyId: string | null = opp.organisation_id ?? lead?.company_id ?? null;
    let contactId: string | null = opp.primary_contact_id ?? lead?.contact_id ?? null;

    if (!companyId) {
      const name = lead?.title || opp.title || 'New client';
      const company = await row<any>(
        `insert into companies (name, email, phone, relationship_status, relationship_owner_id, source, notes, created_by)
         values ($1,$2,$3,'client',$4,$5,$6,$7) returning *`,
        [lead?.title && lead?.contact_name ? lead.title : `${name}`, lead?.email ?? null, lead?.phone ?? null, opp.owner_id ?? auth.userId, lead?.source ?? opp.source ?? null, `Created during deal closure for opportunity ${opp.opportunity_number}.`, auth.userId],
      );
      companyId = company.id;
    } else {
      await query(`update companies set relationship_status = 'client' where id = $1 and relationship_status in ('prospect','other','vendor')`, [companyId]);
    }

    if (!contactId && lead) {
      const parts = String(lead.contact_name ?? '').trim().split(/\s+/);
      const contact = await row<any>(
        `insert into contacts (first_name, last_name, email, phone, organisation_id, contact_type, source, relationship_status, owner_id, created_by)
         values ($1,$2,$3,$4,$5,'client',$6,'active',$7,$8) returning *`,
        [parts[0] || 'Primary', parts.slice(1).join(' ') || 'Contact', lead.email ?? null, lead.phone ?? null, companyId, lead.source ?? null, opp.owner_id ?? auth.userId, auth.userId],
      );
      contactId = contact.id;
    }

    let client = await row<any>(`select * from clients where company_id = $1 and deleted_at is null order by created_at asc limit 1`, [companyId]);
    if (client) {
      await query(`update clients set status = case when status = 'former' then 'onboarding' else status end, primary_contact_id = coalesce(primary_contact_id, $2) where id = $1`, [client.id, contactId]);
    } else {
      const company = await row<any>(`select * from companies where id = $1`, [companyId]);
      const contact = contactId ? await row<any>(`select * from contacts where id = $1`, [contactId]) : null;
      client = await row<any>(
        `insert into clients (company_id, primary_contact_id, account_manager_id, status, relationship_start, billing_email, payment_terms_days, health_score, notes, created_by)
         values ($1,$2,$3,'onboarding',current_date,$4,30,80,$5,$6) returning *`,
        [companyId, contactId, opp.owner_id ?? auth.userId, contact?.email ?? company?.email ?? null, `Created from won opportunity ${opp.opportunity_number}.`, auth.userId],
      );
    }

    // Quotation acceptance
    let quotation: any = null;
    if (input.quotation_id) {
      quotation = await row<any>(`select * from quotations where id = $1 and deleted_at is null for update`, [input.quotation_id]);
      if (!quotation) throw ApiError.validation('The selected quotation does not exist.', [{ field: 'quotation_id', message: 'Quotation not found.' }]);
      if (quotation.opportunity_id && quotation.opportunity_id !== opp.id) throw ApiError.validation('The selected quotation belongs to a different opportunity.', [{ field: 'quotation_id', message: 'Quotation belongs to another opportunity.' }]);
      if (quotation.status === 'Revised') throw ApiError.validation('The selected quotation was superseded by a newer revision.', [{ field: 'quotation_id', message: 'Select the latest revision.' }]);
    } else {
      quotation = await row<any>(
        `select * from quotations where opportunity_id = $1 and deleted_at is null and status <> 'Revised' order by case when status = 'Accepted' then 0 else 1 end, created_at desc limit 1`,
        [id],
      );
    }

    if (quotation) {
      if (quotation.status !== 'Accepted') {
        await query(`update quotations set status = 'Accepted', accepted_at = coalesce(accepted_at, now()), accepted_by_name = coalesce(accepted_by_name, $2), accepted_by_email = coalesce(accepted_by_email, $3) where id = $1`, [quotation.id, input.project_manager_id ? auth.fullName : auth.fullName, auth.email]);
      }
      await query(`update quotations set client_id = coalesce(client_id, $2), company_id = coalesce(company_id, $3) where id = $1`, [quotation.id, client.id, companyId]);
      await query(`update proposals set status = 'Accepted', accepted_at = coalesce(accepted_at, now()) where quotation_id = $1 and status in ('Draft','In Review','Sent')`, [quotation.id]);
    }

    // Project template selection
    let template: any = null;
    if (input.project_template_id) {
      template = await row<any>(`select * from project_templates where id = $1`, [input.project_template_id]);
      if (!template) throw ApiError.validation('The selected project template does not exist.', [{ field: 'project_template_id', message: 'Template not found.' }]);
    } else {
      const allTemplates = await rows<any>(`select * from project_templates where is_active = true order by created_at asc`);
      const haystack = `${opp.service_category ?? ''} ${opp.title ?? ''} ${opp.description ?? ''}`.toLowerCase();
      template = allTemplates.find((t) => haystack.includes(String(t.name ?? '').toLowerCase().split(/[^a-z]+/)[0] ?? '###'))
        || allTemplates.find((t) => String(t.category ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean).some((w: string) => w.length > 3 && haystack.includes(w)))
        || allTemplates[0] || null;
    }

    const pmId = input.project_manager_id || opp.owner_id || auth.userId;
    const start = new Date();
    const startDate = isoDate(start);
    const dueDate = input.due_date || isoDate(addDays(start, 30));
    const budget = quotation ? Number(quotation.grand_total) : Number(opp.estimated_value ?? 0);
    const currency = quotation?.currency || opp.currency || env('DEFAULT_CURRENCY', 'ZAR');
    const project = await row<any>(
      `insert into projects (name, description, client_id, company_id, opportunity_id, quotation_id, project_manager_id, project_status, priority, start_date, due_date, budget, currency, progress, health, template_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'In progress','normal',$8,$9,$10,$11,0,'on_track',$12,$13) returning *`,
      [input.project_name?.trim() || opp.title, opp.description ?? `Project delivered for ${opp.title}.`, client.id, companyId, id, quotation?.id ?? null, pmId, startDate, dueDate, budget, currency, template?.id ?? null, auth.userId],
    );
    if (quotation) await query(`update quotations set project_id = $2 where id = $1`, [quotation.id, project.id]);
    await query(`insert into project_members (project_id, user_id, role, allocation_percent, created_by) values ($1,$2,'Project Manager',100,$3) on conflict do nothing`, [project.id, pmId, auth.userId]).catch(() => null);

    // Tasks from template
    const templateTaskRows = template ? await rows<any>(`select * from project_template_tasks where template_id = $1 order by position asc`, [template.id]) : [];
    const taskDefs: any[] = templateTaskRows.length > 0
      ? templateTaskRows.map((t) => ({ title: t.title, description: t.description, priority: t.priority ?? 'normal', due_offset_days: t.due_offset_days ?? 0, estimated_hours: t.estimated_hours ?? null }))
      : (Array.isArray(template?.default_tasks) ? template.default_tasks : []);
    let position = 0;
    for (const def of taskDefs) {
      position++;
      const due = isoDate(addDays(start, Number(def.due_offset_days ?? def.dueOffsetDays ?? 0)));
      await createTaskRecord({
        projectId: project.id, title: String(def.title ?? `Task ${position}`), description: def.description ?? null,
        priority: ['low', 'normal', 'high', 'urgent'].includes(def.priority) ? def.priority : 'normal',
        dueDate: due, assignedTo: pmId, createdBy: auth.userId, estimatedHours: def.estimated_hours ?? def.estimatedHours ?? null,
      });
    }
    if (taskDefs.length === 0) {
      await createTaskRecord({ projectId: project.id, title: `Kickoff and delivery planning for ${project.name}`, priority: 'high', dueDate: isoDate(addDays(start, 2)), assignedTo: pmId, createdBy: auth.userId });
    }

    // Milestones
    const milestoneDefs: any[] = Array.isArray(template?.default_milestones) ? template.default_milestones : [];
    let mPos = 0;
    for (const m of milestoneDefs) {
      mPos++;
      await query(
        `insert into milestones (project_id, name, description, due_date, completion_criteria, billing_trigger, billing_amount, status, position, approval_required, client_visible, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,'pending',$8,true,true,$9)`,
        [project.id, String(m.name ?? `Milestone ${mPos}`), m.description ?? null, isoDate(addDays(start, Number(m.due_offset_days ?? 0))), m.completion_criteria ?? null, m.billing_trigger ?? null, m.billing_amount ?? null, mPos, auth.userId],
      );
    }

    // QA / onboarding checklist
    const checklistDefs: any[] = Array.isArray(template?.default_checklist) ? template.default_checklist : [];
    const fallbackChecklist = [
      { title: 'Confirm client company, billing and contact details', category: 'onboarding' },
      { title: 'Confirm accepted scope and delivery timeline with client', category: 'onboarding' },
      { title: 'Collect brand assets, content and access credentials', category: 'onboarding' },
      { title: 'Issue deposit or first invoice and confirm payment terms', category: 'finance' },
      { title: 'Schedule kickoff meeting and confirm key contacts', category: 'onboarding' },
      { title: 'Client acceptance and handover', category: 'handover' },
    ];
    const checklist = await row<any>(`insert into project_checklists (project_id, title, template_id, created_by) values ($1,$2,$3,$4) returning *`, [project.id, 'Onboarding & delivery checklist', template?.id ?? null, auth.userId]);
    for (const [i, item] of (checklistDefs.length ? checklistDefs : fallbackChecklist).entries()) {
      await query(`insert into project_checklist_items (checklist_id, title, category, position, is_required, is_completed, created_by) values ($1,$2,$3,$4,true,false,$5)`, [checklist.id, String(item.title ?? `Checklist item ${i + 1}`), item.category ?? 'onboarding', i + 1, auth.userId]);
    }

    // Draft invoice from the accepted quotation
    let invoice: any = null;
    if (input.create_invoice !== false) {
      const dueDays = Number(input.invoice_due_days ?? 30);
      if (quotation) {
        invoice = await createInvoiceDraft(auth, {
          client_id: client.id, company_id: companyId, project_id: project.id, quotation_id: quotation.id, opportunity_id: id,
          due_date: input.due_date || isoDate(addDays(start, dueDays)), notes: `Generated on deal closure for ${opp.opportunity_number}.`,
          terms: input.payment_terms ?? quotation.payment_terms ?? null,
        }, c, { inTx: true });
      } else if (Number(opp.estimated_value) > 0) {
        const tax = await defaultTaxRate();
        invoice = await createInvoiceDraft(auth, {
          client_id: client.id, company_id: companyId, project_id: project.id, opportunity_id: id,
          due_date: isoDate(addDays(start, dueDays)), notes: `Generated on deal closure for ${opp.opportunity_number} (no quotation on file).`,
          terms: input.payment_terms ?? null,
          items: [{ description: `${opp.title} — professional services`, quantity: 1, unit_price: Number(opp.estimated_value), tax_rate: tax }],
        }, c, { inTx: true });
      }
    }

    const wonStage = await row<any>(`select * from pipeline_stages where is_won = true order by position limit 1`);
    const updatedOpp = await row<any>(
      `update opportunities set status = 'won', won_at = now(), probability = 100, pipeline_stage = coalesce($2, pipeline_stage), pipeline_stage_id = coalesce($3, pipeline_stage_id), organisation_id = coalesce(organisation_id, $4), primary_contact_id = coalesce(primary_contact_id, $5) where id = $1 returning *`,
      [id, wonStage?.name ?? 'Won', wonStage?.id ?? null, companyId, contactId],
    );
    if (lead) {
      await query(`update leads set status = 'Converted', converted_at = coalesce(converted_at, now()), converted_opportunity_id = coalesce(converted_opportunity_id, $2) where id = $1`, [lead.id, id]);
    }
    await createActivity({ activityType: 'conversion', subject: `Opportunity won: ${opp.title}`, description: `Client record, project ${project.project_code}, onboarding checklist and invoice draft${invoice ? ' (see Finance)' : ''} created in a single transaction.`, actorId: auth.userId, opportunityId: id, projectId: project.id, clientId: client.id, companyId, contactId, invoiceId: invoice?.id ?? null });
    await createNotification({ userId: pmId, category: 'projects', title: `New project: ${project.name}`, body: `Opportunity "${opp.title}" was won. Project ${project.project_code} was created with ${taskDefs.length || 1} tasks${invoice ? ` and draft invoice for ${currency} ${Number(invoice.grand_total).toFixed(2)}` : ''}.`, priority: 'high', relatedType: 'project', relatedId: project.id, actionUrl: `/app/projects/projects`, createdBy: auth.userId });
    await createNotification({ fallbackRole: 'Finance Manager', category: 'finance', title: `Draft invoice awaiting issue: ${opp.title}`, body: invoice ? `Draft invoice for ${currency} ${Number(invoice.grand_total).toFixed(2)} created from won deal "${opp.title}". Review and issue it.` : `Won deal "${opp.title}" has no invoice draft. Create one if required.`, priority: 'normal', relatedType: 'invoice', relatedId: invoice?.id ?? null, actionUrl: '/app/finance/invoices', createdBy: auth.userId });
    await writeAudit(c, {
      action: 'sales.opportunities.win', entityType: 'opportunities', entityId: id, module: 'sales',
      summary: `Won opportunity "${opp.title}" → client ${client.client_number}, project ${project.project_code}${invoice ? `, invoice draft ${invoice.id}` : ''}`,
      before: { status: opp.status }, after: { opportunity_id: id, client_id: client.id, project_id: project.id, invoice_id: invoice?.id ?? null, quotation_id: quotation?.id ?? null, template_id: template?.id ?? null },
    });
    return {
      opportunity: updatedOpp, client_id: client.id, client_number: client.client_number, company_id: companyId, contact_id: contactId,
      project_id: project.id, project_code: project.project_code, template_id: template?.id ?? null, template_name: template?.name ?? null,
      tasks_created: taskDefs.length || 1, milestones_created: milestoneDefs.length, checklist_items: (checklistDefs.length ? checklistDefs : fallbackChecklist).length,
      quotation_id: quotation?.id ?? null, invoice_id: invoice?.id ?? null, invoice: invoice ? { id: invoice.id, grand_total: Number(invoice.grand_total), currency: invoice.currency, status: invoice.status } : null,
    };
  });

  // Fire status_changed automation after the transaction commits (failure here never undoes the deal closure).
  try {
    const wfs = await rows<WorkflowRecord>(`select * from workflows where status = 'active' and trigger_type = 'status_changed' and (trigger_config->>'entity') = 'opportunities' and (trigger_config->>'field') = 'status' and (trigger_config->>'to') = 'won'`);
    for (const wf of wfs) {
      await startWorkflowExecution(wf, { triggerType: 'status_changed', payload: result.opportunity, triggeredBy: auth.userId, auth, c, idempotencyKey: `deal_won:${wf.id}:${result.opportunity.id}` });
    }
  } catch (err) {
    console.error('[sales] post-win automation failed', (err as Error).message);
  }
  return result;
}

// ===========================================================================
// DASHBOARD / FORECAST
// ===========================================================================
export async function salesDashboard() {
  const open = await rows<any>(
    `select o.id, o.title, o.estimated_value, o.probability, o.pipeline_stage, o.pipeline_stage_id, o.expected_close_date, o.next_action, o.status, o.updated_at,
            co.name as company_name, u.full_name as owner_name, ps.position as stage_position
     from opportunities o left join companies co on co.id = o.organisation_id left join profiles u on u.id = o.owner_id
     left join pipeline_stages ps on ps.id = o.pipeline_stage_id
     where o.deleted_at is null and o.status = 'open' order by coalesce(ps.position, 99) asc, o.updated_at desc`,
  );
  const stages = await rows<any>(
    `select ps.id, ps.name, ps.position, ps.probability, ps.is_won, ps.is_lost
     from pipeline_stages ps join pipelines p on p.id = ps.pipeline_id where p.is_default = true order by ps.position asc`,
  );
  const byStage = stages.map((s) => {
    const items = open.filter((o) => o.pipeline_stage_id === s.id || (!o.pipeline_stage_id && o.pipeline_stage === s.name));
    return { stage: s, count: items.length, value: round2(items.reduce((sum, o) => sum + Number(o.estimated_value || 0), 0)), weighted: round2(items.reduce((sum, o) => sum + Number(o.estimated_value || 0) * (Number(s.probability) / 100), 0)) };
  });
  const won = await row<any>(`select count(*)::int as count, coalesce(sum(estimated_value),0) as value from opportunities where deleted_at is null and status = 'won' and won_at >= date_trunc('month', current_date)`);
  const lost = await row<any>(`select count(*)::int as count, coalesce(sum(estimated_value),0) as value from opportunities where deleted_at is null and status = 'lost' and lost_at >= date_trunc('month', current_date)`);
  const allWon = await row<any>(`select count(*)::int as count from opportunities where deleted_at is null and status = 'won'`);
  const allLost = await row<any>(`select count(*)::int as count from opportunities where deleted_at is null and status = 'lost'`);
  const accepted = await row<any>(`select count(*)::int as count, coalesce(sum(grand_total),0) as value from quotations where deleted_at is null and status = 'Accepted'`);
  const pendingQuotes = await row<any>(`select count(*)::int as count, coalesce(sum(grand_total),0) as value from quotations where deleted_at is null and status in ('Sent','Viewed')`);
  const winRate = Number(allWon?.count ?? 0) + Number(allLost?.count ?? 0) > 0 ? round2((Number(allWon?.count ?? 0) / (Number(allWon?.count ?? 0) + Number(allLost?.count ?? 0))) * 100) : null;
  const monthly = await rows<any>(
    `select to_char(date_trunc('month', coalesce(won_at, lost_at)), 'YYYY-MM') as month,
            count(*) filter (where status = 'won')::int as won, count(*) filter (where status = 'lost')::int as lost,
            coalesce(sum(estimated_value) filter (where status = 'won'), 0) as won_value
     from opportunities where deleted_at is null and coalesce(won_at, lost_at) >= date_trunc('month', current_date) - interval '5 months'
     group by 1 order by 1 asc`,
  );
  const losses = await rows<any>(
    `select coalesce(reason, 'Not recorded') as reason, count(*)::int as count from deal_losses dl left join opportunities o on o.id = dl.opportunity_id
     where coalesce(o.lost_at, dl.created_at) >= date_trunc('month', current_date) - interval '5 months' group by 1 order by count desc limit 6`,
  );
  return {
    pipeline: byStage, openCount: open.length, openValue: round2(open.reduce((s, o) => s + Number(o.estimated_value || 0), 0)),
    weightedForecast: round2(byStage.reduce((s, b) => s + b.weighted, 0)),
    wonThisMonth: { count: Number(won?.count ?? 0), value: Number(won?.value ?? 0) }, lostThisMonth: { count: Number(lost?.count ?? 0), value: Number(lost?.value ?? 0) },
    acceptedQuotations: { count: Number(accepted?.count ?? 0), value: Number(accepted?.value ?? 0) }, pendingQuotations: { count: Number(pendingQuotes?.count ?? 0), value: Number(pendingQuotes?.value ?? 0) },
    winRate, monthly: monthly.map((m) => ({ month: m.month, won: m.won, lost: m.lost, won_value: Number(m.won_value) })),
    lossReasons: losses.map((l) => ({ reason: l.reason, count: l.count })),
  };
}

export async function openOpportunityBoard() {
  return rows<any>(
    `select o.id, o.title, o.estimated_value, o.currency, o.probability, o.pipeline_stage, o.pipeline_stage_id, o.expected_close_date, o.next_action, o.next_follow_up, o.owner_id,
            co.name as company_name, u.full_name as owner_name
     from opportunities o left join companies co on co.id = o.organisation_id left join profiles u on u.id = o.owner_id
     where o.deleted_at is null and o.status = 'open' order by o.created_at desc`,
  );
}
