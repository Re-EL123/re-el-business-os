import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody, intParam } from './helpers.js';
import {
  createEmailDraft, createEmailFromTemplate, updateEmailDraft, approveEmail, sendEmailMessage, logEmailDelivery,
  listMyNotifications, markNotificationRead, markAllNotificationsRead, unreadNotificationCount,
  createMeeting, unifiedCalendar, addDiscussionReply, communicationsDashboard,
} from '../services/communications-service.js';
import { emailProviderStatus, testEmailProvider } from '../integrations/email.js';
import { calendarStatus } from '../integrations/calendar.js';

export function createCommunicationsRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('communications.emails.read', 'communications.meetings.read', 'communications.notifications.read', 'communications.*'), async (c) => ok(c, await communicationsDashboard(c.get('auth'))));

  // ----- Email -----
  app.post('/emails', requirePermission('communications.emails.create', 'communications.*'), async (c) => {
    const created = await createEmailDraft(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, {}, 201);
  });

  app.post('/emails/from-template', requirePermission('communications.emails.create', 'communications.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await createEmailFromTemplate(c.get('auth'), { template_id: String(body.template_id ?? ''), to_emails: body.to_emails, variables: body.variables, related_type: body.related_type ?? null, related_id: body.related_id ?? null }, c);
    return ok(c, created, {}, 201);
  });

  app.get('/emails/:id/full', requirePermission('communications.emails.read', 'communications.*'), async (c) => {
    const id = idParam(c);
    const message = await row<any>(
      `select m.*, p.full_name as prepared_by_name, a.full_name as approved_by_name, co.name as company_name, ct.email as contact_email
       from email_messages m left join profiles p on p.id = m.prepared_by left join profiles a on a.id = m.approved_by
       left join companies co on co.id = m.company_id left join contacts ct on ct.id = m.contact_id where m.id = $1`, [id],
    );
    if (!message) throw ApiError.notFound('Email message');
    const attachments = await rows<any>(`select * from email_attachments where email_id = $1 order by created_at asc`, [id]);
    const logs = await rows<any>(`select * from communication_logs where related_type = 'email' and related_id = $1 order by occurred_at desc`, [id]);
    return ok(c, { ...message, attachments, logs });
  });

  app.patch('/emails/:id', requirePermission('communications.emails.update', 'communications.*'), async (c) => ok(c, await updateEmailDraft(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.post('/emails/:id/approve', requirePermission('communications.emails.update', 'communications.*'), async (c) => ok(c, await approveEmail(c.get('auth'), idParam(c), c)));
  app.post('/emails/:id/send', requirePermission('communications.emails.send', 'communications.*'), async (c) => ok(c, await sendEmailMessage(c.get('auth'), idParam(c), c), { note: 'An email is marked "sent" only after the configured provider confirms acceptance with a message id.' }));

  /** Manually record that a prepared email was sent outside the system (e.g. from a personal mailbox). Never claims provider delivery. */
  app.post('/emails/:id/log-delivery', requirePermission('communications.emails.update', 'communications.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const msg = await row<any>(`select * from email_messages where id = $1`, [id]);
    if (!msg) throw ApiError.notFound('Email message');
    if (msg.status === 'sent' || msg.status === 'delivered') throw ApiError.conflict('This email is already recorded as sent by the provider.', 'EMAIL_ALREADY_SENT');
    const updated = await row<any>(
      `update email_messages set status = 'sent', sent_at = coalesce(sent_at, now()), provider = coalesce(provider, 'manual'), error = $2 where id = $1 returning *`,
      [id, `Delivery recorded manually by ${c.get('auth').email}. No provider confirmation was received. ${body.note ?? ''}`.trim()],
    );
    await row(
      `insert into communication_logs (channel, direction, subject, summary, related_type, related_id, company_id, occurred_at, status, direction_source, created_by)
       values ('email','outbound',$1,$2,'email_message',$3,$4,now(),'recorded_manual','manual',$5) returning id`,
      [msg.subject, `Manually recorded delivery of email "${msg.subject}". ${body.note ?? ''}`.trim(), id, msg.company_id, c.get('auth').userId],
    );
    return ok(c, updated, { note: 'Delivery was recorded manually. The provider did not confirm this send.' });
  });

  app.get('/email-provider/status', requirePermission('communications.emails.read', 'communications.*'), async (c) => ok(c, emailProviderStatus()));
  app.post('/email-provider/test', requirePermission('communications.emailaccounts.update', 'communications.*'), async (c) => {
    const result = await testEmailProvider();
    return ok(c, { ...result, checked_at: new Date().toISOString(), note: 'This is a read-only connectivity check. No email was sent.' });
  });

  // ----- Notifications (own) -----
  app.get('/notifications/mine', async (c) => {
    const items = await listMyNotifications(c.get('auth'), { unread_only: c.req.query('unread') === '1', limit: intParam(c, 'limit', 50, 1, 200) });
    return ok(c, items);
  });
  app.get('/notifications/unread-count', async (c) => ok(c, { count: await unreadNotificationCount(c.get('auth')) }));
  app.post('/notifications/:id/read', async (c) => ok(c, await markNotificationRead(c.get('auth'), idParam(c))));
  app.post('/notifications/read-all', async (c) => ok(c, await markAllNotificationsRead(c.get('auth'))));

  // ----- Meetings & calendar -----
  app.post('/meetings', requirePermission('communications.meetings.create', 'communications.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await createMeeting(c.get('auth'), {
      title: String(body.title ?? ''), description: body.description ?? null, starts_at: String(body.starts_at ?? ''), ends_at: body.ends_at ?? null,
      client_id: body.client_id ?? null, company_id: body.company_id ?? null, project_id: body.project_id ?? null, opportunity_id: body.opportunity_id ?? null,
      location: body.location ?? null, meeting_link: body.meeting_link ?? null, agenda: body.agenda ?? null, sync_google: Boolean(body.sync_google),
      attendees: Array.isArray(body.attendees) ? body.attendees.map(String) : [],
    }, c);
    return ok(c, created, {}, 201);
  });

  app.get('/meetings/:id/full', requirePermission('communications.meetings.read', 'communications.*'), async (c) => {
    const id = idParam(c);
    const meeting = await row<any>(
      `select m.*, co.name as company_name, p.name as project_name, u.full_name as created_by_name
       from meetings m left join companies co on co.id = m.company_id left join projects p on p.id = m.project_id
       left join profiles u on u.id = m.created_by where m.id = $1`, [id],
    );
    if (!meeting) throw ApiError.notFound('Meeting');
    const participants = await rows<any>(`select * from meeting_participants where meeting_id = $1 order by created_at asc`, [id]);
    const notes = await rows<any>(`select * from meeting_notes where meeting_id = $1 order by created_at asc`, [id]);
    return ok(c, { ...meeting, participants, notes });
  });

  app.get('/calendar', async (c) => {
    const now = new Date();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('from') ?? '') ? c.req.query('from')! : new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('to') ?? '') ? c.req.query('to')! : new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
    return ok(c, await unifiedCalendar(c.get('auth'), from, to));
  });

  app.get('/integrations/status', requirePermission('communications.meetings.read', 'communications.*'), async (c) => ok(c, {
    email: emailProviderStatus(),
    calendar: calendarStatus(),
  }));

  // ----- Internal discussions -----
  app.post('/discussions/:id/replies', requirePermission('communications.discussions.update', 'communications.*'), async (c) => {
    const body = await jsonBody(c);
    const reply = await addDiscussionReply(c.get('auth'), idParam(c), String(body.body ?? ''), c);
    return ok(c, reply, {}, 201);
  });
  app.get('/discussions/:id/full', requirePermission('communications.discussions.read', 'communications.*'), async (c) => {
    const id = idParam(c);
    const discussion = await row<any>(`select d.*, p.full_name as author_name from internal_discussions d left join profiles p on p.id = d.author_id where d.id = $1`, [id]);
    if (!discussion) throw ApiError.notFound('Discussion');
    const replies = await rows<any>(`select r.*, p.full_name as author_name from discussion_replies r left join profiles p on p.id = r.author_id where r.discussion_id = $1 order by r.created_at asc`, [id]);
    return ok(c, { ...discussion, replies });
  });

  mountResourceRoutes(app, 'communications');
  return app;
}
