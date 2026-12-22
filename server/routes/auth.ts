import type { Hono } from 'hono';
import { z } from 'zod';
import { ok, parseBody, type AppEnv, type Ctx } from '../core/http.js';
import { ApiError } from '../core/errors.js';
import { authMode, isProduction } from '../core/env.js';
import { query, row } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import {
  authenticate, issueLocalToken, loadAuthContext, sha256, supabaseSignIn, supabaseRefresh, supabaseSignOut, supabaseRecover, verifyTokenForMode,
} from '../core/auth.js';

function bearer(c: Ctx): string {
  const h = c.req.header('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

function decodeJwtPayload(token: string): Record<string, any> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

export function mountAuthRoutes(app: Hono<AppEnv>): void {
  app.get('/config', async (c) => {
    const mode = authMode();
    return ok(c, {
      auth_mode: mode,
      local_login_available: mode === 'local' && !isProduction(),
      app_name: 'Re-EL Business OS',
    });
  });

  app.post('/login', async (c) => {
    const body = await parseBody(c, z.object({
      email: z.string().email('Enter a valid email address.'),
      password: z.string().optional(),
    }));
    const mode = authMode();
    const email = body.email.trim().toLowerCase();

    if (mode === 'supabase') {
      if (!body.password) throw ApiError.validation('A password is required.', [{ field: 'password', message: 'Password is required.' }]);
      const result = await supabaseSignIn(email, body.password);
      const auth = await verifyTokenForMode(result.access_token, 'supabase');
      await writeAudit(c, { action: 'auth.login', entityType: 'profiles', entityId: auth.userId, module: 'system', summary: `Signed in via Supabase Auth`, userId: auth.userId, actorEmail: auth.email });
      return ok(c, { token: result.access_token, refresh_token: result.refresh_token, expires_in: result.expires_in, mode: 'supabase', user: auth });
    }

    // Local development authentication (never available in production): email identifies the seeded/dev profile.
    const profile = await row<any>(`select id, email, full_name, status from profiles where lower(email) = $1`, [email]);
    if (!profile) throw new ApiError(401, 'INVALID_CREDENTIALS', 'No local account matches that email address. In local development mode use one of the development accounts listed on the sign-in screen.');
    if (profile.status === 'suspended' || profile.status === 'archived') throw ApiError.forbidden('This account has been suspended. Contact an administrator.', 'ACCOUNT_SUSPENDED');
    const issued = await issueLocalToken(profile.id, profile.email);
    await query(
      `insert into sessions (id, user_id, token_hash, user_agent, ip_address, expires_at) values ($1,$2,$3,$4,$5,$6)`,
      [issued.sessionId, profile.id, sha256(issued.token), c.req.header('user-agent')?.slice(0, 500) ?? null, c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null, issued.expiresAt],
    );
    await query(`update profiles set last_seen_at = now() where id = $1`, [profile.id]);
    const auth = await loadAuthContext(profile.id, 'local');
    await writeAudit(c, { action: 'auth.login', entityType: 'profiles', entityId: profile.id, module: 'system', summary: 'Signed in via local development auth', userId: profile.id, actorEmail: profile.email });
    return ok(c, { token: issued.token, expires_at: issued.expiresAt, mode: 'local', user: auth });
  });

  app.post('/refresh', async (c) => {
    const body = await parseBody(c, z.object({ refresh_token: z.string().min(10) }));
    if (authMode() !== 'supabase') throw ApiError.badRequest('REFRESH_NOT_SUPPORTED', 'Token refresh is only used with Supabase Auth.');
    const result = await supabaseRefresh(body.refresh_token);
    return ok(c, { token: result.access_token, refresh_token: result.refresh_token, expires_in: result.expires_in });
  });

  app.post('/logout', async (c) => {
    const token = bearer(c);
    if (token) {
      const mode = authMode();
      const payload = decodeJwtPayload(token);
      if (mode === 'local') {
        if (payload?.jti) await query(`update sessions set revoked_at = now() where id = $1 and revoked_at is null`, [payload.jti]).catch(() => null);
      } else {
        await supabaseSignOut(token);
      }
      await writeAudit(c, { action: 'auth.logout', entityType: 'sessions', entityId: payload?.jti ?? null, module: 'system', summary: 'Signed out', userId: payload?.sub ?? null, actorEmail: payload?.email ?? null });
    }
    return ok(c, { signed_out: true });
  });

  app.get('/me', authenticate, async (c) => {
    const auth = c.get('auth');
    const profile = await row<any>(`select id, email, full_name, display_name, avatar_url, phone, job_title, department, timezone, locale, employment_type, status from profiles where id = $1`, [auth.userId]);
    return ok(c, { user: auth, profile });
  });

  app.post('/forgot-password', async (c) => {
    const body = await parseBody(c, z.object({ email: z.string().email('Enter a valid email address.') }));
    if (authMode() === 'supabase') {
      const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
      await supabaseRecover(body.email.trim().toLowerCase(), `${appUrl}/login?mode=recovery`);
    }
    // Always return the same response to avoid revealing whether an account exists.
    return ok(c, {
      submitted: true,
      message: authMode() === 'supabase'
        ? 'If an account exists for that email address, a password recovery link has been sent.'
        : 'Password recovery is handled by Supabase Auth. Local development mode does not send emails — sign in with a development account email.',
    });
  });
}
