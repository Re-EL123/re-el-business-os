import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit, recordSystemEvent } from '../core/audit.js';
import { hasPermission, supabaseInvite, supabaseAdminUpdateUser } from '../core/auth.js';
import { authMode, env, isProduction } from '../core/env.js';
import type { AuthContext } from '../core/types.js';
import type { Ctx } from '../core/http.js';
import { tableConfig, MODULE_LABELS } from '../resources/registry.js';
import { createResource, clearMetaCache } from './resource-service.js';
import { emailProviderStatus, testEmailProvider } from '../integrations/email.js';
import { storageStatus, testStorage } from '../integrations/storage.js';
import { aiStatus } from '../integrations/ai.js';
import { calendarStatus, analyticsStatus } from '../integrations/calendar.js';
import { paymentsStatus } from '../integrations/payments.js';
import { whatsappStatus } from '../integrations/whatsapp.js';
import { enqueueJob, processJobs, ensurePeriodicJobs, listJobTypes } from '../jobs/processor.js';
import { financeDashboard, agedReceivables, profitAndLoss, vatReport } from './finance-service.js';
import { salesDashboard } from './sales-service.js';
import { crmDashboard } from './crm-service.js';
import { projectsDashboard } from './projects-service.js';
import { marketingDashboard } from './marketing-service.js';
import { outreachDashboard } from './outreach-service.js';
import { operationsDashboard } from './operations-service.js';
import { aiDashboard } from './ai-service.js';
import { communicationsDashboard } from './communications-service.js';
import { unreadNotificationCount } from './communications-service.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

// ---------------------------------------------------------------------------
// Health & bootstrap metadata
// ---------------------------------------------------------------------------
export async function systemHealth() {
  const started = Date.now();
  let dbOk = false;
  let migrationInfo: { applied: number; latest: string | null } = { applied: 0, latest: null };
  let dbError: string | null = null;
  try {
    const m = await rows<{ name: string }>(`select name from schema_migrations order by name`);
    migrationInfo = { applied: m.length, latest: m.length ? m[m.length - 1].name : null };
    await row('select 1 as ok');
    dbOk = true;
  } catch (err) {
    dbError = (err as Error).message;
  }
  return {
    status: dbOk ? 'ok' : 'degraded',
    app: 'Re-EL Business OS',
    version: env('APP_VERSION', '1.0.0'),
    time: new Date().toISOString(),
    response_ms: Date.now() - started,
    environment: env('NODE_ENV', 'development'),
    runtime: env('VERCEL') ? 'vercel' : 'node',
    auth_mode: authMode(),
    local_auth_allowed: authMode() === 'local' && !isProduction(),
    database: { ok: dbOk, migrations_applied: migrationInfo.applied, latest_migration: migrationInfo.latest, error: dbError },
    integrations: integrationStatusSummary(),
  };
}

export function integrationStatusSummary() {
  const email = emailProviderStatus();
  const storage = storageStatus();
  const ai = aiStatus();
  const calendar = calendarStatus();
  const analytics = analyticsStatus();
  const payments = paymentsStatus();
  const whatsapp = whatsappStatus();
  const supabase = {
    configured: Boolean(env('SUPABASE_URL') && env('SUPABASE_ANON_KEY')),
    missing: [...(!env('SUPABASE_URL') ? ['SUPABASE_URL'] : []), ...(!env('SUPABASE_ANON_KEY') ? ['SUPABASE_ANON_KEY'] : [])],
  };
  const github = { configured: Boolean(env('GITHUB_TOKEN')), missing: env('GITHUB_TOKEN') ? [] : ['GITHUB_TOKEN'] };
  return {
    supabase,
    cloudflare_r2: { configured: storage.configured && storage.driver === 'r2', driver: storage.driver, missing: storage.missing },
    email: { configured: email.configured, provider: email.provider, from_address: email.fromAddress, missing: email.missing },
    reel_mailer: { configured: Boolean(env('REEL_MAILER_URL') && env('REEL_MAILER_API_KEY')), missing: [...(!env('REEL_MAILER_URL') ? ['REEL_MAILER_URL'] : []), ...(!env('REEL_MAILER_API_KEY') ? ['REEL_MAILER_API_KEY'] : [])] },
    resend: { configured: Boolean(env('RESEND_API_KEY')), missing: env('RESEND_API_KEY') ? [] : ['RESEND_API_KEY'] },
    whatsapp: { configured: whatsapp.configured, missing: whatsapp.missing },
    google_calendar: calendar,
    google_analytics: { configured: analytics.configured, missing: analytics.missing },
    payfast: payments.payfast,
    yoco: payments.yoco,
    github,
    ai: { configured: ai.configured, provider: ai.provider, model: ai.model, available: ai.availableProviders, missing: ai.missing },
  };
}

export async function systemBootstrap(auth: AuthContext) {
  const profile = await row<any>(`select id, email, full_name, display_name, avatar_url, phone, job_title, department, timezone, locale, employment_type, status from profiles where id = $1`, [auth.userId]);
  const prefs = await row<any>(`select * from user_preferences where user_id = $1`, [auth.userId]);
  const org = await row<any>(`select * from organisations order by created_at asc limit 1`);
  const unread = await unreadNotificationCount(auth);
  const modules = Object.entries(MODULE_LABELS).filter(([key]) => key !== 'portal').map(([key, label]) => ({ key, label }));
  return {
    user: auth,
    profile,
    preferences: prefs ?? { theme: 'light', density: 'comfortable', sidebar_collapsed: false, pinned_favourites: [], notification_preferences: {} },
    organisation: org,
    unread_notifications: unread,
    modules,
    features: {
      email_configured: emailProviderStatus().configured,
      storage_driver: storageStatus().driver,
      ai_configured: aiStatus().configured,
      calendar_configured: calendarStatus().configured,
      payments: paymentsStatus(),
      whatsapp_configured: whatsappStatus().configured,
      auth_mode: authMode(),
    },
  };
}

