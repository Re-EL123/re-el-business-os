import { Hono } from 'hono';
import { z } from 'zod';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, parseBody, idParam, type AppEnv } from '../core/http.js';
import { mountResourceRoutes } from './resource-routes.js';
import { convertLead, recalculateLeadScore, crmDashboard } from '../services/crm-service.js';
import { rows } from '../core/db.js';

export function createCrmRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('crm.leads.read', 'crm.contacts.read', 'crm.companies.read', 'crm.clients.read', 'crm.*'), async (c) => {
    return ok(c, await crmDashboard());
  });

  // Lead pipeline grouped by status (for the Kanban / funnel views).
  app.get('/leads/pipeline', requirePermission('crm.leads.read', 'crm.*'), async (c) => {
    const stages = await rows<any>(
      `select s.id, s.pipeline_id, s.name, s.position, s.probability, s.is_won, s.is_lost
       from pipeline_stages s join pipelines p on p.id = s.pipeline_id
       where p.is_default = true order by s.position`,
    );
    const leads = await rows<any>(
      `select l.id, l.lead_number, l.title, l.contact_name, coalesce(co.name, '') as company_name, l.email, l.phone, l.status,
              l.estimated_value, l.currency, l.score, l.source, l.owner_id, l.next_follow_up, l.created_at, p.full_name as owner_name
       from leads l left join companies co on co.id = l.company_id left join profiles p on p.id = l.owner_id
       where l.deleted_at is null order by l.created_at desc limit 500`,
    );
    return ok(c, { stages, leads });
  });

  app.post('/leads/:id/convert', requirePermission('crm.leads.update', 'crm.*'), async (c) => {
    const input = await parseBody(c, z.object({
      title: z.string().max(200).optional(),
      estimated_value: z.coerce.number().nonnegative().optional(),
      owner_id: z.string().uuid().nullable().optional(),
      create_company: z.boolean().optional(),
    }));
    const result = await convertLead(c.get('auth'), idParam(c), input, c);
    return ok(c, result, { note: 'Lead converted: company, contact, client and opportunity were created or linked.' }, 201);
  });

  app.post('/leads/:id/score', requirePermission('crm.leads.update', 'crm.*'), async (c) => {
    const result = await recalculateLeadScore(c.get('auth'), idParam(c), c);
    return ok(c, result);
  });

  // Deduplicated follow-ups that are due (used by the CRM "Today" panel and dashboard).
  app.get('/follow-ups/due', requirePermission('crm.activities.read', 'crm.leads.read', 'crm.*'), async (c) => {
    const due = await rows<any>(
      `select a.*, p.full_name as assigned_name from activities a left join profiles p on p.id = a.assigned_to
       where a.activity_type in ('call','email','meeting','task','follow_up') and a.completed_at is null
         and a.due_at is not null and a.due_at < now() + interval '7 days'
       order by a.due_at asc limit 50`,
    );
    const leadFollowUps = await rows<any>(
      `select l.id, l.lead_number, l.title, l.next_follow_up, l.owner_id, l.status, p.full_name as owner_name
       from leads l left join profiles p on p.id = l.owner_id
       where l.deleted_at is null and l.next_follow_up is not null and l.next_follow_up < now() + interval '7 days'
         and l.status not in ('Converted','Lost','Unqualified')
       order by l.next_follow_up asc limit 50`,
    );
    return ok(c, { activities: due, leads: leadFollowUps });
  });

  // Explicit 422 validation helper route used by tests (kept out of the way of resource routes).
  app.post('/leads/quick', requirePermission('crm.leads.create', 'crm.*'), async (c) => {
    const body = await parseBody(c, z.object({
      title: z.string().min(2, 'Title must be at least 2 characters.').max(200),
      contact_name: z.string().max(200).optional(),
      email: z.string().email('Enter a valid email address.').optional().or(z.literal('')),
      phone: z.string().max(50).optional(),
      source: z.string().max(80).optional(),
      estimated_value: z.coerce.number().nonnegative().optional(),
    }));
    const { createResource } = await import('../services/resource-service.js');
    const record = { ...body, email: body.email || null, status: 'New' };
    const created = await createResource('leads', c.get('auth'), record, c, 'crm');
    return ok(c, created, {}, 201);
  });

  mountResourceRoutes(app, 'crm');
  return app;
}
