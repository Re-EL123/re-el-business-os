import { createHash } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { MiddlewareHandler } from 'hono';
import { ApiError } from './errors.js';
import { authMode, env, isProduction } from './env.js';
import { query, row } from './db.js';
import { writeAudit } from './audit.js';
import type { AppEnv } from './http.js';
import type { AuthContext } from './types.js';

const LOCAL_FALLBACK_SECRET = 'reel-local-dev-secret-change-me-not-for-production';

function localSecret(): Uint8Array {
  const secret = env('AUTH_SECRET') || (isProduction() ? '' : LOCAL_FALLBACK_SECRET);
  if (!secret) throw new ApiError(500, 'AUTH_NOT_CONFIGURED', 'AUTH_SECRET is not configured.');
  return new TextEncoder().encode(secret);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// ---------------------------------------------------------------------------
// Permission helpers (mirrors app.has_permission in PostgreSQL)
// ---------------------------------------------------------------------------
export function permissionMatches(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true;
  const parts = required.split('.');
  // module wildcard: crm.*
  if (granted === `${parts[0]}.*`) return true;
  // resource wildcard: finance.invoices.*
  if (parts.length >= 3 && granted === `${parts.slice(0, -1).join('.')}.*`) return true;
  return false;
}

export function hasPermission(auth: Pick<AuthContext, 'permissions'> | null | undefined, required: string | string[]): boolean {
  if (!auth) return false;
  const list = Array.isArray(required) ? required : [required];
  return list.some((perm) => auth.permissions.some((g) => permissionMatches(g, perm)));
}

/** Client (portal) users are restricted to portal permission + their own company's records. */
export function isPortalOnly(auth: AuthContext): boolean {
  return auth.isClient && !hasPermission(auth, 'crm.contacts.read') && !auth.permissions.includes('*');
}

// ---------------------------------------------------------------------------
// Auth context loader
// ---------------------------------------------------------------------------
export async function loadAuthContext(userId: string, mode: 'supabase' | 'local'): Promise<AuthContext> {
  const profile = await row<{ id: string; email: string; full_name: string; timezone: string; status: string; employment_type: string }>(
    'select id, email, full_name, timezone, status, employment_type from profiles where id = $1',
    [userId],
  );
  if (!profile) throw ApiError.unauthorized('Your account profile could not be found. Contact an administrator.');
  if (profile.status === 'suspended' || profile.status === 'archived') {
    throw ApiError.forbidden('This account has been suspended. Contact an administrator.', 'ACCOUNT_SUSPENDED');
  }

  const roles = await query<{ role_id: string; name: string }>(
    `select r.id as role_id, r.name from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = $1`,
    [userId],
  );
  const perms = await query<{ code: string }>(
    `select distinct p.code
     from user_roles ur
     join role_permissions rp on rp.role_id = ur.role_id
     join permissions p on p.id = rp.permission_id
     where ur.user_id = $1`,
    [userId],
  );
  const clientRows = await query<{ company_id: string; client_id: string | null }>(
    'select company_id, client_id from client_users where profile_id = $1 and is_active = true',
    [userId],
  );

  return {
    userId: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    roles: roles.rows.map((r) => r.name),
    roleIds: roles.rows.map((r) => r.role_id),
    permissions: perms.rows.map((p) => p.code),
    isClient: clientRows.rows.length > 0 && roles.rows.some((r) => r.name === 'Client'),
    clientCompanyIds: clientRows.rows.map((r) => r.company_id),
    clientIds: clientRows.rows.map((r) => r.client_id).filter((x): x is string => Boolean(x)),
    mode,
    timezone: profile.timezone || 'Africa/Johannesburg',
  };
}

/** Create a profile for a newly authenticated Supabase user if one does not exist yet. */
export async function ensureProfile(user: { id: string; email?: string | null; user_metadata?: Record<string, any> | null }): Promise<void> {
  const existing = await row('select id from profiles where id = $1', [user.id]);
  if (existing) return;
  const email = (user.email ?? '').toLowerCase();
  if (!email) throw ApiError.badRequest('EMAIL_REQUIRED', 'The authenticated user has no email address.');
  const meta = user.user_metadata ?? {};
  const fullName = String(meta.full_name || meta.name || email.split('@')[0]);
  const { count } = (await row<{ count: number }>('select count(*)::int as count from profiles')) ?? { count: 0 };
  const isFirstUser = count === 0;
  const inserted = await row<{ id: string }>(
    `insert into profiles (id, email, full_name, job_title, employment_type, status)
     values ($1,$2,$3,$4,$5,'active')
     on conflict (id) do nothing returning id`,
    [user.id, email, fullName, meta.job_title ?? null, isFirstUser ? 'owner' : 'employee'],
  );
  if (!inserted) return; // race: created concurrently

  const roleNames: string[] = [];
  if (isFirstUser) roleNames.push('Super Administrator', 'Business Owner');
  if (meta.role_id) {
    const role = await row<{ id: string; name: string }>('select id, name from roles where id = $1', [meta.role_id]);
    if (role) roleNames.push(role.name);
  }
  if (meta.role_name) {
    const role = await row<{ id: string; name: string }>('select id, name from roles where name = $1', [String(meta.role_name)]);
    if (role) roleNames.push(role.name);
  }
  for (const name of new Set(roleNames)) {
    await query(
      `insert into user_roles (user_id, role_id) select $1, id from roles where name = $2 on conflict do nothing`,
      [user.id, name],
    );
  }
  await query(
    `insert into user_preferences (user_id) values ($1) on conflict (user_id) do nothing`,
    [user.id],
  );
}

// ---------------------------------------------------------------------------
// Local development tokens (never used when Supabase Auth is configured)
// ---------------------------------------------------------------------------
export async function issueLocalToken(userId: string, email: string): Promise<{ token: string; expiresAt: string; sessionId: string }> {
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  const token = await new SignJWT({ email, mode: 'local' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setJti(sessionId)
    .setIssuer('reel-business-os')
    .setAudience('reel-business-os-local')
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(localSecret());
  return { token, expiresAt: expiresAt.toISOString(), sessionId };
}

async function verifyLocalToken(token: string): Promise<{ userId: string; sessionId?: string }> {
  try {
    const { payload } = await jwtVerify(token, localSecret(), { issuer: 'reel-business-os', audience: 'reel-business-os-local' });
    if (!payload.sub) throw new Error('missing sub');
    if (payload.jti) {
      const session = await row<{ revoked_at: string | null }>('select revoked_at from sessions where id = $1', [payload.jti]);
      if (session?.revoked_at) throw ApiError.unauthorized('This session has been revoked. Please sign in again.', 'SESSION_REVOKED');
    }
    return { userId: payload.sub, sessionId: payload.jti };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw ApiError.unauthorized('Your session is invalid or has expired. Please sign in again.', 'INVALID_SESSION');
  }
}

// ---------------------------------------------------------------------------
// Supabase Auth verification
// ---------------------------------------------------------------------------
const supabaseCache = new Map<string, { user: { id: string; email?: string | null; user_metadata?: Record<string, any> | null }; expires: number }>();

async function verifySupabaseToken(token: string): Promise<{ id: string; email?: string | null; user_metadata?: Record<string, any> | null }> {
  const url = env('SUPABASE_URL');
  const anon = env('SUPABASE_ANON_KEY');
  if (!url || !anon) throw new ApiError(503, 'AUTH_NOT_CONFIGURED', 'Supabase Auth is not configured.');

  // Fast path: verify with the legacy JWT secret when provided.
  const jwtSecret = env('SUPABASE_JWT_SECRET');
  if (jwtSecret) {
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(jwtSecret), { audience: 'authenticated' });
      if (payload.sub) {
        return { id: payload.sub, email: (payload.email as string) ?? null, user_metadata: (payload.user_metadata as Record<string, any>) ?? {} };
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      // fall through to the authoritative endpoint
    }
  }

  const key = sha256(token);
  const cached = supabaseCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.user;

  let res: Response;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: anon, Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'Authentication provider is unreachable. Please try again.');
  }
  if (!res.ok) throw ApiError.unauthorized('Your session is invalid or has expired. Please sign in again.', 'INVALID_SESSION');
  const user = (await res.json()) as { id: string; email?: string | null; user_metadata?: Record<string, any> | null };
  if (!user?.id) throw ApiError.unauthorized();
  supabaseCache.set(key, { user, expires: Date.now() + 60_000 });
  return user;
}

