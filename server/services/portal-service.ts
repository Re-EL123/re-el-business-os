import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { getQuotationFull, acceptQuotation, markQuotationViewed, quotationPdf, getProposalFull, acceptProposal, proposalPdf } from './sales-service.js';
import { getInvoiceFull, invoicePdf } from './finance-service.js';
import { getTicketFull } from './operations-service.js';
import { createDownloadUrl } from '../integrations/storage.js';
import { createNotification, resolveRecipient } from './notify.js';

function portalContext(auth: AuthContext) {
  if (!auth.clientCompanyIds.length) throw ApiError.forbidden('A client portal account is required to access this resource.', 'PORTAL_ACCESS_DENIED');
  return { companyIds: auth.clientCompanyIds };
}

async function portalSettings() {
  const s = await row<{ value: any }>(`select value from system_settings where key = 'portal_settings'`);
  return {
    welcome_message: s?.value?.welcome_message ?? 'Welcome to the Re-EL Client Portal.',
    allow_asset_upload: s?.value?.allow_asset_upload !== false,
    allow_quote_acceptance: s?.value?.allow_quote_acceptance !== false,
  };
}

export async function portalBootstrap(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  const companies = await rows<any>(`select id, name, email, phone, city, country from companies where id = any($1) order by name`, [companyIds]);
  const settings = await portalSettings();
  const profile = await row<any>(`select id, email, full_name, display_name, phone, job_title, timezone from profiles where id = $1`, [auth.userId]);
  const memberships = await rows<any>(
    `select cu.id, cu.company_id, cu.client_id, cu.portal_role, co.name as company_name from client_users cu join companies co on co.id = cu.company_id where cu.profile_id = $1 and cu.is_active = true`,
    [auth.userId],
  );
  return { profile, companies, memberships, settings };
}

export async function portalDashboard(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  const projects = await row<any>(
    `select count(*) filter (where project_status not in ('Completed','Cancelled'))::int as active,
            count(*) filter (where project_status = 'Completed')::int as completed,
            coalesce(round(avg(progress))::int, 0) as avg_progress
     from projects where company_id = any($1) and deleted_at is null`,
    [companyIds],
  );
  const deliverables = await row<any>(
    `select count(*) filter (where d.status in ('submitted','in_review'))::int as awaiting_review,
            count(*) filter (where d.status = 'revision_requested')::int as revisions
     from deliverables d join projects p on p.id = d.project_id
     where p.company_id = any($1) and p.deleted_at is null and d.client_visible = true`,
    [companyIds],
  );
  const invoices = await row<any>(
    `select count(*) filter (where status in ('Issued','Sent','Partially paid','Overdue'))::int as outstanding_count,
            coalesce(sum(balance_due) filter (where status in ('Issued','Sent','Partially paid','Overdue')), 0) as outstanding_amount,
            coalesce(sum(balance_due) filter (where status = 'Overdue'), 0) as overdue_amount,
            min(due_date) filter (where balance_due > 0 and status in ('Issued','Sent','Partially paid','Overdue')) as next_due_date
     from invoices where company_id = any($1) and deleted_at is null and invoice_number is not null`,
    [companyIds],
  );
  const tickets = await row<any>(
    `select count(*) filter (where status not in ('Resolved','Closed'))::int as open_count from support_tickets where company_id = any($1) and deleted_at is null and client_visible = true`,
    [companyIds],
  );
  const projectsList = await rows<any>(
    `select id, project_code, name, project_status, progress, due_date, health from projects where company_id = any($1) and deleted_at is null order by updated_at desc limit 5`,
    [companyIds],
  );
  const outstandingInvoices = await rows<any>(
    `select id, invoice_number, issue_date, due_date, currency, grand_total, amount_paid, balance_due, status from invoices
     where company_id = any($1) and deleted_at is null and invoice_number is not null and balance_due > 0 and status in ('Issued','Sent','Partially paid','Overdue') order by due_date asc limit 5`,
    [companyIds],
  );
  const pendingQuotations = await rows<any>(
    `select id, quotation_number, title, issue_date, valid_until, currency, grand_total, status from quotations
     where company_id = any($1) and deleted_at is null and status in ('Sent','Viewed') order by issue_date desc limit 5`,
    [companyIds],
  );
  const recentActivity = await rows<any>(
    `select id, activity_type, subject, description, occurred_at from activities
     where company_id = any($1) and occurred_at is not null order by occurred_at desc limit 8`,
    [companyIds],
  );
  return {
    projects: { active: projects?.active ?? 0, completed: projects?.completed ?? 0, avg_progress: Number(projects?.avg_progress ?? 0) },
    deliverables: { awaiting_review: deliverables?.awaiting_review ?? 0, revisions: deliverables?.revisions ?? 0 },
    invoices: { outstanding_count: invoices?.outstanding_count ?? 0, outstanding_amount: Number(invoices?.outstanding_amount ?? 0), overdue_amount: Number(invoices?.overdue_amount ?? 0), next_due_date: invoices?.next_due_date ?? null },
    tickets: { open_count: tickets?.open_count ?? 0 },
    recentProjects: projectsList,
    outstandingInvoices,
    pendingQuotations,
    recentActivity,
  };
}

