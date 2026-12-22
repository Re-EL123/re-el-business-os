import { row, rows } from '../core/db.js';
import { env } from '../core/env.js';

export interface NotifyInput {
  userId?: string | null;
  fallbackRole?: string | null;
  category: string;
  title: string;
  body?: string | null;
  priority?: string;
  relatedType?: string | null;
  relatedId?: string | null;
  actionUrl?: string | null;
  createdBy?: string | null;
}

/** Resolve a user for a notification: explicit user first, then the first active user holding the fallback role, then any active administrator. */
export async function resolveRecipient(userId?: string | null, fallbackRole?: string | null): Promise<string | null> {
  if (userId) {
    const exists = await row<{ id: string }>(`select id from profiles where id = $1 and status = 'active'`, [userId]);
    if (exists) return exists.id;
  }
  if (fallbackRole) {
    const byRole = await row<{ id: string }>(
      `select p.id from profiles p
       join user_roles ur on ur.user_id = p.id
       join roles r on r.id = ur.role_id
       where r.name = $1 and p.status = 'active'
       order by p.created_at asc limit 1`,
      [fallbackRole],
    );
    if (byRole) return byRole.id;
  }
  const admin = await row<{ id: string }>(
    `select p.id from profiles p
     join user_roles ur on ur.user_id = p.id
     join roles r on r.id = ur.role_id
     where r.name in ('Super Administrator','Business Owner') and p.status = 'active'
     order by p.created_at asc limit 1`,
  );
  return admin?.id ?? null;
}

export async function createNotification(input: NotifyInput): Promise<string | null> {
  const userId = await resolveRecipient(input.userId, input.fallbackRole);
  if (!userId) return null;
  const created = await row<{ id: string }>(
    `insert into notifications (user_id, category, title, body, priority, related_type, related_id, action_url, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      userId, input.category, input.title.slice(0, 250), input.body ?? null, input.priority ?? 'normal',
      input.relatedType ?? null, input.relatedId ?? null, input.actionUrl ?? null, input.createdBy ?? null,
    ],
  );
  return created?.id ?? null;
}

export async function createActivity(input: {
  activityType?: string;
  subject: string;
  description?: string | null;
  actorId?: string | null;
  assignedTo?: string | null;
  dueAt?: string | null;
  priority?: string;
  contactId?: string | null;
  companyId?: string | null;
  leadId?: string | null;
  clientId?: string | null;
  opportunityId?: string | null;
  projectId?: string | null;
  invoiceId?: string | null;
  occurredAt?: string;
}): Promise<string | null> {
  const r = await row<{ id: string }>(
    `insert into activities (activity_type, subject, description, occurred_at, due_at, priority, contact_id, company_id, lead_id, client_id, opportunity_id, project_id, invoice_id, assigned_to, created_by)
     values ($1,$2,$3,coalesce($4, now()),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
    [
      input.activityType ?? 'system', input.subject.slice(0, 250), input.description ?? null, input.occurredAt ?? null,
      input.dueAt ?? null, input.priority ?? 'normal', input.contactId ?? null, input.companyId ?? null, input.leadId ?? null,
      input.clientId ?? null, input.opportunityId ?? null, input.projectId ?? null, input.invoiceId ?? null,
      input.assignedTo ?? input.actorId ?? null, input.actorId ?? null,
    ],
  );
  return r?.id ?? null;
}

/** Internal project that holds tasks not tied to a client project (e.g. lead follow-ups, renewals, reminders). */
export async function ensureInternalProject(createdBy?: string | null): Promise<{ id: string; project_manager_id: string | null }> {
  const existing = await row<{ id: string; project_manager_id: string | null }>(
    `select id, project_manager_id from projects where project_code = 'INTERNAL-OPS' limit 1`,
  );
  if (existing) return existing;
  const manager = await resolveRecipient(null, 'Operations Manager');
  const created = await row<{ id: string; project_manager_id: string | null }>(
    `insert into projects (project_code, name, description, project_status, priority, project_manager_id, start_date, budget, currency, progress, health, created_by)
     values ('INTERNAL-OPS', 'Internal Operations', 'Business follow-ups, reminders and internal tasks not tied to a client project.', 'In progress', 'normal', $1, current_date, 0, $2, 0, 'on_track', $3)
     on conflict (project_code) do update set updated_at = now()
     returning id, project_manager_id`,
    [manager, env('DEFAULT_CURRENCY', 'ZAR'), createdBy ?? null],
  );
  return created!;
}

export async function createTaskRecord(input: {
  projectId?: string | null;
  title: string;
  description?: string | null;
  priority?: string;
  dueDate?: string | null;
  assignedTo?: string | null;
  createdBy?: string | null;
  clientVisible?: boolean;
  estimatedHours?: number | null;
  status?: string;
}): Promise<string> {
  let projectId = input.projectId ?? null;
  if (!projectId) {
    const internal = await ensureInternalProject(input.createdBy);
    projectId = internal.id;
  }
  let assigned = input.assignedTo ?? null;
  if (!assigned) {
    const pm = await row<{ project_manager_id: string | null }>(`select project_manager_id from projects where id = $1`, [projectId]);
    assigned = pm?.project_manager_id ?? (await resolveRecipient(null, 'Operations Manager'));
  }
  const r = await row<{ id: string }>(
    `insert into tasks (project_id, title, description, assigned_to, priority, status, due_date, estimated_hours, completion_percent, position, created_by, client_visible)
     values ($1,$2,$3,$4,$5,$6,$7,$8,0,
       coalesce((select max(position) + 1 from tasks where project_id = $1), 1), $9, $10) returning id`,
    [
      projectId, input.title.slice(0, 250), input.description ?? null, assigned, input.priority ?? 'normal',
      input.status ?? 'To do', input.dueDate ?? null, input.estimatedHours ?? 0, input.createdBy ?? null, input.clientVisible ?? false,
    ],
  );
  return r!.id;
}

export async function activeUsersByRole(roleName: string, limit = 20): Promise<Array<{ id: string; email: string; full_name: string }>> {
  return rows(
    `select distinct p.id, p.email, p.full_name from profiles p
     join user_roles ur on ur.user_id = p.id join roles r on r.id = ur.role_id
     where r.name = $1 and p.status = 'active' limit $2`,
    [roleName, limit],
  );
}
