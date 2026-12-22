import type { Context, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { ApiError, normaliseError } from './errors.js';
import type { AuthContext } from './types.js';

export interface AppEnv {
  Variables: {
    auth: AuthContext;
    requestId: string;
    startedAt: number;
  };
}

export type Ctx = Context<AppEnv>;

export function nowIso(): string {
  return new Date().toISOString();
}

/** Standard success envelope. */
export function ok<T>(c: Ctx, data: T, meta: Record<string, unknown> = {}, status: 200 | 201 = 200) {
  return c.json({ success: true, data, meta: { timestamp: nowIso(), ...meta } }, status);
}

/** Standard paginated list envelope. */
export function paginated<T>(c: Ctx, data: T[], pagination: { page: number; limit: number; total: number; totalPages: number }, meta: Record<string, unknown> = {}) {
  return c.json({
    success: true,
    data,
    pagination,
    meta: { timestamp: nowIso(), ...meta },
  });
}

export function errorEnvelope(code: string, message: string, details: unknown[] = [], extra: Record<string, unknown> = {}) {
  return { success: false, error: { code, message, details, ...extra }, meta: { timestamp: nowIso() } };
}

/** App-level error handler (Hono onError): JSON envelope + server-side logging. */
export async function apiErrorHandler(err: Error, c: Ctx): Promise<Response> {
  const info = normaliseError(err);
  const requestId = c.get('requestId');
  if (info.status >= 500) {
    console.error(`[api] ${requestId} ${c.req.method} ${c.req.path} -> ${info.status} ${info.code}`, err);
    try {
      const { recordSystemEvent } = await import('./audit.js');
      await recordSystemEvent('error', 'api', `${c.req.method} ${c.req.path}: ${err?.message ?? 'Unknown error'}`, { request_id: requestId, code: info.code });
    } catch {
      /* ignore */
    }
  }
  return c.json(errorEnvelope(info.code, info.message, info.details, { requestId }), info.status as any);
}

/** Global error handler for every Hono app. */
export const errorHandlerMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  try {
    await next();
  } catch (err) {
    return apiErrorHandler(err as Error, c);
  }
};

export const notFoundHandler = (c: Ctx) =>
  c.json(errorEnvelope('ROUTE_NOT_FOUND', `No API route matches ${c.req.method} ${c.req.path}.`), 404);

export const requestLoggerMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const started = Date.now();
  c.set('startedAt', started);
  await next();
  const duration = Date.now() - started;
  if (!c.req.path.includes('/ping')) {
    console.log(`[api] ${c.get('requestId')} ${c.req.method} ${c.req.path} ${c.res.status} ${duration}ms`);
  }
  c.header('X-Request-Id', c.get('requestId'));
  c.header('X-Response-Time', `${duration}ms`);
};

/** Comma-separated allowlist from CORS_ORIGINS plus local development origins. */
export function allowedCorsOrigins(): string[] {
  const configured = (process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const local = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:8787', 'http://127.0.0.1:8787'];
  return [...new Set([...configured, ...(process.env.NODE_ENV === 'production' || process.env.VERCEL ? [] : local)])];
}

/** CORS for the separately hosted frontend (GitHub Pages) calling the Vercel API. */
export const corsMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header('origin');
  const allowed = Boolean(origin && allowedCorsOrigins().includes(origin));
  const apply = () => {
    if (!allowed || !origin) return;
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
    c.header('Access-Control-Allow-Headers', 'authorization, content-type, x-request-id, x-worker-secret');
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    c.header('Access-Control-Max-Age', '86400');
  };
  apply();
  if (c.req.method === 'OPTIONS') return c.body(null, 204);
  await next();
  // Re-apply so error responses (401/403/422/500) also carry CORS headers.
  apply();
};

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  if (!c.req.path.startsWith('/api/v1/communications/webhooks') && !c.req.path.startsWith('/api/v1/finance/webhooks')) {
    c.header('Cache-Control', 'no-store');
  }
};

export function requestIdMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const id = incoming && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    c.set('requestId', id);
    await next();
  };
}

/** Parse and validate a JSON body with zod. Empty bodies are treated as {}. */
export async function parseBody<T extends z.ZodTypeAny>(c: Ctx, schema: T): Promise<z.infer<T>> {
  let raw: unknown = {};
  const text = await c.req.text();
  if (text && text.trim().length > 0) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
    }
  } else if (['POST', 'PATCH', 'PUT'].includes(c.req.method)) {
    raw = {};
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw ApiError.validation(
      'The submitted information is invalid.',
      parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message, code: i.code })),
    );
  }
  return parsed.data;
}

export function parseQuery<T extends z.ZodTypeAny>(c: Ctx, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    throw ApiError.validation(
      'The submitted query parameters are invalid.',
      parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message, code: i.code })),
    );
  }
  return parsed.data;
}

export const uuidSchema = z.string().uuid('Must be a valid UUID');
export const idParam = (c: Ctx, name = 'id'): string => {
  const value = c.req.param(name);
  const res = uuidSchema.safeParse(value);
  if (!res.success) throw ApiError.badRequest('INVALID_ID', `The ${name} parameter must be a valid UUID.`);
  return res.data;
};

/** Parse from/to date query params. */
export function periodFromQuery(c: Ctx, defaultDays = 30): { from: string; to: string; fromDate: Date; toDate: Date } {
  const toStr = c.req.query('to');
  const fromStr = c.req.query('from');
  const now = new Date();
  const toDate = toStr && !Number.isNaN(Date.parse(toStr)) ? new Date(toStr) : now;
  let fromDate: Date;
  if (fromStr && !Number.isNaN(Date.parse(fromStr))) {
    fromDate = new Date(fromStr);
  } else {
    fromDate = new Date(toDate.getTime() - defaultDays * 86400000);
  }
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { from: fmt(fromDate), to: fmt(toDate), fromDate, toDate };
}

export function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