// ---------------------------------------------------------------------------
// Projects & deliverables
// ---------------------------------------------------------------------------
export async function portalProjects(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, project_code, name, description, project_status, priority, progress, start_date, due_date, health, updated_at
     from projects where company_id = any($1) and deleted_at is null order by updated_at desc`,
    [companyIds],
  );
}

export async function portalProjectDetail(auth: AuthContext, id: string) {
  const { companyIds } = portalContext(auth);
  const project = await row<any>(
    `select id, project_code, name, description, project_status, priority, progress, start_date, due_date, health, updated_at
     from projects where id = $1 and company_id = any($2) and deleted_at is null`,
    [id, companyIds],
  );
  if (!project) throw ApiError.notFound('Project');
  const tasks = await rows<any>(
    `select id, title, description, status, priority, due_date, completion_percent, client_visible from tasks
     where project_id = $1 and deleted_at is null and client_visible = true order by position asc, created_at asc`,
    [id],
  );
  const milestones = await rows<any>(
    `select id, name, description, due_date, status, completed_at, client_visible from milestones where project_id = $1 and client_visible = true order by due_date asc nulls last`,
    [id],
  );
  const deliverables = await rows<any>(
    `select id, name, description, status, due_date, submitted_at, approved_at, approval_note, client_visible from deliverables where project_id = $1 and client_visible = true order by created_at asc`,
    [id],
  );
  const documents = await rows<any>(
    `select id, document_number, title, description, file_name, mime_type, size_bytes, updated_at from documents
     where project_id = $1 and deleted_at is null and status = 'active' and visibility in ('client','public') order by updated_at desc`,
    [id],
  );
  return { project, tasks, milestones, deliverables, documents };
}

export async function portalDeliverableDecision(auth: AuthContext, id: string, input: { decision: 'approve' | 'request_revision'; note?: string }, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  if (!['approve', 'request_revision'].includes(input.decision)) throw ApiError.validation('Invalid decision.', [{ field: 'decision', message: 'Choose approve or request_revision.' }]);
  return withTransaction(async () => {
    const deliverable = await row<any>(
      `select d.*, p.company_id, p.project_manager_id, p.name as project_name from deliverables d join projects p on p.id = d.project_id
       where d.id = $1 and d.client_visible = true and p.company_id = any($2) and p.deleted_at is null for update of d`,
      [id, companyIds],
    );
    if (!deliverable) throw ApiError.notFound('Deliverable');
    if (deliverable.status === 'approved') throw ApiError.conflict('This deliverable has already been approved.', 'DELIVERABLE_ALREADY_APPROVED');
    const note = String(input.note ?? '').trim() || null;
    if (input.decision === 'request_revision' && !note) {
      throw ApiError.validation('Please describe the changes required.', [{ field: 'note', message: 'A note is required when requesting a revision.' }]);
    }
    const status = input.decision === 'approve' ? 'approved' : 'revision_requested';
    const updated = await row<any>(
      `update deliverables set status = $2, approved_by = case when $2 = 'approved' then $3 else null end, approved_at = case when $2 = 'approved' then now() else null end, approval_note = $4 where id = $1 returning id, name, status, approved_at, approval_note`,
      [id, status, auth.userId, note],
    );
    const recipient = deliverable.project_manager_id || (await resolveRecipient(null, 'Project Manager'));
    await createNotification({
      userId: recipient, fallbackRole: 'Project Manager', category: 'projects',
      title: input.decision === 'approve' ? `Deliverable approved: ${deliverable.name}` : `Revision requested: ${deliverable.name}`,
      body: `${auth.fullName} ${input.decision === 'approve' ? 'approved' : 'requested changes to'} "${deliverable.name}" on project ${deliverable.project_name}.${note ? ` Note: ${note}` : ''}`,
      priority: input.decision === 'approve' ? 'normal' : 'high', relatedType: 'deliverable', relatedId: id, createdBy: auth.userId,
    });
    await writeAudit(c, { action: `portal.deliverables.${input.decision}`, entityType: 'deliverables', entityId: id, module: 'projects', summary: `Client ${input.decision === 'approve' ? 'approved' : 'requested revision of'} deliverable "${deliverable.name}"`, after: { status, note } });
    return updated;
  });
}

// ---------------------------------------------------------------------------
// Quotations, proposals, invoices, receipts
// ---------------------------------------------------------------------------
export async function portalQuotations(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  const list = await rows<any>(
    `select id, quotation_number, title, status, revision, issue_date, valid_until, currency, subtotal, discount_total, tax_total, grand_total, sent_at, accepted_at
     from quotations where company_id = any($1) and deleted_at is null and status <> 'Draft' order by issue_date desc, created_at desc`,
    [companyIds],
  );
  if (list.length === 0) return list;
  const accepted = await rows<any>(`select quotation_id from quotation_versions where quotation_id = any($1) and status = 'Accepted'`, [list.map((q) => q.id)]);
  const acceptedSet = new Set(accepted.map((a) => a.quotation_id));
  return list.map((q) => ({ ...q, has_accepted_version: acceptedSet.has(q.id) }));
}

export async function portalQuotationDetail(auth: AuthContext, id: string, opts: { mark_viewed?: boolean } = {}) {
  const { companyIds } = portalContext(auth);
  if (opts.mark_viewed) await markQuotationViewed(id, companyIds);
  const q = await getQuotationFull(id, companyIds);
  if (q.status === 'Draft') throw ApiError.notFound('Quotation');
  return q;
}

export async function portalAcceptQuotation(auth: AuthContext, id: string, input: { accepted_by_name: string; accepted_by_email?: string; note?: string }, c?: Ctx) {
  portalContext(auth);
  const settings = await portalSettings();
  if (!settings.allow_quote_acceptance) throw ApiError.forbidden('Online quotation acceptance is currently disabled. Please contact your account manager.', 'QUOTE_ACCEPTANCE_DISABLED');
  return acceptQuotation(id, { accepted_by_name: input.accepted_by_name || auth.fullName, accepted_by_email: input.accepted_by_email || auth.email, note: input.note }, { auth, c, clientIds: auth.clientCompanyIds, source: 'portal' });
}

export async function portalProposals(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, proposal_number, title, status, issue_date, valid_until, currency, total_value, sent_at, accepted_at
     from proposals where company_id = any($1) and deleted_at is null and status in ('Sent','Viewed','Accepted','Rejected','Expired') order by issue_date desc`,
    [companyIds],
  );
}

