import type { Hono } from 'hono';
import type { AppEnv, Ctx } from '../core/http.js';
import { ok, paginated, idParam } from '../core/http.js';
import { ApiError } from '../core/errors.js';
import { hasPermission } from '../core/auth.js';
import { moduleTables, tableConfig, type ModuleKey } from '../resources/registry.js';
import {
  listResource, getResource, createResource, updateResource, deleteResource, resourceOptions, getResourceMeta,
} from '../services/resource-service.js';

/** Parse helper: query params for list endpoints. */
export function queryRecord(c: Ctx): Record<string, string> {
  return c.req.query();
}

/**
 * Mount the generic metadata-driven resource endpoints for a module:
 *   GET    /resources
 *   GET    /resources/:resource/meta
 *   GET    /resources/:resource/options
 *   GET    /resources/:resource
 *   POST   /resources/:resource
 *   GET    /resources/:resource/:id
 *   PATCH  /resources/:resource/:id
 *   DELETE /resources/:resource/:id
 */
export function mountResourceRoutes(app: Hono<AppEnv>, moduleKey: ModuleKey): void {
  app.get('/resources', async (c) => {
    const auth = c.get('auth');
    const tables = moduleTables(moduleKey);
    const list = await Promise.all(
      tables.map(async (t) => {
        try {
          const meta = await getResourceMeta(t.table, auth, moduleKey);
          return {
            resource: meta.resource, label: meta.label, group: (tableConfig(t.table)?.group ?? 'General'), perm: meta.perm,
            can: meta.can, readOnly: meta.readOnly, searchFields: meta.searchFields, softDelete: meta.softDelete,
            columnCount: meta.columns.length,
          };
        } catch {
          return null;
        }
      }),
    );
    const visible = list.filter((r): r is NonNullable<typeof r> => r !== null && r.can.read);
    return ok(c, visible);
  });

  app.get('/resources/:resource/meta', async (c) => {
    const auth = c.get('auth');
    const meta = await getResourceMeta(c.req.param('resource'), auth, moduleKey);
    if (!meta.can.read) throw ApiError.forbidden(`You do not have permission to read ${meta.label}.`);
    return ok(c, meta);
  });

  app.get('/resources/:resource/options', async (c) => {
    const auth = c.get('auth');
    const params = queryRecord(c);
    const ids = params.ids ? params.ids.split(',').filter(Boolean) : undefined;
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      if (k.startsWith('f_')) filters[k.slice(2)] = v;
    }
    const options = await resourceOptions(c.req.param('resource'), auth, { q: params.q, limit: params.limit ? Number(params.limit) : undefined, ids, filters }, moduleKey);
    return ok(c, options);
  });

  app.get('/resources/:resource', async (c) => {
    const auth = c.get('auth');
    const result = await listResource(c.req.param('resource'), auth, queryRecord(c), moduleKey);
    return paginated(c, result.data, result.pagination, { resource: result.resource, label: result.meta.label });
  });

  app.post('/resources/:resource', async (c) => {
    const auth = c.get('auth');
    const body = await c.req.json().catch(() => ({}));
    const created = await createResource(c.req.param('resource'), auth, body ?? {}, c, moduleKey);
    return ok(c, created, {}, 201);
  });

  app.get('/resources/:resource/:id', async (c) => {
    const auth = c.get('auth');
    const record = await getResource(c.req.param('resource'), auth, idParam(c), moduleKey);
    return ok(c, record);
  });

  app.patch('/resources/:resource/:id', async (c) => {
    const auth = c.get('auth');
    const body = await c.req.json().catch(() => ({}));
    const updated = await updateResource(c.req.param('resource'), auth, idParam(c), body ?? {}, c, moduleKey);
    return ok(c, updated);
  });

  app.delete('/resources/:resource/:id', async (c) => {
    const auth = c.get('auth');
    const hard = c.req.query('hard') === 'true' && hasPermission(c.get('auth'), 'system.settings.update');
    const result = await deleteResource(c.req.param('resource'), auth, idParam(c), c, { hard }, moduleKey);
    return ok(c, result);
  });
}
