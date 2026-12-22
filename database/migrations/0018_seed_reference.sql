-- 0018 Reference data (roles, permissions, pipelines, catalogues, templates, AI agent profiles, settings)
-- This file contains system reference data only — no client or financial records.

-- ---------------------------------------------------------------------------
-- Permissions: granular action permissions + module/resource wildcards
-- ---------------------------------------------------------------------------
insert into permissions (code, module, resource, action, description)
select v.m || '.' || v.r || '.' || a.action, v.m, v.r, a.action,
       initcap(a.action) || ' ' || replace(v.r, '_', ' ') || ' (' || v.m || ')'
from (values
  ('crm','contacts'),('crm','companies'),('crm','clients'),('crm','leads'),('crm','tags'),
  ('crm','notes'),('crm','relationships'),('crm','activities'),
  ('sales','pipelines'),('sales','opportunities'),('sales','services'),('sales','quotations'),
  ('sales','proposals'),('sales','templates'),
  ('outreach','prospects'),('outreach','campaigns'),('outreach','sequences'),('outreach','messages'),
  ('outreach','followups'),('outreach','suppression'),
  ('marketing','strategies'),('marketing','campaigns'),('marketing','content'),('marketing','assets'),
  ('marketing','calendar'),('marketing','seo'),('marketing','analytics'),('marketing','competitors'),
  ('projects','projects'),('projects','tasks'),('projects','templates'),('projects','milestones'),
  ('projects','deliverables'),('projects','time'),('projects','qa'),('projects','members'),
  ('operations','subscriptions'),('operations','maintenance'),('operations','hosting'),('operations','domains'),
  ('operations','renewals'),('operations','support'),('operations','requests'),('operations','feedback'),('operations','onboarding'),
  ('finance','invoices'),('finance','payments'),('finance','receipts'),('finance','creditnotes'),('finance','expenses'),
  ('finance','expensecategories'),('finance','suppliers'),('finance','budgets'),('finance','recurring'),('finance','accounts'),
  ('finance','tax'),('finance','periods'),('finance','transactions'),('finance','reports'),
  ('communications','emails'),('communications','emailaccounts'),('communications','templates'),('communications','logs'),
  ('communications','meetings'),('communications','notifications'),('communications','discussions'),
  ('documents','documents'),('documents','categories'),('documents','files'),('documents','permissions'),('documents','templates'),
  ('hr','employees'),('hr','contractors'),('hr','skills'),('hr','allocations'),('hr','timesheets'),('hr','leave'),
  ('hr','performance'),('hr','announcements'),
  ('knowledge','articles'),('knowledge','categories'),('knowledge','tags'),
  ('ai','agents'),('ai','conversations'),('ai','executions'),('ai','approvals'),('ai','providers'),('ai','usage'),('ai','assistant'),
  ('automation','workflows'),('automation','executions'),('automation','schedules'),('automation','approvals'),
  ('system','users'),('system','roles'),('system','organisation'),('system','integrations'),('system','webhooks'),
  ('system','audit'),('system','settings'),('system','events'),('system','backups'),('system','imports'),('system','exports'),
  ('system','jobs'),('system','workspace'),('system','sequences'),('system','security'),('system','reports'),('system','health'),
  ('system','api'),('system','clients'),
  ('portal','access'),('portal','projects'),('portal','invoices'),('portal','support'),('portal','profile'),('portal','documents')
) as v(m, r)
cross join (values ('read'),('create'),('update'),('delete')) as a(action)
on conflict (code) do nothing;

insert into permissions (code, module, resource, action, description) values
  ('finance.invoices.issue', 'finance', 'invoices', 'issue', 'Issue invoices'),
  ('finance.invoices.send', 'finance', 'invoices', 'send', 'Send invoices to clients'),
  ('finance.payments.record', 'finance', 'payments', 'record', 'Record payments'),
  ('finance.payments.verify', 'finance', 'payments', 'verify', 'Verify payments'),
  ('finance.expenses.approve', 'finance', 'expenses', 'approve', 'Approve expenses'),
  ('finance.creditnotes.issue', 'finance', 'creditnotes', 'issue', 'Issue credit notes'),
  ('ai.assistant.use', 'ai', 'assistant', 'use', 'Use the AI assistant'),
  ('ai.agents.execute', 'ai', 'agents', 'execute', 'Execute AI agents'),
  ('ai.approvals.decide', 'ai', 'approvals', 'decide', 'Approve or reject AI actions'),
  ('automation.workflows.execute', 'automation', 'workflows', 'execute', 'Manually execute workflows'),
  ('automation.approvals.decide', 'automation', 'approvals', 'decide', 'Approve or reject workflow approvals'),
  ('system.security.manage', 'system', 'security', 'manage', 'Manage security settings'),
  ('portal.access', 'portal', 'access', 'use', 'Access the client portal')
on conflict (code) do nothing;

insert into permissions (code, module, resource, action, description)
select m || '.*', m, '*', '*', 'Full access to ' || m
from (values ('crm'),('sales'),('outreach'),('marketing'),('projects'),('operations'),('finance'),
             ('communications'),('documents'),('hr'),('knowledge'),('ai'),('automation'),('system'),('portal')) as x(m)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
insert into roles (name, description, is_system) values
  ('Super Administrator', 'Complete system access including security and administration.', true),
  ('Business Owner', 'All business operations and strategic reports.', true),
  ('Administrator', 'General administration across all business modules.', true),
  ('Operations Manager', 'Projects, operations, clients and service delivery.', true),
  ('Sales Manager', 'CRM, outreach and sales.', true),
  ('Marketing Manager', 'Marketing and campaign operations.', true),
  ('Finance Manager', 'Financial operations and reporting.', true),
  ('Project Manager', 'Assigned projects, tasks and delivery teams.', true),
  ('Developer', 'Assigned development projects and tasks.', true),
  ('Designer', 'Assigned creative projects and tasks.', true),
  ('Support Agent', 'Support and permitted client records.', true),
  ('Contractor', 'Specifically assigned work only.', true),
  ('Client', 'Own organisation and authorised client portal records.', true)
on conflict (name) do nothing;

do $grants$
declare
  r record;
  v_codes text[];
