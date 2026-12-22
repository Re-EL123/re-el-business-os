import { query, row, rows } from '../core/db.js';
import { env } from '../core/env.js';
import { writeAudit, recordSystemEvent } from '../core/audit.js';
import type { AuthContext } from '../core/types.js';
import type { Ctx } from '../core/http.js';
import { tableConfig } from '../resources/registry.js';
import { createActivity, createNotification, createTaskRecord, resolveRecipient } from './notify.js';

export interface WorkflowRecord {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  status: string;
  version: number;
  trigger_type: string;
  trigger_config: Record<string, any> | null;
  conditions: any[] | null;
  actions: any[] | null;
  approval_gate: boolean;
  max_retries: number;
  timeout_seconds: number;
  is_template: boolean;
}

export interface ActionResult {
  type: string;
  status: 'completed' | 'failed' | 'skipped' | 'awaiting_approval';
  detail?: string;
  result?: unknown;
}

const MAX_LIMIT = 200;

export function renderTemplate(template: unknown, context: Record<string, any>): string {
  if (template === null || template === undefined) return '';
  return String(template).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) => {
    const parts = key.split('.');
    let cur: any = context;
    for (const p of parts) cur = cur?.[p];
    return cur === null || cur === undefined ? '' : String(cur);
  });
}

function renderDeep(value: any, context: Record<string, any>): any {
  if (typeof value === 'string') return renderTemplate(value, context);
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, context));
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderDeep(v, context);
    return out;
  }
  return value;
}

export function evaluateConditions(conditions: unknown, context: Record<string, any>): boolean {
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  let result = true;
  let pendingGroup: 'and' | 'or' = 'and';
  for (const cond of conditions as any[]) {
    const actual = context[cond.field];
    const expected = cond.value;
    let passed = false;
    switch (cond.operator) {
      case 'is_not_empty': passed = actual !== null && actual !== undefined && String(actual).trim() !== ''; break;
      case 'is_empty': passed = actual === null || actual === undefined || String(actual).trim() === ''; break;
      case 'equals': passed = String(actual ?? '') === String(expected ?? ''); break;
      case 'not_equals': passed = String(actual ?? '') !== String(expected ?? ''); break;
      case 'contains': passed = String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase()); break;
      case 'not_contains': passed = !String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase()); break;
      case 'greater_than': passed = Number(actual) > Number(expected); break;
      case 'less_than': passed = Number(actual) < Number(expected); break;
      case 'in': passed = Array.isArray(expected) ? expected.map(String).includes(String(actual)) : String(expected ?? '').split(',').map((s) => s.trim()).includes(String(actual)); break;
      case 'is_true': passed = actual === true || actual === 'true'; break;
      case 'is_false': passed = actual === false || actual === 'false'; break;
      default: passed = true;
    }
    const group = (cond.group as 'and' | 'or') ?? 'and';
    if (cond === conditions[0]) {
      result = passed;
      pendingGroup = group;
    } else if (pendingGroup === 'or' || group === 'or') {
      result = result || passed;
      pendingGroup = 'or';
    } else {
      result = result && passed;
      pendingGroup = 'and';
    }
  }
  return result;
}

export async function buildContext(entity: string, record: Record<string, any>, extra: Record<string, any> = {}): Promise<Record<string, any>> {
  const ctx: Record<string, any> = {
    ...record,
    portal_url: `${env('APP_URL', 'http://localhost:5173').replace(/\/$/, '')}/portal`,
    today: new Date().toISOString().slice(0, 10),
    ...extra,
  };
  try {
    if (entity === 'invoices' && record.id) {
      const r = await row<any>(
        `select i.invoice_number, i.balance_due, i.grand_total, i.currency, i.due_date, c.billing_email, co.name as client_name, co.email as company_email
         from invoices i left join clients c on c.id = i.client_id left join companies co on co.id = i.company_id where i.id = $1`,
        [record.id],
      );
      if (r) Object.assign(ctx, { client_name: r.client_name, billing_email: r.billing_email, client_email: r.billing_email, company_email: r.company_email, amount: r.balance_due ?? r.grand_total });
    } else if (entity === 'projects' && record.id) {
      const r = await row<any>(
        `select c.billing_email, co.name as client_name, co.email as company_email from projects p
         left join clients c on c.id = p.client_id left join companies co on co.id = p.company_id where p.id = $1`,
        [record.id],
      );
      if (r) Object.assign(ctx, { client_name: r.client_name, client_email: r.billing_email, billing_email: r.billing_email });
    } else if (entity === 'opportunities' && record.id) {
      const r = await row<any>(
        `select ct.email as contact_email, co.name as client_name, co.email as company_email from opportunities o
         left join contacts ct on ct.id = o.primary_contact_id left join companies co on co.id = o.organisation_id where o.id = $1`,
        [record.id],
      );
      if (r) Object.assign(ctx, { contact_email: r.contact_email, client_name: r.client_name, client_email: r.contact_email });
    } else if (entity === 'renewal_records' && record.id) {
      const r = await row<any>(
        `select c.billing_email, co.name as client_name from renewal_records rr
         left join clients c on c.id = rr.client_id left join companies co on co.id = c.company_id where rr.id = $1`,
        [record.id],
      );
      if (r) Object.assign(ctx, { client_name: r.client_name, billing_email: r.billing_email, client_email: r.billing_email });
    }
  } catch (err) {
    console.warn('[automation] context enrichment failed', (err as Error).message);
  }
  return ctx;
}

