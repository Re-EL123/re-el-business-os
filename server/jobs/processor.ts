import { row, rows, withTransaction, query } from '../core/db.js';
import { ApiError } from '../core/errors.js';
import { recordSystemEvent } from '../core/audit.js';
import { env } from '../core/env.js';
import type { AuthContext } from '../core/types.js';
import type { Db } from '../core/types.js';
import { sendEmail, textToHtml } from '../integrations/email.js';
import { processDateTriggers, processOverdueInvoices } from '../services/automation-engine.js';
import { runRecurringBilling } from '../services/finance-service.js';
import { tableConfig } from '../resources/registry.js';

export interface JobRecord {
  id: string;
  job_type: string;
  payload: Record<string, any>;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  idempotency_key: string | null;
  scheduled_at: string;
  created_by: string | null;
}

export async function enqueueJob(input: {
  jobType: string;
  payload?: Record<string, unknown>;
  scheduledAt?: string | null;
  priority?: number;
  idempotencyKey?: string | null;
  maxAttempts?: number;
  createdBy?: string | null;
}): Promise<{ id: string; deduplicated: boolean }> {
  if (input.idempotencyKey) {
    const existing = await row<{ id: string }>(`select id from job_queue where idempotency_key = $1`, [input.idempotencyKey]);
    if (existing) return { id: existing.id, deduplicated: true };
  }
  const created = await row<{ id: string }>(
    `insert into job_queue (job_type, payload, scheduled_at, priority, max_attempts, idempotency_key, created_by, status)
     values ($1,$2::jsonb,coalesce($3::timestamptz, now()),$4,$5,$6,$7,'scheduled')
     on conflict (idempotency_key) do update set updated_at = now()
     returning id`,
    [
      input.jobType, JSON.stringify(input.payload ?? {}), input.scheduledAt ?? null,
      Math.max(1, Math.min(9, input.priority ?? 5)), Math.max(1, Math.min(10, input.maxAttempts ?? 3)),
      input.idempotencyKey ?? null, input.createdBy ?? null,
    ],
  );
  return { id: created!.id, deduplicated: false };
}

let cachedSystemAuth: AuthContext | null = null;
export async function getSystemAuth(): Promise<AuthContext> {
  if (cachedSystemAuth) return cachedSystemAuth;
  const admin = await row<any>(
    `select p.id, p.email, p.full_name, p.timezone from profiles p
     join user_roles ur on ur.user_id = p.id join roles r on r.id = ur.role_id
     where r.name in ('Super Administrator','Business Owner') and p.status = 'active'
     order by p.created_at asc limit 1`,
  );
  if (!admin) throw new Error('No active administrator account exists to attribute the background job to.');
  cachedSystemAuth = {
    userId: admin.id, email: admin.email, fullName: admin.full_name, roles: ['Super Administrator'], roleIds: [],
    permissions: ['*'], isClient: false, clientCompanyIds: [], clientIds: [], mode: 'local', timezone: admin.timezone || 'Africa/Johannesburg',
  };
  return cachedSystemAuth;
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s: string;
  if (typeof value === 'object') s = JSON.stringify(value);
  else s = String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function assertSafeIdentifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return name;
}

async function handleEmailSend(payload: Record<string, any>) {
  const id = String(payload.email_message_id ?? '');
  if (!id) throw new Error('email_message_id is required');
  const msg = await row<any>(`select * from email_messages where id = $1`, [id]);
  if (!msg) throw new Error('Email message not found');
  if (['sent', 'delivered'].includes(msg.status)) return { skipped: true, reason: 'already sent' };
  if (!['queued', 'prepared', 'draft', 'failed'].includes(msg.status)) throw new Error(`Email status ${msg.status} cannot be sent by a job`);
  if (msg.status === 'prepared' && !msg.approved_by) throw new Error('Prepared email requires approval before sending');
  const recipients = (Array.isArray(msg.to_emails) ? msg.to_emails : []).map(String).filter(Boolean);
  if (recipients.length === 0) throw new Error('No recipients');
  const result = await sendEmail({
    to: recipients, subject: msg.subject, text: msg.body_text ?? '', html: msg.body_html || textToHtml(msg.body_text ?? ''),
    fromEmail: msg.from_email || undefined, fromName: msg.from_name || undefined,
  });
  await query(`update email_messages set status = 'sent', sent_at = now(), provider = $2, provider_message_id = $3, error = null where id = $1`, [id, result.provider, result.providerMessageId]);
  await query(
    `insert into communication_logs (channel, direction, subject, summary, body, related_type, related_id, contact_id, company_id, occurred_at, status, provider, provider_message_id, direction_source, created_by)
     values ('email','outbound',$1,$2,$3,$4,$5,$6,$7,now(),'sent',$8,$9,'system',null)`,
    [msg.subject, `Sent via ${result.provider} to ${recipients.join(', ')}`, msg.body_text, msg.related_type, msg.related_id, msg.contact_id, msg.company_id, result.provider, result.providerMessageId],
  );
  return { provider: result.provider, provider_message_id: result.providerMessageId };
}

