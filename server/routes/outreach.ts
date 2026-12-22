import { Hono } from 'hono';
import { z } from 'zod';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, idParam, parseBody, type AppEnv } from '../core/http.js';
import { rows, row } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import {
  isSuppressed, convertProspect, prepareOutreachMessage, approveOutreachMessage, sendOutreachMessage, recordOutreachEvent, outreachDashboard,
} from '../services/outreach-service.js';
import { whatsappStatus } from '../integrations/whatsapp.js';

export function createOutreachRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('outreach.prospects.read', 'outreach.campaigns.read', 'outreach.messages.read', 'outreach.*'), async (c) => ok(c, await outreachDashboard()));

  app.get('/prospects/board', requirePermission('outreach.prospects.read', 'outreach.*'), async (c) => {
    const prospects = await rows<any>(
      `select p.id, p.prospect_number, p.company_name, p.contact_person, p.job_title, p.email, p.phone, p.website, p.industry, p.status, p.qualification_score,
              p.assigned_to, p.next_follow_up, p.created_at, u.full_name as owner_name
       from prospects p left join profiles u on u.id = p.assigned_to where p.deleted_at is null order by p.created_at desc limit 500`,
    );
    const statuses = ['new', 'researching', 'qualified', 'contacted', 'responded', 'meeting_booked', 'opportunity_created', 'not_interested', 'do_not_contact', 'archived'];
    return ok(c, { statuses, prospects });
  });

  app.post('/suppressions/check', requirePermission('outreach.suppression.read', 'outreach.*'), async (c) => {
    const input = await parseBody(c, z.object({ email: z.string().optional(), phone: z.string().optional() }));
    return ok(c, await isSuppressed(input.email, input.phone));
  });

  app.post('/prospects/:id/convert', requirePermission('outreach.prospects.update', 'crm.leads.create', 'outreach.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await convertProspect(c.get('auth'), idParam(c), { estimated_value: body.estimated_value !== undefined ? Number(body.estimated_value) : undefined }, c);
    return ok(c, result, {}, 201);
  });

  app.post('/messages/prepare', requirePermission('outreach.messages.create', 'outreach.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await prepareOutreachMessage(c.get('auth'), {
      prospect_id: String(body.prospect_id ?? ''), campaign_id: body.campaign_id ?? null, sequence_id: body.sequence_id ?? null,
      step_id: body.step_id ?? null, channel: body.channel ?? undefined, subject: body.subject ?? null, body: body.body ?? null, template_id: body.template_id ?? null,
    }, c);
    return ok(c, created, {}, 201);
  });

  app.get('/messages/:id/full', requirePermission('outreach.messages.read', 'outreach.*'), async (c) => {
    const id = idParam(c);
    const message = await row<any>(
      `select m.*, p.company_name, p.contact_person, p.email as prospect_email, c.name as campaign_name, s.name as sequence_name, u.full_name as prepared_by_name, a.full_name as approved_by_name
       from outreach_messages m left join prospects p on p.id = m.prospect_id left join outreach_campaigns c on c.id = m.campaign_id
       left join outreach_sequences s on s.id = m.sequence_id left join profiles u on u.id = m.prepared_by left join profiles a on a.id = m.approved_by
       where m.id = $1`, [id],
    );
    if (!message) throw (await import('../core/errors.js')).ApiError.notFound('Outreach message');
    const events = await rows<any>(`select * from outreach_events where message_id = $1 order by occurred_at asc`, [id]);
    const suppression = await isSuppressed(message.channel === 'email' ? message.recipient : null, message.channel === 'whatsapp' ? message.recipient : null);
    return ok(c, { ...message, events, suppression });
  });

  app.post('/messages/:id/approve', requirePermission('outreach.messages.update', 'outreach.*'), async (c) => ok(c, await approveOutreachMessage(c.get('auth'), idParam(c), c)));
  app.post('/messages/:id/send', requirePermission('outreach.messages.send', 'outreach.*'), async (c) => ok(c, await sendOutreachMessage(c.get('auth'), idParam(c), c), { note: 'Status is "sent" only when the provider confirmed acceptance with a message id.' }));
  app.post('/messages/:id/events', requirePermission('outreach.messages.update', 'outreach.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await recordOutreachEvent(c.get('auth'), idParam(c), { event_type: String(body.event_type ?? ''), notes: body.notes }, c));
  });

  app.get('/channels/status', requirePermission('outreach.messages.read', 'outreach.*'), async (c) => {
    const email = (await import('../integrations/email.js')).emailProviderStatus();
    const wa = whatsappStatus();
    return ok(c, {
      email: { configured: email.configured, provider: email.provider, from: email.fromAddress, missing: email.missing },
      whatsapp: wa,
      manual_channels: ['linkedin', 'phone'],
      note: 'LinkedIn and phone outreach are not integrated. Prepare an approved script and log the outcome manually; the system never marks them as sent by a provider.',
    });
  });

  mountResourceRoutes(app, 'outreach');
  return app;
}
