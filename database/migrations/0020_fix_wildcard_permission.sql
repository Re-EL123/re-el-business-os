-- 0020 Fix full-access wildcard permission for owner roles
-- The '*' permission is the wildcard used by app.has_permission() and the API
-- permission matcher. It must exist as a row so it can be granted to roles.

insert into permissions (code, module, resource, action, description)
values ('*', '*', '*', '*', 'Full access to every module and action')
on conflict (code) do nothing;

insert into role_permissions (role_id, permission_id)
select r.id, p.id from roles r join permissions p on p.code = '*'
where r.name in ('Super Administrator', 'Business Owner')
on conflict do nothing;

-- Client role: portal access is granted per-portal permission in 0018; make sure the
-- portal wildcard is included for accounts that were granted the Client role directly.
insert into role_permissions (role_id, permission_id)
select r.id, p.id from roles r join permissions p on p.code = 'portal.*'
where r.name = 'Client'
on conflict do nothing;