// ---------------------------------------------------------------------------
// Users & access administration
// ---------------------------------------------------------------------------
export async function listUsers() {
  const users = await rows<any>(
    `select p.id, p.email, p.full_name, p.display_name, p.phone, p.job_title, p.department, p.timezone, p.employment_type, p.status, p.last_seen_at, p.created_at, p.updated_at,
            coalesce((select json_agg(json_build_object('id', r.id, 'name', r.name) order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = p.id), '[]'::json) as roles,
            coalesce((select json_agg(json_build_object('id', cu.id, 'company_id', cu.company_id, 'company_name', co.name, 'portal_role', cu.portal_role, 'is_active', cu.is_active) order by co.name) from client_users cu left join companies co on co.id = cu.company_id where cu.profile_id = p.id), '[]'::json) as portal_access
     from profiles p order by p.created_at asc`,
  );
  return users;
}

export async function inviteUser(auth: AuthContext, input: { email: string; full_name?: string; role_id?: string | null; client_company_id?: string | null; portal_role?: string }, c?: Ctx) {
  assertPerm(auth, 'system.users.create');
  const email = String(input.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw ApiError.validation('Enter a valid email address.', [{ field: 'email', message: 'Invalid email address.' }]);
  const existing = await row<any>(`select id from profiles where lower(email) = $1`, [email]);
  if (existing) throw ApiError.conflict('A user with this email address already exists.', 'USER_EXISTS');
  let roleId = input.role_id ?? null;
  if (!roleId && input.client_company_id) {
    const clientRole = await row<{ id: string }>(`select id from roles where name = 'Client'`);
    roleId = clientRole?.id ?? null;
  }
  if (roleId) {
    const role = await row(`select id from roles where id = $1`, [roleId]);
    if (!role) throw ApiError.validation('The selected role does not exist.', [{ field: 'role_id', message: 'Role not found.' }]);
  }
  if (input.client_company_id) {
    const comp = await row(`select id from companies where id = $1`, [input.client_company_id]);
    if (!comp) throw ApiError.validation('The selected client company does not exist.', [{ field: 'client_company_id', message: 'Company not found.' }]);
  }
  const mode = authMode();
  let userId: string;
  let delivery: string;
  if (mode === 'supabase') {
    const invited = await supabaseInvite(email, `${env('APP_URL', '').replace(/\/$/, '')}/login`, { full_name: input.full_name ?? email.split('@')[0], role_id: roleId ?? undefined });
    userId = invited.id;
    await query(
      `insert into profiles (id, email, full_name, employment_type, status) values ($1,$2,$3,$4,'invited')
       on conflict (id) do update set email = excluded.email, full_name = coalesce(profiles.full_name, excluded.full_name), updated_at = now()`,
      [userId, email, input.full_name ?? email.split('@')[0], input.client_company_id ? 'client' : 'employee'],
    );
    delivery = 'Invitation email sent via Supabase Auth.';
  } else {
    userId = crypto.randomUUID();
    await query(
      `insert into profiles (id, email, full_name, employment_type, status) values ($1,$2,$3,$4,'active')`,
      [userId, email, input.full_name ?? email.split('@')[0], input.client_company_id ? 'client' : 'employee'],
    );
    delivery = 'Local development mode: profile created and immediately usable for local email sign-in. No invitation email was sent.';
  }
  if (roleId) {
    await query(`insert into user_roles (user_id, role_id, assigned_by) values ($1,$2,$3) on conflict do nothing`, [userId, roleId, auth.userId]);
  }
  await query(`insert into user_preferences (user_id) values ($1) on conflict do nothing`, [userId]);
  if (input.client_company_id) {
    await linkClientUser(auth, { profile_id: userId, company_id: input.client_company_id, portal_role: input.portal_role ?? 'member' }, c, { skipAudit: true });
  }
  const profile = await row<any>(`select * from profiles where id = $1`, [userId]);
  await writeAudit(c, { action: 'system.users.invite', entityType: 'profiles', entityId: userId, module: 'system', summary: `Invited ${email}`, after: { email, role_id: roleId, client_company_id: input.client_company_id ?? null } });
  return { user: profile, delivery };
}

export async function updateUser(auth: AuthContext, id: string, input: { full_name?: string; display_name?: string | null; phone?: string | null; job_title?: string | null; department?: string | null; timezone?: string; employment_type?: string; status?: string }, c?: Ctx) {
  if (id === auth.userId && input.status && input.status !== 'active') throw ApiError.badRequest('CANNOT_SUSPEND_SELF', 'You cannot change your own account status.');
  assertPerm(auth, 'system.users.update');
  const before = await row<any>(`select * from profiles where id = $1`, [id]);
  if (!before) throw ApiError.notFound('User');
  if (input.status && ['suspended', 'archived'].includes(input.status) && ['Super Administrator', 'Business Owner'].includes(before.employment_type === 'owner' ? 'Business Owner' : '')) {
    const owners = await row<any>(`select count(*)::int as count from profiles where employment_type = 'owner' and status = 'active' and id <> $1`, [id]);
    if ((owners?.count ?? 0) === 0) throw ApiError.conflict('At least one active business owner account must remain.', 'LAST_OWNER');
  }
  if (input.employment_type && !['owner', 'employee', 'contractor', 'client', 'partner'].includes(input.employment_type)) throw ApiError.validation('Invalid employment type.', [{ field: 'employment_type', message: 'Invalid value.' }]);
  if (input.status && !['active', 'invited', 'suspended', 'archived'].includes(input.status)) throw ApiError.validation('Invalid status.', [{ field: 'status', message: 'Invalid value.' }]);
  const updated = await row<any>(
    `update profiles set full_name = coalesce($2, full_name), display_name = coalesce($3, display_name), phone = coalesce($4, phone), job_title = coalesce($5, job_title),
       department = coalesce($6, department), timezone = coalesce($7, timezone), employment_type = coalesce($8, employment_type), status = coalesce($9, status)
     where id = $1 returning id, email, full_name, display_name, phone, job_title, department, timezone, employment_type, status, updated_at`,
    [id, input.full_name?.trim() || null, input.display_name === undefined ? null : input.display_name, input.phone === undefined ? null : input.phone, input.job_title === undefined ? null : input.job_title, input.department === undefined ? null : input.department, input.timezone?.trim() || null, input.employment_type ?? null, input.status ?? null],
  );
  if (input.status && ['suspended', 'archived'].includes(input.status)) {
    await query(`update sessions set revoked_at = now() where user_id = $1 and revoked_at is null`, [id]);
  }
  await writeAudit(c, { action: 'system.users.update', entityType: 'profiles', entityId: id, module: 'system', summary: `Updated user ${before.email}`, before: { status: before.status, employment_type: before.employment_type }, after: updated });
  return updated;
}

export async function setUserRoles(auth: AuthContext, userId: string, roleIds: string[], c?: Ctx) {
  assertPerm(auth, 'system.users.update');
  if (!Array.isArray(roleIds)) throw ApiError.validation('role_ids must be an array.', [{ field: 'role_ids', message: 'Provide a list of role ids.' }]);
  return withTransaction(async () => {
    const user = await row<any>(`select id, email from profiles where id = $1 for update`, [userId]);
    if (!user) throw ApiError.notFound('User');
    const beforeRoles = await rows<any>(`select role_id from user_roles where user_id = $1`, [userId]);
    if (roleIds.length > 0) {
      const found = await rows<any>(`select id from roles where id = any($1)`, [roleIds]);
      if (found.length !== new Set(roleIds).size) throw ApiError.validation('One or more roles do not exist.', [{ field: 'role_ids', message: 'Unknown role id.' }]);
    }
    await query(`delete from user_roles where user_id = $1`, [userId]);
    for (const rid of new Set(roleIds)) {
      await query(`insert into user_roles (user_id, role_id, assigned_by) values ($1,$2,$3) on conflict do nothing`, [userId, rid, auth.userId]);
    }
    // Never allow the platform to lose its last Super Administrator.
    const supers = await row<any>(
      `select count(distinct ur.user_id)::int as count from user_roles ur join roles r on r.id = ur.role_id join profiles p on p.id = ur.user_id where r.name = 'Super Administrator' and p.status = 'active'`,
    );
    if ((supers?.count ?? 0) === 0) throw ApiError.conflict('At least one active Super Administrator must remain.', 'LAST_SUPER_ADMIN');
    await writeAudit(c, { action: 'system.users.roles', entityType: 'user_roles', entityId: userId, module: 'system', summary: `Updated roles for ${user.email}`, before: { roles: beforeRoles.map((r) => r.role_id) }, after: { roles: roleIds } });
    return { user_id: userId, roles: roleIds };
  });
}

export async function linkClientUser(auth: AuthContext, input: { profile_id?: string; email?: string; company_id: string; client_id?: string | null; portal_role?: string }, c?: Ctx, opts: { skipAudit?: boolean } = {}) {
  if (!opts.skipAudit) assertPerm(auth, 'system.clients.create');
  const portalRole = ['owner', 'admin', 'member', 'finance', 'viewer'].includes(String(input.portal_role)) ? String(input.portal_role) : 'member';
  let profileId = input.profile_id ?? null;
  if (!profileId && input.email) {
    const p = await row<{ id: string }>(`select id from profiles where lower(email) = lower($1)`, [input.email]);
    if (!p) throw ApiError.notFound('User profile', 'USER_NOT_FOUND');
    profileId = p.id;
  }
  if (!profileId) throw ApiError.validation('A profile_id or email is required.', [{ field: 'profile_id', message: 'Select a user.' }]);
  const company = await row<any>(`select id, name from companies where id = $1`, [input.company_id]);
  if (!company) throw ApiError.notFound('Company');
  let clientId = input.client_id ?? null;
  if (!clientId) {
    const client = await row<{ id: string }>(`select id from clients where company_id = $1 and deleted_at is null order by created_at asc limit 1`, [input.company_id]);
    clientId = client?.id ?? null;
  }
  const existing = await row<any>(`select * from client_users where profile_id = $1 and company_id = $2`, [profileId, input.company_id]);
  let link: any;
  if (existing) {
    link = await row<any>(`update client_users set portal_role = $2, client_id = coalesce($3, client_id), is_active = true where id = $1 returning *`, [existing.id, portalRole, clientId]);
  } else {
    link = await row<any>(`insert into client_users (profile_id, company_id, client_id, portal_role, is_active, invited_by) values ($1,$2,$3,$4,true,$5) returning *`, [profileId, input.company_id, clientId, portalRole, auth.userId]);
  }
  const clientRole = await row<{ id: string }>(`select id from roles where name = 'Client'`);
  if (clientRole) await query(`insert into user_roles (user_id, role_id, assigned_by) values ($1,$2,$3) on conflict do nothing`, [profileId, clientRole.id, auth.userId]);
  if (!opts.skipAudit) await writeAudit(c, { action: 'system.clients.link', entityType: 'client_users', entityId: link.id, module: 'system', summary: `Granted portal access to ${company.name}`, after: { company_id: input.company_id, portal_role: portalRole } });
  return link;
}

export async function unlinkClientUser(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'system.clients.delete');
  const link = await row<any>(`select * from client_users where id = $1`, [id]);
  if (!link) throw ApiError.notFound('Portal user link');
  await query(`delete from client_users where id = $1`, [id]);
  const remaining = await row<{ count: number }>(`select count(*)::int as count from client_users where profile_id = $1 and is_active = true`, [link.profile_id]);
  if ((remaining?.count ?? 0) === 0) {
    await query(`delete from user_roles where user_id = $1 and role_id in (select id from roles where name = 'Client')`, [link.profile_id]);
  }
  await writeAudit(c, { action: 'system.clients.unlink', entityType: 'client_users', entityId: id, module: 'system', summary: 'Revoked client portal access' });
  return { id, removed: true };
}