export async function verifyTokenForMode(token: string, mode: 'supabase' | 'local'): Promise<AuthContext> {
  if (mode === 'local') {
    const { userId } = await verifyLocalToken(token);
    return loadAuthContext(userId, 'local');
  }
  const user = await verifySupabaseToken(token);
  await ensureProfile(user);
  return loadAuthContext(user.id, 'supabase');
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw ApiError.unauthorized('Authentication is required. Provide a Bearer token.');
  const mode = authMode();
  const auth = await verifyTokenForMode(token, mode);
  c.set('auth', auth);
  await next();
};

export function requirePermission(...perms: string[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) throw ApiError.unauthorized();
    if (!hasPermission(auth, perms)) {
      await writeAudit(c, {
        action: 'access.denied',
        module: perms[0]?.split('.')[0] ?? 'system',
        summary: `Denied ${c.req.method} ${c.req.path} (requires ${perms.join(' or ')})`,
      });
      throw ApiError.forbidden(`You do not have permission to perform this action (requires one of: ${perms.join(', ')}).`);
    }
    await next();
  };
}

export function requirePortal(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) throw ApiError.unauthorized();
    if (auth.clientCompanyIds.length === 0 || !hasPermission(auth, 'portal.access')) {
      throw ApiError.forbidden('A client portal account is required to access this resource.', 'PORTAL_ACCESS_DENIED');
    }
    await next();
  };
}

