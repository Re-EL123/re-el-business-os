import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows, query } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';

export function createHrRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('hr.employees.read', 'hr.leave.read', 'hr.timesheets.read', 'hr.*'), async (c) => {
    const headcount = await row<any>(
      `select count(*) filter (where status = 'active')::int as active, count(*)::int as total,
              count(*) filter (where employment_type = 'contract')::int as contractors,
              coalesce(sum(monthly_cost), 0) as payroll_total
       from employees where deleted_at is null`,
    );
    const byDepartment = await rows<any>(`select coalesce(department, 'Unassigned') as department, count(*)::int as count from employees where deleted_at is null and status = 'active' group by 1 order by count desc`);
    const pendingLeave = await rows<any>(
      `select lr.id, lr.start_date, lr.end_date, lr.days, lr.reason, lr.status, lr.created_at, lt.name as leave_type, p.full_name
       from leave_requests lr left join leave_types lt on lt.id = lr.leave_type_id left join profiles p on p.id = lr.user_id
       where lr.status = 'pending' order by lr.start_date asc limit 50`,
    );
    const onLeaveNow = await rows<any>(
      `select lr.id, p.full_name, lt.name as leave_type, lr.start_date, lr.end_date from leave_requests lr
       left join profiles p on p.id = lr.user_id left join leave_types lt on lt.id = lr.leave_type_id
       where lr.status = 'approved' and current_date between lr.start_date and lr.end_date`,
    );
    const openTimesheets = await row<any>(`select count(*) filter (where status = 'submitted')::int as submitted, count(*) filter (where status = 'draft')::int as drafts, coalesce(sum(total_hours) filter (where status = 'submitted'), 0) as submitted_hours from timesheets`);
    const expiring = await rows<any>(
      `select id, first_name, last_name, position, end_date from employees
       where deleted_at is null and end_date is not null and end_date <= current_date + 60 order by end_date asc limit 10`,
    );
    return ok(c, {
      headcount: { active: headcount?.active ?? 0, total: headcount?.total ?? 0, contractors: headcount?.contractors ?? 0, monthlyCost: Number(headcount?.payroll_total ?? 0) },
      byDepartment, pendingLeave, onLeaveNow,
      timesheets: { submitted: openTimesheets?.submitted ?? 0, drafts: openTimesheets?.drafts ?? 0, submittedHours: Number(openTimesheets?.submitted_hours ?? 0) },
      contractsExpiring: expiring,
    });
  });

  // ----- Leave approvals -----
  app.post('/leave-requests/:id/decide', requirePermission('hr.leave.update', 'hr.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    const notes = body.notes ? String(body.notes) : null;
    const request = await row<any>(`select * from leave_requests where id = $1`, [id]);
    if (!request) throw ApiError.notFound('Leave request');
    if (request.status !== 'pending') throw ApiError.conflict(`This leave request is already ${request.status}.`, 'LEAVE_ALREADY_DECIDED');
    const updated = await row<any>(
      `update leave_requests set status = $2, approved_by = $3, approved_at = now(), decision_notes = $4 where id = $1 returning *`,
      [id, decision, c.get('auth').userId, notes],
    );
    await writeAudit(c, { action: `hr.leave.${decision}`, entityType: 'leave_requests', entityId: id, module: 'hr', summary: `${decision === 'approved' ? 'Approved' : 'Rejected'} leave request for ${request.days} day(s)`, before: { status: request.status }, after: { status: decision, notes } });
    return ok(c, updated);
  });

  // ----- Timesheet approvals -----
  app.post('/timesheets/:id/decide', requirePermission('hr.timesheets.update', 'hr.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    const sheet = await row<any>(`select * from timesheets where id = $1`, [id]);
    if (!sheet) throw ApiError.notFound('Timesheet');
    if (sheet.status !== 'submitted') throw ApiError.conflict(`Only submitted timesheets can be decided (current: ${sheet.status}).`, 'TIMESHEET_NOT_SUBMITTED');
    const updated = await row<any>(`update timesheets set status = $2, approved_by = $3, approved_at = now(), notes = coalesce($4, notes) where id = $1 returning *`, [id, decision, c.get('auth').userId, body.notes ?? null]);
    await writeAudit(c, { action: `hr.timesheets.${decision}`, entityType: 'timesheets', entityId: id, module: 'hr', summary: `${decision === 'approved' ? 'Approved' : 'Rejected'} timesheet for week starting ${sheet.week_start}`, before: { status: sheet.status }, after: { status: decision } });
    return ok(c, updated);
  });

  app.get('/employees/directory', requirePermission('hr.employees.read', 'hr.*'), async (c) => {
    const list = await rows<any>(
      `select e.id, e.employee_number, e.first_name, e.last_name, e.email, e.phone, e.position, e.department, e.employment_type,
              e.status, e.start_date, p.full_name as profile_name, p.avatar_url
       from employees e left join profiles p on p.id = e.profile_id where e.deleted_at is null order by e.department asc, e.last_name asc`,
    );
    return ok(c, list);
  });

  mountResourceRoutes(app, 'hr');
  return app;
}
