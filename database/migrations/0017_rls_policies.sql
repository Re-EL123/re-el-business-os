-- 0017 Row Level Security policies
-- The application server connects with a trusted role (service role / table owner) and performs
-- its own RBAC checks. These policies protect data when the database is accessed directly with
-- a Supabase anon/authenticated key (defence in depth).

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
end
$roles$;

create or replace function app.has_permission(perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from user_roles ur
    join role_permissions rp on rp.role_id = ur.role_id
    join permissions p on p.id = rp.permission_id
    where ur.user_id = auth.uid()
      and (
        p.code = perm
        or p.code = '*'
        or p.code = split_part(perm, '.', 1) || '.*'
        or p.code = regexp_replace(perm, '\.[^.]+$', '.*')
      )
  );
$$;

create or replace function app.client_company_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select company_id from client_users where profile_id = auth.uid() and is_active = true;
$$;

create or replace function app.has_portal_access() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from client_users where profile_id = auth.uid() and is_active = true
  ) and app.has_permission('portal.access');
$$;

-- Ensure anon has no table access at all (RLS with no policies = deny, revoke for clarity).
revoke all on all tables in schema public from anon;

do $rls$
declare
  r record;
  v_select text;
  v_insert text;
  v_update text;
  v_delete text;
begin
  for r in
    select * from (values
      -- CRM
      ('companies','crm.companies'), ('contacts','crm.contacts'), ('company_contacts','crm.contacts'),
      ('relationship_tags','crm.tags'), ('contact_tags','crm.tags'), ('contact_notes','crm.notes'),
      ('lead_sources','crm.leads'), ('leads','crm.leads'), ('lead_scores','crm.leads'),
      ('clients','crm.clients'), ('client_contacts','crm.clients'), ('client_users','system.clients'),
      ('relationships','crm.relationships'), ('activities','crm.activities'),
      -- Sales
      ('pipelines','sales.pipelines'), ('pipeline_stages','sales.pipelines'),
      ('opportunities','sales.opportunities'), ('opportunity_contacts','sales.opportunities'),
      ('opportunity_activities','sales.opportunities'),
      ('service_categories','sales.services'), ('services','sales.services'), ('service_prices','sales.services'),
      ('quotation_templates','sales.quotations'), ('quotations','sales.quotations'), ('quotation_items','sales.quotations'),
      ('quotation_versions','sales.quotations'), ('proposals','sales.proposals'), ('proposal_sections','sales.proposals'),
      ('proposal_acceptances','sales.proposals'), ('deal_losses','sales.opportunities'),
      -- Outreach
      ('prospect_sources','outreach.prospects'), ('prospects','outreach.prospects'), ('prospect_research','outreach.prospects'),
      ('outreach_campaigns','outreach.campaigns'), ('outreach_campaign_members','outreach.campaigns'),
      ('outreach_sequences','outreach.sequences'), ('outreach_steps','outreach.sequences'),
      ('outreach_messages','outreach.messages'), ('outreach_events','outreach.messages'),
      ('follow_ups','outreach.followups'), ('suppression_list','outreach.suppression'),
      -- Marketing
      ('marketing_strategies','marketing.strategies'), ('marketing_campaigns','marketing.campaigns'),
      ('marketing_channels','marketing.campaigns'), ('content_items','marketing.content'),
      ('brand_assets','marketing.assets'), ('content_assets','marketing.content'),
      ('content_calendar','marketing.calendar'), ('content_publications','marketing.content'),
      ('seo_pages','marketing.seo'), ('seo_keywords','marketing.seo'), ('seo_observations','marketing.seo'),
      ('marketing_metrics','marketing.analytics'), ('competitors','marketing.competitors'),
      -- Projects
      ('project_templates','projects.templates'), ('project_template_tasks','projects.templates'),
      ('projects','projects.projects'), ('project_members','projects.projects'), ('tasks','projects.tasks'),
      ('task_assignees','projects.tasks'), ('task_dependencies','projects.tasks'), ('task_comments','projects.tasks'),
      ('task_attachments','projects.tasks'), ('milestones','projects.milestones'), ('deliverables','projects.deliverables'),
      ('time_entries','projects.time'), ('project_checklists','projects.qa'), ('project_checklist_items','projects.qa'),
      ('quality_reviews','projects.qa'), ('project_status_history','projects.projects'),
      -- Client services / operations
      ('service_subscriptions','operations.subscriptions'), ('maintenance_contracts','operations.maintenance'),
      ('hosting_accounts','operations.hosting'), ('domain_records','operations.domains'),
      ('renewal_records','operations.renewals'), ('support_tickets','operations.support'),
      ('support_messages','operations.support'), ('support_attachments','operations.support'),
      ('service_requests','operations.requests'), ('client_feedback','operations.feedback'),
      -- Finance
      ('financial_accounts','finance.accounts'), ('tax_configurations','finance.tax'), ('financial_periods','finance.periods'),
      ('invoices','finance.invoices'), ('invoice_items','finance.invoices'), ('payments','finance.payments'),
      ('invoice_payments','finance.payments'), ('receipts','finance.receipts'), ('credit_notes','finance.creditnotes'),
      ('credit_note_items','finance.creditnotes'), ('expense_categories','finance.expensecategories'),
      ('suppliers','finance.suppliers'), ('expenses','finance.expenses'), ('budgets','finance.budgets'),
      ('budget_items','finance.budgets'), ('recurring_billing','finance.recurring'),
      -- Communications
      ('email_accounts','communications.emailaccounts'), ('message_templates','communications.templates'),
      ('email_messages','communications.emails'), ('email_attachments','communications.emails'),
      ('communication_logs','communications.logs'), ('meetings','communications.meetings'),
      ('meeting_participants','communications.meetings'), ('meeting_notes','communications.meetings'),
      ('notifications','communications.notifications'), ('notification_preferences','communications.notifications'),
      ('internal_discussions','communications.discussions'), ('discussion_replies','communications.discussions'),
      -- Documents
      ('document_categories','documents.categories'), ('file_uploads','documents.files'), ('documents','documents.documents'),
      ('document_versions','documents.documents'), ('document_permissions','documents.permissions'),
      ('document_links','documents.documents'),
      -- HR
      ('skills','hr.skills'), ('employees','hr.employees'), ('contractors','hr.contractors'),
      ('employee_skills','hr.employees'), ('work_allocations','hr.allocations'), ('timesheets','hr.timesheets'),
      ('leave_types','hr.leave'), ('leave_requests','hr.leave'), ('performance_reviews','hr.performance'),
      ('announcements','hr.announcements'),
      -- Knowledge
      ('knowledge_categories','knowledge.categories'), ('knowledge_tags','knowledge.tags'),
      ('knowledge_articles','knowledge.articles'), ('knowledge_article_tags','knowledge.articles'),
      ('knowledge_versions','knowledge.articles'), ('knowledge_feedback','knowledge.articles'),
      -- AI
      ('ai_provider_configs','ai.providers'), ('ai_agents','ai.agents'), ('ai_agent_versions','ai.agents'),
      ('ai_agent_tools','ai.agents'), ('ai_conversations','ai.conversations'), ('ai_executions','ai.executions'),
      ('ai_messages','ai.conversations'), ('ai_tool_calls','ai.executions'), ('ai_approvals','ai.approvals'),
      -- Automation
      ('workflows','automation.workflows'), ('workflow_versions','automation.workflows'),
      ('workflow_triggers','automation.workflows'), ('workflow_conditions','automation.workflows'),
      ('workflow_actions','automation.workflows'), ('workflow_executions','automation.executions'),
      ('workflow_execution_steps','automation.executions'), ('workflow_schedules','automation.schedules'),
      ('workflow_approvals','automation.approvals'), ('workflow_errors','automation.executions'),
      -- Admin / identity / workspace
      ('profiles','system.users'), ('organisations','system.organisation'), ('organisation_members','system.organisation'),
      ('roles','system.roles'), ('permissions','system.roles'), ('role_permissions','system.roles'),
      ('user_roles','system.users'), ('user_preferences','system.profile'), ('sessions','system.sessions'),
      ('integrations','system.integrations'), ('integration_accounts','system.integrations'),
      ('webhook_endpoints','system.webhooks'), ('webhook_events','system.webhooks'),
      ('system_settings','system.settings'), ('system_events','system.events'),
      ('backup_records','system.backups'), ('import_jobs','system.imports'), ('export_jobs','system.exports'),
      ('job_queue','system.jobs'), ('saved_views','system.workspace'), ('custom_field_definitions','system.workspace'),
      ('custom_field_values','system.workspace'), ('objectives','system.workspace'), ('key_results','system.workspace'),
      ('record_links','system.workspace'), ('document_sequences','system.sequences')
    ) as x(tbl, perm)
  loop
    execute format('alter table public.%I enable row level security', r.tbl);

    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_select', r.tbl);
    execute format('create policy %I on public.%I for select to authenticated using (app.has_permission(%L))',
      r.tbl || '_staff_select', r.tbl, r.perm || '.read');

    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_insert', r.tbl);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.has_permission(%L))',
      r.tbl || '_staff_insert', r.tbl, r.perm || '.create');

    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_update', r.tbl);
    execute format('create policy %I on public.%I for update to authenticated using (app.has_permission(%L)) with check (app.has_permission(%L))',
      r.tbl || '_staff_update', r.tbl, r.perm || '.update', r.perm || '.update');

    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_delete', r.tbl);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_permission(%L))',
      r.tbl || '_staff_delete', r.tbl, r.perm || '.delete');
  end loop;