export function requireWorkerSecret(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const expected = env('WORKER_SECRET');
    if (!expected) throw ApiError.notConfigured('worker', 'WORKER_SECRET is not configured.');
    const provided = c.req.header('x-worker-secret') || '';
    if (provided.length !== expected.length || !timingSafeEqualStr(provided, expected)) {
      throw ApiError.unauthorized('Invalid worker credentials.', 'INVALID_WORKER_SECRET');
    }
    await next();
  };
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Supabase Auth REST helpers (used by /api/auth)
// ---------------------------------------------------------------------------
function supabaseHeaders() {
  const anon = env('SUPABASE_ANON_KEY');
  return { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' };
}

function serviceHeaders() {
  const service = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!service) throw ApiError.notConfigured('supabase_service_role', 'SUPABASE_SERVICE_ROLE_KEY is not configured.');
  return { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' };
}

function supabaseUrl(path: string): string {
  const base = env('SUPABASE_URL');
  if (!base) throw ApiError.notConfigured('supabase', 'SUPABASE_URL is not configured.');
  return `${base.replace(/\/$/, '')}${path}`;
}

export async function supabaseSignIn(email: string, password: string) {
  const res = await fetch(supabaseUrl('/auth/v1/token?grant_type=password'), {
    method: 'POST',
    headers: supabaseHeaders(),
    body: JSON.stringify({ email, password }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error_description || data.msg || data.error || 'Invalid email or password.';
    throw new ApiError(401, 'INVALID_CREDENTIALS', message);
  }
  return data as { access_token: string; refresh_token: string; expires_in: number; user: any };
}

export async function supabaseRefresh(refreshToken: string) {
  const res = await fetch(supabaseUrl('/auth/v1/token?grant_type=refresh_token'), {
    method: 'POST',
    headers: supabaseHeaders(),
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(401, 'INVALID_REFRESH_TOKEN', 'Your session could not be refreshed. Please sign in again.');
  return data as { access_token: string; refresh_token: string; expires_in: number; user: any };
}

export async function supabaseInvite(email: string, redirectTo: string, data: Record<string, unknown> = {}) {
  const res = await fetch(supabaseUrl('/auth/v1/invite'), {
    method: 'POST',
    headers: serviceHeaders(),
    body: JSON.stringify({ email, data, redirect_to: redirectTo }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status === 422 ? 409 : 502, 'INVITE_FAILED', body.msg || body.error_description || body.message || 'The invitation could not be sent.');
  return body as { id: string; email: string };
}

export async function supabaseRecover(email: string, redirectTo: string) {
  const res = await fetch(supabaseUrl('/auth/v1/recover'), {
    method: 'POST',
    headers: supabaseHeaders(),
    body: JSON.stringify({ email, redirect_to: redirectTo }),
  });
  if (!res.ok) {
    // Do not reveal whether the email exists.
    console.warn('[auth] password recovery request failed with status', res.status);
  }
}

export async function supabaseSignOut(accessToken: string) {
  try {
    await fetch(supabaseUrl('/auth/v1/logout'), { method: 'POST', headers: { ...supabaseHeaders(), Authorization: `Bearer ${accessToken}` } });
  } catch {
    /* best effort */
  }
}

export async function supabaseAdminUpdateUser(userId: string, payload: Record<string, unknown>) {
  const res = await fetch(supabaseUrl(`/auth/v1/admin/users/${userId}`), {
    method: 'PUT',
    headers: serviceHeaders(),
    body: JSON.stringify(payload),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, 'AUTH_ADMIN_ERROR', body.msg || body.message || 'The auth provider rejected the update.');
  return body;
}