begin
  for r in
    select * from (values
      ('Super Administrator', array['*']),
      ('Business Owner', array['*']),
      ('Administrator', array['crm.*','sales.*','outreach.*','marketing.*','projects.*','operations.*','finance.*','communications.*','documents.*','hr.*','knowledge.*','ai.*','automation.*','system.*','portal.*']),
      ('Operations Manager', array['crm.*','sales.*','outreach.*','projects.*','operations.*','communications.*','documents.*','knowledge.*','hr.*','ai.*','automation.*','portal.*']),
      ('Sales Manager', array['crm.*','sales.*','outreach.*','marketing.*','communications.*','documents.*','knowledge.*','ai.*','automation.*','portal.*']),
      ('Marketing Manager', array['crm.*','marketing.*','outreach.*','communications.*','documents.*','knowledge.*','ai.*','automation.*','portal.*']),
      ('Finance Manager', array['finance.*','crm.*','communications.*','documents.*','knowledge.*','ai.*','automation.*','portal.*','sales.opportunities.read','sales.quotations.read','sales.proposals.read','projects.projects.read']),
      ('Project Manager', array['projects.*','operations.*','documents.*','knowledge.*','communications.*','ai.*','automation.*','portal.*','crm.companies.read','crm.contacts.read','crm.clients.read','sales.opportunities.read','sales.quotations.read']),
      ('Developer', array['projects.projects.read','projects.tasks.read','projects.tasks.update','projects.milestones.read','projects.deliverables.read','projects.deliverables.create','projects.time.read','projects.time.create','projects.qa.read','projects.qa.update','documents.documents.read','knowledge.articles.read','knowledge.articles.create','knowledge.articles.update','communications.notifications.read','communications.notifications.update','ai.assistant.use','ai.conversations.read','ai.conversations.create','ai.agents.read','ai.executions.read']),
      ('Designer', array['projects.projects.read','projects.tasks.read','projects.tasks.update','projects.milestones.read','projects.deliverables.read','projects.deliverables.create','projects.time.read','projects.time.create','projects.qa.read','projects.qa.update','documents.documents.read','documents.documents.create','marketing.assets.read','marketing.content.read','marketing.content.update','knowledge.articles.read','communications.notifications.read','communications.notifications.update','ai.assistant.use','ai.conversations.read','ai.conversations.create','ai.agents.read']),
      ('Support Agent', array['operations.support.*','operations.requests.*','operations.services.read','operations.feedback.*','operations.subscriptions.read','operations.domains.read','operations.hosting.read','crm.contacts.read','crm.companies.read','crm.clients.read','communications.*','documents.documents.read','knowledge.*','ai.assistant.use','ai.conversations.read','ai.conversations.create','ai.agents.read','portal.access'])
    ) as x(role_name, codes)
  loop
    v_codes := r.codes;
    insert into role_permissions (role_id, permission_id)
    select ro.id, p.id
    from roles ro
    join permissions p on p.code = any(v_codes) or (v_codes && array['*'] and p.code = '*')
    where ro.name = r.role_name
    on conflict do nothing;
  end loop;

  -- Client role: portal only
  insert into role_permissions (role_id, permission_id)
  select ro.id, p.id from roles ro join permissions p on p.code like 'portal.%' or p.code = 'portal.*'
  where ro.name = 'Client'
  on conflict do nothing;

  -- Contractor role
  insert into role_permissions (role_id, permission_id)
  select ro.id, p.id from roles ro join permissions p on p.code in (
    'projects.projects.read','projects.tasks.read','projects.tasks.update','projects.time.read','projects.time.create',
    'projects.milestones.read','projects.deliverables.read','documents.documents.read','knowledge.articles.read',
    'communications.notifications.read','communications.notifications.update','ai.assistant.use',
    'ai.conversations.read','ai.conversations.create','ai.agents.read'
  ) where ro.name = 'Contractor'
  on conflict do nothing;
end
$grants$;

-- ---------------------------------------------------------------------------
-- Sales pipelines
-- ---------------------------------------------------------------------------
insert into pipelines (name, description, is_default) values
  ('Re-EL Core Sales Pipeline', 'Default pipeline for new business opportunities.', true)
on conflict (name) do nothing;

insert into pipeline_stages (pipeline_id, name, position, probability, is_won, is_lost)
select p.id, s.name, s.pos, s.prob, s.won, s.lost
from pipelines p
cross join (values
  ('New opportunity', 1, 5, false, false),
  ('Qualification', 2, 15, false, false),
  ('Initial contact', 3, 25, false, false),
  ('Discovery', 4, 35, false, false),
  ('Requirements gathering', 5, 45, false, false),
  ('Proposal preparation', 6, 60, false, false),
  ('Proposal sent', 7, 70, false, false),
  ('Negotiation', 8, 85, false, false),
  ('Won', 9, 100, true, false),
  ('Lost', 10, 0, false, true)
) as s(name, pos, prob, won, lost)
where p.is_default = true
on conflict (pipeline_id, name) do nothing;

-- ---------------------------------------------------------------------------
-- Catalogues
-- ---------------------------------------------------------------------------
insert into service_categories (name, description, position) values
  ('Websites & Web Applications', 'Business websites, e-commerce and web applications', 1),
  ('Branding & Design', 'Brand identity, graphic design and creative assets', 2),
  ('Software Development', 'Custom software, automation and integrations', 3),
  ('Digital Marketing', 'SEO, content, social media and campaigns', 4),
  ('Managed Services', 'Hosting, domains, maintenance and support retainers', 5),
  ('Consulting & Training', 'Technology consulting, workshops and training', 6)
on conflict (name) do nothing;

insert into expense_categories (name, description, is_system) values
  ('Hosting', 'Web hosting and server costs', true),
  ('Domains', 'Domain registrations and renewals', true),
  ('Software Subscriptions', 'SaaS tools and licences', true),
  ('Marketing', 'Advertising and campaign spend', true),
  ('Equipment', 'Hardware and equipment', true),
  ('Transport', 'Travel and transport', true),
  ('Contractors', 'Contractor fees', true),
  ('Internet', 'Connectivity and data', true),
  ('Administration', 'Bank charges, compliance and office costs', true),
  ('Other', 'Other business expenses', true)
on conflict (name) do nothing;

insert into leave_types (name, days_per_year, is_paid, requires_approval, colour) values
  ('Annual Leave', 21, true, true, '#2875CE'),
  ('Sick Leave', 10, true, true, '#D99712'),
  ('Family Responsibility', 3, true, true, '#168B55'),
  ('Unpaid Leave', 0, false, true, '#64748B'),
  ('Study Leave', 5, true, true, '#7C3AED')
on conflict (name) do nothing;

insert into lead_sources (name, channel, description) values
  ('Website Enquiry', 'website', 'Enquiry submitted through re-el.co.za'),
  ('Referral', 'referral', 'Referred by an existing client or partner'),
  ('Outreach', 'outreach', 'Generated through proactive outreach'),
  ('WhatsApp', 'whatsapp', 'Enquiry received via WhatsApp'),
  ('Email', 'email', 'Enquiry received by email'),
  ('Social Media', 'social', 'Enquiry from social media channels'),
  ('Google Search', 'seo', 'Organic search enquiry'),
  ('Partner / Agency', 'partner', 'Partner or agency introduction'),
  ('Event', 'event', 'Met at an event or exhibition'),
  ('Other', 'other', 'Other source')
on conflict (name) do nothing;

insert into prospect_sources (name, description) values
  ('Google Maps', 'Local business discovery'),
  ('Google Search', 'Manual web research'),
  ('LinkedIn', 'Professional network research'),
  ('Facebook', 'Facebook business pages'),
  ('Instagram', 'Instagram business profiles'),
  ('Business Directory', 'Industry or local directories'),
  ('Referral List', 'Imported referral or partner list'),
  ('Website Enquiry', 'Inbound enquiry'),
  ('Other', 'Other source')
on conflict (name) do nothing;