end
$rls$;

-- Append-only tables: no update/delete policy at all, plus triggers blocking mutation.
do $immutable$
declare
  r record;
begin
  for r in select * from (values
    ('audit_logs','system.audit'), ('financial_transactions','finance.transactions'), ('ai_usage','ai.usage'), ('system_events','system.events')
  ) as x(tbl, perm)
  loop
    execute format('alter table public.%I enable row level security', r.tbl);
    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_select', r.tbl);
    execute format('create policy %I on public.%I for select to authenticated using (app.has_permission(%L))',
      r.tbl || '_staff_select', r.tbl, r.perm || '.read');
    execute format('drop policy if exists %I on public.%I', r.tbl || '_staff_insert', r.tbl);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.has_permission(%L))',
      r.tbl || '_staff_insert', r.tbl, r.perm || '.create');

    execute format('drop trigger if exists trg_%I_immutable on public.%I', r.tbl, r.tbl);
    execute format('create trigger trg_%I_immutable before update or delete on public.%I for each row execute function app.forbid_mutation()', r.tbl, r.tbl);
  end loop;
end
$immutable$;

-- Interaction logging (login attempts, etc.) stays writable for any authenticated user.
alter table audit_logs enable row level security;
drop policy if exists audit_logs_self_insert on audit_logs;
create policy audit_logs_self_insert on audit_logs for insert to authenticated with check (user_id = auth.uid());

