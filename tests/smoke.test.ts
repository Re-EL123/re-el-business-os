import { describe, expect, it, beforeAll } from 'vitest';
import { createTestApp, json, loginAs, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});

describe('API smoke: every module dashboard/status endpoint responds', () => {
  const ownerEndpoints = [
    '/api/v1/crm/dashboard',
    '/api/v1/sales/dashboard',
    '/api/v1/outreach/dashboard',
    '/api/v1/marketing/dashboard',
    '/api/v1/projects/dashboard',
    '/api/v1/operations/dashboard',
    '/api/v1/finance/dashboard',
    '/api/v1/communications/dashboard',
    '/api/v1/ai/status',
    '/api/v1/ai/dashboard',
    '/api/v1/automation/dashboard',
    '/api/v1/system/dashboard',
    '/api/v1/system/bootstrap',
    '/api/v1/hr/dashboard',
    '/api/v1/knowledge/dashboard',
    '/api/v1/documents/storage/status',
    '/api/v1/system/health',
    '/api/v1/communications/notifications/mine',
  ];

  for (const path of ownerEndpoints) {
    it(`GET ${path}`, async () => {
      const res = await ctx.request(path);
      const body = await json(res);
      expect(res.status, `${path}: ${body?.error?.message ?? ''}`).toBe(200);
      expect(body.success).toBe(true);
    });
  }

  it('serves the public health endpoint without a token', async () => {
    const res = await ctx.app.request('/api/v1/system/health');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.data.database.ok).toBe(true);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await ctx.app.request('/api/v1/crm/dashboard');
    expect(res.status).toBe(401);
  });

  it('exposes resource metadata for a module', async () => {
    const res = await ctx.request('/api/v1/crm/resources');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.some((r: any) => r.resource === 'leads')).toBe(true);
  });

  it('returns the resource registry for every module', async () => {
    const modules = ['crm', 'sales', 'outreach', 'marketing', 'projects', 'operations', 'finance', 'communications', 'documents', 'hr', 'knowledge', 'ai', 'automation', 'system'];
    for (const module of modules) {
      const res = await ctx.request(`/api/v1/${module}/resources`);
      expect(res.status, module).toBe(200);
    }
  });

  it('returns 404 with a JSON envelope for unknown routes', async () => {
    const res = await ctx.request('/api/v1/crm/does-not-exist');
    const body = await json(res);
    expect(res.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('ROUTE_NOT_FOUND');
  });
});

describe('Auth & RBAC', () => {
  it('returns the current user with roles and permissions', async () => {
    const res = await ctx.request('/api/v1/auth/me');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.data.user.email).toBe('owner@reel.local');
    expect(body.data.user.roles).toContain('Super Administrator');
    expect(body.data.user.permissions).toContain('*');
  });

  it('gives the client portal user only portal permissions', async () => {
    const client = await loginAs(ctx.app, 'client@reel.local');
    expect(client.user.permissions.some((p: string) => p.startsWith('portal.'))).toBe(true);
    expect(client.user.permissions).not.toContain('*');
    const res = await ctx.app.request('/api/v1/finance/dashboard', { headers: { authorization: `Bearer ${client.token}` } });
    expect(res.status).toBe(403);
  });

  it('gives the finance user access to finance but not to system settings updates', async () => {
    const finance = await loginAs(ctx.app, 'finance@reel.local');
    const headers = { authorization: `Bearer ${finance.token}` };
    expect((await ctx.app.request('/api/v1/finance/dashboard', { headers })).status).toBe(200);
    const res = await ctx.app.request('/api/v1/system/organisation', { method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hacked' }) });
    expect(res.status).toBe(403);
  });

  it('rejects an invalid token', async () => {
    const res = await ctx.app.request('/api/v1/crm/dashboard', { headers: { authorization: 'Bearer not-a-real-token' } });
    expect(res.status).toBe(401);
  });
});