insert into marketing_channels (name, type, description) values
  ('Website', 'owned', 're-el.co.za and related web properties'),
  ('Facebook', 'social', 'Facebook business page'),
  ('Instagram', 'social', 'Instagram business profile'),
  ('LinkedIn', 'social', 'LinkedIn company page'),
  ('TikTok', 'social', 'TikTok business account'),
  ('Email', 'owned', 'Email marketing through authorised mail provider'),
  ('WhatsApp', 'messaging', 'WhatsApp Business Platform'),
  ('Google Ads', 'paid', 'Google advertising'),
  ('Meta Ads', 'paid', 'Facebook and Instagram advertising')
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- Tax configuration, financial accounts, marketing strategy defaults
-- ---------------------------------------------------------------------------
insert into tax_configurations (name, rate, effective_from, is_default, is_active, notes) values
  ('No VAT (not VAT registered)', 0, '2020-01-01', true, true, 'Default until Re-EL is VAT registered. Invoices will show no VAT.'),
  ('South Africa VAT', 15, '2018-04-01', false, true, 'Standard VAT rate of 15%. Activate and set as default only when the organisation is VAT registered.')
on conflict do nothing;

insert into financial_accounts (name, account_type, opening_balance, currency) values
  ('Business Cheque Account', 'bank', 0, 'ZAR')
on conflict do nothing;

insert into document_categories (name, slug, description, storage_prefix, is_system) values
  ('Company Records', 'company-records', 'Registration documents, policies and company records', 'company', true),
  ('Contracts', 'contracts', 'Signed contracts and agreements', 'contracts', true),
  ('Proposals', 'proposals', 'Proposal documents', 'clients', true),
  ('Quotations', 'quotations', 'Quotation documents', 'clients', true),
  ('Invoices', 'invoices', 'Invoices and statements', 'finance', true),
  ('Receipts', 'receipts', 'Payment receipts', 'finance', true),
  ('Project Files', 'project-files', 'Project working files and deliverables', 'projects', true),
  ('Client Assets', 'client-assets', 'Assets supplied by clients', 'clients', true),
  ('Marketing Material', 'marketing-material', 'Marketing collateral and creative', 'marketing', true),
  ('Technical Documents', 'technical-documents', 'Technical documentation and runbooks', 'knowledge', true),
  ('HR Documents', 'hr-documents', 'Employment and contractor documents', 'hr', true),
  ('Financial Documents', 'financial-documents', 'Financial records and reports', 'finance', true)
on conflict (slug) do nothing;

insert into knowledge_categories (name, slug, description, position, icon) values
  ('Business Policies', 'business-policies', 'Company policies and governance', 1, 'shield'),
  ('Standard Operating Procedures', 'standard-operating-procedures', 'Step-by-step operating procedures', 2, 'list-checks'),
  ('Sales Procedures', 'sales-procedures', 'Sales process and deal closure', 3, 'trending-up'),
  ('Outreach Playbooks', 'outreach-playbooks', 'Prospecting and outreach playbooks', 4, 'send'),
  ('Marketing Guidelines', 'marketing-guidelines', 'Brand, content and campaign guidelines', 5, 'megaphone'),
  ('Development Standards', 'development-standards', 'Engineering and coding standards', 6, 'code'),
  ('Deployment Documentation', 'deployment-documentation', 'Deployment and release guides', 7, 'rocket'),
  ('Troubleshooting', 'troubleshooting', 'Common issues and fixes', 8, 'wrench'),
  ('Client Onboarding', 'client-onboarding', 'Onboarding guides and checklists', 9, 'user-plus'),
  ('Service Delivery', 'service-delivery', 'Delivery standards and QA', 10, 'package-check'),
  ('Finance Procedures', 'finance-procedures', 'Invoicing, payments and finance procedures', 11, 'calculator'),
  ('Internal Training', 'internal-training', 'Training material and onboarding for the team', 12, 'graduation-cap'),
  ('Product Documentation', 'product-documentation', 'Re-EL products and services documentation', 13, 'book-open'),
  ('Lessons Learned', 'lessons-learned', 'Retrospectives and lessons learned', 14, 'lightbulb')
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------------
-- System settings & integrations
-- ---------------------------------------------------------------------------
insert into system_settings (key, value, category, description) values
  ('business_profile', '{"name":"Re-EL Branding & Technologies","legal_name":"","email":"","phone":"","website":"https://re-el.co.za","address_line1":"","city":"","province":"Gauteng","postal_code":"","country":"South Africa","registration_number":"","vat_number":"","tax_number":""}', 'general', 'Business identity used on documents'),
  ('invoice_settings', '{"default_terms":"Payment due within 30 days of invoice date.","default_validity_days":30,"default_tax_rate":0,"invoice_footer":"Thank you for doing business with Re-EL.","payment_details":""}', 'finance', 'Default invoice, quotation and tax behaviour'),
  ('business_hours', '{"start":"08:00","end":"17:00","days":[1,2,3,4,5],"timezone":"Africa/Johannesburg"}', 'general', 'Operating hours used for scheduling'),
  ('security_settings', '{"session_timeout_minutes":480,"require_mfa":false,"allow_client_portal":true,"audit_retention_days":2555}', 'security', 'Security and retention configuration'),
  ('ai_settings', '{"default_provider":"","default_model":"","monthly_budget_usd":0,"require_approval_for_execute":true}', 'ai', 'Default AI provider selection and budgets'),
  ('portal_settings', '{"welcome_message":"Welcome to the Re-EL Client Portal. Track your projects, review deliverables, view quotations and invoices, and talk to our team.","allow_asset_upload":true,"allow_quote_acceptance":true}', 'portal', 'Client portal configuration'),
  ('numbering', '{"CLIENT":"RE-CL-00001","LEAD":"RE-LD-00001","OPPORTUNITY":"RE-OP-00001","PROJECT":"RE-PR-00001","QUOTATION":"RE-QT-{YYYY}-00001","PROPOSAL":"RE-PP-00001","INVOICE":"RE-INV-{YYYY}-00001","CREDIT_NOTE":"RE-CN-{YYYY}-00001","RECEIPT":"RE-RC-{YYYY}-00001","TICKET":"RE-ST-00001"}', 'general', 'Document numbering formats (configure in document_sequences)'),
  ('outreach_settings', '{"default_daily_limit":25,"stop_on_reply":true,"require_approval_to_send":true}', 'outreach', 'Outreach safety defaults'),
  ('backup_settings', '{"frequency":"daily","retention_days":30,"verify_after_backup":true,"export_format":"sql"}', 'security', 'Backup and recovery configuration')
on conflict (key) do nothing;

