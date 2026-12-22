import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { env } from '../core/env.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { sendEmail, textToHtml, renderEmailTemplate } from '../integrations/email.js';
import { createGoogleCalendarEvent, calendarStatus } from '../integrations/calendar.js';
import { createNotification } from './notify.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

function normaliseRecipients(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean);
  return [];
}

export interface EmailDraftInput {
  to_emails?: string[] | string;
  cc_emails?: string[] | string;
  bcc_emails?: string[] | string;
  subject: string;
  body_text: string;
  body_html?: string | null;
  related_type?: string | null;
  related_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  template_id?: string | null;
  reply_to_id?: string | null;
}

export async function createEmailDraft(auth: AuthContext, input: EmailDraftInput, c?: Ctx) {
  assertPerm(auth, 'communications.emails.create');
  const subject = String(input.subject ?? '').trim();
  const bodyText = String(input.body_text ?? '').trim();
  if (!subject) throw ApiError.validation('An email subject is required.', [{ field: 'subject', message: 'Subject is required.' }]);
  if (!bodyText) throw ApiError.validation('An email body is required.', [{ field: 'body_text', message: 'Body is required.' }]);
  const account = await row<any>(`select id, from_email, from_name from email_accounts where is_default = true and status = 'connected' limit 1`).catch(() => null);
  const created = await row<any>(
    `insert into email_messages (direction, account_id, from_email, from_name, to_emails, cc_emails, bcc_emails, subject, body_text, body_html, status, related_type, related_id, contact_id, company_id, prepared_by, created_by)
     values ('outbound',$1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10,$11,$12,$13,$14,$14) returning *`,
    [
      account?.id ?? null, account?.from_email ?? env('EMAIL_FROM_ADDRESS', ''), account?.from_name ?? env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'),
      normaliseRecipients(input.to_emails), normaliseRecipients(input.cc_emails), normaliseRecipients(input.bcc_emails),
      subject, bodyText, input.body_html ?? null, input.related_type ?? null, input.related_id ?? null, input.contact_id ?? null, input.company_id ?? null, auth.userId,
    ],
  );
  await writeAudit(c, { action: 'communications.emails.create', entityType: 'email_messages', entityId: created.id, module: 'communications', summary: `Created email draft "${subject}"`, after: created });
  return created;
}

/** Create a draft from a message template, rendering variables. */
export async function createEmailFromTemplate(auth: AuthContext, input: { template_id: string; to_emails?: string[] | string; variables?: Record<string, unknown>; related_type?: string | null; related_id?: string | null }, c?: Ctx) {
  assertPerm(auth, 'communications.emails.create');
  const template = await row<any>(`select * from message_templates where id = $1`, [input.template_id]);
  if (!template) throw ApiError.notFound('Message template');
  const vars = input.variables ?? {};
  return createEmailDraft(auth, {
    to_emails: input.to_emails, subject: renderEmailTemplate(template.subject, vars), body_text: renderEmailTemplate(template.body, vars),
    related_type: input.related_type ?? null, related_id: input.related_id ?? null,
  }, c);
}

export async function updateEmailDraft(auth: AuthContext, id: string, input: Partial<EmailDraftInput>, c?: Ctx) {
  assertPerm(auth, 'communications.emails.update');
  const existing = await row<any>(`select * from email_messages where id = $1`, [id]);
  if (!existing) throw ApiError.notFound('Email message');
  if (['sent', 'delivered', 'queued', 'received', 'bounced'].includes(existing.status)) {
    throw ApiError.conflict(`An email in status "${existing.status}" can no longer be edited.`, 'EMAIL_NOT_EDITABLE');
  }
  const updated = await row<any>(
    `update email_messages set to_emails = $2, cc_emails = $3, bcc_emails = $4, subject = $5, body_text = $6, body_html = $7, related_type = coalesce($8, related_type), related_id = coalesce($9, related_id), status = case when status = 'failed' then 'draft' else status end, error = case when status = 'failed' then null else error end
     where id = $1 returning *`,
    [
      id,
      input.to_emails !== undefined ? normaliseRecipients(input.to_emails) : existing.to_emails,
      input.cc_emails !== undefined ? normaliseRecipients(input.cc_emails) : existing.cc_emails,
      input.bcc_emails !== undefined ? normaliseRecipients(input.bcc_emails) : existing.bcc_emails,
      input.subject ?? existing.subject, input.body_text ?? existing.body_text, input.body_html !== undefined ? input.body_html : existing.body_html,
      input.related_type ?? null, input.related_id ?? null,
    ],
  );
  await writeAudit(c, { action: 'communications.emails.update', entityType: 'email_messages', entityId: id, module: 'communications', summary: `Updated email draft "${updated.subject}"` });
  return updated;
}

