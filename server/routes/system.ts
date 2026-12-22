import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, periodFromQuery, type AppEnv } from '../core/http.js';
import { row, rows } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody, intParam } from './helpers.js';
import {
  systemHealth, integrationStatusSummary, systemBootstrap, listUsers, inviteUser, updateUser, setUserRoles,
  linkClientUser, unlinkClientUser, listRoles, createRole, updateRole, deleteRole, getOrganisation, updateOrganisation,
  listSettings, updateSetting, listIntegrations, updateIntegration, testIntegration, listJobs, enqueueAdminJob, runJobsNow,
  cancelJob, runCsvImport, requestExport, getExport, globalSearch, executiveDashboard, reportsOverview, backupInfo, resetMetadataCache,
} from '../services/system-service.js';
import { createPortalRouter } from './portal.js';

/** Public liveness handler. No configuration details or business data are exposed. */
export const publicHealthHandler = async (c: any) => {
  const health = await systemHealth();
  const publicHealth = {
    status: health.status,
    app: health.app,
    version: health.version,
    time: health.time,
    database: { ok: health.database.ok, migrations_applied: health.database.migrations_applied },
    note: 'Public endpoint: configuration details and integrations are only available to authorised users.',
  };
  return c.json({ success: health.status === 'ok', data: publicHealth, meta: { timestamp: new Date().toISOString() } }, health.status === 'ok' ? 200 : 503);
};

