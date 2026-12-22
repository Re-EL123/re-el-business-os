import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { rows } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import {
  operationsDashboard, completeRenewal, getTicketFull, addTicketMessage, updateTicketStatus, updateServiceRequestStatus,
} from '../services/operations-service.js';

export function createOperationsRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('operations.support.read', 'operations.renewals.read', 'operations.requests.read', 'operations.*'), async (c) => ok(c, await operationsDashboard()));

  app.post('/renewals/:id/complete', requirePermission('operations.renewals.update', 'operations.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await completeRenewal(c.get('auth'), idParam(c), { outcome: body.outcome, notes: body.notes, completed_date: body.completed_date }, c));
  });

  app.get('/renewals/upcoming', requirePermission('operations.renewals.read', 'operations.*'), async (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 60)));
    const items = await rows<any>(
      `select r.*, co.name as company_name, d.domain_name, h.domain as hosting_domain
       from renewal_records r left join clients c on c.id = r.client_id left join companies co on co.id = c.company_id
       left join domain_records d on d.id = r.domain_record_id left join hosting_accounts h on h.id = r.hosting_account_id
       where r.status not in ('completed','skipped') and r.due_date <= current_date + ($1 || ' days')::int
       order by r.due_date asc limit 200`, [String(days)],
    );
    return ok(c, items);
  });

  // ----- Support tickets -----
  app.get('/tickets/:id/full', requirePermission('operations.support.read', 'operations.*'), async (c) => ok(c, await getTicketFull(idParam(c))));
  app.post('/tickets/:id/messages', requirePermission('operations.support.update', 'operations.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await addTicketMessage(c.get('auth'), idParam(c), { body: String(body.body ?? ''), is_internal: Boolean(body.is_internal), author_name: body.author_name }, c);
    return ok(c, result, {}, 201);
  });
  app.post('/tickets/:id/status', requirePermission('operations.support.update', 'operations.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await updateTicketStatus(c.get('auth'), idParam(c), { status: String(body.status ?? ''), resolution: body.resolution ?? null }, c));
  });

  // ----- Service requests -----
  app.post('/service-requests/:id/status', requirePermission('operations.requests.update', 'operations.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await updateServiceRequestStatus(c.get('auth'), idParam(c), { status: String(body.status ?? ''), response_notes: body.response_notes ?? null }, c));
  });

  mountResourceRoutes(app, 'operations');
  return app;
}