export async function listRoles() {
  const roles = await rows<any>(
    `select r.id, r.name, r.description, r.is_system, r.created_at,
            coalesce((select json_agg(json_build_object('id', p.id, 'code', p.code, 'module', p.module, 'resource', p.resource, 'action', p.action) order by p.code) from role_permissions rp join permissions p on p.id = rp.permission_id where rp.role_id = r.id), '[]'::json) as permissions,
            (select count(*)::int from user_roles ur where ur.role_id = r.id) as user_count
     from roles r order by r.is_system desc, r.name asc`,
  );
  return roles;
}

export async function createRole(auth: AuthContext, input: { name: string; description?: string; permission_ids?: string[] }, c?: Ctx) {
  assertPerm(auth, 'system.roles.create');
  const name = String(input.name ?? '').trim();
  if (!name) throw ApiError.validation('A role name is required.', [{ field: 'name', message: 'Name is required.' }]);
  return withTransaction(async () => {
    const existing = await row(`select id from roles where lower(name) = lower($1)`, [name]);
    if (existing) throw ApiError.conflict('A role with this name already exists.', 'ROLE_EXISTS');
    const created = await row<any>(`insert into roles (name, description, is_system, created_by) values ($1,$2,false,$3) returning *`, [name, input.description ?? null, auth.userId]);
    for (const pid of input.permission_ids ?? []) {
      await query(`insert into role_permissions (role_id, permission_id) select $1, id from permissions where id::text = $2 on conflict do nothing`, [created.id, pid]);
    }
    await writeAudit(c, { action: 'system.roles.create', entityType: 'roles', entityId: created.id, module: 'system', summary: `Created role "${name}"` });
    return created;
  });
}