/** Approve a prepared/draft email so it can be sent. Sending is a separate explicit action. */
export async function approveEmail(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'communications.emails.update');
  const msg = await row<any>(`select * from email_messages where id = $1 for update`, [id]);
  if (!msg) throw ApiError.notFound('Email message');
  if (!['draft', 'prepared'].includes(msg.status)) throw ApiError.conflict(`Only draft or prepared emails can be approved (current status: ${msg.status}).`, 'EMAIL_NOT_APPROVABLE');
  const updated = await row<any>(`update email_messages set status = 'queued', approved_by = $2, approved_at = now() where id = $1 returning *`, [id, auth.userId]);
  await writeAudit(c, { action: 'communications.emails.approve', entityType: 'email_messages', entityId: id, module: 'communications', summary: `Approved email "${msg.subject}" for sending` });
  return updated;
}

/** Send an email through the configured provider. Refuses to mark as sent unless the provider confirms with a message id. */
export async function sendEmailMessage(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'communications.emails.send');
  const msg = await row<any>(`select * from email_messages where id = $1`, [id]);
  if (!msg) throw ApiError.notFound('Email message');
  if (!['draft', 'prepared', 'queued', 'failed'].includes(msg.status)) {
    throw ApiError.conflict(`This email is already ${msg.status} and cannot be sent again.`, 'EMAIL_NOT_SENDABLE');
  }
  if (msg.direction !== 'outbound') throw ApiError.badRequest('ONLY_OUTBOUND', 'Only outbound emails can be sent.');
  const recipients = normaliseRecipients(msg.to_emails);
  if (recipients.length === 0) throw ApiError.validation('Add at least one recipient before sending.', [{ field: 'to_emails', message: 'At least one recipient is required.' }]);
  // Require explicit human approval for prepared emails (agent/automation output).
  if (msg.status === 'prepared' && !msg.approved_by) {
    throw ApiError.conflict('This prepared email must be approved before it can be sent.', 'EMAIL_APPROVAL_REQUIRED');
  }

  await query(`update email_messages set status = 'queued', error = null where id = $1`, [id]);
  try {
    const result = await sendEmail({
      to: recipients,
      cc: normaliseRecipients(msg.cc_emails).join(',') || undefined,
      bcc: normaliseRecipients(msg.bcc_emails).join(',') || undefined,
      subject: msg.subject,
      text: msg.body_text ?? '',
      html: msg.body_html || textToHtml(msg.body_text ?? ''),
      fromEmail: msg.from_email || undefined,
      fromName: msg.from_name || undefined,
    });
    return await withTransaction(async () => {
      const sent = await row<any>(
        `update email_messages set status = 'sent', sent_at = now(), provider = $2, provider_message_id = $3, error = null, approved_by = coalesce(approved_by, $4), approved_at = coalesce(approved_at, now()) where id = $1 returning *`,
        [id, result.provider, result.providerMessageId, auth.userId],
      );
      await query(
        `insert into communication_logs (channel, direction, subject, summary, body, related_type, related_id, contact_id, company_id, occurred_at, status, provider, provider_message_id, direction_source, created_by)
         values ('email','outbound',$1,$2,$3,$4,$5,$6,$7,now(),'sent',$8,$9,'system',$10)`,
        [msg.subject, `Sent via ${result.provider === 'reel_mailer' ? 'Re-EL Mailer' : 'Resend'} to ${recipients.join(', ')}`, msg.body_text, msg.related_type, msg.related_id, msg.contact_id, msg.company_id, result.provider, result.providerMessageId, auth.userId],
      );
      await writeAudit(c, { action: 'communications.emails.send', entityType: 'email_messages', entityId: id, module: 'communications', summary: `Sent email "${msg.subject}" via ${result.provider} (${result.providerMessageId})`, after: { provider: result.provider, provider_message_id: result.providerMessageId } });
      return sent;
    });
  } catch (err) {
    const message = (err as Error).message;
    await query(`update email_messages set status = 'failed', error = $2 where id = $1`, [id, message]).catch(() => null);
    throw err;
  }
}

