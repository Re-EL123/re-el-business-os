import type { Context } from 'hono';
import { query } from './db.js';
import type { AppEnv, Ctx } from './http.js';
import type { AuthContext } from './types.js';

export interface AuditInput {
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  module?: string | null;
  summary?: string | null;
  before?: unknown;
  after?: unknown;
  userId?: string | null;
  actorEmail?: string | null;
}

function pickContext(c: Ctx | Context<AppEnv> | undefined): { requestId?: string; ip?: string; ua?: string; auth?: AuthContext } {
  if (!c) return {};
  try {
    return {
      requestId: c.get('requestId' as never) as unknown as string,
      ip: c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || undefined,
      ua: c.req.header('user-agent')?.slice(0, 500),
      auth: c.get('auth' as never) as unknown as AuthContext,
    };
  } catch {
    return {};
  }
}

/** Append an audit log entry. Never throws — audit failures are logged to the console. */
export async function writeAudit(c: Ctx | Context<AppEnv> | undefined, input: AuditInput): Promise<void> {
  const ctx = pickContext(c);
  const auth = ctx.auth;
  try {
    await query(
      `insert into audit_logs (user_id, actor_email, action, entity_type, entity_id, module, summary, before_data, after_data, ip_address, user_agent, request_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)`,
      [
        input.userId ?? auth?.userId ?? null,
        input.actorEmail ?? auth?.email ?? null,
        input.action,
        input.entityType ?? null,
        input.entityId ?? null,
        input.module ?? null,
        input.summary ?? null,
        input.before === undefined ? null : JSON.stringify(stripSensitive(input.before)),
        input.after === undefined ? null : JSON.stringify(stripSensitive(input.after)),
        ctx.ip ?? null,
        ctx.ua ?? null,
        ctx.requestId ?? null,
      ],
    );
  } catch (err) {
    console.error('[audit] failed to write audit log', (err as Error).message);
  }
}

const SENSITIVE_KEYS = /password|secret|token|api_key|apikey|authorization|card_number|cvv|pin$/i;

export function stripSensitive(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(stripSensitive);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : stripSensitive(v);
    }
    return out;
  }
  return value;
}

export async function recordSystemEvent(
  eventType: 'info' | 'warning' | 'error' | 'security' | 'deployment',
  source: string,
  message: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await query('insert into system_events (event_type, source, message, metadata) values ($1,$2,$3,$4::jsonb)', [
      eventType,
      source,
      message,
      JSON.stringify(stripSensitive(metadata)),
    ]);
  } catch (err) {
    console.error('[system-events] failed', (err as Error).message);
  }
}