export async function updateRole(auth: AuthContext, id: string, input: { name?: string; description?: string | null; permission_ids?: string[] }, c?: Ctx) {
  assertPerm(auth, 'system.roles.update');
  return withTransaction(async () => {
    const role = await row<any>(`select * from roles where id = $1 for update`, [id]);
    if (!role) throw ApiError.notFound('Role');
    if (role.name === 'Super Administrator' && input.permission_ids) throw ApiError.badRequest('ROLE_PROTECTED', 'The Super Administrator role always has full access and cannot be modified.');
    if (input.name && role.is_system && input.name !== role.name) throw ApiError.badRequest('ROLE_PROTECTED', 'System roles cannot be renamed.');
    if (input.name) {
      const dup = await row(`select id from roles where lower(name) = lower($1) and id <> $2`, [input.name.trim(), id]);
      if (dup) throw ApiError.conflict('A role with this name already exists.', 'ROLE_EXISTS');
    }
    const updated = await row<any>(`update roles set name = coalesce($2, name), description = coalesce($3, description) where id = $1 returning *`, [id, input.name?.trim() || null, input.description === undefined ? null : input.description]);
    if (input.permission_ids) {
      const valid = await rows<any>(`select id from permissions where id::text = any($1)`, [input.permission_ids]);
      await query(`delete from role_permissions where role_id = $1`, [id]);
      for (const p of valid) await query(`insert into role_permissions (role_id, permission_id) values ($1,$2) on conflict do nothing`, [id, p.id]);
    }
    await writeAudit(c, { action: 'system.roles.update', entityType: 'roles', entityId: id, module: 'system', summary: `Updated role "${role.name}"`, before: role, after: updated });
    return updated;
  });
}

export async function deleteRole(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'system.roles.delete');
  const role = await row<any>(`select * from roles where id = $1`, [id]);
  if (!role) throw ApiError.notFound('Role');
  if (role.is_system) throw ApiError.badRequest('ROLE_PROTECTED', 'System roles cannot be deleted.');
  const inUse = await row<{ count: number }>(`select count(*)::int as count from user_roles where role_id = $1`, [id]);
  if ((inUse?.count ?? 0) > 0) throw ApiError.conflict('This role is still assigned to users. Reassign them first.', 'ROLE_IN_USE');
  await query(`delete from roles where id = $1`, [id]);
  await writeAudit(c, { action: 'system.roles.delete', entityType: 'roles', entityId: id, module: 'system', summary: `Deleted role "${role.name}"` });
  return { id, deleted: true };
}

// ---------------------------------------------------------------------------
// Organisation & settings
// ---------------------------------------------------------------------------
export async function getOrganisation() {
  const org = await row<any>(`select * from organisations order by created_at asc limit 1`);
  if (!org) return null;
  const members = await rows<any>(
    `select om.user_id, om.is_owner, om.joined_at, p.full_name, p.email, p.job_title from organisation_members om join profiles p on p.id = om.user_id where om.organisation_id = $1 order by om.is_owner desc, p.full_name asc`,
    [org.id],
  );
  return { ...org, members };
}

export async function updateOrganisation(auth: AuthContext, input: Record<string, any>, c?: Ctx) {
  assertPerm(auth, 'system.organisation.update');
  const org = await row<any>(`select * from organisations order by created_at asc limit 1`);
  if (!org) throw ApiError.notFound('Organisation');
  const allowed = ['name', 'legal_name', 'registration_number', 'vat_number', 'tax_number', 'domain', 'logo_url', 'email', 'phone', 'address_line1', 'address_line2', 'city', 'province', 'postal_code', 'country', 'currency', 'timezone', 'vat_registered', 'fiscal_year_start_month'];
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const key of allowed) {
    if (input[key] !== undefined) { values.push(input[key] === '' ? null : input[key]); sets.push(`${key} = $${values.length}`); }
  }
  if (sets.length === 0) return org;
  values.push(org.id);
  const updated = await row<any>(`update organisations set ${sets.join(', ')} where id = $${values.length} returning *`, values);
  const bp = await row<{ value: any }>(`select value from system_settings where key = 'business_profile'`);
  const nextProfile = {
    ...(bp?.value ?? {}),
    name: updated.name, legal_name: updated.legal_name ?? '', email: updated.email ?? '', phone: updated.phone ?? '',
    website: updated.domain ? (String(updated.domain).startsWith('http') ? updated.domain : `https://${updated.domain}`) : '',
    address_line1: updated.address_line1 ?? '', city: updated.city ?? '', province: updated.province ?? '', postal_code: updated.postal_code ?? '',
    country: updated.country ?? '', registration_number: updated.registration_number ?? '', vat_number: updated.vat_number ?? '', tax_number: updated.tax_number ?? '',
  };
  await query(`update system_settings set value = $2::jsonb, updated_by = $3, updated_at = now() where key = 'business_profile'`, [JSON.stringify(nextProfile), auth.userId]);
  await writeAudit(c, { action: 'system.organisation.update', entityType: 'organisations', entityId: org.id, module: 'system', summary: 'Updated organisation profile', before: org, after: updated });
  return updated;
}

