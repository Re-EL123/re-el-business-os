import { describe, expect, it, beforeAll } from 'vitest';
import { createTestApp, json, type TestContext } from './helpers';
import { createFunctionApp } from '../server/functions/apps';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});

/** Simulates Vercel: /api/v1/<module>/<path> is rewritten to /api/<fn>?__p=<path>. */
function functionRequest(name: Parameters<typeof createFunctionApp>[0], query: string, token: string) {
  const app = createFunctionApp(name);
  return app.request(`http://localhost/api/${name}?${query}`, { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
}

describe('Vercel function rewrite normalisation (__p / __m)', () => {
  it('rebuilds the internal path for a single-module function', async () => {
    const res = await functionRequest('crm', '__p=dashboard', ctx.token);
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.success).toBe(true);
  });

  it('routes sub-paths of the resource engine', async () => {
    const res = await functionRequest('crm', '__p=resources/companies', ctx.token);
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
  });

  it('serves documents, hr and knowledge from the system function via __m', async () => {
    for (const [module, path, check] of [
      ['documents', 'storage/status', (b: any) => b.data.driver],
      ['hr', 'dashboard', (b: any) => b.data.headcount],
      ['knowledge', 'dashboard', (b: any) => b.data.stats],
    ] as const) {
      const res = await functionRequest('system', `__m=${module}&__p=${path}`, ctx.token);
      const body = await json(res);
      expect(res.status, `${module}: ${body?.error?.message ?? ''}`).toBe(200);
      expect(check(body)).toBeTruthy();
    }
  });

  it('rejects a module that the function does not serve', async () => {
    const res = await functionRequest('system', '__m=crm&__p=dashboard', ctx.token);
    expect(res.status).toBe(404);
  });

  it('preserves additional query parameters through the rewrite', async () => {
    const res = await functionRequest('crm', '__p=resources/companies&limit=1&q=Acme', ctx.token);
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.data.length).toBe(1);
    expect(body.pagination.limit).toBe(1);
  });

  it('keeps the standard error envelope through the function wrapper', async () => {
    const res = await functionRequest('crm', '__p=dashboard', 'invalid-token');
    const body = await json(res);
    expect(res.status).toBe(401);
    expect(body.success).toBe(false);
    expect(['UNAUTHORIZED', 'INVALID_SESSION']).toContain(body.error.code);
  });

  it('reaches the worker entry point with the worker secret (no user session)', async () => {
    process.env.WORKER_SECRET = 'test-worker-secret';
    const app = createFunctionApp('automation');
    const denied = await app.request('http://localhost/api/automation?__p=process-jobs', { method: 'POST', body: '{}' });
    expect(denied.status).toBe(401);
    const allowed = await app.request('http://localhost/api/automation?__p=process-jobs', { method: 'POST', headers: { 'x-worker-secret': 'test-worker-secret', 'content-type': 'application/json' }, body: JSON.stringify({ limit: 2 }) });
    expect(allowed.status).toBe(200);
  });

  it('answers CORS preflight for the separately hosted frontend', async () => {
    const app = createFunctionApp('crm');
    const preflight = await app.request('http://localhost/api/crm?__p=dashboard', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization');

    const disallowed = await app.request('http://localhost/api/crm?__p=dashboard', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    expect(disallowed.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('never offers local sign-in when running in production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await createFunctionApp('auth').request('http://localhost/api/auth?__p=config');
      const body = await json(res);
      expect(body.data.auth_mode).toBe('supabase');
      expect(body.data.local_login_available).toBe(false);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('serves the public health endpoint through the system function', async () => {
    const res = await functionRequest('system', '__p=health', '');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.data.database.ok).toBe(true);
  });
});