async function logStep(executionId: string, stepType: string, stepNumber: number, actionType: string, status: string, output?: unknown, error?: string, startedAt?: Date): Promise<void> {
  try {
    const started = startedAt ?? new Date();
    const completedAt = status === 'awaiting_approval' ? null : new Date();
    const duration = completedAt ? Math.max(0, completedAt.getTime() - started.getTime()) : null;
    await query(
      `insert into workflow_execution_steps (execution_id, step_number, step_type, action_type, status, output, error, started_at, completed_at, duration_ms)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
      [executionId, stepNumber, stepType, actionType, status, output === undefined ? null : JSON.stringify(output), error ?? null, started.toISOString(), completedAt ? completedAt.toISOString() : null, duration],
    );
  } catch (err) {
    console.warn('[automation] step log failed', (err as Error).message);
  }
}

export interface StartOptions {
  triggerType: string;
  payload: Record<string, any>;
  triggeredBy?: string | null;
  idempotencyKey?: string | null;
  auth?: AuthContext | null;
  c?: Ctx;
  bypassApproval?: boolean;
}

export async function startWorkflowExecution(workflow: WorkflowRecord, opts: StartOptions): Promise<{ executionId: string; status: string }> {
  if (opts.idempotencyKey) {
    const existing = await row<{ id: string; status: string }>(
      `select id, status from workflow_executions where workflow_id = $1 and idempotency_key = $2 limit 1`,
      [workflow.id, opts.idempotencyKey],
    );
    if (existing) return { executionId: existing.id, status: existing.status };
  }

  const context = await buildContext(String(workflow.trigger_config?.entity ?? ''), opts.payload);
  const execution = await row<{ id: string }>(
    `insert into workflow_executions (workflow_id, workflow_version, trigger_type, trigger_payload, triggered_by, status, idempotency_key, context, started_at, retry_count)
     values ($1,$2,$3,$4::jsonb,$5,'running',$6,$7::jsonb,now(),0) returning id`,
    [workflow.id, workflow.version, opts.triggerType, JSON.stringify(opts.payload), opts.triggeredBy ?? null, opts.idempotencyKey ?? null, JSON.stringify(context)],
  );
  const executionId = execution!.id;
  const started = Date.now();
  await logStep(executionId, 'trigger', 0, workflow.trigger_type, 'completed', opts.payload, undefined, new Date());

  const passed = evaluateConditions(workflow.conditions, context);
  await logStep(executionId, 'condition', 1, 'Workflow conditions', passed ? 'completed' : 'skipped', { passed });
  if (!passed) {
    await finishExecution(workflow, executionId, 'skipped', started, null);
    return { executionId, status: 'skipped' };
  }

  if (workflow.approval_gate && !opts.bypassApproval) {
    await query(
      `insert into workflow_approvals (execution_id, workflow_id, requested_by, title, summary, payload, status) values ($1,$2,$3,$4,$5,$6::jsonb,'pending')`,
      [executionId, workflow.id, opts.triggeredBy ?? null, `Approve workflow: ${workflow.name}`, workflow.description ?? 'This workflow requires approval before its actions run.', JSON.stringify({ execution_id: executionId, payload: opts.payload })],
    );
    await query(`update workflow_executions set status = 'awaiting_approval' where id = $1`, [executionId]);
    await logStep(executionId, 'approval', 2, 'Approval gate', 'awaiting_approval');
    return { executionId, status: 'awaiting_approval' };
  }

  return executeExecution(workflow, executionId, context, opts);
}

export async function executeExecution(workflow: WorkflowRecord, executionId: string, context: Record<string, any>, opts: StartOptions): Promise<{ executionId: string; status: string }> {
  const started = Date.now();
  await query(`update workflow_executions set status = 'running' where id = $1`, [executionId]);
  const results: ActionResult[] = [];
  let order = 10;
  try {
    for (const action of workflow.actions ?? []) {
      const type = String(action?.type ?? 'unknown');
      const config = renderDeep(action?.config ?? {}, context);
      if (action?.run_if) {
        const runs = evaluateConditions([action.run_if], context);
        if (!runs) {
          results.push({ type, status: 'skipped' });
          await logStep(executionId, 'action', order++, type, 'skipped');
          continue;
        }
      }
      const stepStart = new Date();
      try {
        const result = await executeAction(type, config, context, opts);
        results.push({ type, status: 'completed', result });
        await logStep(executionId, 'action', order++, type, 'completed', result, undefined, stepStart);
      } catch (err) {
        const message = (err as Error).message;
        results.push({ type, status: 'failed', detail: message });
        await logStep(executionId, 'action', order++, type, 'failed', undefined, message, stepStart);
        throw err;
      }
    }
    await finishExecution(workflow, executionId, 'completed', started, null);
    if (opts.c) {
      await writeAudit(opts.c, { action: 'automation.execution.completed', entityType: 'workflows', entityId: workflow.id, module: 'automation', summary: `Workflow "${workflow.name}" completed (${results.length} actions)`, after: { executionId, results } });
    }
    return { executionId, status: 'completed' };
  } catch (err) {
    const message = (err as Error).message;
    await query(`insert into workflow_errors (workflow_id, execution_id, error_code, message, payload) values ($1,$2,'WORKFLOW_ACTION_FAILED',$3,$4::jsonb)`, [workflow.id, executionId, message, JSON.stringify({ results })]);
    await finishExecution(workflow, executionId, 'failed', started, message);
    await recordSystemEvent('error', 'automation', `Workflow "${workflow.name}" failed: ${message}`, { workflow_id: workflow.id, execution_id: executionId });
    return { executionId, status: 'failed' };
  }
}

async function finishExecution(workflow: WorkflowRecord, executionId: string, status: string, started: number, error: string | null): Promise<void> {
  await query(
    `update workflow_executions set status = $2, completed_at = now(), duration_ms = $3, error = $4 where id = $1`,
    [executionId, status, Date.now() - started, error],
  );
  await query(
    `update workflows set execution_count = execution_count + 1, last_executed_at = now(), last_execution_status = $2 where id = $1`,
    [workflow.id, status],
  );
}

function fieldFromContext(config: any, ctx: Record<string, any>): string | null {
  const fromKey = config.assigned_to_from ?? config.to_from ?? config.id_from;
  if (fromKey && ctx[fromKey]) return String(ctx[fromKey]);
  return null;
}

export async function executeAction(type: string, config: any, context: Record<string, any>, opts: StartOptions): Promise<unknown> {
  const createdBy = opts.triggeredBy ?? opts.auth?.userId ?? null;
  switch (type) {
    case 'create_task': {
      let assigned = fieldFromContext(config, context);
      if (!assigned && config.fallback_role) assigned = await resolveRecipient(null, config.fallback_role);
      const due = new Date();
      due.setDate(due.getDate() + (Number(config.due_in_days) || 0));
      const taskId = await createTaskRecord({
        projectId: context.project_id ?? (config.related_type === 'project' ? context.id : null),
        title: String(config.title ?? 'Automated follow-up task'),
        description: config.description ?? null,
        priority: ['low', 'normal', 'high', 'urgent'].includes(config.priority) ? config.priority : 'normal',
        dueDate: due.toISOString().slice(0, 10),
        assignedTo: assigned,
        createdBy,
      });
      return { task_id: taskId };
    }
    case 'create_notification': {
      const id = await createNotification({
        userId: fieldFromContext(config, context),
        fallbackRole: config.fallback_role ?? null,
        category: ['sales', 'crm', 'projects', 'finance', 'marketing', 'outreach', 'communications', 'automation', 'system', 'ai'].includes(config.category) ? config.category : 'automation',
        title: String(config.title ?? 'Automation notification'),
        body: config.body ?? null,
        priority: ['low', 'normal', 'high', 'urgent'].includes(config.priority) ? config.priority : 'normal',
        relatedType: config.related_type ?? null,
        relatedId: config.related_type === 'automation' ? null : (config.related_id_from && context[config.related_id_from]) || context.id || null,
        actionUrl: config.action_url ?? null,
        createdBy,
      });
      return { notification_id: id };
    }
    case 'update_record': {
      const table = String(config.entity ?? '');
      const cfg = tableConfig(table);
      if (!cfg) throw new Error(`Unknown entity for update_record: ${table}`);
      const id = config.id_from ? context[config.id_from] : config.id;
      if (!id) throw new Error('update_record requires a record id');
      const sets = Object.entries(config.set ?? {});
      if (sets.length === 0) return { updated: false };
      const values: unknown[] = [];
      const sqlSets = sets.map(([k, v]) => {
        if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error('Invalid column in update_record');
        values.push(v);
        return `${k} = $${values.length}`;
      });
      values.push(id);
      const updated = await row(`update public.${table} set ${sqlSets.join(', ')} where id = $${values.length} returning id`, values);
      return { updated: Boolean(updated) };
    }
    case 'create_record': {
      const table = String(config.entity ?? '');
      const cfg = tableConfig(table);
      if (!cfg) throw new Error(`Unknown entity for create_record: ${table}`);
      const valuesObj = { ...(config.values ?? {}) } as Record<string, unknown>;
      if (config.client_id_from && context[config.client_id_from]) valuesObj.client_id = context[config.client_id_from];
      if (config.company_id_from && context[config.company_id_from]) valuesObj.company_id = context[config.company_id_from];
      const keys = Object.keys(valuesObj).filter((k) => /^[a-z_][a-z0-9_]*$/.test(k));
      if (keys.length === 0) throw new Error('create_record requires values');
      const values = keys.map((k) => valuesObj[k]);
      const placeholders = keys.map((k, i) => (valuesObj[k] !== null && typeof valuesObj[k] === 'object' && !Array.isArray(valuesObj[k]) ? `$${i + 1}::jsonb` : `$${i + 1}`));
      const created = await row<{ id: string }>(`insert into public.${table} (${keys.join(', ')}) values (${placeholders.join(', ')}) returning id`, values);
      return { id: created?.id };
    }
    case 'prepare_email': {
      let template: any = null;
      if (config.template_id) template = await row(`select * from message_templates where id = $1`, [config.template_id]);
      else if (config.template_name) template = await row(`select * from message_templates where name = $1 limit 1`, [config.template_name]);
      const to = fieldFromContext(config, context);
      const subject = renderTemplate(config.subject ?? template?.subject ?? 'Message from Re-EL Branding & Technologies', context);
      const body = renderTemplate(config.body ?? template?.body ?? '', context);
      const account = await row<{ id: string; from_email: string; from_name: string }>(`select id, from_email, from_name from email_accounts where is_default = true and status = 'connected' limit 1`).catch(() => null);
      const email = await row<{ id: string }>(
        `insert into email_messages (direction, account_id, from_email, from_name, to_emails, subject, body_text, status, related_type, related_id, prepared_by, created_by)
         values ('outbound',$1,$2,$3,$4,$5,$6,'prepared',$7,$8,$9,$9) returning id`,
        [account?.id ?? null, account?.from_email ?? env('EMAIL_FROM_ADDRESS', ''), account?.from_name ?? env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'), to ? [to] : [], subject, body, config.related_type ?? null, (config.related_id_from && context[config.related_id_from]) || context.id || null, createdBy],
      );
      await createActivity({ activityType: 'email', subject: `Prepared email: ${subject}`, description: `Draft prepared by automation "${config.template_name ?? 'custom'}" and awaiting human approval before sending.`, actorId: createdBy, relatedFields: undefined, contactId: null, opportunityId: context.opportunity_id ?? null, projectId: context.project_id ?? null, invoiceId: config.related_type === 'invoice' ? context.id : null } as any).catch(() => null);
      return { email_message_id: email?.id, to: to ?? null, status: 'prepared' };
    }
    case 'create_activity': {
      const id = await createActivity({
        activityType: config.activity_type ?? 'system',
        subject: String(config.subject ?? 'Automation activity'),
        description: config.description ?? null,
        actorId: createdBy,
      });
      return { activity_id: id };
    }
    case 'assign_owner': {
      const role = await resolveRecipient(null, config.role ?? 'Business Owner');
      const table = String(config.entity ?? '');
      if (!tableConfig(table) || !context.id || !role) return { assigned: false };
      await query(`update public.${table} set owner_id = $1 where id = $2`, [role, context.id]).catch(() => null);
      return { assigned_to: role };
    }
    case 'queue_job': {
      const job = await row<{ id: string }>(
        `insert into job_queue (job_type, payload, scheduled_at) values ($1,$2::jsonb, now() + ($3 || ' seconds')::interval) returning id`,
        [String(config.job_type ?? 'automation.follow_up'), JSON.stringify(config.payload ?? {}), String(Number(config.delay_seconds) || 0)],
      );
      return { job_id: job?.id };
    }
    default:
      throw new Error(`Unsupported workflow action type: ${type}`);
  }
}

/** Called by the resource service after generic CRUD operations. Never throws. */
export async function dispatchRecordEvent(input: { trigger: 'record_created' | 'record_updated' | 'record_deleted'; table: string; record: any; before: any; auth: AuthContext; c: Ctx }): Promise<void> {
  try {
    const trigger = input.trigger;
    const workflows = await rows<WorkflowRecord>(
      `select * from workflows where status = 'active' and trigger_type = $1 and (trigger_config->>'entity') = $2 order by created_at asc limit 20`,
      [trigger, input.table],
    );
    for (const wf of workflows) {
      if (trigger === 'record_updated') {
        const cfg = wf.trigger_config ?? {};
        if (cfg.field) {
          const nextVal = input.record?.[cfg.field];
          const prevVal = input.before?.[cfg.field];
          if (cfg.to !== undefined && String(nextVal) !== String(cfg.to)) continue;
          if (cfg.from !== undefined && String(prevVal) !== String(cfg.from)) continue;
          if (String(nextVal) === String(prevVal)) continue;
          await startWorkflowExecution(wf, {
            triggerType: 'status_changed', payload: input.record, triggeredBy: input.auth.userId, auth: input.auth, c: input.c,
          });
          continue;
        }
      }
      await startWorkflowExecution(wf, {
        triggerType: trigger, payload: input.record, triggeredBy: input.auth.userId, auth: input.auth, c: input.c,
      });
    }
  } catch (err) {
    console.error('[automation] dispatchRecordEvent failed', (err as Error).message);
  }
}

/** Evaluate date_reached triggers (called by the job processor). */
export async function processDateTriggers(): Promise<{ triggered: number }> {
  const workflows = await rows<WorkflowRecord>(`select * from workflows where status = 'active' and trigger_type = 'date_reached'`);
  let triggered = 0;
  for (const wf of workflows) {
    const entity = String(wf.trigger_config?.entity ?? '');
    const dateField = String(wf.trigger_config?.date_field ?? 'due_date');
    const daysBefore = Number(wf.trigger_config?.days_before ?? 0);
    if (!tableConfig(entity) || !/^[a-z_][a-z0-9_]*$/.test(dateField)) continue;
    const records = await rows<any>(
      `select * from public.${entity} where ${dateField} is not null and ${dateField}::date between current_date and current_date + ($1 || ' days')::interval order by ${dateField} asc limit 100`,
      [String(daysBefore)],
    );
    for (const rec of records) {
      const key = `date_reached:${wf.id}:${rec.id}:${String(rec[dateField]).slice(0, 10)}`;
      const res = await startWorkflowExecution(wf, { triggerType: 'date_reached', payload: rec, triggeredBy: null, idempotencyKey: key });
      if (res.status !== 'skipped') {
        triggered++;
        if (entity === 'renewal_records' && rec.status === 'upcoming') {
          await query(`update renewal_records set status = 'reminder_sent' where id = $1 and status = 'upcoming'`, [rec.id]).catch(() => null);
        }
      }
    }
  }
  return { triggered };
}

/** Evaluate overdue invoice triggers (invoice_overdue) — invoked by the job processor. */
export async function processOverdueInvoices(): Promise<{ triggered: number }> {
  const workflows = await rows<WorkflowRecord>(`select * from workflows where status = 'active' and trigger_type = 'invoice_overdue'`);
  let triggered = 0;
  for (const wf of workflows) {
    const days = Number(wf.trigger_config?.days_overdue ?? 1);
    const overdue = await rows<any>(
      `select * from invoices where deleted_at is null and balance_due > 0 and status in ('Issued','Sent','Partially paid','Overdue') and due_date < current_date - ($1 || ' days')::interval limit 100`,
      [String(Math.max(0, days - 1))],
    );
    for (const inv of overdue) {
      const today = new Date().toISOString().slice(0, 10);
      const res = await startWorkflowExecution(wf, { triggerType: 'invoice_overdue', payload: inv, triggeredBy: null, idempotencyKey: `invoice_overdue:${wf.id}:${inv.id}:${today}` });
      if (res.status !== 'skipped') triggered++;
      if (inv.status !== 'Overdue') await query(`update invoices set status = 'Overdue' where id = $1 and status in ('Issued','Sent','Partially paid')`, [inv.id]);
    }
  }
  return { triggered };
}

/** Approve or reject a workflow approval and continue execution when approved. */
export async function decideWorkflowApproval(approvalId: string, decision: 'approved' | 'rejected', notes: string | null, auth: AuthContext, c?: Ctx): Promise<any> {
  const approval = await row<any>(`select * from workflow_approvals where id = $1`, [approvalId]);
  if (!approval) throw new Error('Approval request not found');
  if (approval.status !== 'pending') throw new Error('This approval request has already been decided');
  await query(`update workflow_approvals set status = $2, decided_by = $3, decided_at = now(), decision_notes = $4 where id = $1`, [approvalId, decision, auth.userId, notes]);
  const wf = await row<WorkflowRecord>(`select * from workflows where id = $1`, [approval.workflow_id]);
  if (decision === 'rejected') {
    await query(`update workflow_executions set status = 'cancelled', completed_at = now(), error = 'Rejected at approval gate' where id = $1`, [approval.execution_id]);
    await logStep(approval.execution_id, 'approval', 5, 'Approval gate', 'failed', { decision }, 'Rejected by approver');
  } else if (wf) {
    const exec = await row<any>(`select * from workflow_executions where id = $1`, [approval.execution_id]);
    const context = await buildContext(String(wf.trigger_config?.entity ?? ''), exec?.trigger_payload ?? {});
    await logStep(approval.execution_id, 'approval', 5, 'Approval gate', 'completed', { decision, decided_by: auth.userId });
    await executeExecution(wf, approval.execution_id, context, { triggerType: exec?.trigger_type ?? 'manual', payload: exec?.trigger_payload ?? {}, triggeredBy: auth.userId, auth, c, bypassApproval: true });
  }
  return row(`select * from workflow_approvals where id = $1`, [approvalId]);
}

/** Lightweight validation before saving a workflow definition. */
export function validateWorkflowDefinition(input: { trigger_type?: string; trigger_config?: any; actions?: any[]; conditions?: any[] }): string[] {
  const errors: string[] = [];
  const triggers = ['record_created', 'record_updated', 'status_changed', 'date_reached', 'time_elapsed', 'payment_received', 'invoice_overdue', 'webhook_received', 'manual', 'scheduled'];
  const actions = ['create_task', 'create_notification', 'update_record', 'create_record', 'prepare_email', 'create_activity', 'assign_owner', 'queue_job'];
  if (input.trigger_type && !triggers.includes(input.trigger_type)) errors.push(`Unsupported trigger_type "${input.trigger_type}". Supported: ${triggers.join(', ')}.`);
  if (input.trigger_type && ['record_created', 'record_updated', 'status_changed'].includes(input.trigger_type)) {
    const entity = input.trigger_config?.entity;
    if (!entity || !tableConfig(String(entity))) errors.push('trigger_config.entity must be a known entity table.');
  }
  if (input.actions !== undefined) {
    if (!Array.isArray(input.actions)) errors.push('actions must be an array.');
    else for (const [i, a] of input.actions.entries()) {
      if (!a || !actions.includes(a.type)) errors.push(`Action #${i + 1}: unsupported type "${a?.type}". Supported: ${actions.join(', ')}.`);
    }
  }
  if (input.conditions !== undefined && !Array.isArray(input.conditions)) errors.push('conditions must be an array.');
  return errors;
}
