import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { round2, type Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { env } from '../core/env.js';
import { addDays, isoDate } from './finance-calc.js';
import { createTaskRecord } from './notify.js';
import { startWorkflowExecution, type WorkflowRecord } from './automation-engine.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

export async function createProject(auth: AuthContext, input: { name: string; description?: string | null; client_id?: string | null; company_id?: string | null; opportunity_id?: string | null; quotation_id?: string | null; project_manager_id?: string | null; priority?: string; start_date?: string; due_date?: string; budget?: number; currency?: string; project_template_id?: string | null }, c?: Ctx) {
  assertPerm(auth, 'projects.projects.create');
  if (!input.name?.trim()) throw ApiError.validation('Project name is required.', [{ field: 'name', message: 'Name is required.' }]);
  return withTransaction(async () => {
    let companyId = input.company_id ?? null;
    if (!companyId && input.client_id) {
      const client = await row<any>(`select company_id from clients where id = $1`, [input.client_id]);
      companyId = client?.company_id ?? null;
    }
    let template: any = null;
    if (input.project_template_id) {
      template = await row<any>(`select * from project_templates where id = $1`, [input.project_template_id]);
      if (!template) throw ApiError.validation('Project template not found.', [{ field: 'project_template_id', message: 'Template not found.' }]);
    }
    const pmId = input.project_manager_id || auth.userId;
    const start = input.start_date ? new Date(`${input.start_date}T00:00:00Z`) : new Date();
    const startDate = input.start_date || isoDate(start);
    const dueDate = input.due_date || isoDate(addDays(start, 30));
    const project = await row<any>(
      `insert into projects (name, description, client_id, company_id, opportunity_id, quotation_id, project_manager_id, project_status, priority, start_date, due_date, budget, currency, progress, health, template_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'In progress',$8,$9,$10,$11,$12,0,'on_track',$13,$14) returning *`,
      [input.name.trim(), input.description ?? null, input.client_id ?? null, companyId, input.opportunity_id ?? null, input.quotation_id ?? null, pmId, ['low', 'normal', 'high', 'urgent'].includes(input.priority ?? '') ? input.priority : 'normal', startDate, dueDate, Number(input.budget ?? 0), input.currency || env('DEFAULT_CURRENCY', 'ZAR'), template?.id ?? null, auth.userId],
    );
    await query(`insert into project_members (project_id, user_id, role, allocation_percent, created_by) values ($1,$2,'Project Manager',100,$3)`, [project.id, pmId, auth.userId]).catch(() => null);
    let tasksCreated = 0, milestonesCreated = 0, checklistItems = 0;
    if (template) {
      const templateTaskRows = await rows<any>(`select * from project_template_tasks where template_id = $1 order by position asc`, [template.id]);
      const taskDefs: any[] = templateTaskRows.length > 0
        ? templateTaskRows.map((t) => ({ title: t.title, description: t.description, priority: t.priority ?? 'normal', due_offset_days: t.due_offset_days ?? 0, estimated_hours: t.estimated_hours ?? null }))
        : (Array.isArray(template.default_tasks) ? template.default_tasks : []);
      for (const def of taskDefs) {
        await createTaskRecord({ projectId: project.id, title: String(def.title ?? 'Task'), description: def.description ?? null, priority: ['low', 'normal', 'high', 'urgent'].includes(def.priority) ? def.priority : 'normal', dueDate: isoDate(addDays(start, Number(def.due_offset_days ?? 0))), assignedTo: pmId, createdBy: auth.userId, estimatedHours: def.estimated_hours ?? null });
        tasksCreated++;
      }
      for (const [i, m] of (Array.isArray(template.default_milestones) ? template.default_milestones : []).entries()) {
        await query(`insert into milestones (project_id, name, description, due_date, completion_criteria, billing_trigger, billing_amount, status, position, approval_required, client_visible, created_by) values ($1,$2,$3,$4,$5,$6,$7,'pending',$8,true,true,$9)`, [project.id, String(m.name ?? `Milestone ${i + 1}`), m.description ?? null, isoDate(addDays(start, Number(m.due_offset_days ?? 0))), m.completion_criteria ?? null, m.billing_trigger ?? null, m.billing_amount ?? null, i + 1, auth.userId]);
        milestonesCreated++;
      }
      const checklistDefs: any[] = Array.isArray(template.default_checklist) ? template.default_checklist : [];
      if (checklistDefs.length > 0) {
        const checklist = await row<any>(`insert into project_checklists (project_id, title, template_id, created_by) values ($1,'Delivery QA checklist',$2,$3) returning *`, [project.id, template.id, auth.userId]);
        for (const [i, item] of checklistDefs.entries()) {
          await query(`insert into project_checklist_items (checklist_id, title, category, position, is_required, is_completed, created_by) values ($1,$2,$3,$4,true,false,$5)`, [checklist.id, String(item.title ?? `Item ${i + 1}`), item.category ?? 'quality', i + 1, auth.userId]);
          checklistItems++;
        }
      }
    }
    await query(`insert into project_status_history (project_id, from_status, to_status, changed_by, note) values ($1,null,'In progress',$2,'Project created')`, [project.id, auth.userId]).catch(() => null);
    await writeAudit(c, { action: 'projects.projects.create', entityType: 'projects', entityId: project.id, module: 'projects', summary: `Created project ${project.project_code} — ${project.name}`, after: project });
    return { ...project, tasks_created: tasksCreated, milestones_created: milestonesCreated, checklist_items: checklistItems };
  });
}

export async function recalcProjectProgress(projectId: string): Promise<number> {
  const stats = await row<any>(
    `select count(*)::int as total,
            count(*) filter (where status = 'Completed')::int as completed,
            coalesce(avg(case when status = 'Completed' then 100 else coalesce(completion_percent, 0) end), 0) as avg_progress
     from tasks where project_id = $1 and deleted_at is null and status <> 'Cancelled'`,
    [projectId],
  );
  const total = Number(stats?.total ?? 0);
  const progress = total > 0 ? Math.round(Number(stats?.avg_progress ?? 0)) : 0;
  await query(`update projects set progress = $2 where id = $1 and deleted_at is null`, [projectId, progress]);
  return progress;
}

export async function updateTaskStatus(auth: AuthContext, taskId: string, status: string, c?: Ctx) {
  assertPerm(auth, 'projects.tasks.update');
  const allowed = ['Backlog', 'To do', 'In progress', 'Blocked', 'In review', 'Completed', 'Cancelled'];
  if (!allowed.includes(status)) throw ApiError.validation('Invalid task status.', [{ field: 'status', message: `Choose one of: ${allowed.join(', ')}.` }]);
  return withTransaction(async () => {
    const task = await row<any>(`select * from tasks where id = $1 and deleted_at is null for update`, [taskId]);
    if (!task) throw ApiError.notFound('Task');
    const completion = status === 'Completed' ? 100 : (status === 'To do' || status === 'Backlog') ? 0 : Number(task.completion_percent ?? 0);
    const updated = await row<any>(
      `update tasks set status = $2, completion_percent = $3, completed_at = case when $2 = 'Completed' then coalesce(completed_at, now()) else null end where id = $1 returning *`,
      [taskId, status, completion],
    );
    const progress = await recalcProjectProgress(task.project_id);
    await writeAudit(c, { action: 'projects.tasks.status', entityType: 'tasks', entityId: taskId, module: 'projects', summary: `Task "${task.title}" moved to ${status}`, before: { status: task.status }, after: { status } });
    return { task: updated, project_progress: progress };
  });
}

export async function setTaskProgress(auth: AuthContext, taskId: string, percent: number, c?: Ctx) {
  assertPerm(auth, 'projects.tasks.update');
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw ApiError.validation('Completion percent must be between 0 and 100.', [{ field: 'completion_percent', message: 'Enter a value between 0 and 100.' }]);
  const task = await row<any>(`select * from tasks where id = $1 and deleted_at is null`, [taskId]);
  if (!task) throw ApiError.notFound('Task');
  const status = percent >= 100 ? 'Completed' : (['Completed'].includes(task.status) ? 'In progress' : task.status);
  const updated = await row<any>(
    `update tasks set completion_percent = $2, status = $3, completed_at = case when $3 = 'Completed' then coalesce(completed_at, now()) else null end where id = $1 returning *`,
    [taskId, Math.round(percent), status],
  );
  const progress = await recalcProjectProgress(task.project_id);
  await writeAudit(c, { action: 'projects.tasks.progress', entityType: 'tasks', entityId: taskId, module: 'projects', summary: `Task "${task.title}" progress set to ${percent}%` });
  return { task: updated, project_progress: progress };
}

/** Called after project updates to fire status_changed automation when project_status changes. */
export async function emitProjectStatusChange(before: any, after: any, auth: AuthContext, c?: Ctx) {
  if (!before || !after || before.project_status === after.project_status) return;
  try {
    const wfs = await rows<WorkflowRecord>(`select * from workflows where status = 'active' and trigger_type = 'status_changed' and (trigger_config->>'entity') = 'projects' and (trigger_config->>'field') = 'project_status' and (trigger_config->>'to') = $1`, [after.project_status]);
    for (const wf of wfs) {
      await startWorkflowExecution(wf, { triggerType: 'status_changed', payload: after, triggeredBy: auth.userId, auth, c, idempotencyKey: `project_status:${wf.id}:${after.id}:${after.project_status}` });
    }
  } catch (err) {
    console.error('[projects] status automation failed', (err as Error).message);
  }
}

export async function projectOverview(id: string, clientIds?: string[]) {
  const project = await row<any>(
    `select p.*, co.name as company_name, c.client_number, c.billing_email,
            trim(coalesce(ct.first_name,'') || ' ' || coalesce(ct.last_name,'')) as contact_name,
            u.full_name as project_manager_name, t.name as template_name, o.title as opportunity_title
     from projects p left join companies co on co.id = p.company_id left join clients c on c.id = p.client_id
     left join contacts ct on ct.id = c.primary_contact_id left join profiles u on u.id = p.project_manager_id
     left join project_templates t on t.id = p.template_id left join opportunities o on o.id = p.opportunity_id
     where p.id = $1 and p.deleted_at is null`,
    [id],
  );
  if (!project) throw ApiError.notFound('Project');
  if (clientIds && (!project.company_id || !clientIds.includes(project.company_id))) throw ApiError.notFound('Project');
  const visible = clientIds ? 'and client_visible = true' : '';
  const tasks = await rows<any>(`select t.*, u.full_name as assignee_name from tasks t left join profiles u on u.id = t.assigned_to where t.project_id = $1 and t.deleted_at is null ${visible} order by t.position asc, t.created_at asc`, [id]);
  const milestones = await rows<any>(`select * from milestones where project_id = $1 ${visible} order by position asc, due_date asc`, [id]);
  const deliverables = await rows<any>(`select * from deliverables where project_id = $1 ${visible} order by due_date asc nulls last, created_at asc`, [id]);
  const members = await rows<any>(`select pm.*, u.full_name, u.email, u.job_title from project_members pm left join profiles u on u.id = pm.user_id where pm.project_id = $1 order by pm.created_at asc`, [id]);
  const checklists = clientIds ? [] : await rows<any>(`select * from project_checklists where project_id = $1`, [id]);
  const checklistItems = checklists.length > 0 ? await rows<any>(`select * from project_checklist_items where checklist_id = any($1::uuid[]) order by position asc`, [checklists.map((c) => c.id)]) : [];
  const time = await row<any>(`select coalesce(sum(duration_minutes),0)::int as minutes, coalesce(sum(case when billable then round(duration_minutes / 60.0 * coalesce(hourly_rate, 0), 2) else 0 end),0) as billable_value from time_entries where project_id = $1`, [id]);
  const invoices = clientIds ? [] : await rows<any>(`select id, invoice_number, status, grand_total, balance_due, currency, issue_date, due_date from invoices where project_id = $1 and deleted_at is null order by created_at desc`, [id]);
  const quality = clientIds ? [] : await rows<any>(`select * from quality_reviews where project_id = $1 order by created_at desc`, [id]);
  const statusHistory = clientIds ? [] : await rows<any>(`select * from project_status_history where project_id = $1 order by created_at desc limit 20`, [id]).catch(() => []);
  return { ...project, tasks, milestones, deliverables, members, checklists: checklists.map((c) => ({ ...c, items: checklistItems.filter((i) => i.checklist_id === c.id) })), time_minutes: Number(time?.minutes ?? 0), billable_value: Number(time?.billable_value ?? 0), invoices, quality_reviews: quality, status_history: statusHistory };
}

export async function projectsDashboard() {
  const stats = await rows<any>(`select project_status, count(*)::int as count from projects where deleted_at is null group by 1 order by 1`);
  const taskStats = await rows<any>(
    `select status, count(*)::int as count from tasks t where deleted_at is null and exists (select 1 from projects p where p.id = t.project_id and p.deleted_at is null) group by 1 order by 1`,
  );
  const overdue = await row<any>(`select count(*)::int as count from tasks t join projects p on p.id = t.project_id where t.deleted_at is null and p.deleted_at is null and t.due_date < current_date and t.status not in ('Completed','Cancelled')`);
  const active = await rows<any>(
    `select p.id, p.project_code, p.name, p.project_status, p.progress, p.due_date, p.health, p.budget, co.name as company_name, u.full_name as project_manager_name
     from projects p left join companies co on co.id = p.company_id left join profiles u on u.id = p.project_manager_id
     where p.deleted_at is null and p.project_status not in ('Completed','Cancelled') order by p.due_date asc nulls last limit 12`,
  );
  const workload = await rows<any>(
    `select u.id, u.full_name, count(t.id)::int as open_tasks, coalesce(sum(t.estimated_hours),0) as estimated_hours
     from profiles u join tasks t on t.assigned_to = u.id and t.deleted_at is null and t.status not in ('Completed','Cancelled')
     where u.status = 'active' group by u.id, u.full_name order by open_tasks desc limit 12`,
  );
  const upcomingMilestones = await rows<any>(
    `select m.id, m.name, m.due_date, m.status, p.name as project_name, p.id as project_id from milestones m join projects p on p.id = m.project_id
     where m.status in ('pending','in_progress') and p.deleted_at is null and m.due_date is not null order by m.due_date asc limit 10`,
  );
  return {
    projectsByStatus: stats.map((s) => ({ status: s.project_status, count: s.count })), activeProjects: active,
    tasksByStatus: taskStats.map((s) => ({ status: s.status, count: s.count })), overdueTasks: Number(overdue?.count ?? 0),
    workload: workload.map((w) => ({ id: w.id, full_name: w.full_name, open_tasks: w.open_tasks, estimated_hours: Number(w.estimated_hours) })), upcomingMilestones,
  };
}
