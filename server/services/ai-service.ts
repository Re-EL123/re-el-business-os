import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { env } from '../core/env.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { aiStatus, chatCompletion, estimateCost, type AiMessage, type AiProviderKey, type AiToolDef } from '../integrations/ai.js';
import { financeDashboard } from './finance-service.js';
import { marketingDashboard } from './marketing-service.js';
import { createTaskRecord, createNotification } from './notify.js';
import { createProject, projectsDashboard } from './projects-service.js';
import { createQuotation } from './sales-service.js';
import { prepareOutreachMessage } from './outreach-service.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

interface ToolSpec {
  name: string;
  description: string;
  category: 'read' | 'execute';
  permissions: string[];
  parameters: Record<string, unknown>;
  run: (auth: AuthContext, args: Record<string, any>) => Promise<unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const numProp = (description: string) => ({ type: 'number', description });
const intProp = (description: string) => ({ type: 'integer', description });

function like(q: string): string {
  return `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
}

function safeLimit(value: unknown, fallback = 10, max = 50): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(1, Math.round(n))) : fallback;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed.map(String); } catch { /* ignore */ }
  }
  return [];
}

async function overdueInvoices(limit = 10) {
  return rows<any>(
    `select i.id, i.invoice_number, i.issue_date, i.due_date, i.currency, i.grand_total, i.balance_due, i.status, co.name as client_name
     from invoices i left join companies co on co.id = i.company_id
     where i.deleted_at is null and i.balance_due > 0 and i.invoice_number is not null
       and (i.due_date < current_date or i.status = 'Overdue')
     order by i.due_date asc limit $1`,
    [limit],
  );
}

async function tasksDue(days = 7, limit = 15) {
  return rows<any>(
    `select t.id, t.title, t.status, t.priority, t.due_date, p.name as project_name, p.project_code
     from tasks t join projects p on p.id = t.project_id
     where t.deleted_at is null and t.status not in ('Completed','Cancelled') and t.due_date is not null and t.due_date <= current_date + $1::int
     order by t.due_date asc limit $2`,
    [days, limit],
  );
}

async function projectsBehind(limit = 10) {
  return rows<any>(
    `select p.id, p.project_code, p.name, p.project_status, p.progress, p.due_date, p.health, co.name as company_name
     from projects p left join companies co on co.id = p.company_id
     where p.deleted_at is null and p.project_status not in ('Completed','Cancelled')
       and ((p.due_date is not null and p.due_date < current_date) or p.health in ('at_risk','off_track'))
     order by p.due_date asc nulls last limit $1`,
    [limit],
  );
}

async function pipelineForecast() {
  return rows<any>(
    `select coalesce(o.pipeline_stage, 'Unassigned') as stage, count(*)::int as opportunities,
            coalesce(sum(o.estimated_value), 0) as value,
            coalesce(sum(o.estimated_value * coalesce(o.probability, 0) / 100.0), 0) as weighted_value, o.currency
     from opportunities o where o.deleted_at is null and o.status = 'open' group by o.pipeline_stage, o.currency order by value desc`,
  );
}

async function businessOverview() {
  const counts = await row<any>(
    `select
       (select count(*)::int from clients where deleted_at is null and status in ('active','onboarding','partner')) as active_clients,
       (select count(*)::int from leads where deleted_at is null and status not in ('Converted','Lost','Disqualified')) as open_leads,
       (select count(*)::int from projects where deleted_at is null and project_status not in ('Completed','Cancelled')) as active_projects,
       (select count(*)::int from support_tickets where deleted_at is null and status not in ('Resolved','Closed')) as open_tickets`,
  );
  const pipeline = await row<any>(`select count(*)::int as open_opportunities, coalesce(sum(estimated_value), 0) as pipeline_value from opportunities where deleted_at is null and status = 'open'`);
  const cash = await row<any>(
    `select coalesce(sum(amount), 0) as collected_this_month from payments where verification_status = 'verified' and payment_date >= date_trunc('month', current_date)`,
  );
  const overdue = await row<any>(`select count(*)::int as count, coalesce(sum(balance_due), 0) as amount from invoices where deleted_at is null and invoice_number is not null and balance_due > 0 and (due_date < current_date or status = 'Overdue')`);
  const leads = await row<any>(`select count(*)::int as total, coalesce(sum(estimated_value), 0) as value from leads where deleted_at is null and status not in ('Converted','Lost','Disqualified')`);
  return {
    active_clients: counts?.active_clients ?? 0,
    open_leads: counts?.open_leads ?? 0,
    open_leads_value: Number(leads?.value ?? 0),
    open_opportunities: pipeline?.open_opportunities ?? 0,
    pipeline_value: Number(pipeline?.pipeline_value ?? 0),
    active_projects: counts?.active_projects ?? 0,
    open_tickets: counts?.open_tickets ?? 0,
    verified_payments_this_month: Number(cash?.collected_this_month ?? 0),
    overdue_invoices: overdue?.count ?? 0,
    overdue_amount: Number(overdue?.amount ?? 0),
    note: 'Live figures from the database. Verified payments excludes unverified payments. Management figures are not statutory statements.',
  };
}

async function contactsNeedingFollowup(limit = 10) {
  return rows<any>(
    `select l.id, l.lead_number, l.title, l.contact_name, l.email, l.status, l.next_follow_up, l.estimated_value, l.currency
     from leads l where l.deleted_at is null and l.status not in ('Converted','Lost','Disqualified')
       and (l.next_follow_up is null or l.next_follow_up <= now() + interval '3 days')
     order by l.next_follow_up asc nulls first, l.created_at asc limit $1`,
    [limit],
  );
}

function reportTypeData(reportType: string) {
  switch (reportType) {
    case 'sales': return pipelineForecast();
    case 'finance': return financeDashboard();
    case 'projects': return projectsDashboard();
    case 'marketing': return marketingDashboard();
    default: return businessOverview();
  }
}

export const TOOLS: Record<string, ToolSpec> = {
  get_business_overview: {
    name: 'get_business_overview', description: 'Live business snapshot: clients, leads, pipeline, projects, tickets, verified cash this month and overdue invoices.',
    category: 'read', permissions: ['crm.*.read', 'sales.*.read'], parameters: obj({}), run: () => businessOverview(),
  },
  get_financial_summary: {
    name: 'get_financial_summary', description: 'Finance dashboard: revenue invoiced and collected, outstanding and overdue balances, expenses, profit and loss.',
    category: 'read', permissions: ['finance.reports.read', 'finance.*.read'], parameters: obj({}), run: async () => financeDashboard(),
  },
  list_overdue_invoices: {
    name: 'list_overdue_invoices', description: 'List issued invoices that are overdue with balance due.',
    category: 'read', permissions: ['finance.invoices.read'], parameters: obj({ limit: intProp('Maximum rows (default 10)') }),
    run: async (_auth, args) => overdueInvoices(safeLimit(args.limit, 10, 25)),
  },
  search_invoices: {
    name: 'search_invoices', description: 'Search invoices by invoice number, client name, status or currency.',
    category: 'read', permissions: ['finance.invoices.read'], parameters: obj({ query: str('Search text (optional)'), status: str('Invoice status (optional)'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => {
      const limit = safeLimit(args.limit, 10, 25);
      const params: unknown[] = [];
      const clauses = ['i.deleted_at is null'];
      if (args.query) { params.push(like(String(args.query))); clauses.push(`(i.invoice_number ilike $${params.length} escape '\\' or co.name ilike $${params.length} escape '\\')`); }
      if (args.status) { params.push(String(args.status)); clauses.push(`i.status = $${params.length}`); }
      params.push(limit);
      return rows<any>(
        `select i.id, i.invoice_number, i.status, i.issue_date, i.due_date, i.currency, i.grand_total, i.amount_paid, i.balance_due, co.name as client_name
         from invoices i left join companies co on co.id = i.company_id where ${clauses.join(' and ')} order by i.created_at desc limit $${params.length}`,
        params,
      );
    },
  },
  list_tasks_due: {
    name: 'list_tasks_due', description: 'List open tasks due within the next N days (default 7) including overdue tasks.',
    category: 'read', permissions: ['projects.tasks.read'], parameters: obj({ days: intProp('Days ahead (default 7)'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => tasksDue(Math.max(0, Math.min(90, Number(args.days ?? 7) || 7)), safeLimit(args.limit, 15, 30)),
  },
  list_projects_behind_schedule: {
    name: 'list_projects_behind_schedule', description: 'List active projects that are past their due date or flagged at risk / off track.',
    category: 'read', permissions: ['projects.projects.read'], parameters: obj({ limit: intProp('Maximum rows') }),
    run: async (_auth, args) => projectsBehind(safeLimit(args.limit, 10, 25)),
  },
  get_pipeline_forecast: {
    name: 'get_pipeline_forecast', description: 'Open opportunity value by pipeline stage with probability-weighted forecast.',
    category: 'read', permissions: ['sales.opportunities.read'], parameters: obj({}), run: () => pipelineForecast(),
  },
  list_contacts_needing_followup: {
    name: 'list_contacts_needing_followup', description: 'Open leads with no scheduled follow-up or a follow-up due within three days.',
    category: 'read', permissions: ['crm.leads.read'], parameters: obj({ limit: intProp('Maximum rows') }),
    run: async (_auth, args) => contactsNeedingFollowup(safeLimit(args.limit, 10, 25)),
  },
  search_contacts: {
    name: 'search_contacts', description: 'Search contacts by name, email, company or phone.',
    category: 'read', permissions: ['crm.contacts.read'], parameters: obj({ query: str('Name, email, phone or company'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => {
      const q = String(args.query ?? '').trim();
      if (!q) return { error: 'A search query is required.' };
      return rows<any>(
        `select c.id, trim(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')) as name, c.email, c.phone, c.job_title, c.relationship_status, co.name as company_name
         from contacts c left join companies co on co.id = c.organisation_id
         where c.deleted_at is null and (c.first_name ilike $1 escape '\\' or c.last_name ilike $1 escape '\\' or c.email ilike $1 escape '\\' or c.phone ilike $1 escape '\\' or co.name ilike $1 escape '\\')
         order by c.updated_at desc limit $2`,
        [like(q), safeLimit(args.limit, 10, 25)],
      );
    },
  },
  get_client_profile: {
    name: 'get_client_profile', description: 'Get a client account profile with company, contacts, projects, outstanding invoices and recent activity.',
    category: 'read', permissions: ['crm.clients.read'], parameters: obj({ client_id: str('Client UUID (optional)'), name: str('Client or company name (optional)') }),
    run: async (_auth, args) => {
      let client: any = null;
      if (args.client_id) client = await row<any>(`select * from clients where id::text = $1 and deleted_at is null`, [String(args.client_id)]);
      if (!client && args.name) {
        client = await row<any>(
          `select c.* from clients c left join companies co on co.id = c.company_id
           where c.deleted_at is null and (c.client_number ilike $1 escape '\\' or co.name ilike $1 escape '\\') order by c.created_at desc limit 1`,
          [like(String(args.name))],
        );
      }
      if (!client) return { error: 'No matching client found.' };
      const company = client.company_id ? await row<any>(`select id, name, email, phone, city, province, country from companies where id = $1`, [client.company_id]) : null;
      const projects = await rows<any>(`select id, project_code, name, project_status, progress, due_date from projects where client_id = $1 and deleted_at is null order by created_at desc limit 10`, [client.id]);
      const invoices = await rows<any>(`select id, invoice_number, status, due_date, currency, grand_total, balance_due from invoices where client_id = $1 and deleted_at is null order by created_at desc limit 10`, [client.id]);
      const contacts = client.company_id ? await rows<any>(`select id, first_name, last_name, email, phone, job_title from contacts where organisation_id = $1 and deleted_at is null limit 10`, [client.company_id]) : [];
      return { client, company, contacts, projects, invoices };
    },
  },
  search_opportunities: {
    name: 'search_opportunities', description: 'Search sales opportunities by title, stage or status.',
    category: 'read', permissions: ['sales.opportunities.read'], parameters: obj({ query: str('Search text (optional)'), status: str('open, won or lost (optional)'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => {
      const params: unknown[] = [];
      const clauses = ['o.deleted_at is null'];
      if (args.query) { params.push(like(String(args.query))); clauses.push(`(o.title ilike $${params.length} escape '\\' or o.opportunity_number ilike $${params.length} escape '\\' or co.name ilike $${params.length} escape '\\')`); }
      if (args.status) { params.push(String(args.status)); clauses.push(`o.status = $${params.length}`); }
      params.push(safeLimit(args.limit, 15, 30));
      return rows<any>(
        `select o.id, o.opportunity_number, o.title, o.status, o.pipeline_stage, o.estimated_value, o.currency, o.probability, o.expected_close_date, co.name as company_name
         from opportunities o left join companies co on co.id = o.organisation_id where ${clauses.join(' and ')} order by o.updated_at desc limit $${params.length}`,
        params,
      );
    },
  },
  get_services: {
    name: 'get_services', description: 'List the active service catalogue with base pricing.',
    category: 'read', permissions: ['sales.services.read'], parameters: obj({}),
    run: async () => rows<any>(`select s.id, s.service_code, s.name, s.short_description, s.pricing_type, s.base_price, s.currency, sc.name as category from services s left join service_categories sc on sc.id = s.category_id where s.availability <> 'archived' order by sc.name, s.name limit 100`),
  },
  search_tickets: {
    name: 'search_tickets', description: 'Search support tickets by subject, number, company or status.',
    category: 'read', permissions: ['operations.support.read'], parameters: obj({ query: str('Search text (optional)'), status: str('Ticket status (optional)'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => {
      const params: unknown[] = [];
      const clauses = ['t.deleted_at is null'];
      if (args.query) { params.push(like(String(args.query))); clauses.push(`(t.subject ilike $${params.length} escape '\\' or t.ticket_number ilike $${params.length} escape '\\' or co.name ilike $${params.length} escape '\\')`); }
      if (args.status) { params.push(String(args.status)); clauses.push(`t.status = $${params.length}`); }
      params.push(safeLimit(args.limit, 10, 25));
      return rows<any>(
        `select t.id, t.ticket_number, t.subject, t.status, t.priority, t.category, t.created_at, co.name as company_name
         from support_tickets t left join companies co on co.id = t.company_id where ${clauses.join(' and ')} order by t.created_at desc limit $${params.length}`,
        params,
      );
    },
  },
  get_prospect: {
    name: 'get_prospect', description: 'Get a prospect profile with research notes and outreach history.',
    category: 'read', permissions: ['outreach.prospects.read'], parameters: obj({ prospect_id: str('Prospect UUID (optional)'), company_name: str('Company name (optional)') }),
    run: async (_auth, args) => {
      let prospect: any = null;
      if (args.prospect_id) prospect = await row<any>(`select * from prospects where id::text = $1 and deleted_at is null`, [String(args.prospect_id)]);
      if (!prospect && args.company_name) prospect = await row<any>(`select * from prospects where deleted_at is null and company_name ilike $1 escape '\\' order by created_at desc limit 1`, [like(String(args.company_name))]);
      if (!prospect) return { error: 'No matching prospect found.' };
      const research = await rows<any>(`select id, research_type, verified_facts, observations, assumptions, opportunities, suggested_approach, verified, created_at from prospect_research where prospect_id = $1 order by created_at desc limit 5`, [prospect.id]);
      const messages = await rows<any>(`select id, channel, subject, status, sent_at, created_at from outreach_messages where prospect_id = $1 order by created_at desc limit 5`, [prospect.id]);
      return { prospect, research, messages };
    },
  },
  search_knowledge: {
    name: 'search_knowledge', description: 'Search the internal knowledge base for published articles.',
    category: 'read', permissions: ['knowledge.articles.read'], parameters: obj({ query: str('Search text'), limit: intProp('Maximum rows') }),
    run: async (_auth, args) => {
      const q = String(args.query ?? '').trim();
      if (!q) return { error: 'A search query is required.' };
      return rows<any>(
        `select a.id, a.article_number, a.title, a.summary, left(a.content, 600) as excerpt, a.department, a.tags
         from knowledge_articles a where a.deleted_at is null and a.status = 'published' and a.is_ai_assistable = true
           and (a.title ilike $1 escape '\\' or a.summary ilike $1 escape '\\' or a.content ilike $1 escape '\\' or array_to_string(coalesce(a.tags, '{}'), ' ') ilike $1 escape '\\')
         order by a.updated_at desc limit $2`,
        [like(q), safeLimit(args.limit, 5, 10)],
      );
    },
  },
  get_project_status: {
    name: 'get_project_status', description: 'Get project status, task counts, overdue tasks, milestones and deliverables.',
    category: 'read', permissions: ['projects.projects.read'], parameters: obj({ project_id: str('Project UUID'), project_code: str('Project code (alternative)') }),
    run: async (_auth, args) => {
      let p: any = null;
      if (args.project_id) p = await row<any>(`select * from projects where id::text = $1 and deleted_at is null`, [String(args.project_id)]);
      if (!p && args.project_code) p = await row<any>(`select * from projects where project_code = $1 and deleted_at is null`, [String(args.project_code)]);
      if (!p) return { error: 'Project not found.' };
      const tasks = await row<any>(
        `select count(*)::int as total, count(*) filter (where status = 'Completed')::int as completed,
                count(*) filter (where status = 'Blocked')::int as blocked,
                count(*) filter (where due_date < current_date and status not in ('Completed','Cancelled'))::int as overdue
         from tasks where project_id = $1 and deleted_at is null`,
        [p.id],
      );
      const milestones = await rows<any>(`select id, name, due_date, status from milestones where project_id = $1 order by due_date asc nulls last`, [p.id]);
      const deliverables = await rows<any>(`select id, name, status, due_date from deliverables where project_id = $1 order by created_at asc`, [p.id]);
      return { project: p, task_summary: tasks, milestones, deliverables };
    },
  },
  get_revenue_by_service: {
    name: 'get_revenue_by_service', description: 'Invoiced revenue (issued invoices, excluding credit notes) grouped by service.',
    category: 'read', permissions: ['finance.reports.read', 'finance.invoices.read'], parameters: obj({ from: str('Start date YYYY-MM-DD (optional)'), to: str('End date YYYY-MM-DD (optional)') }),
    run: async (_auth, args) => {
      const params: unknown[] = [];
      const clauses = [`i.deleted_at is null`, `i.invoice_number is not null`, `i.status <> 'Cancelled'`];
      if (args.from) { params.push(String(args.from)); clauses.push(`i.issue_date >= $${params.length}::date`); }
      if (args.to) { params.push(String(args.to)); clauses.push(`i.issue_date <= $${params.length}::date`); }
      return rows<any>(
        `select coalesce(s.name, ii.description) as service, count(distinct i.id)::int as invoices, round(sum(ii.line_total), 2) as invoiced_net, i.currency
         from invoice_items ii join invoices i on i.id = ii.invoice_id left join services s on s.id = ii.service_id
         where ${clauses.join(' and ')} group by 1, i.currency order by invoiced_net desc limit 30`,
        params,
      );
    },
  },
  get_marketing_performance: {
    name: 'get_marketing_performance', description: 'Marketing dashboard: campaigns, content, recorded metrics, SEO issues and campaign attribution.',
    category: 'read', permissions: ['marketing.analytics.read', 'marketing.campaigns.read'], parameters: obj({}), run: async () => marketingDashboard(),
  },
  generate_report: {
    name: 'generate_report', description: 'Generate a structured management report from live data (executive, sales, finance, projects or marketing).',
    category: 'read', permissions: ['system.reports.read', 'finance.reports.read', 'sales.opportunities.read'], parameters: obj({ report_type: str('executive, sales, finance, projects or marketing') }),
    run: async (_auth, args) => {
      const type = String(args.report_type ?? 'executive');
      const data = await reportTypeData(type);
      return { report_type: type, generated_at: new Date().toISOString(), data, note: 'Generated directly from live business records. Management information only.' };
    },
  },
  // -------------------------------------------------------------------------
  // Mutating tools (execute category — ALWAYS require approval)
  // -------------------------------------------------------------------------
  create_lead: {
    name: 'create_lead', description: 'Create a new CRM lead.', category: 'execute', permissions: ['crm.leads.create'],
    parameters: obj({ title: str('Lead / company name'), contact_name: str('Contact person'), email: str('Email'), phone: str('Phone'), service_interest: str('Service interest'), estimated_value: numProp('Estimated value'), notes: str('Notes') }, ['title']),
    run: async (auth, args) => {
      const title = String(args.title ?? '').trim();
      if (!title) throw new Error('title is required');
      const owner = await row<any>(`select p.id from profiles p join user_roles ur on ur.user_id = p.id join roles r on r.id = ur.role_id where r.name = 'Sales Manager' and p.status = 'active' order by p.created_at asc limit 1`);
      return row<any>(
        `insert into leads (title, contact_name, email, phone, service_interest, estimated_value, status, source, notes, owner_id, created_by)
         values ($1,$2,$3,$4,$5,$6,'New','AI Agent',$7,$8,$9) returning *`,
        [title, args.contact_name ?? null, args.email ?? null, args.phone ?? null, args.service_interest ?? null, args.estimated_value ?? 0, args.notes ?? null, owner?.id ?? auth.userId, auth.userId],
      );
    },
  },
  update_lead: {
    name: 'update_lead', description: 'Update a lead status, notes, next follow-up or estimated value.', category: 'execute', permissions: ['crm.leads.update'],
    parameters: obj({ lead_id: str('Lead UUID'), status: str('New, Contacted, Qualified, Proposal sent, Negotiation, Converted, Lost, Disqualified'), notes: str('Notes'), next_follow_up: str('ISO date/time'), estimated_value: numProp('Estimated value') }, ['lead_id']),
    run: async (_auth, args) => {
      const lead = await row<any>(`select * from leads where id::text = $1 and deleted_at is null`, [String(args.lead_id)]);
      if (!lead) throw new Error('Lead not found');
      const updated = await row<any>(
        `update leads set status = coalesce($2, status), notes = coalesce($3, notes), next_follow_up = coalesce($4::timestamptz, next_follow_up), estimated_value = coalesce($5, estimated_value) where id = $1 returning *`,
        [lead.id, args.status ?? null, args.notes ?? null, args.next_follow_up ?? null, args.estimated_value ?? null],
      );
      return { id: updated.id, lead_number: updated.lead_number, status: updated.status, next_follow_up: updated.next_follow_up };
    },
  },
  create_follow_up: {
    name: 'create_follow_up', description: 'Create a follow-up task (and optional calendar follow-up) for a lead, prospect, opportunity or client.', category: 'execute', permissions: ['outreach.followups.create'],
    parameters: obj({ title: str('Follow-up title'), notes: str('Notes'), due_at: str('ISO due date/time'), priority: str('low, normal, high or urgent'), lead_id: str('Lead UUID (optional)'), prospect_id: str('Prospect UUID (optional)'), opportunity_id: str('Opportunity UUID (optional)'), opportunity: str('Alias for opportunity_id') }, ['title']),
    run: async (auth, args) => {
      const oppId = args.opportunity_id ?? args.opportunity ?? null;
      const fu = await row<any>(
        `insert into follow_ups (title, notes, prospect_id, opportunity_id, assigned_to, due_at, status, priority, created_by)
         values ($1,$2,$3,$4,$5,$6::timestamptz,'pending',$7,$8) returning *`,
        [String(args.title), args.notes ?? null, args.prospect_id ?? null, oppId, auth.userId, args.due_at ?? new Date(Date.now() + 86400000).toISOString(), ['low', 'normal', 'high', 'urgent'].includes(String(args.priority)) ? String(args.priority) : 'normal', auth.userId],
      );
      const taskId = await createTaskRecord({ title: `Follow-up: ${args.title}`, description: args.notes ?? null, priority: fu.priority, dueDate: String(args.due_at ?? new Date(Date.now() + 86400000).toISOString()).slice(0, 10), assignedTo: auth.userId, createdBy: auth.userId });
      return { follow_up_id: fu.id, task_id: taskId };
    },
  },
  create_opportunity: {
    name: 'create_opportunity', description: 'Create a sales opportunity in the default pipeline.', category: 'execute', permissions: ['sales.opportunities.create'],
    parameters: obj({ title: str('Opportunity title'), company_id: str('Company UUID (optional)'), contact_id: str('Contact UUID (optional)'), estimated_value: numProp('Estimated value'), description: str('Description'), service_category: str('Service category') }, ['title']),
    run: async (auth, args) => {
      const pipeline = await row<any>(`select * from pipelines where is_default = true order by created_at limit 1`);
      const stage = pipeline ? await row<any>(`select * from pipeline_stages where pipeline_id = $1 order by position asc limit 1`, [pipeline.id]) : null;
      return row<any>(
        `insert into opportunities (organisation_id, primary_contact_id, pipeline_id, pipeline_stage_id, owner_id, title, description, service_category, estimated_value, currency, probability, pipeline_stage, status, expected_close_date, source, next_action, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'open',current_date + 30,'AI Agent','Qualify the opportunity', $13) returning *`,
        [args.company_id ?? null, args.contact_id ?? null, pipeline?.id ?? null, stage?.id ?? null, auth.userId, String(args.title), args.description ?? null, args.service_category ?? null, Number(args.estimated_value ?? 0), env('DEFAULT_CURRENCY', 'ZAR'), stage?.probability ?? 5, stage?.name ?? 'New opportunity', auth.userId],
      );
    },
  },
  generate_quotation: {
    name: 'generate_quotation', description: 'Prepare a DRAFT quotation (never sent automatically) with line items.', category: 'execute', permissions: ['sales.quotations.create'],
    parameters: obj({ title: str('Quotation title'), company_id: str('Company UUID (optional)'), contact_id: str('Contact UUID (optional)'), opportunity_id: str('Opportunity UUID (optional)'), notes: str('Notes'), items: { type: 'array', description: 'Line items: description, quantity, unit_price, discount_percent, tax_rate', items: obj({ description: str('Description'), quantity: numProp('Quantity'), unit_price: numProp('Unit price'), discount_percent: numProp('Discount %'), tax_rate: numProp('Tax rate %') }, ['description', 'quantity', 'unit_price']) } }, ['title', 'items']),
    run: async (auth, args) => {
      const items = args.items;
      if (!Array.isArray(items) || items.length === 0) throw new Error('At least one valid line item is required');
      const q = await createQuotation(auth, {
        title: String(args.title), company_id: args.company_id ?? null, contact_id: args.contact_id ?? null, opportunity_id: args.opportunity_id ?? null,
        notes: args.notes ?? null, items: items.map((it: any) => ({ description: String(it.description), quantity: Number(it.quantity), unit_price: Number(it.unit_price), discount_percent: Number(it.discount_percent ?? 0), tax_rate: it.tax_rate === undefined ? undefined : Number(it.tax_rate) })),
      });
      return { id: q.id, quotation_number: q.quotation_number, status: q.status, currency: q.currency, grand_total: q.grand_total, note: 'Draft only. Review and send from Sales → Quotations.' };
    },
  },
  save_prospect_research: {
    name: 'save_prospect_research', description: 'Save research for a prospect, separating verified facts, observations and assumptions.', category: 'execute', permissions: ['outreach.prospects.update'],
    parameters: obj({ prospect_id: str('Prospect UUID'), verified_facts: { type: 'array', items: { type: 'string' } }, observations: { type: 'array', items: { type: 'string' } }, assumptions: { type: 'array', items: { type: 'string' } }, opportunities: { type: 'array', items: { type: 'string' } }, suggested_approach: str('Suggested approach') }, ['prospect_id']),
    run: async (auth, args) => {
      const prospect = await row<any>(`select id from prospects where id::text = $1 and deleted_at is null`, [String(args.prospect_id)]);
      if (!prospect) throw new Error('Prospect not found');
      const research = await row<any>(
        `insert into prospect_research (prospect_id, research_type, verified_facts, observations, assumptions, opportunities, suggested_approach, verified, model, created_by)
         values ($1,'ai_assisted',$2::jsonb,$3::jsonb,$4::jsonb,$5::jsonb,$6,false,$7,$8) returning id`,
        [prospect.id, JSON.stringify(asStringArray(args.verified_facts)), JSON.stringify(asStringArray(args.observations)), JSON.stringify(asStringArray(args.assumptions)), JSON.stringify(asStringArray(args.opportunities)), args.suggested_approach ?? null, 'ai-agent', auth.userId],
      );
      return { research_id: research?.id, verified: false, note: 'Research saved as unverified until a human verifies the facts.' };
    },
  },
  prepare_outreach_message: {
    name: 'prepare_outreach_message', description: 'Prepare (not send) a personalised outreach message for a prospect.', category: 'execute', permissions: ['outreach.messages.create'],
    parameters: obj({ prospect_id: str('Prospect UUID'), channel: str('email, whatsapp, linkedin, phone or sms'), subject: str('Subject'), body: str('Message body') }, ['prospect_id', 'body']),
    run: async (auth, args) => {
      const msg = await prepareOutreachMessage(auth, { prospect_id: String(args.prospect_id), channel: args.channel ?? 'email', subject: args.subject ?? null, body: String(args.body) });
      return { id: msg.id, status: msg.status, channel: msg.channel, recipient: msg.recipient, note: 'Prepared only. A human must approve and send it from Outreach → Messages.' };
    },
  },
  create_content_draft: {
    name: 'create_content_draft', description: 'Create a marketing content draft (not published).', category: 'execute', permissions: ['marketing.content.create'],
    parameters: obj({ title: str('Title'), content_type: str('Content type'), channel: str('Channel'), body: str('Body'), excerpt: str('Excerpt'), campaign_id: str('Campaign UUID (optional)') }, ['title', 'body']),
    run: async (auth, args) => {
      return row<any>(
        `insert into content_items (title, content_type, channel, status, body, excerpt, campaign_id, author_id, owner_id, created_by)
         values ($1,coalesce($2,'article'),coalesce($3,'blog'),'Draft',$4,$5,$6,$7,$7,$7) returning id, title, status`,
        [String(args.title), args.content_type ?? null, args.channel ?? null, String(args.body), args.excerpt ?? null, args.campaign_id ?? null, auth.userId],
      );
    },
  },
  generate_marketing_campaign_plan: {
    name: 'generate_marketing_campaign_plan', description: 'Create a marketing campaign plan record in planning status.', category: 'execute', permissions: ['marketing.campaigns.create'],
    parameters: obj({ name: str('Campaign name'), objective: str('Objective'), channel: str('Primary channel'), target_audience: str('Target audience'), offer: str('Offer'), goals: str('Goals'), budget: numProp('Budget'), start_date: str('Start date YYYY-MM-DD'), end_date: str('End date YYYY-MM-DD') }, ['name', 'objective']),
    run: async (auth, args) => {
      return row<any>(
        `insert into marketing_campaigns (name, objective, channel, status, start_date, end_date, budget, currency, target_audience, offer, owner_id, goals, created_by)
         values ($1,$2,$3,'planning',$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12) returning id, name, status`,
        [String(args.name), String(args.objective), args.channel ?? null, args.start_date ?? null, args.end_date ?? null, Number(args.budget ?? 0), env('DEFAULT_CURRENCY', 'ZAR'), args.target_audience ?? null, args.offer ?? null, auth.userId, args.goals ?? null, auth.userId],
      );
    },
  },
  create_project: {
    name: 'create_project', description: 'Create a project, optionally from a template.', category: 'execute', permissions: ['projects.projects.create'],
    parameters: obj({ name: str('Project name'), description: str('Description'), company_id: str('Company UUID (optional)'), client_id: str('Client UUID (optional)'), template_id: str('Template UUID (optional)'), project_manager_id: str('Manager profile UUID (optional)'), due_date: str('Due date YYYY-MM-DD') }, ['name']),
    run: async (auth, args) => {
      const p = await createProject(auth, { name: String(args.name), description: args.description ?? null, company_id: args.company_id ?? null, client_id: args.client_id ?? null, project_template_id: args.template_id ?? null, project_manager_id: args.project_manager_id ?? auth.userId, start_date: new Date().toISOString().slice(0, 10), due_date: args.due_date ?? null });
      return { id: (p as any).id, project_code: (p as any).project_code, name: (p as any).name };
    },
  },
  create_task: {
    name: 'create_task', description: 'Create a task on a project (or Internal Operations when no project is supplied).', category: 'execute', permissions: ['projects.tasks.create'],
    parameters: obj({ title: str('Task title'), description: str('Description'), project_id: str('Project UUID (optional)'), project: str('Alias for project_id'), priority: str('low, normal, high or urgent'), due_date: str('Due date YYYY-MM-DD'), assigned_to: str('Assignee profile UUID (optional)') }, ['title']),
    run: async (auth, args) => {
      const projectId = args.project_id ?? args.project ?? null;
      if (projectId) {
        const p = await row(`select id from projects where id::text = $1 and deleted_at is null`, [String(projectId)]);
        if (!p) throw new Error('Project not found');
      }
      const id = await createTaskRecord({ projectId: projectId ? String(projectId) : null, title: String(args.title), description: args.description ?? null, priority: ['low', 'normal', 'high', 'urgent'].includes(String(args.priority)) ? String(args.priority) : 'normal', dueDate: args.due_date ?? null, assignedTo: args.assigned_to ?? auth.userId, createdBy: auth.userId });
      return { task_id: id };
    },
  },
  create_expense_draft: {
    name: 'create_expense_draft', description: 'Draft an expense claim for human approval (does not approve or pay it).', category: 'execute', permissions: ['finance.expenses.create'],
    parameters: obj({ description: str('Description'), amount: numProp('Amount'), currency: str('Currency'), supplier_name: str('Supplier name'), expense_date: str('Expense date YYYY-MM-DD'), notes: str('Notes'), client_id: str('Client UUID (optional)'), project_id: str('Project UUID (optional)') }, ['description', 'amount']),
    run: async (auth, args) => {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('amount must be greater than zero');
      const created = await row<any>(
        `insert into expenses (description, amount, currency, supplier_name, expense_date, notes, client_id, project_id, status, recorded_by, created_by)
         values ($1,$2,$3,$4,coalesce($5::date, current_date),$6,$7,$8,'pending',$9,$9) returning *`,
        [String(args.description), amount, args.currency ?? env('DEFAULT_CURRENCY', 'ZAR'), args.supplier_name ?? null, args.expense_date ?? null, args.notes ?? null, args.client_id ?? null, args.project_id ?? null, auth.userId],
      );
      return { id: created.id, expense_number: created.expense_number, status: created.status, note: 'Draft expense awaiting approval in Finance → Expenses.' };
    },
  },
  prepare_email: {
    name: 'prepare_email', description: 'Prepare an email draft for human approval (does not send).', category: 'execute', permissions: ['communications.emails.create'],
    parameters: obj({ to: { type: 'string', description: 'Recipient email address' }, subject: str('Subject'), body: str('Body text'), related_type: str('Related record type (optional)'), related_id: str('Related record UUID (optional)') }, ['to', 'subject', 'body']),
    run: async (auth, args) => {
      const email = await row<any>(
        `insert into email_messages (direction, from_email, from_name, to_emails, subject, body_text, status, related_type, related_id, prepared_by, created_by)
         values ('outbound',$1,$2,$3,$4,$5,'prepared',$6,$7,$8,$8) returning id, status, subject`,
        [env('EMAIL_FROM_ADDRESS', ''), env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies'), [String(args.to)], String(args.subject), String(args.body), args.related_type ?? null, args.related_id ?? null, auth.userId],
      );
      return { id: email.id, status: email.status, subject: email.subject, note: 'Prepared only. Approve and send from Communications → Email Messages.' };
    },
  },
  create_knowledge_draft: {
    name: 'create_knowledge_draft', description: 'Create a draft knowledge base article for review.', category: 'execute', permissions: ['knowledge.articles.create'],
    parameters: obj({ title: str('Title'), summary: str('Summary'), content: str('Article content'), department: str('Department'), category_id: str('Category UUID (optional)') }, ['title', 'content']),
    run: async (auth, args) => {
      const created = await row<any>(
        `insert into knowledge_articles (title, summary, content, department, category_id, status, content_format, author_id, owner_id, created_by)
         values ($1,$2,$3,$4,$5,'draft','markdown',$6,$6,$6) returning id, article_number, title, status`,
        [String(args.title), args.summary ?? null, String(args.content), args.department ?? null, args.category_id ?? null, auth.userId],
      );
      return created;
    },
  },
  prepare_support_reply: {
    name: 'prepare_support_reply', description: 'Save an internal prepared reply note on a support ticket for a human agent to review and send.', category: 'execute', permissions: ['operations.support.update'],
    parameters: obj({ ticket_id: str('Support ticket UUID'), reply: str('Prepared reply text') }, ['ticket_id', 'reply']),
    run: async (auth, args) => {
      const ticket = await row<any>(`select id, ticket_number from support_tickets where id::text = $1 and deleted_at is null`, [String(args.ticket_id)]);
      if (!ticket) throw new Error('Ticket not found');
      const msg = await row<any>(
        `insert into support_messages (ticket_id, body, author_id, author_name, is_internal) values ($1,$2,$3,$4,true) returning id`,
        [ticket.id, `[AI prepared reply — review before sending]\n\n${String(args.reply)}`, auth.userId, 'AI Assistant (internal)'],
      );
      return { ticket_id: ticket.id, ticket_number: ticket.ticket_number, internal_note_id: msg.id, sent_to_client: false };
    },
  },
};

export function toolDefinitionsForAgent(agent: any, auth: AuthContext): AiToolDef[] {
  const allowed = new Set<string>(Array.isArray(agent?.allowed_tools) ? agent.allowed_tools : []);
  return Object.values(TOOLS)
    .filter((t) => (allowed.size === 0 || allowed.has(t.name)) && hasPermission(auth, t.permissions))
    .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

// ---------------------------------------------------------------------------
// Offline deterministic briefing (real live data, no AI provider required)
// ---------------------------------------------------------------------------
export async function buildOfflineBriefing(auth: AuthContext, prompt?: string) {
  const overview = await businessOverview();
  const overdue = await overdueInvoices(5);
  const due = await tasksDue(7, 5);
  const behind = await projectsBehind(5);
  const followups = await contactsNeedingFollowup(5);
  const knowledge = prompt?.trim()
    ? await rows<any>(
        `select article_number, title, summary from knowledge_articles where deleted_at is null and status = 'published' and is_ai_assistable = true
         and (title ilike $1 escape '\\' or summary ilike $1 escape '\\' or content ilike $1 escape '\\') order by updated_at desc limit 3`,
        [like(prompt.trim())],
      )
    : [];
  const lines: string[] = [];
  lines.push(`Live business briefing (rules-based — AI provider not configured)`);
  lines.push(`Prepared for ${auth.fullName} on ${new Date().toISOString().slice(0, 10)}.`);
  lines.push('');
  lines.push(`Snapshot: ${overview.active_clients} active client(s); ${overview.open_leads} open lead(s); ${overview.open_opportunities} open opportunit(ies) worth ${overview.pipeline_value.toFixed(2)}; ${overview.active_projects} active project(s); ${overview.open_tickets} open support ticket(s).`);
  lines.push(`Cash: verified payments this month ${overview.verified_payments_this_month.toFixed(2)}. Overdue invoices: ${overview.overdue_invoices} totalling ${overview.overdue_amount.toFixed(2)}.`);
  if (overdue.length) {
    lines.push('', 'Overdue invoices:');
    for (const inv of overdue) lines.push(`- ${inv.invoice_number} · ${inv.client_name ?? 'Unknown client'} · ${inv.currency} ${Number(inv.balance_due).toFixed(2)} due ${String(inv.due_date).slice(0, 10)} (${inv.status})`);
  }
  if (due.length) {
    lines.push('', 'Tasks due in the next 7 days or overdue:');
    for (const t of due) lines.push(`- ${t.title} · ${t.project_code ?? t.project_name} · due ${String(t.due_date).slice(0, 10)} · ${t.status}`);
  }
  if (behind.length) {
    lines.push('', 'Projects needing attention:');
    for (const p of behind) lines.push(`- ${p.project_code} ${p.name} · ${p.progress}% · health ${p.health}${p.due_date ? ` · due ${String(p.due_date).slice(0, 10)}` : ''}`);
  }
  if (followups.length) {
    lines.push('', 'Leads needing follow-up:');
    for (const l of followups) lines.push(`- ${l.lead_number} ${l.title} · ${l.status}${l.next_follow_up ? ` · follow-up ${new Date(l.next_follow_up).toISOString().slice(0, 10)}` : ' · no follow-up scheduled'}`);
  }
  if (knowledge.length) {
    lines.push('', 'Related knowledge base articles:');
    for (const k of knowledge) lines.push(`- ${k.article_number ?? ''} ${k.title}: ${k.summary ?? ''}`);
  }
  lines.push('', 'Connect an AI provider (OPENAI_API_KEY, ANTHROPIC_API_KEY, GOOGLE_AI_API_KEY or an OpenAI-compatible endpoint) to enable conversational analysis and tool use. The structured data in this briefing comes directly from your live database.');
  return {
    text: lines.join('\n'),
    data: { overview, overdue_invoices: overdue, tasks_due: due, projects_behind: behind, leads_needing_followup: followups, knowledge_articles: knowledge },
  };
}

// ---------------------------------------------------------------------------
// Chat / agent execution
// ---------------------------------------------------------------------------
function historyToMessages(history: any[]): AiMessage[] {
  return history.map((m) => {
    if (m.role === 'tool') return { role: 'tool', content: m.content ?? '', toolCallId: m.tool_call_id ?? undefined, toolName: undefined };
    if (m.role === 'assistant' && m.tool_calls) return { role: 'assistant', content: m.content ?? '', toolCalls: m.tool_calls };
    return { role: m.role, content: m.content ?? '' };
  });
}

export interface AiChatInput {
  message: string;
  conversation_id?: string | null;
  agent_id?: string | null;
  agent_slug?: string | null;
  context_type?: string | null;
  context_id?: string | null;
  trigger?: 'chat' | 'manual' | 'api';
}

export async function resolveAgent(input: { agent_id?: string | null; agent_slug?: string | null }) {
  if (input.agent_id) {
    const a = await row<any>(`select * from ai_agents where id::text = $1`, [String(input.agent_id)]);
    if (a) return a;
  }
  if (input.agent_slug) {
    const a = await row<any>(`select * from ai_agents where slug = $1`, [String(input.agent_slug)]);
    if (a) return a;
  }
  return row<any>(`select * from ai_agents where slug = 'executive-agent'`) ?? row<any>(`select * from ai_agents order by created_at asc limit 1`);
}

export async function aiChat(auth: AuthContext, input: AiChatInput, opts: { requireAgentExecute?: boolean } = {}, c?: Ctx) {
  assertPerm(auth, opts.requireAgentExecute ? 'ai.agents.execute' : 'ai.assistant.use');
  const message = String(input.message ?? '').trim();
  if (!message) throw ApiError.validation('Please enter a message.', [{ field: 'message', message: 'Message is required.' }]);
  const agent = await resolveAgent(input);
  if (!agent) throw ApiError.notFound('AI agent', 'AGENT_NOT_FOUND');
  if (!agent.is_active) throw ApiError.conflict('This AI agent is disabled.', 'AGENT_INACTIVE');

  let conversation: any = null;
  if (input.conversation_id) {
    conversation = await row<any>(`select * from ai_conversations where id = $1`, [input.conversation_id]);
    if (!conversation) throw ApiError.notFound('Conversation');
    const canAccess = conversation.user_id === auth.userId || hasPermission(auth, 'ai.conversations.update') || hasPermission(auth, 'ai.*');
    if (!canAccess) throw ApiError.forbidden('You can only access your own AI conversations.');
  } else {
    conversation = await row<any>(
      `insert into ai_conversations (title, user_id, agent_id, context_type, context_id, status, last_message_at) values ($1,$2,$3,$4,$5,'active',now()) returning *`,
      [message.slice(0, 80), auth.userId, agent.id, input.context_type ?? null, input.context_id ?? null],
    );
  }
  await query(`insert into ai_messages (conversation_id, role, content) values ($1,'user',$2)`, [conversation.id, message]);
  await query(`update ai_conversations set last_message_at = now(), agent_id = coalesce(agent_id, $2) where id = $1`, [conversation.id, agent.id]);

  const status = aiStatus();
  if (!status.configured) {
    const briefing = await buildOfflineBriefing(auth, message);
    await query(`insert into ai_messages (conversation_id, role, content, model) values ($1,'assistant',$2,'offline-rules')`, [conversation.id, briefing.text]);
    await writeAudit(c, { action: 'ai.chat.offline', entityType: 'ai_conversations', entityId: conversation.id, module: 'ai', summary: 'Answered with live-data offline briefing (no AI provider configured)' });
    return {
      configured: false as const, mode: 'offline-rules' as const, provider: null, model: null,
      conversation_id: conversation.id,
      message: { role: 'assistant' as const, content: briefing.text },
      briefing: briefing.data,
      note: 'No AI provider key is configured. This response is a deterministic briefing computed from live database records — not a language-model answer.',
    };
  }

  const startedAt = Date.now();
  const provider = status.provider as AiProviderKey;
  const model = agent.model || status.model || '';
  const maxSteps = Math.max(1, Math.min(Number(agent.max_steps || 6), 10));
  const execution = await row<any>(
    `insert into ai_executions (agent_id, user_id, conversation_id, trigger, category, status, prompt, model, provider, started_at, currency)
     values ($1,$2,$3,$4,'read','running',$5,$6,$7,now(),$8) returning *`,
    [agent.id, auth.userId, conversation.id, input.trigger ?? (opts.requireAgentExecute ? 'manual' : 'chat'), message, model, provider, env('DEFAULT_CURRENCY', 'ZAR')],
  );
  const executionId = execution!.id;

  const history = await rows<any>(`select role, content, tool_calls, tool_call_id from ai_messages where conversation_id = $1 order by created_at desc limit 20`, [conversation.id]);
  const orderedHistory = history.reverse();
  // Drop the just-inserted user message from history; it's appended separately below.
  const prior = orderedHistory.slice(0, -1);
  const messages: AiMessage[] = [
    { role: 'system', content: `${agent.instructions}\n\nYou are operating inside Re-EL Business OS for ${auth.fullName} (${auth.email}). Today is ${new Date().toISOString().slice(0, 10)}. Use tools to read live data. Never invent figures. Mutating tools only create approval requests — tell the user an approval is required.` },
    ...historyToMessages(prior),
    { role: 'user', content: message },
  ];
  const toolDefs = toolDefinitionsForAgent(agent, auth);

  let tokensIn = 0;
  let tokensOut = 0;
  let finalOutput = '';
  const toolsInvoked: string[] = [];
  const recordsAccessed: string[] = [];
  const actionsProposed: any[] = [];
  let executionCategory: 'read' | 'execute' = 'read';
  let awaitingApproval = false;
  const toolCallErrors: string[] = [];

  try {
    for (let step = 0; step < maxSteps; step++) {
      const completion = await chatCompletion({ messages, tools: toolDefs, temperature: Number(agent.temperature ?? 0.2), maxTokens: Number(agent.max_tokens ?? 1500), model: agent.model || undefined, provider: agent.provider && (aiStatus().availableProviders as string[]).includes(agent.provider) ? (agent.provider as AiProviderKey) : undefined });
      tokensIn += completion.usage.inputTokens;
      tokensOut += completion.usage.outputTokens;
      if (completion.toolCalls.length === 0) {
        finalOutput = completion.content;
        messages.push({ role: 'assistant', content: finalOutput });
        break;
      }
      const assistantMsg: AiMessage = { role: 'assistant', content: completion.content, toolCalls: completion.toolCalls };
      messages.push(assistantMsg);
      await query(`insert into ai_messages (conversation_id, execution_id, role, content, tool_calls, model) values ($1,$2,'assistant',$3,$4::jsonb,$5)`, [conversation.id, executionId, completion.content || null, JSON.stringify(completion.toolCalls), completion.model]);
      for (const tc of completion.toolCalls) {
        const tool = TOOLS[tc.name];
        const tStart = Date.now();
        toolsInvoked.push(tc.name);
        if (!tool) {
          const result = { error: `Unknown tool: ${tc.name}` };
          await query(`insert into ai_tool_calls (execution_id, tool_name, arguments, result, status, requires_approval, error, duration_ms) values ($1,$2,$3::jsonb,$4::jsonb,'failed',false,$5,$6)`, [executionId, tc.name, JSON.stringify(tc.arguments ?? {}), JSON.stringify(result), result.error, Date.now() - tStart]);
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify(result) });
          continue;
        }
        if (!hasPermission(auth, tool.permissions)) {
          const result = { error: 'You do not have permission to use this tool.' };
          toolCallErrors.push(`${tc.name}: forbidden`);
          await query(`insert into ai_tool_calls (execution_id, tool_name, arguments, result, status, requires_approval, error, duration_ms) values ($1,$2,$3::jsonb,$4::jsonb,'failed',false,$5,$6)`, [executionId, tc.name, JSON.stringify(tc.arguments ?? {}), JSON.stringify(result), 'forbidden', Date.now() - tStart]);
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify(result) });
          continue;
        }
        if (tool.category === 'execute') {
          executionCategory = 'execute';
          awaitingApproval = true;
          const args = tc.arguments ?? {};
          const callRow = await row<any>(
            `insert into ai_tool_calls (execution_id, tool_name, arguments, result, status, requires_approval, duration_ms) values ($1,$2,$3::jsonb,$4::jsonb,'proposed',true,$5) returning id`,
            [executionId, tc.name, JSON.stringify(args), JSON.stringify({ status: 'awaiting_approval' }), Date.now() - tStart],
          );
          const summary = summarizeToolAction(tc.name, args);
          const approval = await row<any>(
            `insert into ai_approvals (execution_id, tool_call_id, requested_by, action_type, summary, payload, status) values ($1,$2,$3,$4,$5,$6::jsonb,'pending') returning *`,
            [executionId, callRow!.id, auth.userId, tc.name, summary, JSON.stringify({ tool: tc.name, arguments: args })],
          );
          actionsProposed.push({ approval_id: approval!.id, tool: tc.name, arguments: args, summary });
          const result = { status: 'awaiting_approval', approval_id: approval!.id, summary, message: 'This action requires human approval before it is executed. Tell the user it has been submitted for approval.' };
          await query(`update ai_tool_calls set result = $2::jsonb where id = $1`, [callRow!.id, JSON.stringify(result)]);
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify(result) });
          continue;
        }
        try {
          const result = await tool.run(auth, tc.arguments ?? {});
          recordsAccessed.push(tc.name);
          await query(`insert into ai_tool_calls (execution_id, tool_name, arguments, result, status, requires_approval, duration_ms) values ($1,$2,$3::jsonb,$4::jsonb,'completed',false,$5)`, [executionId, tc.name, JSON.stringify(tc.arguments ?? {}), JSON.stringify(result ?? null), Date.now() - tStart]);
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify(result ?? null) });
        } catch (err) {
          const errMsg = (err as Error).message;
          toolCallErrors.push(`${tc.name}: ${errMsg}`);
          await query(`insert into ai_tool_calls (execution_id, tool_name, arguments, result, status, requires_approval, error, duration_ms) values ($1,$2,$3::jsonb,$4::jsonb,'failed',false,$5,$6)`, [executionId, tc.name, JSON.stringify(tc.arguments ?? {}), JSON.stringify({ error: errMsg }), errMsg, Date.now() - tStart]);
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: JSON.stringify({ error: errMsg }) });
        }
      }
    }
    if (!finalOutput) {
      finalOutput = awaitingApproval
        ? 'One or more requested actions have been submitted for human approval. They will only run after approval.'
        : 'The agent reached its step limit before producing a final answer. Review the tool activity in AI → Executions.';
    }
    const estimatedCost = estimateCost(provider, tokensIn, tokensOut);
    const duration = Date.now() - startedAt;
    await query(
      `update ai_executions set status = $2, category = $3, final_output = $4, tools_invoked = $5, records_accessed = $6::jsonb, actions_proposed = $7::jsonb, tokens_in = $8, tokens_out = $9, estimated_cost = $10, duration_ms = $11, completed_at = now(), model = $12 where id = $1`,
      [executionId, awaitingApproval ? 'awaiting_approval' : 'completed', executionCategory, finalOutput, toolsInvoked, JSON.stringify(recordsAccessed), JSON.stringify(actionsProposed), tokensIn, tokensOut, estimatedCost, duration, model],
    );
    await query(
      `insert into ai_messages (conversation_id, execution_id, role, content, tokens_in, tokens_out, model) values ($1,$2,'assistant',$3,$4,$5,$6)`,
      [conversation.id, executionId, finalOutput, tokensIn, tokensOut, model],
    );
    await query(`insert into ai_usage (user_id, agent_id, execution_id, provider, model, tokens_in, tokens_out, estimated_cost, currency, usage_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,current_date)`, [auth.userId, agent.id, executionId, provider, model, tokensIn, tokensOut, estimatedCost, env('DEFAULT_CURRENCY', 'ZAR')]);
    await writeAudit(c, { action: 'ai.chat', entityType: 'ai_executions', entityId: executionId, module: 'ai', summary: `AI ${awaitingApproval ? 'proposed actions in' : 'answered'} conversation "${conversation.title}"`, after: { provider, model, tokens_in: tokensIn, tokens_out: tokensOut, tools: toolsInvoked } });
    return {
      configured: true as const, mode: 'provider' as const, provider, model, conversation_id: conversation.id, execution_id: executionId,
      status: awaitingApproval ? 'awaiting_approval' : 'completed', message: { role: 'assistant' as const, content: finalOutput },
      usage: { input_tokens: tokensIn, output_tokens: tokensOut, estimated_cost: estimatedCost },
      approvals: actionsProposed, tool_errors: toolCallErrors,
    };
  } catch (err) {
    const messageText = (err as Error).message;
    await query(`update ai_executions set status = 'failed', error = $2, completed_at = now(), duration_ms = $3, tokens_in = $4, tokens_out = $5 where id = $1`, [executionId, messageText, Date.now() - startedAt, tokensIn, tokensOut]).catch(() => null);
    await query(`insert into ai_messages (conversation_id, execution_id, role, content, model) values ($1,$2,'assistant',$3,$4)`, [conversation.id, executionId, `The AI provider request failed: ${messageText}`, model]).catch(() => null);
    throw new ApiError(502, 'AI_PROVIDER_ERROR', `The AI provider request failed: ${messageText}`);
  }
}

function summarizeToolAction(tool: string, args: Record<string, any>): string {
  switch (tool) {
    case 'create_lead': return `Create lead "${args.title ?? ''}"`;
    case 'update_lead': return `Update lead ${args.lead_id ?? ''}${args.status ? ` → ${args.status}` : ''}`;
    case 'create_follow_up': return `Create follow-up "${args.title ?? ''}"`;
    case 'create_opportunity': return `Create opportunity "${args.title ?? ''}"`;
    case 'generate_quotation': return `Prepare draft quotation "${args.title ?? ''}"`;
    case 'save_prospect_research': return `Save research for prospect ${args.prospect_id ?? ''}`;
    case 'prepare_outreach_message': return `Prepare ${args.channel ?? 'email'} message for prospect ${args.prospect_id ?? ''}`;
    case 'create_content_draft': return `Create content draft "${args.title ?? ''}"`;
    case 'generate_marketing_campaign_plan': return `Create campaign plan "${args.name ?? ''}"`;
    case 'create_project': return `Create project "${args.name ?? ''}"`;
    case 'create_task': return `Create task "${args.title ?? ''}"`;
    case 'create_expense_draft': return `Draft expense: ${args.description ?? ''} (${args.amount ?? ''})`;
    case 'prepare_email': return `Prepare email "${args.subject ?? ''}" to ${args.to ?? ''}`;
    case 'create_knowledge_draft': return `Create knowledge draft "${args.title ?? ''}"`;
    case 'prepare_support_reply': return `Save prepared reply on ticket ${args.ticket_id ?? ''}`;
    default: return `Run ${tool}`;
  }
}

/** Approve or reject an AI-proposed action. Approval executes the tool once and records the outcome. */
export async function decideAiApproval(auth: AuthContext, id: string, input: { decision: 'approved' | 'rejected'; notes?: string }, c?: Ctx) {
  assertPerm(auth, 'ai.approvals.decide');
  if (!['approved', 'rejected'].includes(input.decision)) throw ApiError.validation('Decision must be approved or rejected.', [{ field: 'decision', message: 'Choose approved or rejected.' }]);
  return withTransaction(async () => {
    const approval = await row<any>(`select * from ai_approvals where id = $1 for update`, [id]);
    if (!approval) throw ApiError.notFound('AI approval');
    if (approval.status !== 'pending') throw ApiError.conflict(`This approval request is already ${approval.status}.`, 'APPROVAL_ALREADY_DECIDED');
    const payload = approval.payload ?? {};
    const tool = TOOLS[approval.action_type];
    if (input.decision === 'rejected') {
      const updated = await row<any>(`update ai_approvals set status = 'rejected', decided_by = $2, decided_at = now(), decision_notes = $3 where id = $1 returning *`, [id, auth.userId, input.notes ?? null]);
      if (approval.tool_call_id) await query(`update ai_tool_calls set status = 'rejected' where id = $1`, [approval.tool_call_id]);
      await query(`update ai_executions set status = 'rejected', completed_at = coalesce(completed_at, now()) where id = $1`, [approval.execution_id]);
      await writeAudit(c, { action: 'ai.approvals.reject', entityType: 'ai_approvals', entityId: id, module: 'ai', summary: `Rejected AI action: ${approval.summary}` });
      return updated;
    }
    if (!tool) throw ApiError.badRequest('UNKNOWN_TOOL', `The proposed tool "${approval.action_type}" is no longer available.`);
    if (!hasPermission(auth, tool.permissions)) throw ApiError.forbidden(`You do not have permission to execute this action (requires one of: ${tool.permissions.join(', ')}).`);
    let result: unknown;
    try {
      result = await tool.run(auth, payload.arguments ?? {});
    } catch (err) {
      const msg = (err as Error).message;
      if (approval.tool_call_id) await query(`update ai_tool_calls set status = 'failed', error = $2, result = $3::jsonb where id = $1`, [approval.tool_call_id, msg, JSON.stringify({ error: msg })]);
      throw err;
    }
    const updated = await row<any>(`update ai_approvals set status = 'approved', decided_by = $2, decided_at = now(), decision_notes = $3 where id = $1 returning *`, [id, auth.userId, input.notes ?? null]);
    if (approval.tool_call_id) await query(`update ai_tool_calls set status = 'completed', result = $2::jsonb where id = $1`, [approval.tool_call_id, JSON.stringify(result ?? null)]);
    await query(
      `update ai_executions set status = 'completed', category = 'execute', completed_at = coalesce(completed_at, now()),
         actions_approved = coalesce(actions_approved, '[]'::jsonb) || $2::jsonb, actions_completed = coalesce(actions_completed, '[]'::jsonb) || $2::jsonb where id = $1`,
      [approval.execution_id, JSON.stringify([{ approval_id: id, tool: approval.action_type, result }])],
    );
    await writeAudit(c, { action: 'ai.approvals.approve', entityType: 'ai_approvals', entityId: id, module: 'ai', summary: `Approved and executed AI action: ${approval.summary}`, after: { tool: approval.action_type, result } });
    return { ...updated, result };
  });
}

export async function aiStatusSummary(auth: AuthContext) {
  const status = aiStatus();
  const providers = await rows<any>(`select provider, name, default_model, models, is_active, is_default from ai_provider_configs order by provider`);
  const usage = await row<any>(
    `select coalesce(sum(tokens_in),0)::int as tokens_in, coalesce(sum(tokens_out),0)::int as tokens_out,
            coalesce(sum(estimated_cost),0) as estimated_cost, count(distinct execution_id)::int as executions
     from ai_usage where usage_date >= date_trunc('month', current_date)`,
  );
  const budgetRow = await row<{ value: any }>(`select value from system_settings where key = 'ai_settings'`);
  const monthlyBudget = Number(budgetRow?.value?.monthly_budget_usd ?? 0) || 0;
  const agents = await rows<any>(`select id, slug, name, category, description, is_active, icon, max_steps, allowed_tools from ai_agents order by is_system desc, name asc`);
  return {
    configured: status.configured, provider: status.provider, model: status.model, available_providers: status.availableProviders, missing: status.missing,
    providers, usage: { tokens_in: usage?.tokens_in ?? 0, tokens_out: usage?.tokens_out ?? 0, estimated_cost: Number(usage?.estimated_cost ?? 0), executions: usage?.executions ?? 0, monthly_budget: monthlyBudget },
    agents,
    can: { chat: hasPermission(auth, 'ai.assistant.use'), execute: hasPermission(auth, 'ai.agents.execute'), decide: hasPermission(auth, 'ai.approvals.decide') },
  };
}

export async function aiDashboard() {
  const agents = await row<any>(`select count(*) filter (where is_active)::int as active, count(*)::int as total from ai_agents`);
  const execByStatus = await rows<any>(`select status, count(*)::int as count from ai_executions group by 1 order by 1`);
  const pendingApprovals = await row<any>(`select count(*)::int as count from ai_approvals where status = 'pending'`);
  const usageRow = await row<any>(`select coalesce(sum(tokens_in),0)::int as tokens_in, coalesce(sum(tokens_out),0)::int as tokens_out, coalesce(sum(estimated_cost),0) as estimated_cost from ai_usage where usage_date >= date_trunc('month', current_date)`);
  const daily = await rows<any>(`select usage_date, sum(tokens_in + tokens_out)::int as tokens, sum(estimated_cost) as cost from ai_usage where usage_date >= current_date - 30 group by 1 order by 1`);
  const recent = await rows<any>(
    `select e.id, e.trigger, e.status, e.prompt, e.model, e.provider, e.tokens_in, e.tokens_out, e.estimated_cost, e.created_at, a.name as agent_name, p.full_name as user_name
     from ai_executions e left join ai_agents a on a.id = e.agent_id left join profiles p on p.id = e.user_id order by e.created_at desc limit 15`,
  );
  const conversations = await row<any>(`select count(*)::int as count from ai_conversations where status = 'active'`);
  return {
    status: aiStatus(),
    agents: { active: agents?.active ?? 0, total: agents?.total ?? 0 },
    executionsByStatus: execByStatus.map((e) => ({ status: e.status, count: e.count })),
    pendingApprovals: pendingApprovals?.count ?? 0,
    usage: { tokens_in: usageRow?.tokens_in ?? 0, tokens_out: usageRow?.tokens_out ?? 0, estimated_cost: Number(usageRow?.estimated_cost ?? 0), daily: daily.map((d) => ({ date: d.usage_date, tokens: Number(d.tokens), cost: Number(d.cost) })) },
    recentExecutions: recent,
    activeConversations: conversations?.count ?? 0,
  };
}

export async function getConversationFull(auth: AuthContext, id: string) {
  const convo = await row<any>(`select c.*, a.name as agent_name, a.slug as agent_slug from ai_conversations c left join ai_agents a on a.id = c.agent_id where c.id = $1`, [id]);
  if (!convo) throw ApiError.notFound('Conversation');
  if (convo.user_id !== auth.userId && !hasPermission(auth, 'ai.conversations.update') && !hasPermission(auth, 'ai.*')) throw ApiError.forbidden('You can only access your own AI conversations.');
  const messages = await rows<any>(`select id, role, content, tool_calls, tool_call_id, tokens_in, tokens_out, model, created_at from ai_messages where conversation_id = $1 order by created_at asc`, [id]);
  return { ...convo, messages };
}

export async function listAiApprovals() {
  return rows<any>(
    `select ap.*, p.full_name as requested_by_name, d.full_name as decided_by_name, e.prompt as execution_prompt
     from ai_approvals ap left join profiles p on p.id = ap.requested_by left join profiles d on d.id = ap.decided_by
     left join ai_executions e on e.id = ap.execution_id order by ap.created_at desc limit 100`,
  );
}

export async function runAgent(auth: AuthContext, idOrSlug: string, input: { prompt: string; conversation_id?: string | null; context_type?: string | null; context_id?: string | null }, c?: Ctx) {
  assertPerm(auth, 'ai.agents.execute');
  const isUuid = /^[0-9a-f-]{36}$/i.test(idOrSlug);
  const agent = isUuid ? await row<any>(`select * from ai_agents where id = $1`, [idOrSlug]) : await row<any>(`select * from ai_agents where slug = $1`, [idOrSlug]);
  if (!agent) throw ApiError.notFound('AI agent', 'AGENT_NOT_FOUND');
  if (!agent.is_active) throw ApiError.conflict('This AI agent is disabled.', 'AGENT_INACTIVE');
  const status = aiStatus();
  if (!status.configured) {
    const briefing = await buildOfflineBriefing(auth, input.prompt);
    return { configured: false, mode: 'offline-rules', agent: { id: agent.id, slug: agent.slug, name: agent.name }, message: { role: 'assistant', content: briefing.text }, briefing: briefing.data, note: 'No AI provider is configured. The agent returned a deterministic live-data briefing instead of an AI answer.' };
  }
  return aiChat(auth, { message: input.prompt, conversation_id: input.conversation_id ?? null, agent_id: agent.id, context_type: input.context_type ?? null, context_id: input.context_id ?? null, trigger: 'manual' }, { requireAgentExecute: true }, c);
}