/** Record that an email generated elsewhere (e.g. PDF sent through Re-EL Mailer in another service) was delivered. */
export async function logEmailDelivery(input: { to: string[]; subject: string; body?: string | null; provider: string; providerMessageId: string; relatedType?: string | null; relatedId?: string | null; contactId?: string | null; companyId?: string | null; userId?: string | null }) {
  await query(
    `insert into communication_logs (channel, direction, subject, summary, body, related_type, related_id, contact_id, company_id, occurred_at, status, provider, provider_message_id, direction_source, created_by)
     values ('email','outbound',$1,$2,$3,$4,$5,$6,$7,now(),'sent',$8,$9,'system',$10)`,
    [input.subject, `Sent via ${input.provider === 'reel_mailer' ? 'Re-EL Mailer' : input.provider} to ${input.to.join(', ')}`, input.body ?? null, input.relatedType ?? null, input.relatedId ?? null, input.contactId ?? null, input.companyId ?? null, input.provider, input.providerMessageId, input.userId ?? null],
  ).catch(() => null);
}

// ---------------------------------------------------------------------------
// Notifications (current user)
// ---------------------------------------------------------------------------
export async function listMyNotifications(auth: AuthContext, opts: { unread_only?: boolean; limit?: number } = {}) {
  const limit = Math.min(100, Math.max(1, opts.limit ?? 30));
  return rows<any>(
    `select * from notifications where user_id = $1 ${opts.unread_only ? 'and is_read = false' : ''} order by created_at desc limit $2`,
    [auth.userId, limit],
  );
}

export async function markNotificationRead(auth: AuthContext, id: string) {
  const updated = await row<any>(`update notifications set is_read = true, read_at = coalesce(read_at, now()) where id = $1 and user_id = $2 returning *`, [id, auth.userId]);
  if (!updated) throw ApiError.notFound('Notification');
  return updated;
}

export async function markAllNotificationsRead(auth: AuthContext) {
  const res = await query(`update notifications set is_read = true, read_at = coalesce(read_at, now()) where user_id = $1 and is_read = false`, [auth.userId]);
  return { updated: res.rowCount };
}

export async function unreadNotificationCount(auth: AuthContext): Promise<number> {
  const r = await row<{ count: number }>(`select count(*)::int as count from notifications where user_id = $1 and is_read = false`, [auth.userId]);
  return r?.count ?? 0;
}

