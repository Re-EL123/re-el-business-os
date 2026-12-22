import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { createNotification } from './notify.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

const TICKET_STATUSES = ['New', 'Open', 'In progress', 'Waiting for client', 'Waiting for internal team', 'Resolved', 'Closed'];
const REQUEST_STATUSES = ['new', 'reviewing', 'approved', 'in_progress', 'completed', 'rejected'];

export async function operationsDashboard() {
  const ticketsByStatus = await rows<any>(`select status, count(*)::int as count from support_tickets where deleted_at is null group by 1 order by 1`);
  const openTickets = await rows<any>(
    `select t.id, t.ticket_number, t.subject, t.status, t.priority, t.created_at, t.first_response_at, co.name as company_name
     from support_tickets t left join companies co on co.id = t.company_id
     where t.deleted_at is null and t.status not in ('Resolved','Closed') order by
       case t.priority when 'critical' then 0 when 'urgent' then 1 when 'high' then 2 when 'normal' then 3 else 4 end, t.created_at asc limit 20`,
  );
  const renewalsDue = await rows<any>(
    `select r.id, r.renewal_type, r.title, r.due_date, r.status, r.currency, r.selling_price, co.name as company_name
     from renewal_records r left join clients c on c.id = r.client_id left join companies co on co.id = c.company_id
     where r.status in ('upcoming','reminder_sent','in_progress') and r.due_date is not null and r.due_date <= current_date + 45
     order by r.due_date asc limit 25`,
  );
  const subs = await row<any>(
    `select count(*) filter (where status = 'active')::int as active,
            count(*) filter (where next_billing_date is not null and next_billing_date <= current_date + 14 and status = 'active')::int as due_soon,
            coalesce(sum(case when status = 'active' and billing_frequency = 'monthly' then billing_amount else 0 end), 0) as monthly_recurring
     from service_subscriptions where deleted_at is null`,
  );
  const domains = await row<any>(
    `select count(*)::int as total,
            count(*) filter (where expiration_date is not null and expiration_date <= current_date + 30)::int as expiring_30d,
            count(*) filter (where auto_renew = false)::int as manual_renewal
     from domain_records where deleted_at is null`,
  );
  const hosting = await row<any>(
    `select count(*)::int as total,
            count(*) filter (where renewal_date is not null and renewal_date <= current_date + 30)::int as renewing_30d,
            coalesce(sum(selling_price), 0) as monthly_value
     from hosting_accounts where deleted_at is null`,
  );
  const requestsByStatus = await rows<any>(`select status, count(*)::int as count from service_requests where deleted_at is null group by 1 order by 1`);
  const openRequests = await rows<any>(
    `select r.id, r.request_number, r.title, r.status, r.priority, r.due_date, r.created_at, co.name as company_name
     from service_requests r left join companies co on co.id = r.company_id
     where r.deleted_at is null and r.status not in ('completed','rejected') order by r.created_at desc limit 15`,
  );
  const feedback = await row<any>(
    `select round(avg(satisfaction_rating)::numeric, 2) as avg_satisfaction, count(*)::int as responses from client_feedback where satisfaction_rating is not null`,
  );
  return {
    tickets: {
      byStatus: ticketsByStatus.map((r) => ({ status: r.status, count: r.count })),
      open: openTickets,
      openCount: ticketsByStatus.filter((r) => !['Resolved', 'Closed'].includes(r.status)).reduce((a, r) => a + r.count, 0),
    },
    renewalsDue,
    subscriptions: { active: subs?.active ?? 0, dueSoon: subs?.due_soon ?? 0, monthlyRecurring: Number(subs?.monthly_recurring ?? 0) },
    domains: { total: domains?.total ?? 0, expiring30d: domains?.expiring_30d ?? 0, manualRenewal: domains?.manual_renewal ?? 0 },
    hosting: { total: hosting?.total ?? 0, renewing30d: hosting?.renewing_30d ?? 0, monthlyValue: Number(hosting?.monthly_value ?? 0) },
    requests: { byStatus: requestsByStatus.map((r) => ({ status: r.status, count: r.count })), open: openRequests },
    feedback: { avgSatisfaction: feedback?.avg_satisfaction === null || feedback?.avg_satisfaction === undefined ? null : Number(feedback.avg_satisfaction), responses: feedback?.responses ?? 0 },
  };
}

/** Complete a renewal record and, where linked, advance the underlying domain/hosting reminder status. */
export async function completeRenewal(auth: AuthContext, id: string, input: { outcome?: string; notes?: string; completed_date?: string }, c?: Ctx) {
  assertPerm(auth, 'operations.renewals.update');
  return withTransaction(async () => {
    const renewal = await row<any>(`select * from renewal_records where id = $1 for update`, [id]);
    if (!renewal) throw ApiError.notFound('Renewal record');
    if (renewal.status === 'completed') throw ApiError.conflict('This renewal has already been completed.', 'RENEWAL_ALREADY_COMPLETED');
    const completedDate = input.completed_date || new Date().toISOString().slice(0, 10);
    const updated = await row<any>(
      `update renewal_records set status = 'completed', completed_at = now(), outcome = $2, notes = coalesce($3, notes) where id = $1 returning *`,
      [id, input.outcome ?? 'Renewed', input.notes ?? null],
    );
    if (renewal.domain_record_id) {
      await query(
        `update domain_records set renewal_status = 'renewed', expiration_date = coalesce(($2::date + interval '1 year')::date, expiration_date) where id = $1`,
        [renewal.domain_record_id, completedDate],
      );
    }
    await createNotification({
      category: 'system', title: `Renewal completed: ${renewal.title}`, body: `Outcome: ${input.outcome ?? 'Renewed'}`,
      relatedType: 'renewal', relatedId: id, priority: 'normal', createdBy: auth.userId,
    });
    await writeAudit(c, { action: 'operations.renewals.complete', entityType: 'renewal_records', entityId: id, module: 'operations', summary: `Completed renewal "${renewal.title}"`, before: { status: renewal.status }, after: { status: 'completed', outcome: updated?.outcome } });
    return updated;
  });
}