-- Profile self-service policies
drop policy if exists profiles_self_select on profiles;
create policy profiles_self_select on profiles for select to authenticated using (id = auth.uid());
drop policy if exists profiles_self_update on profiles;
create policy profiles_self_update on profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists user_preferences_self_all on user_preferences;
create policy user_preferences_self_all on user_preferences for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists notifications_self on notifications;
create policy notifications_self on notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists notifications_self_update on notifications;
create policy notifications_self_update on notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Client portal: read-only, tenant-scoped policies for client users.
drop policy if exists companies_portal_select on companies;
create policy companies_portal_select on companies for select to authenticated
  using (app.has_portal_access() and id in (select app.client_company_ids()));

drop policy if exists clients_portal_select on clients;
create policy clients_portal_select on clients for select to authenticated
  using (app.has_portal_access() and company_id in (select app.client_company_ids()));

drop policy if exists contacts_portal_select on contacts;
create policy contacts_portal_select on contacts for select to authenticated
  using (app.has_portal_access() and organisation_id in (select app.client_company_ids()));

drop policy if exists projects_portal_select on projects;
create policy projects_portal_select on projects for select to authenticated
  using (app.has_portal_access() and (company_id in (select app.client_company_ids())
    or client_id in (select id from clients where company_id in (select app.client_company_ids()))));