export async function portalProposalDetail(auth: AuthContext, id: string) {
  const { companyIds } = portalContext(auth);
  const p = await getProposalFull(id, companyIds);
  if (!['Sent', 'Viewed', 'Accepted', 'Rejected', 'Expired'].includes(p.status)) throw ApiError.notFound('Proposal');
  if (p.status === 'Sent') await query(`update proposals set status = 'Viewed', viewed_at = coalesce(viewed_at, now()) where id = $1`, [id]);
  return p;
}

export async function portalAcceptProposal(auth: AuthContext, id: string, input: { accepted_by_name: string; accepted_by_email?: string; signature_text?: string; notes?: string }, c?: Ctx) {
  portalContext(auth);
  const settings = await portalSettings();
  if (!settings.allow_quote_acceptance) throw ApiError.forbidden('Online acceptance is currently disabled. Please contact your account manager.', 'ACCEPTANCE_DISABLED');
  return acceptProposal(id, { accepted_by_name: input.accepted_by_name || auth.fullName, accepted_by_email: input.accepted_by_email || auth.email, signature_text: input.signature_text, notes: input.notes }, { auth, c, clientIds: auth.clientCompanyIds, source: 'portal' });
}

export async function portalInvoices(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, invoice_number, status, issue_date, due_date, currency, subtotal, discount_total, tax_total, grand_total, amount_paid, credit_total, balance_due
     from invoices where company_id = any($1) and deleted_at is null and invoice_number is not null order by issue_date desc, created_at desc`,
    [companyIds],
  );
}

export async function portalInvoiceDetail(auth: AuthContext, id: string) {
  const { companyIds } = portalContext(auth);
  const inv = await getInvoiceFull(id, { clientIds: companyIds });
  if (!inv.invoice_number) throw ApiError.notFound('Invoice');
  const receipts = await rows<any>(`select r.id, r.receipt_number, r.amount, r.currency, r.issued_at, p.payment_method from receipts r left join payments p on p.id = r.payment_id where r.invoice_id = $1 order by r.issued_at desc`, [id]);
  return { ...inv, receipts };
}

export async function portalReceipts(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select r.id, r.receipt_number, r.amount, r.currency, r.issued_at, p.payment_method, i.invoice_number, i.id as invoice_id
     from receipts r join invoices i on i.id = r.invoice_id left join payments p on p.id = r.payment_id where i.company_id = any($1) order by r.issued_at desc`,
    [companyIds],
  );
}