export async function listSettings() {
  return rows<any>(`select key, value, category, description, is_secret, updated_by, updated_at from system_settings order by category, key`);
}

export async function updateSetting(auth: AuthContext, key: string, input: { value: unknown; description?: string | null; category?: string }, c?: Ctx) {
  assertPerm(auth, 'system.settings.update');
  if (!/^[a-z][a-z0-9_]{1,60}$/.test(key)) throw ApiError.validation('Invalid setting key.', [{ field: 'key', message: 'Use lowercase letters, numbers and underscores.' }]);
  const before = await row<any>(`select * from system_settings where key = $1`, [key]);
  const updated = await row<any>(
    `insert into system_settings (key, value, category, description, is_secret, updated_by)
     values ($1,$2::jsonb,coalesce($3,'general'),$4,false,$5)
     on conflict (key) do update set value = excluded.value, description = coalesce(excluded.description, system_settings.description), category = coalesce($3, system_settings.category), updated_by = $5, updated_at = now()
     returning key, value, category, description, is_secret, updated_by, updated_at`,
    [key, JSON.stringify(input.value ?? {}), input.category ?? null, input.description ?? null, auth.userId],
  );
  await writeAudit(c, { action: 'system.settings.update', entityType: 'system_settings', entityId: key, module: 'system', summary: `Updated setting "${key}"`, before: before ? { value: before.value } : undefined, after: { value: updated.value } });
  return updated;
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------
export async function listIntegrations() {
  const dbRows = await rows<any>(`select * from integrations order by category, name`);
  const live = integrationStatusSummary() as Record<string, any>;
  const mapKey: Record<string, string> = { reel_mailer: 'reel_mailer', resend: 'resend', cloudflare_r2: 'cloudflare_r2', whatsapp: 'whatsapp', google_calendar: 'google_calendar', google_analytics: 'google_analytics', payfast: 'payfast', yoco: 'yoco', github: 'github', openai: 'ai', anthropic: 'ai', google_ai: 'ai', supabase: 'supabase', google_search_console: 'google_analytics' };
  return dbRows.map((r) => {
    const status = live[r.key] ?? (mapKey[r.key] ? live[mapKey[r.key]] : null);
    return { ...r, live_status: status ?? { configured: false, missing: [] }, live_configured: Boolean(status?.configured) };
  });
}

export async function updateIntegration(auth: AuthContext, id: string, input: { is_enabled?: boolean; description?: string }, c?: Ctx) {
  assertPerm(auth, 'system.integrations.update');
  const before = await row<any>(`select * from integrations where id = $1`, [id]);
  if (!before) throw ApiError.notFound('Integration');
  const updated = await row<any>(`update integrations set is_enabled = coalesce($2, is_enabled), description = coalesce($3, description) where id = $1 returning *`, [id, input.is_enabled ?? null, input.description ?? null]);
  await writeAudit(c, { action: 'system.integrations.update', entityType: 'integrations', entityId: id, module: 'system', summary: `Updated integration ${before.name}`, before: { is_enabled: before.is_enabled }, after: { is_enabled: updated.is_enabled } });
  return updated;
}

export async function testIntegration(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'system.integrations.update');
  const integration = await row<any>(`select * from integrations where id = $1`, [id]);
  if (!integration) throw ApiError.notFound('Integration');
  let ok = false;
  let message = '';
  const key = integration.key as string;
  const status = integrationStatusSummary() as Record<string, any>;
  if (key === 'cloudflare_r2') {
    const res = await testStorage();
    ok = res.ok; message = res.message;
  } else if (key === 'reel_mailer' || key === 'resend') {
    const email = emailProviderStatus();
    const isPrimary = email.provider === 'reel_mailer' ? key === 'reel_mailer' : key === 'resend';
    if (!isPrimary) { ok = false; message = email.configured ? `Not the active email provider (active: ${email.provider}).` : `Not configured. Missing: ${email.missing.join(', ')}.`; }
    else if (!email.configured || !email.fromAddress) { ok = false; message = `Email provider is not fully configured. Missing: ${[...email.missing, ...(email.fromAddress ? [] : ['EMAIL_FROM_ADDRESS'])].join(', ')}.`; }
    else {
      const res = await testEmailProvider();
      ok = res.ok; message = res.message;
    }
  } else if (['openai', 'anthropic', 'google_ai'].includes(key)) {
    const s = status.ai;
    const keyMap: Record<string, string> = { openai: 'openai', anthropic: 'anthropic', google_ai: 'google' };
    ok = s.configured && (s.available ?? []).includes(keyMap[key]);
    message = ok ? `Provider key detected; active AI provider is ${s.provider} (${s.model}).` : `No API key detected for ${integration.name}. Missing: ${(s.missing ?? []).join(', ')}.`;
  } else if (key === 'google_calendar') {
    ok = status.google_calendar.configured;
    message = ok ? 'Google Calendar credentials are present. A live event is only created when you choose to sync a meeting.' : `Missing: ${status.google_calendar.missing.join(', ')}.`;
  } else if (key === 'google_analytics' || key === 'google_search_console') {
    ok = status.google_analytics.configured;
    message = ok ? 'Google service account and property/site settings are present.' : `Missing: ${status.google_analytics.missing.join(', ')}.`;
  } else if (key === 'payfast') {
    ok = status.payfast.configured; message = ok ? 'PayFast credentials are present.' : `Missing: ${status.payfast.missing.join(', ')}.`;
  } else if (key === 'yoco') {
    ok = status.yoco.configured; message = ok ? 'Yoco credentials are present.' : `Missing: ${status.yoco.missing.join(', ')}.`;
  } else if (key === 'whatsapp') {
    ok = status.whatsapp.configured; message = ok ? 'WhatsApp Business Platform credentials are present.' : `Missing: ${status.whatsapp.missing.join(', ')}.`;
  } else if (key === 'supabase') {
    ok = status.supabase.configured; message = ok ? 'Supabase URL and anon key are present.' : `Missing: ${status.supabase.missing.join(', ')}.`;
  } else if (key === 'github') {
    ok = status.github.configured; message = ok ? 'GITHUB_TOKEN is present.' : `Missing: ${status.github.missing.join(', ')}.`;
  } else {
    ok = false; message = 'No test is available for this integration.';
  }
  await query(
    `update integrations set last_tested_at = now(), last_test_result = $2, last_error = $3, status = $4, updated_at = now() where id = $1`,
    [id, ok ? 'ok' : 'failed', ok ? null : message, ok ? 'connected' : (status ? 'not_configured' : integration.status)],
  );
  await writeAudit(c, { action: 'system.integrations.test', entityType: 'integrations', entityId: id, module: 'system', summary: `Tested integration ${integration.name}: ${ok ? 'ok' : 'failed'}` });
  await recordSystemEvent(ok ? 'info' : 'warning', 'integrations', `${integration.name} test ${ok ? 'passed' : 'failed'}: ${message}`);
  return { ok, message, tested_at: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// Jobs, imports, exports
// ---------------------------------------------------------------------------
export async function listJobs() {
  return rows<any>(`select id, job_type, payload, status, priority, attempts, max_attempts, scheduled_at, started_at, completed_at, failed_at, last_error, locked_by, created_by, created_at from job_queue order by created_at desc limit 200`);
}

export async function enqueueAdminJob(auth: AuthContext, input: { job_type: string; payload?: Record<string, unknown>; scheduled_at?: string | null; priority?: number }, c?: Ctx) {
  assertPerm(auth, 'system.jobs.create');
  const allowed = listJobTypes();
  if (!allowed.includes(input.job_type)) throw ApiError.validation(`Unsupported job type. Supported: ${allowed.join(', ')}.`, [{ field: 'job_type', message: 'Unsupported job type.' }]);
  const job = await enqueueJob({ jobType: input.job_type, payload: input.payload ?? {}, scheduledAt: input.scheduled_at ?? null, priority: input.priority ?? 5, createdBy: auth.userId });
  await writeAudit(c, { action: 'system.jobs.enqueue', entityType: 'job_queue', entityId: job.id, module: 'system', summary: `Enqueued job ${input.job_type}` });
  return job;
}

export async function runJobsNow(auth: AuthContext, limit: number, c?: Ctx) {
  assertPerm(auth, 'system.jobs.update');
  await ensurePeriodicJobs();
  const result = await processJobs({ limit, workerId: `manual-${auth.userId.slice(0, 8)}` });
  await writeAudit(c, { action: 'system.jobs.process', entityType: 'job_queue', entityId: null, module: 'system', summary: `Processed ${result.processed} background job(s)`, after: result.results });
  return result;
}

export async function cancelJob(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'system.jobs.update');
  const job = await row<any>(`select * from job_queue where id = $1`, [id]);
  if (!job) throw ApiError.notFound('Job');
  if (['completed', 'failed', 'cancelled'].includes(job.status)) throw ApiError.conflict(`Job is already ${job.status}.`, 'JOB_NOT_CANCELLABLE');
  if (job.status === 'processing') throw ApiError.conflict('A job that is currently processing cannot be cancelled.', 'JOB_PROCESSING');
  await query(`update job_queue set status = 'cancelled', updated_at = now() where id = $1`, [id]);
  await writeAudit(c, { action: 'system.jobs.cancel', entityType: 'job_queue', entityId: id, module: 'system', summary: `Cancelled job ${job.job_type}` });
  return { id, status: 'cancelled' };
}

/** RFC 4180-style CSV parser (handles quoted fields, escaped quotes and CRLF). */
export function parseCsv(text: string): string[][] {
  const rowsOut: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); field = ''; rowsOut.push(row); row = []; }
    else if (ch === '\r') { /* ignore, handled with \n */ }
    else field += ch;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rowsOut.push(row); }
  return rowsOut.filter((r) => r.some((c) => c.trim() !== ''));
}

