/**
 * Resource registry — maps database tables to modules, permissions and UI labels.
 * Mirrors the table → permission mapping used by Row Level Security (migration 0017).
 */

export type ModuleKey =
  | 'crm' | 'sales' | 'outreach' | 'marketing' | 'projects' | 'operations' | 'finance'
  | 'communications' | 'documents' | 'hr' | 'knowledge' | 'ai' | 'automation' | 'system';

export interface TableConfig {
  table: string;
  module: ModuleKey;
  perm: string; // e.g. crm.contacts
  label?: string;
  group?: string;
  readOnly?: boolean; // no generic create/update/delete
  noCreate?: boolean;
  noDelete?: boolean;
  searchFields?: string[];
  labelField?: string;
  labelTemplate?: string; // e.g. "{first_name} {last_name}"
  hidden?: boolean; // hidden from generic resource listing (managed through dedicated endpoint)
  scope?: 'own' | 'own_or_shared' | 'staff_or_own';
  protectedFields?: string[]; // never writable through the generic engine
  softDelete?: boolean;
  orderBy?: string;
}

const ROWS: Array<[string, ModuleKey, string, Partial<TableConfig>?]> = [
  // CRM
  ['companies', 'crm', 'crm.companies', { label: 'Companies', searchFields: ['name', 'trading_name', 'email', 'industry', 'city'], labelField: 'name' }],
  ['contacts', 'crm', 'crm.contacts', { label: 'Contacts', searchFields: ['first_name', 'last_name', 'display_name', 'email', 'phone'], labelTemplate: '{first_name} {last_name}' }],
  ['company_contacts', 'crm', 'crm.contacts', { label: 'Company contacts', group: 'Relationships' }],
  ['relationship_tags', 'crm', 'crm.tags', { label: 'Relationship tags', group: 'Configuration' }],
  ['contact_tags', 'crm', 'crm.tags', { label: 'Contact tags', group: 'Relationships' }],
  ['contact_notes', 'crm', 'crm.notes', { label: 'Contact notes', group: 'Relationships', searchFields: ['title', 'content'] }],
  ['lead_sources', 'crm', 'crm.leads', { label: 'Lead sources', group: 'Configuration', labelField: 'name' }],
  ['leads', 'crm', 'crm.leads', { label: 'Leads', searchFields: ['title', 'lead_number', 'contact_name', 'email', 'phone', 'service_interest'], protectedFields: ['converted_opportunity_id', 'converted_at', 'score', 'score_breakdown', 'lead_number'] }],
  ['lead_scores', 'crm', 'crm.leads', { label: 'Lead scores', group: 'Leads' }],
  ['clients', 'crm', 'crm.clients', { label: 'Clients', searchFields: ['client_number', 'billing_email', 'notes'], protectedFields: ['client_number', 'lifetime_value'] }],
  ['client_contacts', 'crm', 'crm.clients', { label: 'Client contacts', group: 'Clients' }],
  ['client_users', 'system', 'system.clients', { label: 'Portal users', group: 'Portal' }],
  ['relationships', 'crm', 'crm.relationships', { label: 'Relationships', group: 'Relationships' }],
  ['activities', 'crm', 'crm.activities', { label: 'Activities', searchFields: ['subject', 'description'] }],

  // Sales
  ['pipelines', 'sales', 'sales.pipelines', { label: 'Pipelines', group: 'Configuration', labelField: 'name' }],
  ['pipeline_stages', 'sales', 'sales.pipelines', { label: 'Pipeline stages', group: 'Configuration', labelField: 'name' }],
  ['opportunities', 'sales', 'sales.opportunities', { label: 'Opportunities', searchFields: ['title', 'opportunity_number', 'next_action'], protectedFields: ['opportunity_number', 'status', 'won_at', 'lost_at', 'loss_reason', 'pipeline_stage', 'pipeline_stage_id', 'probability'] }],
  ['opportunity_contacts', 'sales', 'sales.opportunities', { label: 'Opportunity contacts', group: 'Opportunities' }],
  ['opportunity_activities', 'sales', 'sales.opportunities', { label: 'Opportunity activities', group: 'Opportunities' }],
  ['service_categories', 'sales', 'sales.services', { label: 'Service categories', group: 'Service catalogue', labelField: 'name' }],
  ['services', 'sales', 'sales.services', { label: 'Services', group: 'Service catalogue', searchFields: ['name', 'service_code', 'description'], labelField: 'name' }],
  ['service_prices', 'sales', 'sales.services', { label: 'Service prices', group: 'Service catalogue' }],
  ['quotation_templates', 'sales', 'sales.quotations', { label: 'Quotation templates', group: 'Configuration', labelField: 'name' }],
  ['quotations', 'sales', 'sales.quotations', { label: 'Quotations', searchFields: ['quotation_number', 'title'], readOnly: true }],
  ['quotation_items', 'sales', 'sales.quotations', { label: 'Quotation items', group: 'Quotations', readOnly: true }],
  ['quotation_versions', 'sales', 'sales.quotations', { label: 'Quotation versions', group: 'Quotations', readOnly: true }],
  ['proposals', 'sales', 'sales.proposals', { label: 'Proposals', searchFields: ['proposal_number', 'title'], protectedFields: ['proposal_number', 'status', 'accepted_at', 'sent_at', 'total_value'] }],
  ['proposal_sections', 'sales', 'sales.proposals', { label: 'Proposal sections', group: 'Proposals' }],
  ['proposal_acceptances', 'sales', 'sales.proposals', { label: 'Proposal acceptances', group: 'Proposals', readOnly: true }],
  ['deal_losses', 'sales', 'sales.opportunities', { label: 'Deal loss reasons', group: 'Configuration' }],

  // Outreach
  ['prospect_sources', 'outreach', 'outreach.prospects', { label: 'Prospect sources', group: 'Configuration', labelField: 'name' }],
  ['prospects', 'outreach', 'outreach.prospects', { label: 'Prospects', searchFields: ['prospect_number', 'company_name', 'contact_person', 'email', 'industry'], protectedFields: ['prospect_number', 'converted_lead_id'] }],
  ['prospect_research', 'outreach', 'outreach.prospects', { label: 'Prospect research', group: 'Prospects' }],
  ['outreach_campaigns', 'outreach', 'outreach.campaigns', { label: 'Outreach campaigns', searchFields: ['name', 'target_industry', 'audience'] }],
  ['outreach_campaign_members', 'outreach', 'outreach.campaigns', { label: 'Campaign members', group: 'Campaigns' }],
  ['outreach_sequences', 'outreach', 'outreach.sequences', { label: 'Sequences', searchFields: ['name', 'description'] }],
  ['outreach_steps', 'outreach', 'outreach.sequences', { label: 'Sequence steps', group: 'Sequences' }],
  ['outreach_messages', 'outreach', 'outreach.messages', { label: 'Outreach messages', searchFields: ['recipient', 'subject', 'body'], readOnly: true }],
  ['outreach_events', 'outreach', 'outreach.messages', { label: 'Outreach events', group: 'Messages', readOnly: true }],
  ['follow_ups', 'outreach', 'outreach.followups', { label: 'Follow-ups', searchFields: ['title', 'notes'] }],
  ['suppression_list', 'outreach', 'outreach.suppression', { label: 'Suppression list', searchFields: ['email', 'phone', 'reason'] }],

  // Marketing
  ['marketing_strategies', 'marketing', 'marketing.strategies', { label: 'Marketing strategies', searchFields: ['name', 'objective'], labelField: 'name' }],
  ['marketing_campaigns', 'marketing', 'marketing.campaigns', { label: 'Marketing campaigns', searchFields: ['name', 'objective', 'offer'] }],
  ['marketing_channels', 'marketing', 'marketing.campaigns', { label: 'Marketing channels', group: 'Campaigns' }],
  ['content_items', 'marketing', 'marketing.content', { label: 'Content items', searchFields: ['title', 'excerpt', 'body'] }],
  ['brand_assets', 'marketing', 'marketing.assets', { label: 'Brand assets', searchFields: ['name', 'description'] }],
  ['content_assets', 'marketing', 'marketing.content', { label: 'Content assets', group: 'Content' }],
  ['content_calendar', 'marketing', 'marketing.calendar', { label: 'Content calendar', group: 'Content' }],
  ['content_publications', 'marketing', 'marketing.content', { label: 'Content publications', group: 'Content', readOnly: true }],
  ['seo_pages', 'marketing', 'marketing.seo', { label: 'SEO pages', searchFields: ['page_url', 'page_title', 'domain'], protectedFields: ['search_performance', 'last_crawled_at'] }],
  ['seo_keywords', 'marketing', 'marketing.seo', { label: 'SEO keywords', group: 'SEO' }],
  ['seo_observations', 'marketing', 'marketing.seo', { label: 'SEO observations', group: 'SEO' }],
  ['marketing_metrics', 'marketing', 'marketing.analytics', { label: 'Marketing metrics', searchFields: ['metric_name', 'source', 'notes'] }],
  ['competitors', 'marketing', 'marketing.competitors', { label: 'Competitors', searchFields: ['name', 'industry', 'offerings'] }],

  // Projects
  ['project_templates', 'projects', 'projects.templates', { label: 'Project templates', searchFields: ['name', 'description'], labelField: 'name' }],
  ['project_template_tasks', 'projects', 'projects.templates', { label: 'Template tasks', group: 'Templates' }],
  ['projects', 'projects', 'projects.projects', { label: 'Projects', searchFields: ['project_code', 'name', 'description'], protectedFields: ['project_code', 'progress'] }],
  ['project_members', 'projects', 'projects.projects', { label: 'Project members', group: 'Projects' }],
  ['tasks', 'projects', 'projects.tasks', { label: 'Tasks', searchFields: ['title', 'description'] }],
  ['task_assignees', 'projects', 'projects.tasks', { label: 'Task assignees', group: 'Tasks' }],
  ['task_dependencies', 'projects', 'projects.tasks', { label: 'Task dependencies', group: 'Tasks' }],
  ['task_comments', 'projects', 'projects.tasks', { label: 'Task comments', group: 'Tasks' }],
  ['task_attachments', 'projects', 'projects.tasks', { label: 'Task attachments', group: 'Tasks' }],
  ['milestones', 'projects', 'projects.milestones', { label: 'Milestones', searchFields: ['name', 'description'] }],
  ['deliverables', 'projects', 'projects.deliverables', { label: 'Deliverables', searchFields: ['name', 'description'], protectedFields: ['approved_by', 'approved_at', 'approval_note'] }],
  ['time_entries', 'projects', 'projects.time', { label: 'Time entries', searchFields: ['description'] }],
  ['project_checklists', 'projects', 'projects.qa', { label: 'Project checklists', group: 'Quality' }],
  ['project_checklist_items', 'projects', 'projects.qa', { label: 'Checklist items', group: 'Quality' }],
  ['quality_reviews', 'projects', 'projects.qa', { label: 'Quality reviews', group: 'Quality', searchFields: ['review_type', 'summary'] }],
  ['project_status_history', 'projects', 'projects.projects', { label: 'Project status history', group: 'Projects', readOnly: true }],

  // Operations
  ['service_subscriptions', 'operations', 'operations.subscriptions', { label: 'Service subscriptions', searchFields: ['subscription_number', 'name'], protectedFields: ['subscription_number'] }],
  ['maintenance_contracts', 'operations', 'operations.maintenance', { label: 'Maintenance contracts', searchFields: ['contract_number', 'service_scope'], protectedFields: ['contract_number'] }],
  ['hosting_accounts', 'operations', 'operations.hosting', { label: 'Hosting accounts', searchFields: ['provider', 'plan_name', 'domain'] }],
  ['domain_records', 'operations', 'operations.domains', { label: 'Domain records', searchFields: ['domain_name', 'registrar'] }],
  ['renewal_records', 'operations', 'operations.renewals', { label: 'Renewal records', searchFields: ['title', 'notes'] }],
  ['support_tickets', 'operations', 'operations.support', { label: 'Support tickets', searchFields: ['ticket_number', 'subject', 'description'], protectedFields: ['ticket_number', 'resolved_at', 'closed_at', 'first_response_at'] }],
  ['support_messages', 'operations', 'operations.support', { label: 'Support messages', group: 'Support', readOnly: true }],
  ['support_attachments', 'operations', 'operations.support', { label: 'Support attachments', group: 'Support' }],
  ['service_requests', 'operations', 'operations.requests', { label: 'Service requests', searchFields: ['request_number', 'title', 'description'], protectedFields: ['request_number'] }],
  ['client_feedback', 'operations', 'operations.feedback', { label: 'Client feedback', searchFields: ['written_feedback', 'improvement_suggestions'] }],

  // Finance
  ['financial_accounts', 'finance', 'finance.accounts', { label: 'Financial accounts', searchFields: ['name', 'institution'], labelField: 'name' }],
  ['tax_configurations', 'finance', 'finance.tax', { label: 'Tax configuration', searchFields: ['name'], labelField: 'name' }],
  ['financial_periods', 'finance', 'finance.periods', { label: 'Financial periods', searchFields: ['name'], labelField: 'name' }],
  ['invoices', 'finance', 'finance.invoices', { label: 'Invoices', searchFields: ['invoice_number', 'notes'], readOnly: true }],
  ['invoice_items', 'finance', 'finance.invoices', { label: 'Invoice items', group: 'Invoices', readOnly: true }],
  ['payments', 'finance', 'finance.payments', { label: 'Payments', searchFields: ['payment_reference', 'transaction_id', 'notes'], readOnly: true }],
  ['invoice_payments', 'finance', 'finance.payments', { label: 'Invoice payment allocations', group: 'Payments', readOnly: true }],
  ['receipts', 'finance', 'finance.receipts', { label: 'Receipts', searchFields: ['receipt_number'], readOnly: true }],
  ['credit_notes', 'finance', 'finance.creditnotes', { label: 'Credit notes', searchFields: ['credit_note_number', 'reason'], readOnly: true }],
  ['credit_note_items', 'finance', 'finance.creditnotes', { label: 'Credit note items', group: 'Credit notes', readOnly: true }],
  ['expense_categories', 'finance', 'finance.expensecategories', { label: 'Expense categories', group: 'Configuration', labelField: 'name' }],
  ['suppliers', 'finance', 'finance.suppliers', { label: 'Suppliers', searchFields: ['name', 'trading_name', 'email'], labelField: 'name' }],
  ['expenses', 'finance', 'finance.expenses', { label: 'Expenses', searchFields: ['expense_number', 'description', 'supplier_name'], protectedFields: ['expense_number', 'status', 'approved_by', 'approved_at'] }],
  ['budgets', 'finance', 'finance.budgets', { label: 'Budgets', searchFields: ['name', 'department'] }],
  ['budget_items', 'finance', 'finance.budgets', { label: 'Budget items', group: 'Budgets' }],
  ['recurring_billing', 'finance', 'finance.recurring', { label: 'Recurring billing', searchFields: ['description'], protectedFields: ['last_billed_at', 'invoices_generated'] }],
  ['financial_transactions', 'finance', 'finance.transactions', { label: 'Ledger transactions', group: 'Ledger', searchFields: ['description'], readOnly: true }],

  // Communications
  ['email_accounts', 'communications', 'communications.emailaccounts', { label: 'Email accounts', searchFields: ['name', 'from_email', 'from_name'] }],
  ['message_templates', 'communications', 'communications.templates', { label: 'Message templates', searchFields: ['name', 'subject', 'body'] }],
  ['email_messages', 'communications', 'communications.emails', { label: 'Email messages', searchFields: ['subject', 'body_text', 'from_email'], readOnly: true }],
  ['email_attachments', 'communications', 'communications.emails', { label: 'Email attachments', group: 'Email', readOnly: true }],
  ['communication_logs', 'communications', 'communications.logs', { label: 'Communication logs', searchFields: ['subject', 'summary', 'body'] }],
  ['meetings', 'communications', 'communications.meetings', { label: 'Meetings', searchFields: ['title', 'description', 'agenda'], protectedFields: ['google_event_id'] }],
  ['meeting_participants', 'communications', 'communications.meetings', { label: 'Meeting participants', group: 'Meetings' }],
  ['meeting_notes', 'communications', 'communications.meetings', { label: 'Meeting notes', group: 'Meetings' }],
  ['notifications', 'communications', 'communications.notifications', { label: 'Notifications', searchFields: ['title', 'body'], scope: 'staff_or_own', protectedFields: ['user_id', 'is_read', 'read_at'] }],
  ['notification_preferences', 'communications', 'communications.notifications', { label: 'Notification preferences', group: 'Notifications', scope: 'own', noCreate: true, noDelete: true }],
  ['internal_discussions', 'communications', 'communications.discussions', { label: 'Internal discussions', searchFields: ['title', 'body'] }],
  ['discussion_replies', 'communications', 'communications.discussions', { label: 'Discussion replies', group: 'Discussions' }],

  // Documents
  ['document_categories', 'documents', 'documents.categories', { label: 'Document categories', group: 'Configuration', labelField: 'name' }],
  ['file_uploads', 'documents', 'documents.files', { label: 'File uploads', group: 'Files' }],
  ['documents', 'documents', 'documents.documents', { label: 'Documents', searchFields: ['document_number', 'title', 'description', 'file_name'], protectedFields: ['document_number', 'current_version', 'r2_key', 'file_url', 'size_bytes', 'mime_type', 'file_name'] }],
  ['document_versions', 'documents', 'documents.documents', { label: 'Document versions', group: 'Documents' }],
  ['document_permissions', 'documents', 'documents.permissions', { label: 'Document permissions', group: 'Documents' }],
  ['document_links', 'documents', 'documents.documents', { label: 'Document links', group: 'Documents' }],

  // HR
  ['skills', 'hr', 'hr.skills', { label: 'Skills', labelField: 'name' }],
  ['employees', 'hr', 'hr.employees', { label: 'Employees', searchFields: ['employee_number', 'first_name', 'last_name', 'email', 'position'], labelTemplate: '{first_name} {last_name}', protectedFields: ['employee_number'] }],
  ['contractors', 'hr', 'hr.contractors', { label: 'Contractors', searchFields: ['contractor_number', 'name', 'company_name', 'email'], labelField: 'name', protectedFields: ['contractor_number'] }],
  ['employee_skills', 'hr', 'hr.employees', { label: 'Employee skills', group: 'Employees' }],
  ['work_allocations', 'hr', 'hr.allocations', { label: 'Work allocations', searchFields: ['notes'] }],
  ['timesheets', 'hr', 'hr.timesheets', { label: 'Timesheets', searchFields: ['notes'], protectedFields: ['status', 'approved_by', 'approved_at'] }],
  ['leave_types', 'hr', 'hr.leave', { label: 'Leave types', group: 'Leave', labelField: 'name' }],
  ['leave_requests', 'hr', 'hr.leave', { label: 'Leave requests', searchFields: ['reason'], protectedFields: ['status', 'approved_by', 'approved_at', 'decision_notes'] }],
  ['performance_reviews', 'hr', 'hr.performance', { label: 'Performance reviews', searchFields: ['summary'] }],
  ['announcements', 'hr', 'hr.announcements', { label: 'Announcements', searchFields: ['title', 'body'] }],

  // Knowledge
  ['knowledge_categories', 'knowledge', 'knowledge.categories', { label: 'Knowledge categories', group: 'Configuration', labelField: 'name' }],
  ['knowledge_tags', 'knowledge', 'knowledge.tags', { label: 'Knowledge tags', group: 'Configuration', labelField: 'name' }],
  ['knowledge_articles', 'knowledge', 'knowledge.articles', { label: 'Knowledge articles', searchFields: ['article_number', 'title', 'summary', 'content'], protectedFields: ['article_number', 'version'] }],
  ['knowledge_article_tags', 'knowledge', 'knowledge.articles', { label: 'Article tags', group: 'Articles' }],
  ['knowledge_versions', 'knowledge', 'knowledge.articles', { label: 'Article versions', group: 'Articles', readOnly: true }],
  ['knowledge_feedback', 'knowledge', 'knowledge.articles', { label: 'Article feedback', group: 'Articles' }],

  // AI
  ['ai_provider_configs', 'ai', 'ai.providers', { label: 'AI provider configurations', group: 'Configuration', labelField: 'name' }],
  ['ai_agents', 'ai', 'ai.agents', { label: 'AI agents', searchFields: ['name', 'description', 'category'], labelField: 'name' }],
  ['ai_agent_versions', 'ai', 'ai.agents', { label: 'Agent versions', group: 'Agents', readOnly: true }],
  ['ai_agent_tools', 'ai', 'ai.agents', { label: 'Agent tools', group: 'Agents' }],
  ['ai_conversations', 'ai', 'ai.conversations', { label: 'AI conversations', searchFields: ['title'], scope: 'own', protectedFields: ['user_id', 'last_message_at'] }],
  ['ai_executions', 'ai', 'ai.executions', { label: 'AI executions', searchFields: ['prompt', 'final_output'], readOnly: true }],
  ['ai_messages', 'ai', 'ai.conversations', { label: 'AI messages', group: 'Conversations', readOnly: true }],
  ['ai_tool_calls', 'ai', 'ai.executions', { label: 'AI tool calls', group: 'Executions', readOnly: true }],
  ['ai_approvals', 'ai', 'ai.approvals', { label: 'AI approvals', searchFields: ['summary', 'action_type'], readOnly: true }],
  ['ai_usage', 'ai', 'ai.usage', { label: 'AI usage', group: 'Usage', readOnly: true }],

  // Automation
  ['workflows', 'automation', 'automation.workflows', { label: 'Workflows', searchFields: ['name', 'description', 'category'], protectedFields: ['version', 'execution_count', 'last_executed_at', 'last_execution_status'] }],
  ['workflow_versions', 'automation', 'automation.workflows', { label: 'Workflow versions', group: 'Workflows', readOnly: true }],
  ['workflow_triggers', 'automation', 'automation.workflows', { label: 'Workflow triggers', group: 'Workflows' }],
  ['workflow_conditions', 'automation', 'automation.workflows', { label: 'Workflow conditions', group: 'Workflows' }],
  ['workflow_actions', 'automation', 'automation.workflows', { label: 'Workflow actions', group: 'Workflows' }],
  ['workflow_executions', 'automation', 'automation.executions', { label: 'Workflow executions', searchFields: ['trigger_type', 'status', 'error'], readOnly: true }],
  ['workflow_execution_steps', 'automation', 'automation.executions', { label: 'Execution steps', group: 'Executions', readOnly: true }],
  ['workflow_schedules', 'automation', 'automation.schedules', { label: 'Workflow schedules', searchFields: ['cron_expression'] }],
  ['workflow_approvals', 'automation', 'automation.approvals', { label: 'Workflow approvals', searchFields: ['title', 'summary'], readOnly: true }],
  ['workflow_errors', 'automation', 'automation.executions', { label: 'Workflow errors', group: 'Executions', readOnly: true }],

  // System
  ['profiles', 'system', 'system.users', { label: 'Users', searchFields: ['email', 'full_name', 'job_title', 'department'], labelField: 'full_name', readOnly: true }],
  ['organisations', 'system', 'system.organisation', { label: 'Organisation', readOnly: true }],
  ['organisation_members', 'system', 'system.organisation', { label: 'Organisation members', group: 'Organisation', readOnly: true }],
  ['roles', 'system', 'system.roles', { label: 'Roles', searchFields: ['name', 'description'], labelField: 'name' }],
  ['permissions', 'system', 'system.roles', { label: 'Permissions', group: 'Access control', labelField: 'code', readOnly: true }],
  ['role_permissions', 'system', 'system.roles', { label: 'Role permissions', group: 'Access control', readOnly: true }],
  ['user_roles', 'system', 'system.users', { label: 'User roles', group: 'Access control', readOnly: true }],
  ['user_preferences', 'system', 'system.profile', { label: 'User preferences', group: 'Profile', scope: 'own', noCreate: true, noDelete: true }],
  ['sessions', 'system', 'system.sessions', { label: 'Sessions', group: 'Security', readOnly: true }],
  ['integrations', 'system', 'system.integrations', { label: 'Integrations', group: 'Integrations', searchFields: ['name', 'key', 'category'], labelField: 'name' }],
  ['integration_accounts', 'system', 'system.integrations', { label: 'Integration accounts', group: 'Integrations' }],
  ['webhook_endpoints', 'system', 'system.webhooks', { label: 'Webhook endpoints', searchFields: ['name', 'url', 'source'] }],
  ['webhook_events', 'system', 'system.webhooks', { label: 'Webhook events', group: 'Webhooks', readOnly: true }],
  ['system_settings', 'system', 'system.settings', { label: 'System settings', group: 'Settings' }],
  ['system_events', 'system', 'system.events', { label: 'System events', group: 'Diagnostics', readOnly: true }],
  ['backup_records', 'system', 'system.backups', { label: 'Backup records', group: 'Backups' }],
  ['import_jobs', 'system', 'system.imports', { label: 'Import jobs', group: 'Data' }],
  ['export_jobs', 'system', 'system.exports', { label: 'Export jobs', group: 'Data' }],
  ['job_queue', 'system', 'system.jobs', { label: 'Job queue', group: 'Background jobs', noDelete: true }],
  ['saved_views', 'system', 'system.workspace', { label: 'Saved views', group: 'Workspace', scope: 'own_or_shared' }],
  ['custom_field_definitions', 'system', 'system.workspace', { label: 'Custom fields', group: 'Workspace' }],
  ['custom_field_values', 'system', 'system.workspace', { label: 'Custom field values', group: 'Workspace' }],
  ['objectives', 'system', 'system.workspace', { label: 'Objectives', group: 'Workspace', searchFields: ['title', 'description'] }],
  ['key_results', 'system', 'system.workspace', { label: 'Key results', group: 'Workspace', searchFields: ['title'] }],
  ['record_links', 'system', 'system.workspace', { label: 'Record links', group: 'Workspace' }],
  ['audit_logs', 'system', 'system.audit', { label: 'Audit logs', group: 'Security', readOnly: true, searchFields: ['action', 'summary', 'actor_email', 'entity_type'] }],
  ['document_sequences', 'system', 'system.sequences', { label: 'Document sequences', group: 'Configuration' }],
];