drop policy if exists tasks_portal_select on tasks;
create policy tasks_portal_select on tasks for select to authenticated
  using (app.has_portal_access() and project_id in (select id from projects where company_id in (select app.client_company_ids())));

drop policy if exists milestones_portal_select on milestones;
create policy milestones_portal_select on milestones for select to authenticated
  using (app.has_portal_access() and project_id in (select id from projects where company_id in (select app.client_company_ids())));

drop policy if exists deliverables_portal_select on deliverables;
create policy deliverables_portal_select on deliverables for select to authenticated
  using (app.has_portal_access() and client_visible = true and project_id in (select id from projects where company_id in (select app.client_company_ids())));

drop policy if exists quotations_portal_select on quotations;
create policy quotations_portal_select on quotations for select to authenticated
  using (app.has_portal_access() and (company_id in (select app.client_company_ids())
    or client_id in (select id from clients where company_id in (select app.client_company_ids()))));

drop policy if exists quotation_items_portal_select on quotation_items;
create policy quotation_items_portal_select on quotation_items for select to authenticated
  using (app.has_portal_access() and quotation_id in (select id from quotations where company_id in (select app.client_company_ids())));

drop policy if exists proposals_portal_select on proposals;
create policy proposals_portal_select on proposals for select to authenticated
  using (app.has_portal_access() and (company_id in (select app.client_company_ids())
    or client_id in (select id from clients where company_id in (select app.client_company_ids()))));

drop policy if exists invoices_portal_select on invoices;
create policy invoices_portal_select on invoices for select to authenticated
  using (app.has_portal_access() and (company_id in (select app.client_company_ids())
    or client_id in (select id from clients where company_id in (select app.client_company_ids()))));

drop policy if exists invoice_items_portal_select on invoice_items;
create policy invoice_items_portal_select on invoice_items for select to authenticated
  using (app.has_portal_access() and invoice_id in (select id from invoices where company_id in (select app.client_company_ids())));

drop policy if exists payments_portal_select on payments;
create policy payments_portal_select on payments for select to authenticated
  using (app.has_portal_access() and client_id in (select id from clients where company_id in (select app.client_company_ids())));

drop policy if exists receipts_portal_select on receipts;
create policy receipts_portal_select on receipts for select to authenticated
  using (app.has_portal_access() and client_id in (select id from clients where company_id in (select app.client_company_ids())));

drop policy if exists documents_portal_select on documents;
create policy documents_portal_select on documents for select to authenticated
  using (app.has_portal_access() and visibility in ('client','public') and deleted_at is null
    and company_id in (select app.client_company_ids()));

drop policy if exists support_tickets_portal_select on support_tickets;
create policy support_tickets_portal_select on support_tickets for select to authenticated
  using (app.has_portal_access() and client_visible = true and company_id in (select app.client_company_ids()));

drop policy if exists support_messages_portal_select on support_messages;
create policy support_messages_portal_select on support_messages for select to authenticated
  using (app.has_portal_access() and is_internal = false and ticket_id in (select id from support_tickets where company_id in (select app.client_company_ids())));

drop policy if exists service_requests_portal_select on service_requests;
create policy service_requests_portal_select on service_requests for select to authenticated
  using (app.has_portal_access() and company_id in (select app.client_company_ids()));

drop policy if exists service_subscriptions_portal_select on service_subscriptions;
create policy service_subscriptions_portal_select on service_subscriptions for select to authenticated
  using (app.has_portal_access() and (company_id in (select app.client_company_ids())
    or client_id in (select id from clients where company_id in (select app.client_company_ids()))));

drop policy if exists client_feedback_portal_select on client_feedback;
create policy client_feedback_portal_select on client_feedback for select to authenticated
  using (app.has_portal_access() and client_id in (select id from clients where company_id in (select app.client_company_ids())));

drop policy if exists meetings_portal_select on meetings;
create policy meetings_portal_select on meetings for select to authenticated
  using (app.has_portal_access() and company_id in (select app.client_company_ids()));