// ---------------------------------------------------------------------------
// Support tickets & service requests
// ---------------------------------------------------------------------------
export async function portalTickets(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, ticket_number, subject, description, category, priority, status, created_at, updated_at, resolved_at
     from support_tickets where company_id = any($1) and deleted_at is null and client_visible = true order by updated_at desc`,
    [companyIds],
  );
}

export async function portalCreateTicket(auth: AuthContext, input: { subject: string; description: string; category?: string; priority?: string }, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  const subject = String(input.subject ?? '').trim();
  const description = String(input.description ?? '').trim();
  if (!subject) throw ApiError.validation('A subject is required.', [{ field: 'subject', message: 'Subject is required.' }]);
  if (!description) throw ApiError.validation('A description is required.', [{ field: 'description', message: 'Please describe the issue.' }]);
  const priority = ['low', 'normal', 'high', 'urgent'].includes(String(input.priority)) ? String(input.priority) : 'normal';
  const companyId = companyIds[0];
  const client = await row<{ id: string; primary_contact_id: string | null }>(`select id, primary_contact_id from clients where company_id = $1 order by created_at asc limit 1`, [companyId]);
  return withTransaction(async () => {
    const ticket = await row<any>(
      `insert into support_tickets (client_id, company_id, contact_id, subject, description, category, priority, status, client_visible, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'New',true,$8) returning *`,
      [client?.id ?? null, companyId, client?.primary_contact_id ?? null, subject.slice(0, 250), description, input.category ?? 'general', priority, auth.userId],
    );
    await query(`insert into support_messages (ticket_id, body, author_id, author_name, is_internal) values ($1,$2,$3,$4,false)`, [ticket.id, description, auth.userId, auth.fullName]);
    const assignee = await resolveRecipient(null, 'Support Agent');
    await createNotification({
      userId: assignee, fallbackRole: 'Operations Manager', category: 'system', priority: priority === 'urgent' ? 'urgent' : 'high',
      title: `New portal support ticket ${ticket.ticket_number}: ${subject}`, body: description.slice(0, 300), relatedType: 'support_ticket', relatedId: ticket.id, actionUrl: '/app/operations/support-tickets', createdBy: auth.userId,
    });
    await writeAudit(c, { action: 'portal.support.create', entityType: 'support_tickets', entityId: ticket.id, module: 'operations', summary: `Client ${auth.email} opened ticket ${ticket.ticket_number}` });
    return ticket;
  });
}

export async function portalTicketDetail(auth: AuthContext, id: string) {
  const { companyIds } = portalContext(auth);
  const ticket = await getTicketFull(id, companyIds);
  if (!ticket.client_visible) throw ApiError.notFound('Support ticket');
  return ticket;
}

export async function portalReplyTicket(auth: AuthContext, id: string, bodyInput: string, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  const body = String(bodyInput ?? '').trim();
  if (!body) throw ApiError.validation('A message is required.', [{ field: 'body', message: 'Write a message.' }]);
  return withTransaction(async () => {
    const ticket = await row<any>(`select * from support_tickets where id = $1 and company_id = any($2) and deleted_at is null and client_visible = true for update`, [id, companyIds]);
    if (!ticket) throw ApiError.notFound('Support ticket');
    if (ticket.status === 'Closed') throw ApiError.conflict('This ticket is closed. Please create a new ticket if you need more help.', 'TICKET_CLOSED');
    const message = await row<any>(
      `insert into support_messages (ticket_id, body, author_id, author_name, is_internal) values ($1,$2,$3,$4,false) returning *`,
      [id, body, auth.userId, auth.fullName],
    );
    const nextStatus = ['Resolved', 'Waiting for client'].includes(ticket.status) ? 'Open' : ticket.status;
    await query(`update support_tickets set status = $2 where id = $1`, [id, nextStatus]);
    const recipient = ticket.assigned_to || (await resolveRecipient(null, 'Support Agent'));
    await createNotification({
      userId: recipient, fallbackRole: 'Operations Manager', category: 'system', priority: 'normal',
      title: `Client reply on ticket ${ticket.ticket_number}`, body: body.slice(0, 300), relatedType: 'support_ticket', relatedId: id, actionUrl: '/app/operations/support-tickets', createdBy: auth.userId,
    });
    await writeAudit(c, { action: 'portal.support.reply', entityType: 'support_tickets', entityId: id, module: 'operations', summary: `Client replied to ticket ${ticket.ticket_number}` });
    return { message, ticket_status: nextStatus };
  });
}

export async function portalServiceRequests(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, request_number, title, description, status, priority, due_date, response_notes, created_at, completed_at
     from service_requests where company_id = any($1) and deleted_at is null order by created_at desc`,
    [companyIds],
  );
}