export async function runCsvImport(auth: AuthContext, input: { import_type: string; file_name?: string; csv: string; column_map?: Record<string, string> }, c?: Ctx) {
  if (!hasPermission(auth, 'system.imports.create')) throw ApiError.forbidden('You do not have permission to import data.');
  const cfg = tableConfig(input.import_type);
  if (!cfg) throw ApiError.validation('Unknown import type.', [{ field: 'import_type', message: 'Choose a supported record type.' }]);
  const parsed = parseCsv(String(input.csv ?? ''));
  if (parsed.length < 2) throw ApiError.validation('The CSV must include a header row and at least one data row.', [{ field: 'csv', message: 'CSV has no data rows.' }]);
  if (parsed.length > 5001) throw ApiError.validation('A single import is limited to 5,000 rows.', [{ field: 'csv', message: 'Split the file into smaller batches.' }]);
  const headers = parsed[0].map((h) => h.trim());
  const map = input.column_map ?? {};
  const unknown = Object.values(map).filter((v) => !headers.includes(v));
  if (unknown.length) throw ApiError.validation('column_map references columns that are not in the CSV header.', unknown.map((u) => ({ column: u })));

  // Validate permissions up-front for create; updates only if rows carry an id and update is permitted.
  const job = await row<any>(
    `insert into import_jobs (import_type, file_name, total_rows, status, mapping, created_by, started_at) values ($1,$2,$3,'importing',$4::jsonb,$5,now()) returning *`,
    [cfg.table, input.file_name ?? 'import.csv', parsed.length - 1, JSON.stringify(map), auth.userId],
  );
  let inserted = 0; let updated = 0; let skipped = 0; const errors: Array<{ row: number; message: string }> = [];
  for (let r = 1; r < parsed.length; r++) {
    const cells = parsed[r];
    const record: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      const target = map[h] ?? h.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (target) record[target] = cells[idx] ?? '';
    });
    try {
      if (record.id && hasPermission(auth, `${cfg.perm}.update`)) {
        const { updateResource } = await import('./resource-service.js');
        const id = String(record.id);
        delete record.id;
        await updateResource(cfg.table, auth, id, record, c);
        updated++;
      } else {
        delete record.id;
        await createResource(cfg.table, auth, record, c);
        inserted++;
      }
    } catch (err) {
      skipped++;
      if (errors.length < 200) errors.push({ row: r + 1, message: (err as Error).message });
    }
  }
  const status = skipped === 0 ? 'completed' : (inserted + updated > 0 ? 'completed' : 'failed');
  const report = { inserted, updated, skipped, total: parsed.length - 1, headers };
  const finished = await row<any>(
    `update import_jobs set processed_rows = $2, inserted_rows = $3, updated_rows = $4, skipped_rows = $5, error_rows = $5, status = $6, report = $7::jsonb, errors = $8::jsonb, completed_at = now() where id = $1 returning *`,
    [job.id, parsed.length - 1, inserted, updated, skipped, status, JSON.stringify(report), JSON.stringify(errors)],
  );
  await writeAudit(c, { action: 'system.imports.run', entityType: 'import_jobs', entityId: job.id, module: 'system', summary: `Imported ${cfg.label}: ${inserted} inserted, ${updated} updated, ${skipped} skipped`, after: report });
  return finished;
}

