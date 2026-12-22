import { Hono } from 'hono';
import { authenticate, requirePermission, requireWorkerSecret } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import {
  decideWorkflowApproval, processDateTriggers, processOverdueInvoices, startWorkflowExecution, validateWorkflowDefinition,
  executeExecution, buildContext, type WorkflowRecord,
} from '../services/automation-engine.js';
import { processJobs } from '../jobs/processor.js';

export function createAutomationRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Background worker entry point (Cloudflare Worker cron). Authenticated with the worker secret,
  // never with a user session. Vercel functions only dequeue a bounded batch; they never run long workers.
  app.post('/process-jobs', requireWorkerSecret(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const limit = Math.min(50, Math.max(1, Number((body as any)?.limit ?? 15)));
    const result = await processJobs({ limit, workerId: `worker-${(c.req.header('cf-ray') ?? 'cron').slice(0, 16)}` });
    return ok(c, result);
  });

  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('automation.executions.read', 'automation.workflows.read', 'automation.*'), async (c) => {
    const workflowStats = await rows<any>(`select status, count(*)::int as count from workflows group by 1 order by 1`);
    const execStats = await rows<any>(`select status, count(*)::int as count from workflow_executions group by 1 order by 1`);
    const recent = await rows<any>(
      `select e.id, e.status, e.trigger_type, e.started_at, e.completed_at, e.duration_ms, e.error, w.name as workflow_name, w.category
       from workflow_executions e join workflows w on w.id = e.workflow_id order by e.created_at desc limit 15`,
    );
    const pendingApprovals = await row<any>(`select count(*)::int as count from workflow_approvals where status = 'pending'`);
    const errors = await rows<any>(
      `select we.id, we.error_code, we.message, we.created_at, w.name as workflow_name from workflow_errors we join workflows w on w.id = we.workflow_id
       where we.resolved = false order by we.created_at desc limit 10`,
    );
    const scheduled = await rows<any>(`select s.id, s.schedule_type, s.cron_expression, s.interval_minutes, s.next_run_at, s.is_active, w.name as workflow_name from workflow_schedules s join workflows w on w.id = s.workflow_id order by s.next_run_at asc nulls last limit 20`);
    return ok(c, {
      workflows: workflowStats.map((s) => ({ status: s.status, count: s.count })),
      executions: execStats.map((s) => ({ status: s.status, count: s.count })),
      recentExecutions: recent, pendingApprovals: pendingApprovals?.count ?? 0, unresolvedErrors: errors, schedules: scheduled,
    });
  });

  app.post('/workflows/validate', requirePermission('automation.workflows.create', 'automation.workflows.update', 'automation.*'), async (c) => {
    const body = await jsonBody(c);
    const errors = validateWorkflowDefinition({ trigger_type: body.trigger_type, trigger_config: body.trigger_config, actions: body.actions, conditions: body.conditions });
    return ok(c, { valid: errors.length === 0, errors });
  });

  app.post('/workflows', requirePermission('automation.workflows.create', 'automation.*'), async (c) => {
    const body = await jsonBody(c);
    const errors = validateWorkflowDefinition({ trigger_type: body.trigger_type, trigger_config: body.trigger_config, actions: body.actions, conditions: body.conditions });
    if (errors.length) throw ApiError.validation('The workflow definition is invalid.', errors.map((e) => ({ message: e })));
    const created = await row<any>(
      `insert into workflows (name, description, category, status, trigger_type, trigger_config, conditions, actions, approval_gate, max_retries, timeout_seconds, created_by)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12) returning *`,
      [String(body.name ?? 'Untitled workflow'), body.description ?? null, body.category ?? null, body.status === 'active' ? 'active' : 'draft',
        String(body.trigger_type ?? 'manual'), JSON.stringify(body.trigger_config ?? {}), JSON.stringify(body.conditions ?? []), JSON.stringify(body.actions ?? []),
        Boolean(body.approval_gate), Math.min(10, Math.max(0, Number(body.max_retries ?? 3))), Math.min(900, Math.max(1, Number(body.timeout_seconds ?? 120))), c.get('auth').userId],
    );
    await writeAudit(c, { action: 'automation.workflows.create', entityType: 'workflows', entityId: created.id, module: 'automation', summary: `Created workflow "${created.name}"` });
    return ok(c, created, {}, 201);
  });

  app.put('/workflows/:id', requirePermission('automation.workflows.update', 'automation.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const existing = await row<any>(`select * from workflows where id = $1`, [id]);
    if (!existing) throw ApiError.notFound('Workflow');
    const merged = {
      trigger_type: body.trigger_type ?? existing.trigger_type,
      trigger_config: body.trigger_config ?? existing.trigger_config,
      actions: body.actions ?? existing.actions,
      conditions: body.conditions ?? existing.conditions,
    };
    const errors = validateWorkflowDefinition(merged);
    if (errors.length) throw ApiError.validation('The workflow definition is invalid.', errors.map((e) => ({ message: e })));
    const updated = await row<any>(
      `update workflows set name = $2, description = $3, category = $4, status = $5, trigger_type = $6, trigger_config = $7::jsonb, conditions = $8::jsonb,
         actions = $9::jsonb, approval_gate = $10, max_retries = $11, timeout_seconds = $12, version = version + 1 where id = $1 returning *`,
      [id, body.name ?? existing.name, body.description ?? existing.description, body.category ?? existing.category, body.status ?? existing.status,
        merged.trigger_type, JSON.stringify(merged.trigger_config ?? {}), JSON.stringify(merged.conditions ?? []), JSON.stringify(merged.actions ?? []),
        body.approval_gate !== undefined ? Boolean(body.approval_gate) : existing.approval_gate,
        Math.min(10, Math.max(0, Number(body.max_retries ?? existing.max_retries))), Math.min(900, Math.max(1, Number(body.timeout_seconds ?? existing.timeout_seconds)))],
    );
    await writeAudit(c, { action: 'automation.workflows.update', entityType: 'workflows', entityId: id, module: 'automation', summary: `Updated workflow "${updated.name}" (version ${updated.version})`, before: { name: existing.name, status: existing.status }, after: { name: updated.name, status: updated.status } });
    return ok(c, updated);
  });

  app.post('/workflows/:id/duplicate', requirePermission('automation.workflows.create', 'automation.*'), async (c) => {
    const id = idParam(c);
    const wf = await row<any>(`select * from workflows where id = $1`, [id]);
    if (!wf) throw ApiError.notFound('Workflow');
    const copy = await row<any>(
      `insert into workflows (name, description, category, status, trigger_type, trigger_config, conditions, actions, approval_gate, max_retries, timeout_seconds, created_by)
       values ($1,$2,$3,'draft',$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,$11) returning *`,
      [`${wf.name} (copy)`, wf.description, wf.category, wf.trigger_type, JSON.stringify(wf.trigger_config ?? {}), JSON.stringify(wf.conditions ?? []), JSON.stringify(wf.actions ?? []), wf.approval_gate, wf.max_retries, wf.timeout_seconds, c.get('auth').userId],
    );
    return ok(c, copy, {}, 201);
  });

  async function runWorkflow(c: any, id: string, payload: Record<string, any>) {
    const auth = c.get('auth');
    const wf = await row<WorkflowRecord>(`select * from workflows where id = $1`, [id]);
    if (!wf) throw ApiError.notFound('Workflow');
    if (wf.status === 'archived') throw ApiError.conflict('Archived workflows cannot be executed.', 'WORKFLOW_ARCHIVED');
    const result = await startWorkflowExecution(wf, { triggerType: 'manual', payload, triggeredBy: auth.userId, auth, c });
    await writeAudit(c, { action: 'automation.executions.start', entityType: 'workflows', entityId: id, module: 'automation', summary: `Manually started workflow "${wf.name}" (${result.status})`, after: result });
    return { ...result, workflow: { id: wf.id, name: wf.name, approval_gate: wf.approval_gate } };
  }

  app.post('/workflows/:id/run', requirePermission('automation.workflows.execute', 'automation.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await runWorkflow(c, idParam(c), body.payload ?? {}));
  });

  app.post('/workflows/:id/test', requirePermission('automation.workflows.update', 'automation.*'), async (c) => {
    const body = await jsonBody(c);
    const id = idParam(c);
    const wf = await row<WorkflowRecord>(`select * from workflows where id = $1`, [id]);
    if (!wf) throw ApiError.notFound('Workflow');
    const payload = body.payload ?? {};
    const context = await buildContext(String(wf.trigger_config?.entity ?? ''), payload);
    const execution = await row<{ id: string }>(
      `insert into workflow_executions (workflow_id, workflow_version, trigger_type, trigger_payload, triggered_by, status, context, started_at, retry_count)
       values ($1,$2,'manual',$3::jsonb,$4,'running',$5::jsonb,now(),0) returning id`,
      [wf.id, wf.version, JSON.stringify(payload), c.get('auth').userId, JSON.stringify({ ...context, __test_mode: true })],
    );
    const result = await executeExecution(wf, execution!.id, context, { triggerType: 'manual', payload, triggeredBy: c.get('auth').userId, auth: c.get('auth'), c, bypassApproval: true });
    const steps = await rows<any>(`select * from workflow_execution_steps where execution_id = $1 order by step_number asc`, [execution!.id]);
    return ok(c, { ...result, test_mode: true, steps, note: 'Test runs execute actions for real (they are not sandboxed). Approval gates are bypassed in test mode.' });
  });

  app.get('/executions/:id/full', requirePermission('automation.executions.read', 'automation.*'), async (c) => {
    const id = idParam(c);
    const execution = await row<any>(
      `select e.*, w.name as workflow_name, w.trigger_type, p.full_name as triggered_by_name from workflow_executions e
       join workflows w on w.id = e.workflow_id left join profiles p on p.id = e.triggered_by where e.id = $1`, [id],
    );
    if (!execution) throw ApiError.notFound('Workflow execution');
    const steps = await rows<any>(`select * from workflow_execution_steps where execution_id = $1 order by step_number asc`, [id]);
    const errors = await rows<any>(`select * from workflow_errors where execution_id = $1 order by created_at asc`, [id]);
    const approvals = await rows<any>(`select * from workflow_approvals where execution_id = $1 order by created_at asc`, [id]);
    return ok(c, { ...execution, steps, errors, approvals });
  });

  app.get('/approvals', requirePermission('automation.approvals.read', 'automation.*'), async (c) => {
    const list = await rows<any>(
      `select ap.*, w.name as workflow_name, p.full_name as requested_by_name, d.full_name as decided_by_name
       from workflow_approvals ap left join workflows w on w.id = ap.workflow_id
       left join profiles p on p.id = ap.requested_by left join profiles d on d.id = ap.decided_by
       order by ap.created_at desc limit 100`,
    );
    return ok(c, list);
  });

  app.post('/approvals/:id/decide', requirePermission('automation.approvals.decide', 'automation.*'), async (c) => {
    const body = await jsonBody(c);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    try {
      const updated = await decideWorkflowApproval(idParam(c), decision, body.notes ?? null, c.get('auth'), c);
      return ok(c, updated);
    } catch (err) {
      throw ApiError.conflict((err as Error).message, 'APPROVAL_DECISION_FAILED');
    }
  });

  // Manual scan of date/overdue triggers (staff can run it; the worker also runs it in the background).
  app.post('/scan', requirePermission('automation.workflows.execute', 'automation.*'), async (c) => {
    const dates = await processDateTriggers();
    const overdue = await processOverdueInvoices();
    return ok(c, { date_reached: dates.triggered, invoice_overdue: overdue.triggered });
  });

  mountResourceRoutes(app, 'automation');
  return app;
}