export async function portalCreateServiceRequest(auth: AuthContext, input: { title: string; description?: string; priority?: string }, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  const title = String(input.title ?? '').trim();
  if (!title) throw ApiError.validation('A title is required.', [{ field: 'title', message: 'Title is required.' }]);
  const priority = ['low', 'normal', 'high', 'urgent'].includes(String(input.priority)) ? String(input.priority) : 'normal';
  const companyId = companyIds[0];
  const client = await row<{ id: string }>(`select id from clients where company_id = $1 order by created_at asc limit 1`, [companyId]);
  const request = await row<any>(
    `insert into service_requests (client_id, company_id, title, description, status, priority, requested_by, created_by)
     values ($1,$2,$3,$4,'new',$5,$6,$6) returning *`,
    [client?.id ?? null, companyId, title.slice(0, 250), input.description ?? null, priority, auth.userId],
  );
  await createNotification({
    fallbackRole: 'Operations Manager', category: 'system', title: `New service request ${request.request_number}: ${title}`,
    body: input.description ?? null, priority: 'normal', relatedType: 'service_request', relatedId: request.id, actionUrl: '/app/operations/service-requests', createdBy: auth.userId,
  });
  await writeAudit(c, { action: 'portal.requests.create', entityType: 'service_requests', entityId: request.id, module: 'operations', summary: `Client requested service: ${title}` });
  return request;
}