export async function requestExport(auth: AuthContext, input: { table: string; format?: string; filters?: Record<string, string>; date_from?: string; date_to?: string; limit?: number }, c?: Ctx) {
  if (!hasPermission(auth, 'system.exports.create')) throw ApiError.forbidden('You do not have permission to export data.');
  const cfg = tableConfig(input.table);
  if (!cfg) throw ApiError.validation('Unknown export type.', [{ field: 'table', message: 'Choose a supported record type.' }]);
  if (!hasPermission(auth, `${cfg.perm}.read`)) throw ApiError.forbidden(`You do not have permission to read ${cfg.label}.`);
  const format = (input.format ?? 'csv').toLowerCase();
  if (format !== 'csv') throw ApiError.validation('Only CSV export is supported.', [{ field: 'format', message: 'Choose csv.' }]);
  const job = await row<any>(
    `insert into export_jobs (export_type, format, filters, status, created_by, started_at) values ($1,$2,$3::jsonb,'queued',$4,now()) returning *`,
    [input.table, format, JSON.stringify({ filters: input.filters ?? {}, date_from: input.date_from ?? null, date_to: input.date_to ?? null, limit: input.limit ?? 2000 }), auth.userId],
  );
  await query(`update export_jobs set status = 'processing' where id = $1`, [job.id]);
  const queued = await enqueueJob({ jobType: 'export.csv', payload: { export_id: job.id, table: input.table, format, filters: input.filters ?? {}, date_from: input.date_from, date_to: input.date_to, limit: input.limit ?? 2000 }, createdBy: auth.userId });
  await writeAudit(c, { action: 'system.exports.request', entityType: 'export_jobs', entityId: job.id, module: 'system', summary: `Requested CSV export of ${cfg.label}` });
  return { export_job: job, queue_job_id: queued.id };
}