insert into integrations (key, name, category, provider, description, status, is_enabled) values
  ('supabase', 'Supabase (Database & Auth)', 'database', 'Supabase', 'PostgreSQL database, authentication and row level security.', 'not_configured', false),
  ('cloudflare_r2', 'Cloudflare R2 Storage', 'storage', 'Cloudflare R2', 'Private object storage for documents and brand assets.', 'not_configured', false),
  ('reel_mailer', 'Re-EL Mailer', 'email', 'Re-EL Mailer', 'Primary business email delivery service.', 'not_configured', false),
  ('resend', 'Resend', 'email', 'Resend', 'Transactional email fallback delivery.', 'not_configured', false),
  ('whatsapp', 'WhatsApp Business Platform', 'messaging', 'Meta', 'Official WhatsApp Business Platform messaging.', 'not_configured', false),
  ('google_calendar', 'Google Calendar', 'calendar', 'Google', 'Meeting and business calendar synchronisation.', 'not_configured', false),
  ('google_search_console', 'Google Search Console', 'analytics', 'Google', 'Search performance data for SEO management.', 'not_configured', false),
  ('google_analytics', 'Google Analytics', 'analytics', 'Google', 'Website traffic and conversion analytics.', 'not_configured', false),
  ('payfast', 'PayFast', 'payments', 'PayFast', 'Online payment collection and signed ITN callbacks.', 'not_configured', false),
  ('yoco', 'Yoco', 'payments', 'Yoco', 'Card payment collection and webhook verification.', 'not_configured', false),
  ('github', 'GitHub', 'development', 'GitHub', 'Source control and deployment references.', 'not_configured', false),
  ('openai', 'OpenAI', 'ai', 'OpenAI', 'AI model provider.', 'not_configured', false),
  ('anthropic', 'Anthropic', 'ai', 'Anthropic', 'AI model provider.', 'not_configured', false),
  ('google_ai', 'Google AI (Gemini)', 'ai', 'Google', 'AI model provider.', 'not_configured', false)
on conflict (key) do nothing;

insert into ai_provider_configs (provider, name, default_model, models, is_active, is_default) values
  ('openai', 'OpenAI', 'gpt-4o-mini', array['gpt-4o-mini','gpt-4o','gpt-4.1-mini','gpt-4.1'], true, false),
  ('anthropic', 'Anthropic', 'claude-3-5-haiku-latest', array['claude-3-5-haiku-latest','claude-3-5-sonnet-latest','claude-sonnet-4-20250514'], true, false),
  ('google', 'Google AI', 'gemini-2.0-flash', array['gemini-2.0-flash','gemini-1.5-pro'], true, false)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- System AI agent profiles (provider-independent; model resolved at runtime)