const configs = new Map<string, TableConfig>();
for (const [table, module, perm, extra] of ROWS) {
  configs.set(table, { table, module, perm, label: table.replace(/_/g, ' '), ...(extra ?? {}) });
}

export function tableConfig(table: string): TableConfig | null {
  return configs.get(table) ?? null;
}

export function allTables(): TableConfig[] {
  return [...configs.values()];
}

export function moduleTables(module: ModuleKey): TableConfig[] {
  return allTables().filter((t) => t.module === module);
}

/** Heuristic display label column per table (introspection fallback also works without config). */
export const LABEL_COLUMNS = ['name', 'title', 'full_name', 'display_name', 'company_name', 'subject', 'description', 'invoice_number', 'quotation_number', 'proposal_number', 'receipt_number', 'credit_note_number', 'lead_number', 'client_number', 'project_code', 'opportunity_number', 'expense_number', 'payment_reference', 'domain_name', 'ticket_number', 'request_number', 'contract_number', 'subscription_number', 'employee_number', 'contractor_number', 'article_number', 'slug', 'code', 'key', 'email'];

/** Module key → API prefix (identical names, kept as a map for clarity). */
export const MODULES: ModuleKey[] = ['crm', 'sales', 'outreach', 'marketing', 'projects', 'operations', 'finance', 'communications', 'documents', 'hr', 'knowledge', 'ai', 'automation', 'system'];

/** Tables that the generic engine must never expose (secrets / internal queues handled by dedicated endpoints). */
export const HIDDEN_TABLES = new Set<string>([]);

/** Tables where soft delete filter `deleted_at is null` applies automatically. */
export const SOFT_DELETE_TABLES = new Set<string>([
  'leads', 'contacts', 'companies', 'clients', 'opportunities', 'quotations', 'proposals', 'projects', 'tasks',
  'service_subscriptions', 'maintenance_contracts', 'hosting_accounts', 'domain_records', 'support_tickets',
  'service_requests', 'marketing_campaigns', 'content_items', 'brand_assets', 'seo_pages', 'competitors', 'prospects',
  'outreach_campaigns', 'invoices', 'expenses', 'suppliers', 'documents', 'employees', 'contractors', 'knowledge_articles',
]);

export const MODULE_LABELS: Record<string, string> = {
  crm: 'CRM', sales: 'Sales', outreach: 'Outreach', marketing: 'Marketing', projects: 'Projects', operations: 'Operations',
  finance: 'Finance', communications: 'Communications', documents: 'Documents', hr: 'HR', knowledge: 'Knowledge',
  ai: 'AI', automation: 'Automation', system: 'System', portal: 'Client Portal',
};