export async function getExport(auth: AuthContext, id: string) {
  if (!hasPermission(auth, 'system.exports.read')) throw ApiError.forbidden('You do not have permission to view exports.');
  const job = await row<any>(`select * from export_jobs where id = $1`, [id]);
  if (!job) throw ApiError.notFound('Export job');
  return job;
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------
interface SearchEntity {
  table: string;
  perm: string;
  label: string;
  module: string;
  fields: string[];
  href: string;
  titleExpr: string;
  subtitleExpr?: string;
}

const SEARCH_ENTITIES: SearchEntity[] = [
  { table: 'companies', perm: 'crm.companies.read', label: 'Companies', module: 'crm', fields: ['name', 'email', 'industry', 'city'], href: '/app/crm/companies', titleExpr: 't.name', subtitleExpr: 't.email' },
  { table: 'contacts', perm: 'crm.contacts.read', label: 'Contacts', module: 'crm', fields: ['first_name', 'last_name', 'email', 'phone'], href: '/app/crm/contacts', titleExpr: "trim(coalesce(t.first_name,'') || ' ' || coalesce(t.last_name,''))", subtitleExpr: 't.email' },
  { table: 'clients', perm: 'crm.clients.read', label: 'Clients', module: 'crm', fields: ['client_number', 'billing_email'], href: '/app/crm/clients', titleExpr: "coalesce(co.name, t.client_number)", subtitleExpr: 't.billing_email' },
  { table: 'leads', perm: 'crm.leads.read', label: 'Leads', module: 'crm', fields: ['title', 'lead_number', 'contact_name', 'email'], href: '/app/crm/leads', titleExpr: 't.title', subtitleExpr: 't.lead_number' },
  { table: 'opportunities', perm: 'sales.opportunities.read', label: 'Opportunities', module: 'sales', fields: ['title', 'opportunity_number'], href: '/app/sales/opportunities', titleExpr: 't.title', subtitleExpr: 't.opportunity_number' },
  { table: 'quotations', perm: 'sales.quotations.read', label: 'Quotations', module: 'sales', fields: ['quotation_number', 'title'], href: '/app/sales/quotations', titleExpr: 't.title', subtitleExpr: 't.quotation_number' },
  { table: 'proposals', perm: 'sales.proposals.read', label: 'Proposals', module: 'sales', fields: ['proposal_number', 'title'], href: '/app/sales/proposals', titleExpr: 't.title', subtitleExpr: 't.proposal_number' },
  { table: 'projects', perm: 'projects.projects.read', label: 'Projects', module: 'projects', fields: ['project_code', 'name', 'description'], href: '/app/projects/projects', titleExpr: 't.name', subtitleExpr: 't.project_code' },
  { table: 'tasks', perm: 'projects.tasks.read', label: 'Tasks', module: 'projects', fields: ['title', 'description'], href: '/app/projects/tasks', titleExpr: 't.title', subtitleExpr: "t.status" },
  { table: 'invoices', perm: 'finance.invoices.read', label: 'Invoices', module: 'finance', fields: ['invoice_number', 'notes'], href: '/app/finance/invoices', titleExpr: "coalesce(t.invoice_number, 'Draft invoice')", subtitleExpr: 't.status' },
  { table: 'support_tickets', perm: 'operations.support.read', label: 'Support tickets', module: 'operations', fields: ['ticket_number', 'subject', 'description'], href: '/app/operations/support-tickets', titleExpr: 't.subject', subtitleExpr: 't.ticket_number' },
  { table: 'documents', perm: 'documents.documents.read', label: 'Documents', module: 'documents', fields: ['document_number', 'title', 'description', 'file_name'], href: '/app/documents/documents', titleExpr: 't.title', subtitleExpr: 't.document_number' },
  { table: 'knowledge_articles', perm: 'knowledge.articles.read', label: 'Knowledge articles', module: 'knowledge', fields: ['article_number', 'title', 'summary'], href: '/app/knowledge/articles', titleExpr: 't.title', subtitleExpr: 't.article_number' },
  { table: 'prospects', perm: 'outreach.prospects.read', label: 'Prospects', module: 'outreach', fields: ['company_name', 'contact_person', 'email', 'prospect_number'], href: '/app/outreach/prospects', titleExpr: 't.company_name', subtitleExpr: 't.contact_person' },
];

export async function globalSearch(auth: AuthContext, q: string) {
  const term = q.trim();
  if (term.length < 2) return { query: term, groups: [], total: 0 };
  const pattern = `%${term.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const groups: Array<{ type: string; label: string; module: string; href: string; items: Array<{ id: string; title: string; subtitle: string | null; href: string }> }> = [];
  let total = 0;
  for (const entity of SEARCH_ENTITIES) {
    if (!hasPermission(auth, entity.perm)) continue;
    try {
      const join = entity.table === 'clients' || entity.table === 'invoices' ? 'left join companies co on co.id = t.company_id' : '';
      const orClause = entity.fields.map((f) => `t.${f}::text ilike $1 escape '\\'`).join(' or ');
      const deleted = ['companies', 'contacts', 'clients', 'leads', 'opportunities', 'quotations', 'proposals', 'projects', 'tasks', 'invoices', 'support_tickets', 'documents', 'knowledge_articles', 'prospects'].includes(entity.table) ? 'and t.deleted_at is null' : '';
      const results = await rows<any>(
        `select t.id, ${entity.titleExpr} as title, ${entity.subtitleExpr ?? 'null'} as subtitle from public.${entity.table} t ${join} where (${orClause}) ${deleted} order by t.updated_at desc nulls last limit 5`,
        [pattern],
      );
      if (results.length > 0) {
        total += results.length;
        groups.push({ type: entity.table, label: entity.label, module: entity.module, href: entity.href, items: results.map((r) => ({ id: r.id, title: r.title || '(untitled)', subtitle: r.subtitle ?? null, href: `${entity.href}?record=${r.id}` })) });
      }
    } catch (err) {
      console.warn(`[search] ${entity.table} failed: ${(err as Error).message}`);
    }
  }
  return { query: term, groups, total };
}

// ---------------------------------------------------------------------------
// Cross-module dashboard
// ---------------------------------------------------------------------------
export async function executiveDashboard(auth: AuthContext) {
  const can = (perm: string) => hasPermission(auth, perm);
  const each = async <T>(perm: string, fn: () => Promise<T>): Promise<T | null> => {
    if (!can(perm)) return null;
    try { return await fn(); } catch (err) { console.warn('[dashboard] section failed', (err as Error).message); return null; }
  };
  const [finance, sales, crm, projects, marketing, outreach, operations, ai, communications] = await Promise.all([
    each('finance.invoices.read', () => financeDashboard()),
    each('sales.opportunities.read', () => salesDashboard()),
    each('crm.leads.read', () => crmDashboard()),
    each('projects.projects.read', () => projectsDashboard()),
    each('marketing.campaigns.read', () => marketingDashboard()),
    each('outreach.prospects.read', () => outreachDashboard()),
    each('operations.support.read', () => operationsDashboard()),
    each('ai.executions.read', () => aiDashboard()),
    each('communications.emails.read', () => communicationsDashboard(auth)),
  ]);
  return {
    generated_at: new Date().toISOString(),
    greeting_name: auth.fullName,
    finance, sales, crm, projects, marketing, outreach, operations, ai, communications,
    permissions_summary: { can_view_finance: can('finance.invoices.read'), can_view_sales: can('sales.opportunities.read'), can_view_operations: can('operations.support.read') },
  };
}

export async function reportsOverview(auth: AuthContext, from: string, to: string) {
  const can = (perm: string) => hasPermission(auth, perm);
  const result: Record<string, unknown> = { from, to };
  if (can('finance.reports.read') || can('finance.invoices.read')) {
    result.profit_and_loss = await profitAndLoss(from, to);
    result.vat = await vatReport(from, to);
  }
  if (can('finance.invoices.read')) result.aged_receivables = await agedReceivables();
  if (can('sales.opportunities.read')) result.sales = await salesDashboard();
  if (can('projects.projects.read')) result.projects = await projectsDashboard();
  return result;
}

// ---------------------------------------------------------------------------
// Backups (honest: records only; database dumps run in Supabase/infrastructure, not in serverless functions)
// ---------------------------------------------------------------------------
export async function backupInfo() {
  const records = await rows<any>(`select * from backup_records order by created_at desc limit 50`);
  const settings = await row<{ value: any }>(`select value from system_settings where key = 'backup_settings'`);
  return {
    records,
    settings: settings?.value ?? null,
    note: 'Re-EL Business OS runs on serverless functions, which cannot take PostgreSQL dumps. Automated backups are managed by your database provider (for Supabase: Database → Backups / PITR). Use this page to record and verify externally taken backups.',
  };
}

export async function resetMetadataCache(auth: AuthContext) {
  assertPerm(auth, 'system.settings.update');
  clearMetaCache();
  return { cleared: true };
}

export { clearMetaCache };
