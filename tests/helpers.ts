import { createEphemeralDb } from '../server/core/local-db';
import { setTestDb } from '../server/core/db';
import { createDevApp } from '../server/app';
import type { Hono } from 'hono';

export interface TestContext {
  app: Hono<any>;
  token: string;
  user: any;
  request: (path: string, init?: RequestInit) => Promise<Response>;
}

/** Fresh in-memory PostgreSQL (PGlite) per test file with all migrations and the dev seed applied. */
export async function createTestApp(): Promise<TestContext> {
  const db = await createEphemeralDb({ seed: true });
  setTestDb(db);
  const app = createDevApp();
  const login = await loginAs(app, 'owner@reel.local');
  return {
    app,
    token: login.token,
    user: login.user,
    request: async (path, init = {}) => app.request(path, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${login.token}`, 'content-type': 'application/json' } }),
  };
}

export async function loginAs(app: Hono<any>, email: string): Promise<{ token: string; user: any }> {
  const res = await app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const body: any = await res.json();
  if (!body.success) throw new Error(`Login failed for ${email}: ${body.error?.message ?? res.status}`);
  return { token: body.data.token, user: body.data.user };
}

export async function json(response: Response): Promise<any> {
  const body = await response.json().catch(() => null);
  if (!body) throw new Error(`Expected JSON response, got ${response.status} ${response.headers.get('content-type')}`);
  return body;
}