-- ---------------------------------------------------------------------------
insert into ai_agents (slug, name, description, category, instructions, allowed_tools, permissions, requires_approval_for, is_system, icon) values
  ('executive-agent', 'Executive Agent', 'Daily briefings, priorities and business performance summaries.', 'executive',
   'You are the Executive Agent for Re-EL Branding & Technologies. Always use the business tools to retrieve real data before answering. Summarise clearly and prioritise actions by business impact. Never invent figures, clients or events. Cite record names and numbers.',
   array['get_business_overview','list_overdue_invoices','list_tasks_due','list_projects_behind_schedule','get_pipeline_forecast','get_financial_summary','list_contacts_needing_followup','generate_report','search_knowledge'],
   array['crm.*.read','sales.*.read','projects.*.read','finance.*.read','operations.*.read','communications.*.read','knowledge.articles.read'],
   array['execute'], true, 'crown'),
  ('crm-agent', 'CRM Agent', 'Contact analysis, relationship summaries and data hygiene.', 'crm',
   'You are the CRM Agent. Use contact and client tools to answer questions about relationships. Summarise interaction history accurately and suggest next actions. Never fabricate contact details.',
   array['search_contacts','get_client_profile','list_contacts_needing_followup','create_lead','update_lead','create_follow_up','search_knowledge','prepare_email'],
   array['crm.*.read','crm.contacts.create','crm.activities.create','outreach.followups.create'],
   array['execute'], true, 'users'),
  ('sales-agent', 'Sales Agent', 'Lead qualification, pipeline analysis and deal assistance.', 'sales',
   'You are the Sales Agent. Analyse opportunities, qualify leads using the lead scoring model and prepare quotations from the service catalogue. Only prepare documents; external sending and deal closure require human approval.',
   array['search_contacts','search_opportunities','get_pipeline_forecast','create_opportunity','generate_quotation','get_services','prepare_email','create_follow_up','search_knowledge'],
   array['crm.*.read','sales.*.read','sales.quotations.create','sales.quotations.update','sales.opportunities.create','sales.opportunities.update'],
   array['execute'], true, 'trending-up'),
  ('research-agent', 'Research Agent', 'Business and market research with verified facts separated from assumptions.', 'research',
   'You are the Research Agent. Separate verified facts, observations and assumptions explicitly. When researching a prospect, list potential opportunities and a suggested approach. Never present unverified assumptions as facts.',
   array['get_prospect','search_contacts','search_knowledge','save_prospect_research','generate_report'],
   array['outreach.prospects.read','outreach.prospects.update','knowledge.articles.read'],
   array['execute'], true, 'search'),
  ('outreach-agent', 'Outreach Agent', 'Personalised outreach preparation and follow-up planning.', 'outreach',
   'You are the Outreach Agent. Draft concise, respectful, personalised outreach messages grounded in prospect research. Always respect the suppression list and opt-outs. Sending requires approval.',
   array['get_prospect','prepare_outreach_message','create_follow_up','search_knowledge'],
   array['outreach.prospects.read','outreach.messages.create','outreach.followups.create'],
   array['execute'], true, 'send'),
  ('marketing-agent', 'Marketing Agent', 'Content drafts, campaign plans and channel assistance.', 'marketing',
   'You are the Marketing Agent. Prepare campaign concepts, content drafts and channel plans aligned to Re-EL brand guidelines. Publishing requires an authorised integration and human approval.',
   array['search_knowledge','create_content_draft','generate_marketing_campaign_plan','generate_report'],
   array['marketing.content.read','marketing.content.create','marketing.campaigns.read','knowledge.articles.read'],
   array['execute'], true, 'megaphone'),
  ('project-agent', 'Project Agent', 'Task, deadline, workload and project health monitoring.', 'projects',
   'You are the Project Agent. Check project status using tools, identify overdue and blocked work, and propose realistic next steps. You may create tasks and project plans but never mark work complete without evidence.',
   array['get_project_status','list_projects_behind_schedule','list_tasks_due','create_project','create_task','generate_report','search_knowledge'],
   array['projects.*.read','projects.projects.create','projects.tasks.create','projects.tasks.update','knowledge.articles.read'],
   array['execute'], true, 'kanban'),
  ('finance-agent', 'Finance Agent', 'Financial analysis, invoice follow-up and reporting.', 'finance',
   'You are the Finance Agent. Use finance tools for every figure. Distinguish cash received from invoiced revenue and never present management estimates as statutory statements. Recording transactions, issuing documents and sending reminders require approval.',
   array['get_financial_summary','search_invoices','list_overdue_invoices','create_expense_draft','generate_report','prepare_email','create_follow_up','search_knowledge'],
   array['finance.*.read','finance.expenses.create','sales.quotations.read','projects.projects.read','knowledge.articles.read'],
   array['execute'], true, 'calculator'),
  ('documentation-agent', 'Documentation Agent', 'Reports, SOPs, proposals and client documentation drafts.', 'documentation',
   'You are the Documentation Agent. Produce well-structured drafts using Re-EL knowledge sources and real business data. Mark documents as drafts for human review.',
   array['search_knowledge','get_client_profile','get_project_status','generate_report','create_knowledge_draft'],
   array['knowledge.articles.read','knowledge.articles.create','documents.*.read','crm.*.read'],
   array['execute'], true, 'file-text'),
  ('support-agent', 'Support Agent', 'Ticket triage, classification and response preparation.', 'support',
   'You are the Support Agent. Classify support tickets by category and priority and prepare helpful, empathetic responses grounded in the knowledge base. Do not promise work outside service scope.',
   array['search_tickets','search_knowledge','prepare_support_reply','create_task'],
   array['operations.support.read','operations.support.update','knowledge.articles.read','projects.tasks.create'],
   array['execute'], true, 'life-buoy'),
  ('intelligence-agent', 'Intelligence Agent', 'Cross-module business performance analysis.', 'intelligence',
   'You are the Intelligence Agent. Combine data from CRM, sales, projects, finance and marketing to explain business performance. Show how each conclusion was calculated and highlight data gaps.',
   array['get_business_overview','get_pipeline_forecast','get_financial_summary','list_projects_behind_schedule','list_overdue_invoices','get_revenue_by_service','get_marketing_performance','generate_report'],
   array['crm.*.read','sales.*.read','projects.*.read','finance.*.read','marketing.*.read','operations.*.read','knowledge.articles.read'],
   array['execute'], true, 'brain')
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------------
-- Project templates
-- ---------------------------------------------------------------------------
insert into project_templates (name, description, category, default_tasks, default_milestones, default_checklist) values
  ('Website Design & Build', 'Standard website project from kickoff to launch and handover.', 'Websites', 
   '[{"title":"Kickoff meeting and requirements confirmation","position":1,"estimated_hours":2,"priority":"high","due_offset_days":2},{"title":"Collect brand assets and content","position":2,"estimated_hours":4,"priority":"high","due_offset_days":5},{"title":"Sitemap and page structure","position":3,"estimated_hours":3,"priority":"normal","due_offset_days":6},{"title":"Wireframes and design concepts","position":4,"estimated_hours":16,"priority":"high","due_offset_days":12},{"title":"Client design approval","position":5,"estimated_hours":2,"priority":"high","due_offset_days":15},{"title":"Build pages (responsive)","position":6,"estimated_hours":40,"priority":"high","due_offset_days":25},{"title":"Forms, integrations and analytics","position":7,"estimated_hours":8,"priority":"normal","due_offset_days":28},{"title":"QA testing and fixes","position":8,"estimated_hours":8,"priority":"high","due_offset_days":32},{"title":"Client review and revisions","position":9,"estimated_hours":6,"priority":"normal","due_offset_days":36},{"title":"Launch, verification and handover training","position":10,"estimated_hours":4,"priority":"high","due_offset_days":40}]'::jsonb,
   '[{"name":"Design approved","due_offset_days":15,"completion_criteria":"Client signs off design concepts","billing_trigger":"deposit"},{"name":"Development complete","due_offset_days":30,"completion_criteria":"All pages built and tested"},{"name":"Launch & handover","due_offset_days":40,"completion_criteria":"Live site verified and handover completed","billing_trigger":"final"}]'::jsonb,
   '[{"title":"Functional testing of all pages and forms","category":"quality"},{"title":"Responsive testing (mobile, tablet, desktop)","category":"quality"},{"title":"Cross-browser testing","category":"quality"},{"title":"Form validation and delivery tested","category":"quality"},{"title":"Security review (headers, exposure, access)","category":"security"},{"title":"SEO checks (titles, meta, sitemap, indexing)","category":"quality"},{"title":"Performance checks","category":"quality"},{"title":"Client acceptance","category":"quality"},{"title":"Deployment verification","category":"handover"},{"title":"Handover pack and training","category":"handover"}]'::jsonb),
  ('Brand Identity & Design', 'Logo, identity system and brand guidelines.', 'Design',
   '[{"title":"Brand discovery workshop","position":1,"estimated_hours":3,"priority":"high","due_offset_days":3},{"title":"Research and moodboards","position":2,"estimated_hours":6,"priority":"normal","due_offset_days":6},{"title":"Logo concepts","position":3,"estimated_hours":16,"priority":"high","due_offset_days":12},{"title":"Client feedback and refinement","position":4,"estimated_hours":8,"priority":"high","due_offset_days":16},{"title":"Final identity system","position":5,"estimated_hours":12,"priority":"high","due_offset_days":20},{"title":"Brand guidelines document","position":6,"estimated_hours":8,"priority":"normal","due_offset_days":24},{"title":"Asset handover","position":7,"estimated_hours":2,"priority":"normal","due_offset_days":25}]'::jsonb,
   '[{"name":"Concepts presented","due_offset_days":12,"completion_criteria":"Three concepts presented"},{"name":"Identity approved","due_offset_days":18,"completion_criteria":"Client approves final logo and colours"},{"name":"Brand pack delivered","due_offset_days":25,"completion_criteria":"Guidelines and all assets handed over"}]'::jsonb,
   '[{"title":"Logo files exported in required formats","category":"quality"},{"title":"Colour palette documented (HEX, RGB, CMYK)","category":"quality"},{"title":"Typography documented","category":"quality"},{"title":"Client approval recorded","category":"quality"},{"title":"Brand assets uploaded to document library","category":"handover"}]'::jsonb),
  ('Monthly Maintenance Retainer', 'Recurring website maintenance and support delivery.', 'Managed Services',
   '[{"title":"Monthly backups verified","position":1,"estimated_hours":1,"priority":"normal","due_offset_days":5},{"title":"Updates and security patching","position":2,"estimated_hours":2,"priority":"high","due_offset_days":7},{"title":"Uptime, performance and SEO health check","position":3,"estimated_hours":1,"priority":"normal","due_offset_days":10},{"title":"Monthly client report","position":4,"estimated_hours":1,"priority":"normal","due_offset_days":15}]'::jsonb,
   '[{"name":"Monthly maintenance completed","due_offset_days":15,"completion_criteria":"All checks completed and report sent"}]'::jsonb,
   '[{"title":"Backup verified","category":"quality"},{"title":"Updates applied and tested","category":"quality"},{"title":"Security scan completed","category":"security"},{"title":"Client report prepared","category":"handover"}]'::jsonb),
  ('Software Development Sprint', 'Custom software feature or integration delivery.', 'Software',
   '[{"title":"Requirements and acceptance criteria","position":1,"estimated_hours":4,"priority":"high","due_offset_days":3},{"title":"Technical design","position":2,"estimated_hours":4,"priority":"high","due_offset_days":5},{"title":"Implementation","position":3,"estimated_hours":24,"priority":"high","due_offset_days":15},{"title":"Automated tests","position":4,"estimated_hours":6,"priority":"high","due_offset_days":16},{"title":"Code review","position":5,"estimated_hours":2,"priority":"normal","due_offset_days":17},{"title":"Staging deployment and verification","position":6,"estimated_hours":2,"priority":"normal","due_offset_days":18},{"title":"Client acceptance and release","position":7,"estimated_hours":2,"priority":"high","due_offset_days":20}]'::jsonb,
   '[{"name":"Design approved","due_offset_days":5,"completion_criteria":"Technical design accepted"},{"name":"Feature complete","due_offset_days":16,"completion_criteria":"Implementation and tests complete"},{"name":"Released","due_offset_days":20,"completion_criteria":"Deployed, verified and accepted"}]'::jsonb,
   '[{"title":"Acceptance criteria verified","category":"quality"},{"title":"Automated tests passing","category":"quality"},{"title":"Security review completed","category":"security"},{"title":"Deployment verification passed","category":"handover"},{"title":"Documentation updated","category":"handover"}]'::jsonb),
  ('Client Onboarding', 'Default onboarding checklist for every new client.', 'Onboarding',
   '[{"title":"Confirm client details and billing information","position":1,"estimated_hours":1,"priority":"high","due_offset_days":1},{"title":"Confirm service scope and quotation acceptance","position":2,"estimated_hours":1,"priority":"high","due_offset_days":1},{"title":"Confirm deposit or payment terms","position":3,"estimated_hours":1,"priority":"high","due_offset_days":2},{"title":"Collect requirements and brand assets","position":4,"estimated_hours":2,"priority":"high","due_offset_days":4},{"title":"Confirm communication channel and key contacts","position":5,"estimated_hours":1,"priority":"normal","due_offset_days":3},{"title":"Schedule kickoff meeting","position":6,"estimated_hours":1,"priority":"normal","due_offset_days":5}]'::jsonb,
   '[{"name":"Onboarding complete","due_offset_days":5,"completion_criteria":"All onboarding items completed"}]'::jsonb,
   '[{"title":"Confirm client details","category":"onboarding"},{"title":"Confirm service scope","category":"onboarding"},{"title":"Confirm quotation acceptance","category":"onboarding"},{"title":"Confirm deposit/payment terms","category":"onboarding"},{"title":"Collect requirements","category":"onboarding"},{"title":"Collect assets","category":"onboarding"},{"title":"Confirm communication channel","category":"onboarding"},{"title":"Create project","category":"onboarding"},{"title":"Schedule kickoff meeting","category":"onboarding"}]'::jsonb)
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- Message templates
-- ---------------------------------------------------------------------------
insert into message_templates (name, channel, category, subject, body, variables, status, is_system) values
  ('Outreach — Initial Introduction', 'email', 'outreach', 'Quick idea for {{company}}',
   'Hi {{first_name}},\n\nI came across {{company}} while researching {{industry}} businesses in {{location}}. I noticed {{observation}}.\n\nAt Re-EL Branding & Technologies we help businesses like yours with {{service}}. I would love to share a few practical ideas — would you be open to a short 15-minute call this week?\n\nKind regards,\n{{sender_name}}\nRe-EL Branding & Technologies\n{{sender_email}} | {{sender_phone}}',
   array['company','first_name','industry','location','observation','service','sender_name','sender_email','sender_phone'], 'active', true),
  ('Outreach — Follow-up 1', 'email', 'follow_up', 'Re: Quick idea for {{company}}',
   'Hi {{first_name}},\n\nJust following up on my note about {{service}} for {{company}}. I have put together a short outline of what could be improved first.\n\nWould a quick call on {{proposed_day}} suit you?\n\nKind regards,\n{{sender_name}}',
   array['first_name','company','service','proposed_day','sender_name'], 'active', true),
  ('Outreach — Follow-up 2', 'email', 'follow_up', 'One more idea for {{company}}',
   'Hi {{first_name}},\n\nI wanted to share one more thought: {{key_insight}}. If this is not a priority right now, no problem at all — just let me know and I will close the loop.\n\nKind regards,\n{{sender_name}}',
   array['first_name','company','key_insight','sender_name'], 'active', true),
  ('Outreach — Final Follow-up', 'email', 'follow_up', 'Should I close the loop, {{first_name}}?',
   'Hi {{first_name}},\n\nI have not heard back, so I will assume the timing is not right. I will not follow up again unless you reply. If things change, simply reply to this email.\n\nKind regards,\n{{sender_name}}',
   array['first_name','sender_name'], 'active', true),
  ('Quotation Follow-up', 'email', 'follow_up', 'Your quotation {{quotation_number}} from Re-EL',
   'Hi {{first_name}},\n\nI hope you have had a chance to review quotation {{quotation_number}} for {{service}}. It is valid until {{valid_until}}.\n\nHappy to answer any questions or adjust the scope. Would you like to proceed?\n\nKind regards,\n{{sender_name}}',
   array['first_name','quotation_number','service','valid_until','sender_name'], 'active', true),
  ('Invoice Reminder', 'email', 'follow_up', 'Friendly reminder: invoice {{invoice_number}} is due',
   'Hi {{first_name}},\n\nThis is a friendly reminder that invoice {{invoice_number}} for {{amount}} is due on {{due_date}}. If payment has already been made, please ignore this message.\n\nKind regards,\n{{sender_name}}\nRe-EL Branding & Technologies',
   array['first_name','invoice_number','amount','due_date','sender_name'], 'active', true),
  ('Welcome & Onboarding', 'email', 'transactional', 'Welcome to Re-EL — next steps for {{project_name}}',
   'Hi {{first_name}},\n\nThank you for choosing Re-EL Branding & Technologies. We are excited to get started on {{project_name}}.\n\nNext steps:\n1. Confirm your project details and key contacts.\n2. Share any brand assets and content we will need.\n3. We will schedule a kickoff meeting.\n\nYour project reference is {{project_code}}.\n\nKind regards,\n{{sender_name}}',
   array['first_name','project_name','project_code','sender_name'], 'active', true),
  ('Support — Acknowledgement', 'email', 'support', 'We have received your request ({{ticket_number}})',
   'Hi {{first_name}},\n\nThank you for contacting Re-EL Support. Your request {{ticket_number}} has been received and assigned to our team. We will respond as soon as possible.\n\nKind regards,\nRe-EL Support',
   array['first_name','ticket_number'], 'active', true),
  ('Meeting Follow-up', 'email', 'follow_up', 'Follow-up from our meeting: {{meeting_title}}',
   'Hi {{first_name}},\n\nThank you for your time today. As discussed:\n\n{{decisions}}\n\nNext steps:\n{{next_steps}}\n\nKind regards,\n{{sender_name}}',
   array['first_name','meeting_title','decisions','next_steps','sender_name'], 'active', true),
  ('Outreach — WhatsApp Initial', 'whatsapp', 'outreach', null,
   'Hi {{first_name}}, this is {{sender_name}} from Re-EL Branding & Technologies. I came across {{company}} and had an idea about {{service}} that could help. May I share a short outline here? Reply STOP to opt out.',
   array['first_name','sender_name','company','service'], 'active', true),
  ('Feedback Request', 'email', 'transactional', 'How did we do on {{project_name}}?',
   'Hi {{first_name}},\n\nThank you for working with Re-EL on {{project_name}}. We would value your feedback — it takes about two minutes: {{feedback_link}}\n\nKind regards,\n{{sender_name}}',
   array['first_name','project_name','feedback_link','sender_name'], 'active', true)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Workflow templates (A–E)