async function handleExportCsv(payload: Record<string, any>) {
  const exportId = payload.export_id ? String(payload.export_id) : null;
  const table = assertSafeIdentifier(String(payload.table ?? payload.export_type ?? ''));
  const cfg = tableConfig(table);
  if (!cfg) throw new Error(`Unknown export table: ${table}`);
  const filters = (payload.filters ?? {}) as Record<string, string>;
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (payload.date_from) { values.push(payload.date_from); clauses.push(`t.created_at >= $${values.length}::date`); }
  if (payload.date_to) { values.push(payload.date_to); clauses.push(`t.created_at < ($${values.length}::date + interval '1 day')`); }
  for (const [k, v] of Object.entries(filters)) {
    if (!/^[a-z_][a-z0-9_]*$/.test(k)) continue;
    const colCheck = await row(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name=$2`, [table, k]);
    if (!colCheck) continue;
    values.push(v);
    clauses.push(`t.${k}::text = $${values.length}`);
  }
  const hasDeleted = await row(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='deleted_at'`, [table]);
  if (hasDeleted) clauses.push('t.deleted_at is null');
  const where = clauses.length ? `where ${clauses.join(' and ')}` : '';
  const limit = Math.min(5000, Math.max(1, Number(payload.limit ?? 2000)));
  const data = await rows<any>(`select t.* from public.${table} t ${where} order by t.created_at desc limit ${limit}`, values);
  const colRows = await rows<{ column_name: string }>(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position`, [table]);
  const columns = colRows.map((c) => c.column_name);
  const lines = [columns.join(',')];
  for (const r of data) lines.push(columns.map((c) => csvEscape(r[c])).join(','));
  const csv = lines.join('\r\n');
  const result = { columns, row_count: data.length, csv, generated_at: new Date().toISOString(), table };
  if (exportId) {
    await query(`update export_jobs set status = 'completed', row_count = $2, completed_at = now(), result = $3::jsonb, error = null where id = $1`, [exportId, data.length, JSON.stringify(result)]);
  }
  return { rows: data.length, export_id: exportId };
}

export type JobHandler = (payload: Record<string, any>, job: JobRecord) => Promise<unknown>;

const HANDLERS: Record<string, JobHandler> = {
  'email.send': async (payload) => handleEmailSend(payload),
  'recurring.billing': async (payload) => {
    const auth = await getSystemAuth();
    return runRecurringBilling(auth, { as_of: payload.as_of });
  },
  'automation.scan': async () => {
    const dateRes = await processDateTriggers();
    const overdueRes = await processOverdueInvoices();
    return { date_triggers: dateRes.triggered, overdue_invoices: overdueRes.triggered };
  },
  'export.csv': async (payload) => handleExportCsv(payload),
  'webhook.deliver': async () => ({ skipped: true, reason: 'No outbound webhook targets are configured.' }),
};

export async function claimNextJob(workerId: string): Promise<JobRecord | null> {
  return withTransaction(async (tx: Db) => {
    const next = await tx.query<JobRecord>(
      `select * from job_queue
       where status in ('pending','scheduled') and scheduled_at <= now() and attempts < max_attempts
       order by priority asc, scheduled_at asc, created_at asc
       limit 1 for update skip locked`,
    );
    const job = next.rows[0];
    if (!job) return null;
    await tx.query(
      `update job_queue set status = 'processing', locked_by = $2, locked_at = now(), started_at = now(), attempts = attempts + 1 where id = $1`,
      [job.id, workerId],
    );
    return { ...job, attempts: job.attempts + 1, status: 'processing' };
  });
}

export async function processJob(job: JobRecord): Promise<{ id: string; status: 'completed' | 'failed' | 'retrying'; error?: string }> {
  const handler = HANDLERS[job.job_type];
  try {
    if (!handler) throw new Error(`Unsupported job type: ${job.job_type}`);
    const started = Date.now();
    const result = await handler(job.payload ?? {}, job);
    await query(
      `update job_queue set status = 'completed', completed_at = now(), last_error = null, payload = payload || jsonb_build_object('_result', $2::jsonb, '_duration_ms', $3) where id = $1`,
      [job.id, JSON.stringify(result ?? null), Date.now() - started],
    );
    return { id: job.id, status: 'completed' };
  } catch (err) {
    const message = (err as Error).message;
    const finalAttempt = job.attempts >= job.max_attempts;
    if (finalAttempt) {
      await query(`update job_queue set status = 'failed', failed_at = now(), last_error = $2 where id = $1`, [job.id, message]);
      await recordSystemEvent('error', 'job_queue', `Job ${job.job_type} failed permanently: ${message}`, { job_id: job.id, job_type: job.job_type });
      return { id: job.id, status: 'failed', error: message };
    }
    const backoffSeconds = Math.min(3600, 60 * job.attempts * job.attempts);
    await query(`update job_queue set status = 'scheduled', last_error = $2, scheduled_at = now() + ($3 || ' seconds')::interval, locked_by = null, locked_at = null where id = $1`, [job.id, message, String(backoffSeconds)]);
    return { id: job.id, status: 'retrying', error: message };
  }
}

export async function processJobs(opts: { limit?: number; workerId?: string } = {}) {
  const workerId = opts.workerId || `worker-${env('VERCEL_REGION', 'local')}-${process.pid}-${Date.now()}`;
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const processed: Array<{ id: string; status: string; job_type?: string; error?: string }> = [];
  for (let i = 0; i < limit; i++) {
    const job = await claimNextJob(workerId);
    if (!job) break;
    const res = await processJob(job);
    processed.push({ ...res, job_type: job.job_type });
  }
  return { processed: processed.length, results: processed, worker_id: workerId };
}

/** Enqueue the periodic system jobs if they have not already been queued for this time bucket. */
export async function ensurePeriodicJobs(): Promise<void> {
  const now = new Date();
  const bucket = `${now.toISOString().slice(0, 10)}T${String(now.getUTCHours()).padStart(2, '0')}`;
  await enqueueJob({ jobType: 'automation.scan', payload: { source: 'scheduler' }, idempotencyKey: `sched:automation.scan:${bucket}`, priority: 4 });
  const dayBucket = now.toISOString().slice(0, 10);
  await enqueueJob({ jobType: 'recurring.billing', payload: {}, idempotencyKey: `sched:recurring.billing:${dayBucket}`, priority: 6 });
}

export function listJobTypes(): string[] {
  return Object.keys(HANDLERS);
}