export async function getTicketFull(id: string, clientCompanyIds?: string[]) {
  const ticket = await row<any>(
    `select t.*, co.name as company_name, c.client_number, p.full_name as assigned_to_name
     from support_tickets t left join companies co on co.id = t.company_id left join clients c on c.id = t.client_id
     left join profiles p on p.id = t.assigned_to where t.id = $1 and t.deleted_at is null`,
    [id],
  );
  if (!ticket) throw ApiError.notFound('Support ticket');
  if (clientCompanyIds && (!ticket.company_id || !clientCompanyIds.includes(ticket.company_id))) throw ApiError.notFound('Support ticket');
  const messages = await rows<any>(
    `select m.*, p.full_name as author_profile_name from support_messages m left join profiles p on p.id = m.author_id
     where m.ticket_id = $1 ${clientCompanyIds ? 'and m.is_internal = false' : ''} order by m.created_at asc`,
    [id],
  );
  const attachments = await rows<any>(`select * from support_attachments where ticket_id = $1 order by created_at asc`, [id]);
  return { ...ticket, messages, attachments };
}

export async function addTicketMessage(auth: AuthContext, ticketId: string, input: { body: string; is_internal?: boolean; author_name?: string }, c?: Ctx) {
  assertPerm(auth, 'operations.support.update');
  const body = String(input.body ?? '').trim();
  if (!body) throw ApiError.validation('A message body is required.', [{ field: 'body', message: 'Write a message.' }]);
  return withTransaction(async () => {
    const ticket = await row<any>(`select * from support_tickets where id = $1 and deleted_at is null for update`, [ticketId]);
    if (!ticket) throw ApiError.notFound('Support ticket');
    if (['Closed'].includes(ticket.status)) throw ApiError.conflict('Closed tickets cannot receive new messages. Reopen the ticket first.', 'TICKET_CLOSED');
    const isInternal = Boolean(input.is_internal);
    const message = await row<any>(
      `insert into support_messages (ticket_id, body, author_id, author_name, is_internal) values ($1,$2,$3,$4,$5) returning *`,
      [ticketId, body, auth.userId, auth.fullName, isInternal],
    );
    const nextStatus = ticket.status === 'New' ? 'Open' : (!isInternal && ['Open', 'In progress'].includes(ticket.status) ? 'Waiting for client' : ticket.status);
    await query(
      `update support_tickets set status = $2, first_response_at = coalesce(first_response_at, now()) where id = $1`,
      [ticketId, nextStatus],
    );
    await writeAudit(c, { action: 'operations.support.message', entityType: 'support_tickets', entityId: ticketId, module: 'operations', summary: `${isInternal ? 'Internal note' : 'Reply'} added to ticket ${ticket.ticket_number}` });
    return { message, ticket_status: nextStatus };
  });
}

export async function updateTicketStatus(auth: AuthContext, id: string, input: { status: string; resolution?: string | null }, c?: Ctx) {
  assertPerm(auth, 'operations.support.update');
  if (!TICKET_STATUSES.includes(input.status)) throw ApiError.validation('Invalid ticket status.', [{ field: 'status', message: `Choose one of: ${TICKET_STATUSES.join(', ')}.` }]);
  return withTransaction(async () => {
    const ticket = await row<any>(`select * from support_tickets where id = $1 and deleted_at is null for update`, [id]);
    if (!ticket) throw ApiError.notFound('Support ticket');
    const updated = await row<any>(
      `update support_tickets set status = $2, resolution = coalesce($3, resolution),
         resolved_at = case when $2 = 'Resolved' then coalesce(resolved_at, now()) when $2 in ('New','Open','In progress','Waiting for client','Waiting for internal team') then null else resolved_at end,
         closed_at = case when $2 = 'Closed' then coalesce(closed_at, now()) when $2 <> 'Closed' then null else closed_at end
       where id = $1 returning *`,
      [id, input.status, input.resolution ?? null],
    );
    await writeAudit(c, { action: 'operations.support.status', entityType: 'support_tickets', entityId: id, module: 'operations', summary: `Ticket ${ticket.ticket_number} moved to ${input.status}`, before: { status: ticket.status }, after: { status: input.status } });
    return updated;
  });
}

export async function updateServiceRequestStatus(auth: AuthContext, id: string, input: { status: string; response_notes?: string | null }, c?: Ctx) {
  assertPerm(auth, 'operations.requests.update');
  if (!REQUEST_STATUSES.includes(input.status)) throw ApiError.validation('Invalid service request status.', [{ field: 'status', message: `Choose one of: ${REQUEST_STATUSES.join(', ')}.` }]);
  const req = await row<any>(`select * from service_requests where id = $1 and deleted_at is null for update`, [id]);
  if (!req) throw ApiError.notFound('Service request');
  const updated = await row<any>(
    `update service_requests set status = $2, response_notes = coalesce($3, response_notes), completed_at = case when $2 = 'completed' then coalesce(completed_at, now()) else null end where id = $1 returning *`,
    [id, input.status, input.response_notes ?? null],
  );
  await writeAudit(c, { action: 'operations.requests.status', entityType: 'service_requests', entityId: id, module: 'operations', summary: `Service request ${req.request_number} moved to ${input.status}`, before: { status: req.status }, after: { status: input.status } });
  return updated;
}