-- ---------------------------------------------------------------------------
insert into workflows (name, description, category, status, trigger_type, trigger_config, conditions, actions, approval_gate, is_template, template_key) values
  ('Workflow A — New Lead', 'Validates contact details, checks duplicates, assigns category, creates a follow-up task and notifies the responsible user when a lead is created.',
   'CRM', 'active', 'record_created', '{"entity":"leads"}',
   '[{"field":"email","operator":"is_not_empty","value":null,"group":"and"}]',
   '[{"type":"create_task","config":{"title":"Follow up with new lead {{title}}","description":"New lead {{lead_number}} was created. Validate details, check for duplicates and make first contact.","priority":"high","due_in_days":1,"assigned_to_from":"owner_id","related_type":"lead","related_id_from":"id"}},{"type":"update_record","config":{"entity":"leads","id_from":"id","set":{"status":"Researching"}}},{"type":"create_notification","config":{"to_from":"owner_id","fallback_role":"Sales Manager","category":"crm","title":"New lead: {{title}}","body":"Lead {{lead_number}} requires follow-up.","priority":"high","related_type":"lead","related_id_from":"id","action_url":"/app/crm/leads/{{id}}"}}]'::jsonb,
   false, true, 'new_lead'),
  ('Workflow B — Deal Closure', 'Runs when an opportunity is marked won. Creates onboarding tasks, a welcome email draft and notifies the project manager.',
   'Sales', 'active', 'status_changed', '{"entity":"opportunities","field":"status","to":"won"}',
   '[]',
   '[{"type":"create_task","config":{"title":"Run client onboarding for {{title}}","description":"Opportunity {{opportunity_number}} was won. Confirm onboarding checklist, kickoff and project setup.","priority":"high","due_in_days":1,"assigned_to_from":"owner_id","related_type":"opportunity","related_id_from":"id"}},{"type":"prepare_email","config":{"template_name":"Welcome & Onboarding","to_from":"contact_email","related_type":"opportunity","related_id_from":"id"}},{"type":"create_notification","config":{"to_from":"owner_id","fallback_role":"Operations Manager","category":"sales","title":"Deal won: {{title}}","body":"Opportunity {{opportunity_number}} was won. Project and invoice drafts were generated.","priority":"high","related_type":"opportunity","related_id_from":"id","action_url":"/app/sales/opportunities"}}]'::jsonb,
   false, true, 'deal_closure'),
  ('Workflow C — Invoice Follow-up', 'Checks overdue invoices, creates a follow-up task, prepares a reminder and requests approval before sending.',
   'Finance', 'active', 'invoice_overdue', '{"days_overdue":1}',
   '[]',
   '[{"type":"create_task","config":{"title":"Follow up on invoice {{invoice_number}}","description":"Invoice {{invoice_number}} for {{client_name}} is overdue. Balance due: {{balance_due}} {{currency}}.","priority":"high","due_in_days":1,"assigned_to_from":"owner_id","related_type":"invoice","related_id_from":"id"}},{"type":"prepare_email","config":{"template_name":"Invoice Reminder","to_from":"billing_email","related_type":"invoice","related_id_from":"id"}},{"type":"create_notification","config":{"to_from":"owner_id","fallback_role":"Finance Manager","category":"finance","title":"Overdue invoice {{invoice_number}}","body":"Follow-up prepared and awaiting approval before sending.","priority":"high","related_type":"invoice","related_id_from":"id","action_url":"/app/finance/invoices/{{id}}"}}]'::jsonb,
   true, true, 'invoice_follow_up'),
  ('Workflow D — Project Completion', 'Creates QA and handover checks, prepares a feedback request and creates a retention opportunity when a project is completed.',
   'Projects', 'active', 'status_changed', '{"entity":"projects","field":"project_status","to":"Completed"}',
   '[]',
   '[{"type":"create_task","config":{"title":"Client acceptance and handover for {{name}}","description":"Confirm client acceptance, final invoice verification and handover pack.","priority":"normal","due_in_days":3,"assigned_to_from":"project_manager_id","related_type":"project","related_id_from":"id"}},{"type":"prepare_email","config":{"template_name":"Feedback Request","to_from":"client_email","related_type":"project","related_id_from":"id","extra":{"feedback_link":"{{portal_url}}/portal/feedback"}}},{"type":"create_record","config":{"entity":"service_requests","values":{"title":"Retention check-in for completed project {{project_code}}","status":"new","priority":"normal","client_id_from":"client_id","description":"Schedule a 30-day check-in and identify follow-on or recurring service opportunities."}}}]'::jsonb,
   false, true, 'project_completion'),
  ('Workflow E — Domain Renewal', 'Creates a renewal task, notifies the responsible user and records the outcome when a domain renewal approaches.',
   'Client Services', 'active', 'date_reached', '{"entity":"renewal_records","date_field":"due_date","days_before":30}',
   '[]',
   '[{"type":"create_task","config":{"title":"Process {{renewal_type}} renewal for {{title}}","description":"Renewal is due on {{due_date}}. Confirm client billing status and process the renewal.","priority":"high","due_in_days":2,"fallback_role":"Operations Manager","related_type":"renewal","related_id_from":"id"}},{"type":"create_notification","config":{"fallback_role":"Operations Manager","category":"operations","title":"Renewal due: {{title}}","body":"Renewal due {{due_date}}. Task created.","priority":"high","related_type":"renewal","related_id_from":"id","action_url":"/app/clients/renewals"}}]'::jsonb,
   false, true, 'domain_renewal')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Knowledge base starter articles (operational documentation)