export function createSystemRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Public liveness endpoint (deployment checks).
  app.get('/health', publicHealthHandler);

  app.use('*', authenticate);

  // Mounted before the generic resource routes so `/resources` stays under `/api/v1/system/...`.
  app.route('/portal', createPortalRouter());

  app.get('/health/details', requirePermission('system.health.read', 'system.*'), async (c) => ok(c, await systemHealth()));
  app.get('/bootstrap', async (c) => ok(c, await systemBootstrap(c.get('auth'))));
  app.get('/dashboard', requirePermission('system.reports.read', 'system.*'), async (c) => ok(c, await executiveDashboard(c.get('auth'))));
  app.get('/reports/overview', requirePermission('system.reports.read', 'system.*'), async (c) => {
    const period = periodFromQuery(c, 30);
    return ok(c, await reportsOverview(c.get('auth'), period.from, period.to));
  });
  app.get('/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) return ok(c, { query: q, groups: [], total: 0, note: 'Enter at least two characters to search.' });
    return ok(c, await globalSearch(c.get('auth'), q));
  });

  // ----- Organisation & settings -----
  app.get('/organisation', async (c) => ok(c, await getOrganisation()));
  app.patch('/organisation', requirePermission('system.organisation.update', 'system.*'), async (c) => ok(c, await updateOrganisation(c.get('auth'), await jsonBody(c), c)));

  app.get('/settings', async (c) => {
    const all = await listSettings();
    // Non-admins only see general (non-security) settings.
    const canManage = c.get('auth').permissions.some((p) => p === '*' || p === 'system.*' || p.startsWith('system.settings') || p.startsWith('system.security'));
    return ok(c, canManage ? all : all.filter((s: any) => !['security', 'auth'].includes(String(s.category))));
  });
  app.patch('/settings/:key', requirePermission('system.settings.update', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await updateSetting(c.get('auth'), c.req.param('key'), { value: body.value, description: body.description, category: body.category }, c));
  });

  // ----- Users & roles -----
  app.get('/users', requirePermission('system.users.read', 'system.*'), async (c) => {
    const users = await listUsers();
    const clientUsers = await rows<any>(
      `select cu.*, co.name as company_name, p.full_name, p.email from client_users cu join companies co on co.id = cu.company_id join profiles p on p.id = cu.profile_id order by cu.created_at desc`,
    );
    return ok(c, { users, client_users: clientUsers });
  });
  app.post('/users/invite', requirePermission('system.users.create', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await inviteUser(c.get('auth'), { email: String(body.email ?? ''), full_name: body.full_name, role_id: body.role_id ?? null, client_company_id: body.client_company_id ?? null, portal_role: body.portal_role }, c);
    return ok(c, result, {}, 201);
  });
  app.patch('/users/:id', requirePermission('system.users.update', 'system.*'), async (c) => ok(c, await updateUser(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.put('/users/:id/roles', requirePermission('system.users.update', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    if (!Array.isArray(body.role_ids)) throw ApiError.validation('role_ids must be an array.', [{ field: 'role_ids', message: 'Provide an array of role ids.' }]);
    return ok(c, await setUserRoles(c.get('auth'), idParam(c), body.role_ids.map(String), c));
  });
  app.post('/users/:id/portal-link', requirePermission('system.clients.update', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await linkClientUser(c.get('auth'), { profile_id: idParam(c), company_id: String(body.company_id ?? ''), client_id: body.client_id ?? null, portal_role: body.portal_role }, c), {}, 201);
  });
  app.delete('/portal-users/:id', requirePermission('system.clients.update', 'system.*'), async (c) => ok(c, await unlinkClientUser(c.get('auth'), idParam(c), c)));

  app.get('/roles', requirePermission('system.roles.read', 'system.*'), async (c) => {
    const roles = await listRoles();
    const permissions = await rows<any>(`select id, code, module, resource, action, description from permissions order by module, resource, action`);
    return ok(c, { roles, permissions });
  });
  app.post('/roles', requirePermission('system.roles.create', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await createRole(c.get('auth'), { name: String(body.name ?? ''), description: body.description, permission_ids: body.permission_ids }, c);
    return ok(c, created, {}, 201);
  });
  app.put('/roles/:id', requirePermission('system.roles.update', 'system.*'), async (c) => ok(c, await updateRole(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.delete('/roles/:id', requirePermission('system.roles.delete', 'system.*'), async (c) => ok(c, await deleteRole(c.get('auth'), idParam(c), c)));

  // ----- Integrations -----
  app.get('/integrations', requirePermission('system.integrations.read', 'system.*'), async (c) => ok(c, { integrations: await listIntegrations(), runtime: integrationStatusSummary() }));
  app.patch('/integrations/:id', requirePermission('system.integrations.update', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await updateIntegration(c.get('auth'), idParam(c), { is_enabled: body.is_enabled, description: body.description }, c));
  });
  app.post('/integrations/:id/test', requirePermission('system.integrations.update', 'system.*'), async (c) => ok(c, await testIntegration(c.get('auth'), idParam(c), c)));

  // ----- Background jobs -----
  app.get('/jobs', requirePermission('system.jobs.read', 'system.*'), async (c) => ok(c, await listJobs()));
  app.post('/jobs', requirePermission('system.jobs.create', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await enqueueAdminJob(c.get('auth'), { job_type: String(body.job_type ?? ''), payload: body.payload ?? {}, scheduled_at: body.scheduled_at ?? null, priority: body.priority }, c);
    return ok(c, created, {}, 201);
  });
  app.post('/jobs/run', requirePermission('system.jobs.update', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await runJobsNow(c.get('auth'), Math.min(30, Math.max(1, Number(body.limit ?? 10))), c));
  });
  app.post('/jobs/:id/cancel', requirePermission('system.jobs.update', 'system.*'), async (c) => ok(c, await cancelJob(c.get('auth'), idParam(c), c)));

  // ----- Imports & exports -----
  app.post('/imports', requirePermission('system.imports.create', 'system.*'), async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    let importType = '';
    let csv = '';
    let fileName = 'import.csv';
    let columnMap: Record<string, string> | undefined;
    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData();
      importType = String(form.get('import_type') ?? '');
      const file = form.get('file');
      if (file && typeof file !== 'string') {
        csv = await (file as File).text();
        fileName = (file as File).name || fileName;
      } else if (form.get('csv')) csv = String(form.get('csv'));
      const mapRaw = form.get('column_map');
      if (mapRaw) { try { columnMap = JSON.parse(String(mapRaw)); } catch { /* ignore */ } }
    } else {
      const body = await jsonBody(c);
      importType = String(body.import_type ?? '');
      csv = String(body.csv ?? '');
      fileName = String(body.file_name ?? fileName);
      columnMap = body.column_map;
    }
    const result = await runCsvImport(c.get('auth'), { import_type: importType, csv, file_name: fileName, column_map: columnMap }, c);
    return ok(c, result, {}, 201);
  });

  app.post('/exports', requirePermission('system.exports.create', 'system.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await requestExport(c.get('auth'), { table: String(body.table ?? ''), format: body.format, filters: body.filters, date_from: body.date_from, date_to: body.date_to, limit: body.limit }, c);
    return ok(c, result, { note: 'The export runs as a background job. Poll the export job until its status is completed, then fetch it.' });
  });
  app.get('/exports/:id', requirePermission('system.exports.read', 'system.*'), async (c) => ok(c, await getExport(c.get('auth'), idParam(c))));

  // ----- Backups & diagnostics -----
  app.get('/backups', requirePermission('system.backups.read', 'system.*'), async (c) => ok(c, await backupInfo()));
  app.post('/metadata-cache/reset', requirePermission('system.settings.update', 'system.*'), async (c) => ok(c, await resetMetadataCache(c.get('auth'))));

  mountResourceRoutes(app, 'system');
  return app;
}
