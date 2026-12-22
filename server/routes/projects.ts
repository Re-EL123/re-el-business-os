import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import { createProject, updateTaskStatus, setTaskProgress, projectOverview, projectsDashboard } from '../services/projects-service.js';

export function createProjectsRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('projects.projects.read', 'projects.tasks.read', 'projects.*'), async (c) => ok(c, await projectsDashboard()));

  app.post('/projects', requirePermission('projects.projects.create', 'projects.*'), async (c) => {
    const body = await jsonBody(c);
    const created = await createProject(c.get('auth'), body as any, c);
    return ok(c, created, {}, 201);
  });

  app.get('/projects/:id/overview', requirePermission('projects.projects.read', 'projects.*'), async (c) => ok(c, await projectOverview(idParam(c))));

  app.post('/tasks/:id/status', requirePermission('projects.tasks.update', 'projects.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await updateTaskStatus(c.get('auth'), idParam(c), String(body.status ?? ''), c));
  });

  app.post('/tasks/:id/progress', requirePermission('projects.tasks.update', 'projects.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await setTaskProgress(c.get('auth'), idParam(c), Number(body.completion_percent ?? body.percent ?? -1), c));
  });

  app.post('/checklist-items/:id/toggle', requirePermission('projects.qa.update', 'projects.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const item = await row<any>(`select * from project_checklist_items where id = $1`, [id]);
    if (!item) throw ApiError.notFound('Checklist item');
    const next = typeof body.is_completed === 'boolean' ? body.is_completed : !item.is_completed;
    const updated = await row<any>(
      `update project_checklist_items set is_completed = $2, completed_at = case when $2 then now() else null end, completed_by = case when $2 then $3 else null end where id = $1 returning *`,
      [id, next, c.get('auth').userId],
    );
    await writeAudit(c, { action: 'projects.qa.checklist_toggle', entityType: 'project_checklist_items', entityId: id, module: 'projects', summary: `Checklist item "${item.title}" marked ${next ? 'complete' : 'incomplete'}` });
    return ok(c, updated);
  });

  // Time entries: start/stop timer helper (creates a time entry via generic resource is also possible).
  app.post('/tasks/:id/timer/stop', requirePermission('projects.time.update', 'projects.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const entry = await row<any>(`select * from time_entries where id = $1`, [String(body.time_entry_id ?? '')]);
    if (!entry) throw ApiError.notFound('Time entry');
    if (entry.user_id !== c.get('auth').userId && !c.get('auth').permissions.includes('*')) throw ApiError.forbidden('You can only stop your own timer.');
    const endedAt = new Date();
    const startedAt = entry.start_time ? new Date(entry.start_time) : endedAt;
    const minutes = Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 60000));
    const updated = await row<any>(`update time_entries set end_time = $2, duration_minutes = $3, task_id = coalesce(task_id, $4) where id = $1 returning *`, [entry.id, endedAt.toISOString(), minutes, id]);
    return ok(c, updated);
  });

  app.get('/my-work', async (c) => {
    const auth = c.get('auth');
    const tasks = await rows<any>(
      `select t.id, t.title, t.status, t.priority, t.due_date, t.completion_percent, t.project_id, p.name as project_name, p.project_code
       from tasks t join projects p on p.id = t.project_id
       where t.assigned_to = $1 and t.deleted_at is null and p.deleted_at is null and t.status not in ('Completed','Cancelled')
       order by t.due_date asc nulls last limit 50`, [auth.userId],
    );
    const projects = await rows<any>(
      `select distinct p.id, p.project_code, p.name, p.project_status, p.progress, p.due_date, p.health
       from projects p left join project_members pm on pm.project_id = p.id
       where p.deleted_at is null and (p.project_manager_id = $1 or pm.user_id = $1) and p.project_status not in ('Completed','Cancelled')
       order by p.due_date asc nulls last limit 25`, [auth.userId],
    );
    return ok(c, { tasks, projects });
  });

  mountResourceRoutes(app, 'projects');
  return app;
}