-- ---------------------------------------------------------------------------
insert into knowledge_articles (title, slug, category_id, summary, content, classification, status, department, tags, last_reviewed_at)
select a.title, a.slug, c.id, a.summary, a.content, a.classification, 'published', a.department, a.tags, now()
from (values
  ('Client Onboarding Standard Procedure', 'client-onboarding-sop', 'standard-operating-procedures',
   'How Re-EL onboards a new client from a won deal to kickoff.',
   '# Client Onboarding SOP\n\n1. Confirm the client company, primary contact and billing details.\n2. Confirm the accepted quotation or proposal and the agreed scope.\n3. Confirm deposit or payment terms and issue the first invoice if applicable.\n4. Collect requirements, brand assets and access details through the client portal.\n5. Confirm the preferred communication channel and key contacts.\n6. Create the project from the correct project template and assign the project manager.\n7. Schedule the kickoff meeting and send the welcome email.\n8. Record all onboarding activities against the client record.\n\nA client is not considered onboarded until every checklist item on the onboarding project is complete.',
   'sop', 'operations', array['onboarding','client-services','sop']),
  ('Quotation and Deal Closure Procedure', 'quotation-deal-closure', 'sales-procedures',
   'Building quotations, revisions and closing a won deal.',
   '# Quotation and Deal Closure\n\n## Building a quotation\n- Select services from the service catalogue so pricing stays consistent.\n- Every quotation line includes quantity, unit price, discount percentage and tax rate.\n- Totals are calculated by the server: line total = quantity x unit price x (1 - discount%). Tax is calculated per line. Grand total = subtotal - discounts + tax.\n- Revisions never overwrite history: revising a quotation snapshots the previous version and keeps it retrievable.\n\n## Won deals\nMarking an opportunity as won runs a single database transaction: the quotation is marked accepted, the client relationship is created or reused, a project is created from the template, an invoice draft is generated, onboarding tasks are created and the conversion is recorded in the activity timeline.\n\n## Lost deals\nRecord a loss reason every time. Loss reasons are reviewed monthly to improve qualification.',
   'sop', 'sales', array['quotations','sales','deal-closure']),
  ('Invoicing, Payments and VAT Policy', 'invoicing-payments-vat', 'finance-procedures',
   'Financial recording rules including VAT, receipts and credit notes.',
   '# Invoicing, Payments and VAT\n\n- Default currency is ZAR. Original transaction currency, exchange rate and reporting amount are stored for every foreign payment or expense.\n- Re-EL is not assumed to be VAT registered. Invoices use 0% tax until the organisation enables VAT registration and a default tax configuration.\n- Invoice numbers are sequential and generated by the database (RE-INV-YYYY-00001). Numbers are never reused or manually edited.\n- A payment is only confirmed when verified. Unverified provider notifications remain pending until verified on the server.\n- Recording a verified payment updates the invoice amount paid and balance due in one transaction, creates a receipt and appends to the immutable financial ledger.\n- Financial reports distinguish invoiced revenue from cash received. Management reports are not statutory financial statements.\n- Credit notes reference the original invoice and reduce the balance. Historical invoice values are never overwritten.',
   'policy', 'finance', array['finance','invoices','payments','vat']),
  ('Outreach Standards and Opt-Out Policy', 'outreach-standards', 'outreach-playbooks',
   'Rules for prospecting, outreach sequences and consent.',
   '# Outreach Standards\n\n- Every prospect record must distinguish verified facts from observations and assumptions. AI research is labelled as AI-generated and unverified until a person confirms it.\n- Outreach sequences stop immediately when a prospect replies, opts out, a deal is opened, or the contact is marked do-not-contact.\n- Suppressed email addresses and phone numbers are never contacted.\n- Delivery, open and click statistics are only shown when the communication provider supplies them. Never estimate or fabricate them.\n- Messages are prepared as drafts. Sending requires human approval and an authorised email or WhatsApp Business integration.\n- WhatsApp communication uses the official WhatsApp Business Platform only. No unofficial automation or scraping.',
   'policy', 'outreach', array['outreach','popia','consent']),
  ('Deployment Verification and Function Budget', 'deployment-verification', 'deployment-documentation',
   'Vercel Hobby deployment rules and the 12 function ceiling.',
   '# Deployment Verification\n\nRe-EL Business OS runs on the Vercel Hobby plan with a hard limit of 12 serverless functions, all inside the top-level api/ directory:\n\nauth, crm, sales, outreach, projects, finance, marketing, operations, communications, ai, automation, system.\n\nRules:\n- Never add nested files or folders under api/. All logical routes are handled inside these 12 functions by Hono routers.\n- Business logic lives in server/ services, not in api/ entry files.\n- Background work runs through the PostgreSQL job queue and Cloudflare Workers with Cron Triggers. Vercel functions never run long-lived workers.\n- Run npm run check:functions and npm run check:deploy before every deployment. The check fails if more than 12 deployable functions exist or if unexpected entry points are detected.\n- After deploying, inspect the build output function count and confirm it matches 12 or fewer.',
   'standard', 'engineering', array['deployment','vercel','ci']),
  ('Security and POPIA Guidelines', 'security-popia', 'business-policies',
   'Access control, secrets, consent and data subject rights.',
   '# Security and POPIA\n\n- Authentication uses Supabase Auth. Passwords are never stored by the application.\n- Permissions are enforced in the API (RBAC) and in PostgreSQL (Row Level Security). Frontend filtering is never treated as security.\n- Clients can only access records linked to their own company. Portal endpoints derive the company from the authenticated user session.\n- API keys and secrets live only in environment variables. Never commit .env files or expose service-role keys to the browser.\n- Documents are stored privately in Cloudflare R2 and served with short-lived signed URLs.\n- Collect only the personal information needed for the business purpose. Record consent and its date on contacts. Honour opt-outs immediately.\n- Data subject access, correction and deletion requests are logged and actioned within the retention policy.\n- Audit logs are append-only and record authentication, permission changes, financial operations, external communications, AI actions and automation execution.',
   'policy', 'operations', array['security','popia','privacy']),
  ('Re-EL Brand Guidelines', 'brand-guidelines', 'marketing-guidelines',
   'Core colours, typography, logo usage and tone of voice.',
   '# Re-EL Brand Guidelines\n\n## Colours\n- Deep Navy #050B36 — primary background and identity\n- Navy Light #101A4D — secondary surfaces\n- Bright Yellow #FFD500 — primary actions and highlights\n- White #FFFFFF — main content surfaces\n- Black #111111 — text and contrast\n\n## Logo\nThe Re-EL scarab emblem and Business OS lockup are the primary identity. Keep clear space around the emblem equal to at least the width of the scarab body. Do not stretch, recolour or place the logo on low-contrast backgrounds.\n\n## Voice\nConfident, practical, South African, partner-like. Lead with the client outcome, avoid jargon and never overpromise.\n\n## Content\nEvery published asset must be approved in the Content Studio before scheduling. Only mark content as published when it has actually been published through an authorised integration.',
   'guideline', 'marketing', array['brand','design','marketing']),
  ('Support Ticket Triage Guide', 'support-triage', 'troubleshooting',
   'Priorities, response expectations and escalation.',
   '# Support Ticket Triage\n\n## Priority definitions\n- Critical: business down, security incident, payment outage.\n- Urgent: major feature unavailable, launch blocked.\n- High: important function impaired with a workaround.\n- Normal: standard request or question.\n- Low: cosmetic or nice-to-have.\n\n## Workflow\nNew → Open → In progress → Waiting for client / Waiting for internal team → Resolved → Closed.\n\n## First steps\n1. Reproduce or clarify the issue.\n2. Check recent deployments, hosting status and domain records.\n3. Search this knowledge base for the error.\n4. Respond with an acknowledgement and set expectations.\n5. Record resolution notes before resolving.\n6. Log time to the client maintenance project when applicable.',
   'guide', 'operations', array['support','troubleshooting','service']),
  ('Website Project Quality Checklist', 'website-quality-checklist', 'service-delivery',
   'QA steps that every website project must pass before launch.',
   '# Website QA Checklist\n\n- Functional testing of every page, navigation item and form.\n- Responsive testing on mobile, tablet and desktop.\n- Cross-browser testing (Chrome, Safari, Firefox, Edge).\n- Form validation and delivery to the correct inbox.\n- Security review: HTTPS, headers, exposed files, admin access, dependency updates.\n- SEO checks: unique titles and meta descriptions, headings, sitemap, robots, structured data, indexing.\n- Performance checks: image compression, caching, Core Web Vitals.\n- Client acceptance recorded in the portal or by email.\n- Deployment verification on the production domain.\n- Handover pack: credentials stored securely (never in plain text), training recording, maintenance options.',
   'sop', 'projects', array['qa','projects','websites'])
) as a(title, slug, category_slug, summary, content, classification, department, tags)
join knowledge_categories c on c.slug = a.category_slug
on conflict (slug) do nothing;