// ---------------------------------------------------------------------------
// Documents, feedback, profile
// ---------------------------------------------------------------------------
export async function portalDocuments(auth: AuthContext) {
  const { companyIds } = portalContext(auth);
  return rows<any>(
    `select id, document_number, title, description, file_name, mime_type, size_bytes, updated_at
     from documents where company_id = any($1) and deleted_at is null and status = 'active' and visibility in ('client','public') order by updated_at desc`,
    [companyIds],
  );
}

export async function portalDocumentDownload(auth: AuthContext, id: string, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  const doc = await row<any>(`select * from documents where id = $1 and company_id = any($2) and deleted_at is null and status = 'active' and visibility in ('client','public')`, [id, companyIds]);
  if (!doc) throw ApiError.notFound('Document');
  if (!doc.r2_key) throw ApiError.badRequest('DOCUMENT_HAS_NO_FILE', 'This document has no file stored.');
  const presigned = await createDownloadUrl(doc.r2_key, { fileName: doc.file_name });
  await writeAudit(c, { action: 'portal.documents.download', entityType: 'documents', entityId: id, module: 'documents', summary: `Client downloaded "${doc.title}"` });
  return { ...presigned, fileName: doc.file_name };
}

export async function portalSubmitFeedback(auth: AuthContext, input: { project_id?: string | null; satisfaction_rating?: number; service_rating?: number; project_rating?: number; written_feedback?: string; improvement_suggestions?: string; testimonial_permission?: boolean }, c?: Ctx) {
  const { companyIds } = portalContext(auth);
  const ratings = [input.satisfaction_rating, input.service_rating, input.project_rating].filter((n) => n !== undefined && n !== null);
  if (ratings.length === 0) throw ApiError.validation('Please provide at least one rating.', [{ field: 'satisfaction_rating', message: 'Provide a rating between 1 and 5.' }]);
  for (const r of ratings) if (!Number.isInteger(Number(r)) || Number(r) < 1 || Number(r) > 5) throw ApiError.validation('Ratings must be whole numbers between 1 and 5.', [{ field: 'satisfaction_rating', message: 'Rating must be between 1 and 5.' }]);
  if (input.project_id) {
    const p = await row(`select id from projects where id = $1 and company_id = any($2)`, [input.project_id, companyIds]);
    if (!p) throw ApiError.notFound('Project');
  }
  const client = await row<{ id: string }>(`select id from clients where company_id = any($1) order by created_at asc limit 1`, [companyIds]);
  const feedback = await row<any>(
    `insert into client_feedback (client_id, project_id, satisfaction_rating, service_rating, project_rating, written_feedback, improvement_suggestions, testimonial_permission, source, submitted_at, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'client_portal',now(),$9) returning *`,
    [client?.id ?? null, input.project_id ?? null, input.satisfaction_rating ?? null, input.service_rating ?? null, input.project_rating ?? null, input.written_feedback ?? null, input.improvement_suggestions ?? null, Boolean(input.testimonial_permission), auth.userId],
  );
  await writeAudit(c, { action: 'portal.feedback.submit', entityType: 'client_feedback', entityId: feedback.id, module: 'operations', summary: 'Client submitted feedback' });
  return feedback;
}

export async function portalUpdateProfile(auth: AuthContext, input: { full_name?: string; phone?: string; job_title?: string; timezone?: string }, c?: Ctx) {
  const updated = await row<any>(
    `update profiles set full_name = coalesce($2, full_name), phone = coalesce($3, phone), job_title = coalesce($4, job_title), timezone = coalesce($5, timezone) where id = $1 returning id, email, full_name, display_name, phone, job_title, timezone`,
    [auth.userId, input.full_name?.trim() || null, input.phone?.trim() || null, input.job_title?.trim() || null, input.timezone?.trim() || null],
  );
  await writeAudit(c, { action: 'portal.profile.update', entityType: 'profiles', entityId: auth.userId, module: 'system', summary: 'Portal user updated profile' });
  return updated;
}

export { portalContext, getQuotationFull, quotationPdf, proposalPdf, invoicePdf };