// ---------------------------------------------------------------------------
// Meetings & calendar
// ---------------------------------------------------------------------------
export async function createMeeting(auth: AuthContext, input: { title: string; description?: string | null; starts_at: string; ends_at?: string | null; client_id?: string | null; company_id?: string | null; project_id?: string | null; opportunity_id?: string | null; location?: string | null; meeting_link?: string | null; agenda?: string | null; sync_google?: boolean; attendees?: string[] }, c?: Ctx) {
  assertPerm(auth, 'communications.meetings.create');
  if (!input.title?.trim()) throw ApiError.validation('A meeting title is required.', [{ field: 'title', message: 'Title is required.' }]);
  if (!input.starts_at || Number.isNaN(Date.parse(input.starts_at))) throw ApiError.validation('A valid start date/time is required.', [{ field: 'starts_at', message: 'Enter a valid date and time.' }]);
  if (input.ends_at && Date.parse(input.ends_at) < Date.parse(input.starts_at)) throw ApiError.validation('The meeting end must be after the start.', [{ field: 'ends_at', message: 'End must be after start.' }]);

  let googleEventId: string | null = null;
  if (input.sync_google) {
    const status = calendarStatus();
    if (!status.configured) throw ApiError.notConfigured('google_calendar', `Google Calendar is not configured. Missing: ${status.missing.join(', ')}.`);
  }
  const meeting = await row<any>(
    `insert into meetings (title, description, client_id, company_id, project_id, opportunity_id, location, meeting_link, starts_at, ends_at, agenda, status, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'scheduled',$12) returning *`,
    [input.title.trim(), input.description ?? null, input.client_id ?? null, input.company_id ?? null, input.project_id ?? null, input.opportunity_id ?? null, input.location ?? null, input.meeting_link ?? null, input.starts_at, input.ends_at ?? null, input.agenda ?? null, auth.userId],
  );
  for (const attendee of input.attendees ?? []) {
    const isEmail = attendee.includes('@');
    const profile = isEmail ? await row<{ id: string }>(`select id from profiles where lower(email) = lower($1)`, [attendee]) : await row<{ id: string }>(`select id from profiles where id::text = $1`, [attendee]);
    await query(`insert into meeting_participants (meeting_id, profile_id, email, name, response_status) values ($1,$2,$3,$4,'invited')`, [meeting.id, profile?.id ?? null, isEmail ? attendee : null, isEmail ? attendee : null]).catch(() => null);
  }
  if (input.sync_google) {
    try {
      const ev = await createGoogleCalendarEvent({ title: input.title, description: input.description ?? input.agenda ?? undefined, location: input.location ?? input.meeting_link ?? undefined, startsAt: input.starts_at, endsAt: input.ends_at ?? undefined, attendees: (input.attendees ?? []).filter((a) => a.includes('@')) });
      googleEventId = ev.eventId;
      await query(`update meetings set google_event_id = $2 where id = $1`, [meeting.id, googleEventId]);
    } catch (err) {
      await writeAudit(c, { action: 'communications.meetings.calendar_sync_failed', entityType: 'meetings', entityId: meeting.id, module: 'communications', summary: `Google Calendar sync failed: ${(err as Error).message}` });
      throw err;
    }
  }
  const fresh = await row<any>(`select * from meetings where id = $1`, [meeting.id]);
  await writeAudit(c, { action: 'communications.meetings.create', entityType: 'meetings', entityId: meeting.id, module: 'communications', summary: `Scheduled meeting "${meeting.title}"`, after: fresh });
  return fresh;
}

/** Unified calendar: meetings, task due dates, invoice due dates, renewal dates and milestones visible to the caller. */
export async function unifiedCalendar(auth: AuthContext, from: string, to: string) {
  const events: Array<{ id: string; type: string; title: string; date: string; time?: string | null; status?: string | null; href?: string }> = [];
  if (hasPermission(auth, 'communications.meetings.read')) {
    const meetings = await rows<any>(`select id, title, starts_at, ends_at, status, location from meetings where starts_at >= $1::date and starts_at < ($2::date + interval '1 day') order by starts_at asc`, [from, to]);
    for (const m of meetings) events.push({ id: m.id, type: 'meeting', title: m.title, date: new Date(m.starts_at).toISOString().slice(0, 10), time: new Date(m.starts_at).toISOString().slice(11, 16), status: m.status, href: '/app/communications/meetings' });
  }
  if (hasPermission(auth, 'projects.tasks.read')) {
    const tasks = await rows<any>(`select id, title, due_date, status from tasks where deleted_at is null and due_date between $1::date and $2::date order by due_date asc limit 200`, [from, to]);
    for (const t of tasks) events.push({ id: t.id, type: 'task', title: t.title, date: String(t.due_date).slice(0, 10), status: t.status, href: '/app/projects/tasks' });
  }
  if (hasPermission(auth, 'projects.milestones.read')) {
    const milestones = await rows<any>(`select id, name, due_date, status from milestones where due_date between $1::date and $2::date order by due_date asc limit 100`, [from, to]);
    for (const m of milestones) events.push({ id: m.id, type: 'milestone', title: m.name, date: String(m.due_date).slice(0, 10), status: m.status, href: '/app/projects/milestones' });
  }
  if (hasPermission(auth, 'finance.invoices.read')) {
    const invoices = await rows<any>(`select id, invoice_number, due_date, status, currency, balance_due from invoices where deleted_at is null and due_date between $1::date and $2::date limit 100`, [from, to]);
    for (const i of invoices) events.push({ id: i.id, type: 'invoice_due', title: `Invoice ${i.invoice_number ?? 'draft'} due (${i.currency} ${Number(i.balance_due ?? 0).toFixed(2)})`, date: String(i.due_date).slice(0, 10), status: i.status, href: '/app/finance/invoices' });
  }
  if (hasPermission(auth, 'operations.renewals.read')) {
    const renewals = await rows<any>(`select id, title, due_date, status from renewal_records where due_date between $1::date and $2::date limit 100`, [from, to]);
    for (const r of renewals) events.push({ id: r.id, type: 'renewal', title: r.title, date: String(r.due_date).slice(0, 10), status: r.status, href: '/app/clients/renewals' });
  }
  events.sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')));
  return { from, to, events };
}

// ---------------------------------------------------------------------------
// Internal discussions
// ---------------------------------------------------------------------------
export async function addDiscussionReply(auth: AuthContext, discussionId: string, bodyInput: string, c?: Ctx) {
  assertPerm(auth, 'communications.discussions.update');
  const body = String(bodyInput ?? '').trim();
  if (!body) throw ApiError.validation('A reply cannot be empty.', [{ field: 'body', message: 'Write a reply.' }]);
  const discussion = await row<any>(`select * from internal_discussions where id = $1`, [discussionId]);
  if (!discussion) throw ApiError.notFound('Discussion');
  const reply = await row<any>(`insert into discussion_replies (discussion_id, author_id, body) values ($1,$2,$3) returning *`, [discussionId, auth.userId, body]);
  if (discussion.author_id && discussion.author_id !== auth.userId) {
    await createNotification({ userId: discussion.author_id, category: 'communications', title: `New reply on "${discussion.title}"`, body: body.slice(0, 200), relatedType: 'discussion', relatedId: discussionId, createdBy: auth.userId });
  }
  await writeAudit(c, { action: 'communications.discussions.reply', entityType: 'discussion_replies', entityId: reply.id, module: 'communications', summary: `Replied to discussion "${discussion.title}"` });
  return reply;
}

export async function communicationsDashboard(auth: AuthContext) {
  const emailStats = await rows<any>(`select status, count(*)::int as count from email_messages where direction = 'outbound' group by 1 order by 1`);
  const meetings = await rows<any>(
    `select m.id, m.title, m.starts_at, m.ends_at, m.status, m.location, co.name as company_name
     from meetings m left join companies co on co.id = m.company_id
     where m.starts_at >= now() - interval '1 hour' order by m.starts_at asc limit 10`,
  );
  const unread = await unreadNotificationCount(auth);
  const discussions = await rows<any>(`select d.id, d.title, d.status, d.created_at, p.full_name as author_name, (select count(*)::int from discussion_replies r where r.discussion_id = d.id) as replies from internal_discussions d left join profiles p on p.id = d.author_id order by d.created_at desc limit 8`);
  return { emailStats: emailStats.map((e) => ({ status: e.status, count: e.count })), upcomingMeetings: meetings, unreadNotifications: unread, discussions };
}
