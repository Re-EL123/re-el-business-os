import { api, apiBlob } from '../api.js';
import { escapeHtml, humanize, badge, formatDate, formatMoney, formatNumber, displayValue, initials, downloadBlob } from '../utils.js';
import { icon } from '../icons.js';
import { dashboardHtml } from './dashboard.js';

const e = escapeHtml;
const permissionCodes = (role) => (role?.permission_codes ?? role?.permissions ?? []).map((p) => (typeof p === 'string' ? p : p.code)).filter(Boolean);
const money = (v, cur) => formatMoney(v, cur || 'ZAR');
const dt = (v) => (v ? formatDate(v, true) : '—');

function card(title, body, head = '') {
  return `<div class="card"><div class="card__head"><div class="card__title">${e(title)}</div><div style="flex:1"></div>${head}</div>${body}</div>`;
}

function table(headers, rows, emptyText = 'No records found.') {
  if (!rows.length) return `<div class="empty">${icon('inbox')}<div>${e(emptyText)}</div></div>`;
  return `<div class="table-wrap"><table class="table"><thead><tr>${headers.map((h) => `<th class="${h.right ? 'right' : ''}">${e(h.label ?? h)}</th>`).join('')}</tr></thead>
  <tbody>${rows.join('') || `<tr><td colspan="${headers.length}"><div class="empty">${e(emptyText)}</div></td></tr>`}</tbody></table></div>`;
}

function actionBtn(label, action, arg, iconName = '', variant = 'btn--sm') {
  const argJs = arg === undefined ? '' : typeof arg === 'string' ? `'${arg.replace(/'/g, "\\'")}'` : JSON.stringify(arg);
  return `<button class="btn ${variant}" onclick="window.__reelAction('${action}', ${argJs})">${iconName ? icon(iconName) : ''} ${e(label)}</button>`;
}

/* ================================ helpers ================================ */

async function list(path, params = {}) {
  const envelope = await api(path, { params: { limit: 100, ...params }, envelope: true });
  return envelope.data ?? [];
}

function statGrid(items) {
  return `<div class="grid grid--4 mb-3">${items.map((s) => `<div class="card stat"><div class="stat__label">${e(s.label)}</div><div class="stat__value">${e(String(s.value))}</div>${s.hint ? `<div class="stat__hint">${e(s.hint)}</div>` : ''}</div>`).join('')}</div>`;
}

/* ================================ views ================================ */

export async function openCustom(app, module, key) {
  const actions = {};
  const route = `${module}/${key}`;
  const REDIRECTS = {
    'operations/tickets': ['operations', 'support_tickets'],
    'knowledge/articles': ['knowledge', 'knowledge_articles'],
    'automation/executions': ['automation', 'workflow_executions'],
    'system/audit': ['system', 'audit_logs'],
  };
  if (REDIRECTS[route]) return { redirect: REDIRECTS[route] };
  let html = '';
  let charts = [];
  const view = { actions, loading: false };

  switch (route) {
    /* ------------------------------- Overview ------------------------------- */
    case 'overview/dashboard': {
      const data = await api('/api/v1/system/dashboard');
      const rendered = dashboardHtml('Business dashboard', `Welcome back, ${app.user?.fullName ?? ''}`, data);
      html = rendered.html;
      charts = rendered.charts;
      break;
    }
    case 'overview/my-work': {
      const work = await api('/api/v1/projects/my-work');
      const notifications = await api('/api/v1/communications/notifications/mine', { params: { limit: 8 } });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>My work</h1></div><div class="page-head__sub">Your open tasks and projects</div></div></div>
      <div class="grid grid--2">
        ${card(`My tasks (${work.tasks.length})`, table([{ label: 'Task' }, { label: 'Project' }, { label: 'Status' }, { label: 'Due' }], work.tasks.map((t) => `<tr><td><a href="#/projects/r/tasks">${e(t.title)}</a></td><td>${e(t.project_name ?? '')}</td><td>${badge(t.status)}</td><td>${e(t.due_date ? formatDate(t.due_date) : '—')}</td></tr>`)))}
        ${card(`My projects (${work.projects.length})`, table([{ label: 'Project' }, { label: 'Status' }, { label: 'Progress' }], work.projects.map((p) => `<tr><td><a href="#/projects/projects/${p.id}">${e(p.name)}</a><div class="small muted">${e(p.project_code ?? '')}</div></td><td>${badge(p.project_status)}</td><td>${e(p.progress)}%</td></tr>`)))}
        ${card('Recent notifications', `<div class="list">${notifications.map((n) => `<div class="list__item"><div class="list__main"><div class="list__title">${e(n.title)}</div><div class="list__meta">${e(n.body ?? '')} · ${e(formatDate(n.created_at))}</div></div>${n.is_read ? '' : '<span class="badge badge--warning">New</span>'}</div>`).join('') || '<div class="empty">No notifications.</div>'}</div>`)}
      </div>`;
      break;
    }
    case 'overview/calendar':
    case 'communications/calendar': {
      const state = app.custom?.calendar ?? { month: new Date().toISOString().slice(0, 7) };
      const [y, m] = state.month.split('-').map(Number);
      const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
      const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const data = await api('/api/v1/communications/calendar', { params: { from, to } });
      html = renderCalendar(state.month, data.from, data.to, data.events);
      actions.prevMonth = () => { const [yy, mm] = app.custom.month.split('-').map(Number); const d = new Date(Date.UTC(yy, mm - 2, 1)); app.custom.month = d.toISOString().slice(0, 7); app.reloadView(); };
      actions.nextMonth = () => { const [yy, mm] = app.custom.month.split('-').map(Number); const d = new Date(Date.UTC(yy, mm, 1)); app.custom.month = d.toISOString().slice(0, 7); app.reloadView(); };
      actions.today = () => { app.custom.month = new Date().toISOString().slice(0, 7); app.reloadView(); };
      view.month = state.month;
      break;
    }
    case 'overview/notifications': {
      const items = await api('/api/v1/communications/notifications/mine', { params: { limit: 100 } });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Notifications</h1></div><div class="page-head__sub">${items.filter((n) => !n.is_read).length} unread</div></div>
      <div class="page-head__actions"><button class="btn" onclick="window.__reelAction('markAllRead')">${icon('check')} Mark all read</button></div></div>
      ${card('Inbox', `<div class="list">${items.map((n) => `<div class="list__item"><div class="list__main"><div class="list__title">${e(n.title)} ${n.is_read ? '' : '<span class="badge badge--warning">New</span>'}</div><div class="list__meta">${e(n.body ?? '')} · ${e(humanize(n.category))} · ${e(formatDate(n.created_at, true))}</div></div>${n.is_read ? '' : `<button class="btn btn--sm" onclick="window.__reelAction('readNotification', '${n.id}')">Mark read</button>`}${n.action_url ? `<a class="btn btn--sm btn--ghost" href="${e(n.action_url)}">Open</a>` : ''}</div>`).join('') || '<div class="empty">No notifications.</div>'}</div>`)}`;
      actions.markAllRead = async () => { await api('/api/v1/communications/notifications/read-all', { method: 'POST', body: {} }); app.toast('Notifications marked read', 'success'); app.reloadView(); };
      actions.readNotification = async (id) => { await api(`/api/v1/communications/notifications/${id}/read`, { method: 'POST', body: {} }); app.reloadView(); };
      break;
    }
    case 'overview/search': {
      const q = app.custom?.searchQuery ?? '';
      const result = q ? await api('/api/v1/system/search', { params: { q } }) : null;
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Search</h1></div><div class="page-head__sub">Search across every module you have access to</div></div></div>
      <div class="card"><div class="card__body">
        <div class="row"><input style="flex:1" placeholder="Search clients, leads, invoices, projects, documents…" x-model="custom.searchQuery" @keydown.enter="custom.actions.runSearch()" /><button class="btn btn--primary" onclick="window.__reelAction('runSearch')">${icon('search')} Search</button></div>
      </div></div>
      ${result ? `<div class="mt-3 grid grid--2">${(result.groups ?? []).map((g) => card(`${g.label} (${g.items.length})`, `<div class="list">${g.items.map((it) => `<div class="list__item"><div class="list__main"><div class="list__title"><a href="${e(it.href)}">${e(it.title)}</a></div><div class="list__meta">${e(it.subtitle ?? '')}</div></div></div>`).join('')}</div>`)).join('') || '<div class="empty">No matches.</div>'}</div>` : ''}`;
      actions.runSearch = async () => { app.reloadView(); };
      view.searchQuery = q;
      break;
    }
    case 'overview/reports': {
      const data = await api('/api/v1/system/reports/overview');
      const rendered = dashboardHtml('Reports', 'Cross-module overview for your permissions', data);
      html = rendered.html; charts = rendered.charts;
      break;
    }
    case 'overview/assistant':
    case 'ai/assistant': {
      html = chatHtml(app);
      actions.send = async () => {
        const v = app.custom;
        const text = String(v.input ?? '').trim();
        if (!text || v.sending) return;
        v.messages.push({ role: 'user', content: text, html: e(text), at: new Date().toISOString() });
        v.input = '';
        v.sending = true;
        try {
          const res = await api('/api/v1/ai/chat', { method: 'POST', body: { message: text, conversation_id: v.conversationId, agent_slug: v.agentSlug } });
          v.conversationId = res.conversation_id;
          v.mode = res.mode;
          v.note = res.note ?? null;
          const content = res.message?.content ?? '(no response)';
          const approvals = res.approvals ?? [];
          const html = e(content) + (approvals.length ? `<div class="mt-2">${approvals.map((a) => `<div class="row"><span class="pill">${e(a.summary ?? a.action_type)}</span><button class="btn btn--sm btn--accent" onclick="window.__reelAction('approve', '${a.id}')">Approve</button></div>`).join('')}</div>` : '');
          v.messages.push({ role: 'assistant', content, html, at: new Date().toISOString(), approvals });
        } catch (err) {
          v.messages.push({ role: 'system', content: err.message, html: e(err.message), at: new Date().toISOString() });
        } finally { v.sending = false; }
      };
      actions.newChat = () => { const v = app.custom; v.messages = []; v.conversationId = null; v.mode = null; v.note = null; };
      actions.approve = async (id) => { await api(`/api/v1/ai/approvals/${id}/decide`, { method: 'POST', body: { decision: 'approved' } }); app.toast('Approved and executed', 'success'); };
      view.messages = app.custom?.messages ?? [];
      view.input = app.custom?.input ?? '';
      view.sending = false;
      view.conversationId = app.custom?.conversationId ?? null;
      view.mode = app.custom?.mode ?? null;
      view.note = app.custom?.note ?? null;
      view.agentSlug = app.custom?.agentSlug ?? 'executive-agent';
      break;
    }
    case 'ai/agents': {
      const agents = await api('/api/v1/ai/agents');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>AI agents</h1></div><div class="page-head__sub">Specialised assistants with permission-scoped tools</div></div></div>
      <div class="grid grid--2">${agents.map((a) => card(a.name, `<div class="card__body"><p class="muted">${e(a.description ?? '')}</p><div class="row mb-2"><span class="badge badge--navy">${e(humanize(a.category))}</span>${a.is_active ? '<span class="badge badge--success">Active</span>' : '<span class="badge">Disabled</span>'}<span class="pill">${a.available_tools?.length ?? 0} tools</span></div><button class="btn btn--primary btn--sm" onclick="window.__reelAction('runAgent', '${a.slug}')">${icon('play')} Run agent</button></div>`)).join('')}</div>`;
      actions.runAgent = (slug) => {
        app.openAction({
          title: `Run ${slug}`, description: 'The agent may propose actions that require approval before they execute.',
          fields: [{ name: 'prompt', label: 'Prompt', type: 'textarea', required: true, placeholder: 'What should the agent do?' }],
          submit: async (values) => {
            const res = await api(`/api/v1/ai/agents/${slug}/run`, { method: 'POST', body: { prompt: values.prompt } });
            app.toast('Agent run started', 'success');
            app.showResult(`Agent: ${slug}`, res);
          },
        });
      };
      break;
    }
    case 'ai/approvals':
    case 'automation/approvals': {
      const isAi = module === 'ai';
      const items = await api(`/api/v1/${module}/approvals`);
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${isAi ? 'AI' : 'Workflow'} approvals</h1></div><div class="page-head__sub">Nothing executes until a human approves it</div></div></div>
      ${card('Pending & recent', table([{ label: 'Action' }, { label: 'Status' }, { label: 'Requested' }, { label: 'Requested by' }, { label: 'Actions', right: true }], items.map((it) => `<tr>
        <td><strong>${e(it.summary ?? it.title ?? it.action_type ?? '')}</strong><div class="small muted">${e(humanize(it.action_type ?? it.workflow_name ?? ''))}</div></td>
        <td>${badge(it.status)}</td><td>${e(dt(it.created_at))}</td><td>${e(it.requested_by_name ?? '')}</td>
        <td><div class="table__actions">${it.status === 'pending' ? actionBtn('Approve', isAi ? 'decideAi' : 'decideWorkflow', it.id, 'check', 'btn--sm btn--primary') + actionBtn('Reject', isAi ? 'rejectAi' : 'rejectWorkflow', it.id, 'x', 'btn--sm') : ''}</div></td>
      </tr>`))) }`;
      actions.decideAi = async (id) => { await api(`/api/v1/ai/approvals/${id}/decide`, { method: 'POST', body: { decision: 'approved' } }); app.toast('Approved and executed', 'success'); app.reloadView(); };
      actions.rejectAi = async (id) => { await api(`/api/v1/ai/approvals/${id}/decide`, { method: 'POST', body: { decision: 'rejected' } }); app.toast('Rejected', 'success'); app.reloadView(); };
      actions.decideWorkflow = async (id) => { await api(`/api/v1/automation/approvals/${id}/decide`, { method: 'POST', body: { decision: 'approved' } }); app.toast('Approved', 'success'); app.reloadView(); };
      actions.rejectWorkflow = async (id) => { await api(`/api/v1/automation/approvals/${id}/decide`, { method: 'POST', body: { decision: 'rejected' } }); app.toast('Rejected', 'success'); app.reloadView(); };
      break;
    }
    case 'ai/dashboard': {
      const data = await api('/api/v1/ai/dashboard');
      const rendered = dashboardHtml('AI usage', 'Real usage only: tokens and cost are recorded from provider responses', data);
      html = rendered.html; charts = rendered.charts;
      break;
    }

    /* ------------------------------- CRM ------------------------------- */
    case 'crm/leads': {
      const data = await api('/api/v1/crm/leads/pipeline');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Lead pipeline</h1></div><div class="page-head__sub">${data.leads.length} lead(s) · scoring is transparent and rules-based</div></div>
      <div class="page-head__actions"><a class="btn" href="#/crm/r/leads">${icon('list-checks')} All lead records</a></div></div>
      <div class="board">${data.stages.map((s) => {
        const items = data.leads.filter((l) => l.status === s.name);
        return `<div class="board__col"><div class="board__col-head"><span>${e(s.name)}</span><span>${items.length}</span></div>
          ${items.map((l) => `<div class="board__card"><div class="board__card-title">${e(l.title)}</div><div class="board__card-meta"><span>${e(l.contact_name ?? l.email ?? '')}</span><span>${money(l.estimated_value, l.currency)}</span></div>
            <div class="board__card-meta mt-1"><span class="badge">${e(l.lead_number ?? '')}</span><span>Score ${l.score ?? 0}</span></div>
            <div class="row mt-2"><button class="btn btn--sm" onclick="window.__reelAction('scoreLead', '${l.id}')">Score</button><button class="btn btn--sm btn--primary" onclick="window.__reelAction('convertLead', '${l.id}')">Convert</button></div>
          </div>`).join('') || '<div class="board__empty">No leads</div>'}
        </div>`;
      }).join('')}</div>`;
      actions.scoreLead = async (id) => { const r = await api(`/api/v1/crm/leads/${id}/score`, { method: 'POST', body: {} }); app.toast(`Score: ${r.lead.score}/100`, 'success'); app.reloadView(); };
      actions.convertLead = (id) => app.openAction({
        title: 'Convert lead', description: 'Creates or links a company and contact, then opens an opportunity.',
        fields: [{ name: 'estimated_value', label: 'Estimated value', type: 'number' }, { name: 'title', label: 'Opportunity title', type: 'text' }],
        submit: async (v) => { const r = await api(`/api/v1/crm/leads/${id}/convert`, { method: 'POST', body: { estimated_value: v.estimated_value ? Number(v.estimated_value) : undefined, title: v.title || undefined } }); app.toast(`Opportunity ${r.opportunity.opportunity_number} created`, 'success'); app.reloadView(); },
      });
      break;
    }
    case 'crm/follow-ups': {
      const data = await api('/api/v1/crm/follow-ups/due');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Follow-ups due</h1></div><div class="page-head__sub">Next 7 days</div></div></div>
      <div class="grid grid--2">
      ${card(`Lead follow-ups (${data.leads.length})`, table([{ label: 'Lead' }, { label: 'Status' }, { label: 'Due' }, { label: 'Owner' }], data.leads.map((l) => `<tr><td><a href="#/crm/r/leads">${e(l.title)}</a><div class="small muted">${e(l.lead_number ?? '')}</div></td><td>${badge(l.status)}</td><td>${e(dt(l.next_follow_up))}</td><td>${e(l.owner_name ?? '')}</td></tr>`)))}
      ${card(`Activity follow-ups (${data.activities.length})`, table([{ label: 'Activity' }, { label: 'Type' }, { label: 'Due' }, { label: 'Assigned' }], data.activities.map((a) => `<tr><td>${e(a.subject)}</td><td>${badge(a.activity_type)}</td><td>${e(dt(a.due_at))}</td><td>${e(a.assigned_name ?? '')}</td></tr>`)))}
      </div>`;
      break;
    }

    /* ------------------------------- Sales ------------------------------- */
    case 'sales/pipeline': {
      const data = await api('/api/v1/sales/opportunities/board');
      const byStage = (stage) => data.opportunities.filter((o) => o.pipeline_stage_id === stage.id || (!o.pipeline_stage_id && o.pipeline_stage === stage.name));
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Opportunity board</h1></div><div class="page-head__sub">${data.opportunities.length} open · ${money(data.summary.reduce((s, x) => s + Number(x.total_value), 0))} pipeline</div></div>
      <div class="page-head__actions"><a class="btn" href="#/sales/r/opportunities">${icon('list-checks')} Opportunity records</a></div></div>
      <div class="board">${data.stages.map((s) => {
        const items = byStage(s);
        return `<div class="board__col"><div class="board__col-head"><span>${e(s.name)} · ${s.probability}%</span><span>${items.length}</span></div>
        ${items.map((o) => `<div class="board__card">
          <div class="board__card-title">${e(o.title)}</div>
          <div class="board__card-meta"><span>${e(o.company_name ?? '')}</span><span>${money(o.estimated_value, o.currency)}</span></div>
          <div class="board__card-meta mt-1"><span>${e(o.owner_name ?? '')}</span><span>${e(o.expected_close_date ? formatDate(o.expected_close_date) : '')}</span></div>
          <div class="row mt-2">
            <button class="btn btn--sm btn--primary" onclick="window.__reelAction('winOpp', '${o.id}')">Won</button>
            <button class="btn btn--sm" onclick="window.__reelAction('loseOpp', '${o.id}')">Lost</button>
            ${!s.is_won && !s.is_lost ? `<select class="btn btn--sm" style="width:auto" onchange="if(this.value) window.__reelAction('moveOpp', '${o.id}', this.value)"><option value="">Move…</option>${data.stages.filter((x) => !x.is_won && !x.is_lost && x.id !== s.id).map((x) => `<option value="${x.id}">${e(x.name)}</option>`).join('')}</select>` : ''}
          </div>
        </div>`).join('') || '<div class="board__empty">No opportunities</div>'}
        </div>`;
      }).join('')}</div>`;
      actions.moveOpp = async (id, stageId) => { await api(`/api/v1/sales/opportunities/${id}/stage`, { method: 'POST', body: { pipeline_stage_id: stageId } }); app.toast('Stage updated', 'success'); app.reloadView(); };
      actions.winOpp = (id) => app.openAction({
        title: 'Mark opportunity as won', description: 'In one transaction this accepts the quotation (if selected), creates the project, onboarding tasks and an invoice draft.',
        fields: [
          { name: 'project_name', label: 'Project name', type: 'text' },
          { name: 'quotation_id', label: 'Accepted quotation ID (optional)', type: 'text' },
          { name: 'due_date', label: 'Project due date', type: 'date' },
          { name: 'create_invoice', label: 'Create invoice draft', type: 'checkbox', value: true },
        ],
        submit: async (v) => { const r = await api(`/api/v1/sales/opportunities/${id}/win`, { method: 'POST', body: { project_name: v.project_name || undefined, quotation_id: v.quotation_id || undefined, due_date: v.due_date || undefined, create_invoice: Boolean(v.create_invoice) } }); app.toast('Opportunity won. Project and invoice draft created.', 'success'); app.reloadView(); },
      });
      actions.loseOpp = (id) => app.openAction({
        title: 'Mark opportunity as lost',
        fields: [{ name: 'loss_reason', label: 'Loss reason', type: 'text', required: true }, { name: 'competitor', label: 'Competitor', type: 'text' }, { name: 'notes', label: 'Notes', type: 'textarea' }],
        submit: async (v) => { await api(`/api/v1/sales/opportunities/${id}/lose`, { method: 'POST', body: v }); app.toast('Opportunity marked lost', 'success'); app.reloadView(); },
      });
      break;
    }
    case 'sales/quotations': {
      const items = await list('/api/v1/sales/resources/quotations');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Quotations</h1></div><div class="page-head__sub">Totals are calculated server-side · PDFs are generated on demand</div></div>
      <div class="page-head__actions"><a class="btn" href="#/sales/r/quotations">${icon('database')} Record view</a></div></div>
      ${card('All quotations', table([{ label: 'Number' }, { label: 'Title' }, { label: 'Status' }, { label: 'Total', right: true }, { label: 'Actions', right: true }], items.map((q) => `<tr>
        <td>${e(q.quotation_number ?? '')}<div class="small muted">Rev ${e(q.revision ?? 1)}</div></td><td>${e(q.title ?? '')}</td><td>${badge(q.status)}</td><td class="num">${money(q.grand_total, q.currency)}</td>
        <td><div class="table__actions">
          <button class="btn btn--sm" onclick="window.__reelAction('pdf', 'quotation', '${q.id}')">PDF</button>
          ${['Draft','Sent','Viewed'].includes(q.status) ? actionBtn('Send', 'sendQuotation', q.id, 'send') : ''}
          ${['Sent','Viewed','Draft'].includes(q.status) ? actionBtn('Accept', 'acceptQuotation', q.id, 'check') : ''}
          ${['Sent','Viewed','Accepted'].includes(q.status) ? actionBtn('Revise', 'reviseQuotation', q.id, 'refresh-cw') : ''}
        </div></td></tr>`))) }`;
      actions.pdf = async (kind, id) => { const blob = await apiBlob(`/api/v1/sales/${kind}s/${id}/pdf`); downloadBlob(blob, `${kind}-${id.slice(0, 8)}.pdf`); };
      actions.sendQuotation = async (id) => { await api(`/api/v1/sales/quotations/${id}/send`, { method: 'POST', body: { method: 'manual', note: 'Shared with client by the sales team.' } }); app.toast('Quotation marked as sent', 'success'); app.reloadView(); };
      actions.acceptQuotation = (id) => app.openAction({
        title: 'Record quotation acceptance',
        fields: [{ name: 'accepted_by_name', label: 'Accepted by (name)', type: 'text', required: true }, { name: 'accepted_by_email', label: 'Email', type: 'text' }, { name: 'note', label: 'Note', type: 'textarea' }],
        submit: async (v) => { await api(`/api/v1/sales/quotations/${id}/accept`, { method: 'POST', body: v }); app.toast('Quotation accepted', 'success'); app.reloadView(); },
      });
      actions.reviseQuotation = (id) => app.openAction({
        title: 'Create a new revision',
        fields: [{ name: 'change_notes', label: 'What changed?', type: 'textarea', required: true }],
        submit: async (v) => { await api(`/api/v1/sales/quotations/${id}/revise`, { method: 'POST', body: { change_notes: v.change_notes } }); app.toast('New revision created', 'success'); app.reloadView(); },
      });
      break;
    }
    case 'sales/proposals': {
      const items = await list('/api/v1/sales/resources/proposals');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Proposals</h1></div><div class="page-head__sub">Send, accept and download branded proposal PDFs</div></div>
      <div class="page-head__actions"><a class="btn" href="#/sales/r/proposals">${icon('database')} Record view</a></div></div>
      ${card('All proposals', table([{ label: 'Number' }, { label: 'Title' }, { label: 'Status' }, { label: 'Value', right: true }, { label: 'Actions', right: true }], items.map((p) => `<tr>
        <td>${e(p.proposal_number ?? '')}</td><td>${e(p.title ?? '')}</td><td>${badge(p.status)}</td><td class="num">${money(p.total_value, p.currency)}</td>
        <td><div class="table__actions"><button class="btn btn--sm" onclick="window.__reelAction('pdf', 'proposal', '${p.id}')">PDF</button>
          ${['Draft','In Review'].includes(p.status) ? actionBtn('Send', 'sendProposal', p.id, 'send') : ''}
          ${['Sent'].includes(p.status) ? actionBtn('Accept', 'acceptProposal', p.id, 'check') : ''}
        </div></td></tr>`))) }`;
      actions.pdf = async (kind, id) => { const blob = await apiBlob(`/api/v1/sales/${kind}s/${id}/pdf`); downloadBlob(blob, `${kind}-${id.slice(0, 8)}.pdf`); };
      actions.sendProposal = async (id) => { await api(`/api/v1/sales/proposals/${id}/send`, { method: 'POST', body: { method: 'manual', note: 'Shared with client by the sales team.' } }); app.toast('Proposal marked as sent', 'success'); app.reloadView(); };
      actions.acceptProposal = (id) => app.openAction({
        title: 'Record proposal acceptance',
        fields: [{ name: 'accepted_by_name', label: 'Accepted by (name)', type: 'text', required: true }, { name: 'accepted_by_email', label: 'Email', type: 'text' }, { name: 'signature_text', label: 'Signature', type: 'text' }],
        submit: async (v) => { await api(`/api/v1/sales/proposals/${id}/accept`, { method: 'POST', body: v }); app.toast('Proposal accepted', 'success'); app.reloadView(); },
      });
      break;
    }

    /* ------------------------------- Outreach ------------------------------- */
    case 'outreach/prospects': {
      const data = await api('/api/v1/outreach/prospects/board');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Prospect board</h1></div><div class="page-head__sub">${data.prospects.length} prospect(s)</div></div>
      <div class="page-head__actions"><a class="btn" href="#/outreach/r/prospects">${icon('list-checks')} Prospect records</a></div></div>
      <div class="board">${data.statuses.slice(0, 8).map((status) => {
        const items = data.prospects.filter((p) => p.status === status);
        return `<div class="board__col"><div class="board__col-head"><span>${e(humanize(status))}</span><span>${items.length}</span></div>
        ${items.map((p) => `<div class="board__card"><div class="board__card-title">${e(p.company_name)}</div><div class="board__card-meta"><span>${e(p.contact_person ?? '')}</span><span>${p.qualification_score ?? 0}/100</span></div>
          <div class="board__card-meta mt-1"><span>${e(p.industry ?? '')}</span><span>${e(p.email ?? p.phone ?? '')}</span></div>
          <div class="row mt-2"><button class="btn btn--sm btn--primary" onclick="window.__reelAction('convertProspect', '${p.id}')">Convert to lead</button></div>
        </div>`).join('') || '<div class="board__empty">Empty</div>'}
        </div>`;
      }).join('')}</div>`;
      actions.convertProspect = (id) => app.openAction({
        title: 'Convert prospect to lead',
        fields: [{ name: 'estimated_value', label: 'Estimated value', type: 'number' }],
        submit: async (v) => { await api(`/api/v1/outreach/prospects/${id}/convert`, { method: 'POST', body: { estimated_value: v.estimated_value ? Number(v.estimated_value) : undefined } }); app.toast('Prospect converted', 'success'); app.reloadView(); },
      });
      break;
    }
    case 'outreach/messages': {
      const items = await list('/api/v1/outreach/resources/outreach_messages');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Outreach messages</h1></div><div class="page-head__sub">A message is only "sent" when the provider confirms it</div></div></div>
      ${card('Messages', table([{ label: 'Recipient' }, { label: 'Channel' }, { label: 'Subject' }, { label: 'Status' }, { label: 'Actions', right: true }], items.map((m) => `<tr>
        <td>${e(m.recipient ?? '')}</td><td>${badge(m.channel)}</td><td class="truncate" style="max-width:280px">${e(m.subject ?? '')}</td><td>${badge(m.status)}${m.error ? `<div class="small" style="color:var(--danger)">${e(String(m.error).slice(0, 120))}</div>` : ''}</td>
        <td><div class="table__actions">
          ${['draft','prepared'].includes(m.status) ? actionBtn('Approve', 'approveMessage', m.id, 'check') : ''}
          ${m.status === 'queued' ? actionBtn('Send', 'sendMessage', m.id, 'send', 'btn--sm btn--primary') : ''}
          ${['sent','replied','bounced'].includes(m.status) ? actionBtn('Log event', 'logEvent', m.id, 'pencil') : ''}
          <a class="btn btn--sm btn--ghost" href="#/outreach/r/outreach_messages">View</a>
        </div></td></tr>`))) }`;
      actions.approveMessage = async (id) => { await api(`/api/v1/outreach/messages/${id}/approve`, { method: 'POST', body: {} }); app.toast('Message approved and queued', 'success'); app.reloadView(); };
      actions.sendMessage = async (id) => { await api(`/api/v1/outreach/messages/${id}/send`, { method: 'POST', body: {} }); app.toast('Message sent', 'success'); app.reloadView(); };
      actions.logEvent = (id) => app.openAction({
        title: 'Record outreach outcome',
        fields: [{ name: 'event_type', label: 'Event', type: 'select', options: ['replied', 'positive_reply', 'negative_reply', 'bounced', 'opted_out', 'meeting_booked', 'converted'], required: true }, { name: 'notes', label: 'Notes', type: 'textarea' }],
        submit: async (v) => { await api(`/api/v1/outreach/messages/${id}/events`, { method: 'POST', body: v }); app.toast('Event recorded', 'success'); app.reloadView(); },
      });
      break;
    }
    case 'outreach/channels': {
      const data = await api('/api/v1/outreach/channels/status');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Channel status</h1></div><div class="page-head__sub">Only connected channels are ever marked as sent automatically</div></div></div>
      <div class="grid grid--2">
      ${card('Email', `<div class="card__body"><dl class="kv"><dt>Configured</dt><dd>${data.email.configured ? '<span class="badge badge--success">Yes</span>' : '<span class="badge badge--warning">No</span>'}</dd><dt>Provider</dt><dd>${e(data.email.provider ?? '—')}</dd><dt>From</dt><dd>${e(data.email.from ?? '—')}</dd><dt>Missing</dt><dd>${data.email.missing.map((m) => `<span class="pill">${e(m)}</span>`).join(' ') || '—'}</dd></dl></div>`)}
      ${card('WhatsApp', `<div class="card__body"><dl class="kv"><dt>Configured</dt><dd>${data.whatsapp.configured ? '<span class="badge badge--success">Yes</span>' : '<span class="badge badge--warning">No</span>'}</dd><dt>Missing</dt><dd>${data.whatsapp.missing.map((m) => `<span class="pill">${e(m)}</span>`).join(' ') || '—'}</dd></dl></div>`)}
      ${card('Manual channels', `<div class="card__body"><p class="muted">${e(data.note)}</p><div class="row">${data.manual_channels.map((ch) => `<span class="badge">${e(humanize(ch))}</span>`).join('')}</div></div>`)}
      </div>`;
      break;
    }

    /* ------------------------------- Marketing ------------------------------- */
    case 'marketing/calendar': {
      const items = await api('/api/v1/marketing/calendar/upcoming', { params: { days: 90 } });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Content calendar</h1></div><div class="page-head__sub">Next 90 days · publication is recorded manually (no publishing API connected)</div></div>
      <div class="page-head__actions"><a class="btn" href="#/marketing/r/content_items">${icon('plus')} Content items</a></div></div>
      ${card('Scheduled content', table([{ label: 'Date' }, { label: 'Content' }, { label: 'Channel' }, { label: 'Status' }, { label: 'Record' }], items.map((i) => `<tr><td>${e(formatDate(i.scheduled_date))}${i.scheduled_time ? `<div class="small muted">${e(String(i.scheduled_time).slice(0, 5))}</div>` : ''}</td><td>${e(i.title)}<div class="small muted">${e(humanize(i.content_type))}</div></td><td>${badge(i.channel)}</td><td>${badge(i.status)}</td><td>${badge(i.content_status)}</td></tr>`), 'Nothing scheduled.'))}`;
      break;
    }
    case 'marketing/integrations': {
      const data = await api('/api/v1/marketing/integrations/status');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Marketing integrations</h1></div><div class="page-head__sub">Honest status: nothing is estimated or simulated</div></div></div>
      <div class="grid grid--2">
      ${card('Google Analytics', `<div class="card__body"><p>${data.analytics.configured ? '<span class="badge badge--success">Configured</span>' : '<span class="badge badge--warning">Not configured</span>'}</p><div class="small muted">Missing: ${e(data.analytics.missing.join(', ') || 'none')}</div></div>`)}
      ${card('Google Calendar', `<div class="card__body"><p>${data.calendar.configured ? '<span class="badge badge--success">Configured</span>' : '<span class="badge badge--warning">Not configured</span>'}</p><div class="small muted">Missing: ${e(data.calendar.missing.join(', ') || 'none')}</div></div>`)}
      ${card('Social publishing', `<div class="card__body"><p><span class="badge badge--warning">Not connected</span></p><p class="muted">${e(data.publishing.note)}</p></div>`)}
      </div>`;
      break;
    }

    /* ------------------------------- Operations ------------------------------- */
    case 'operations/renewals': {
      const items = await api('/api/v1/operations/renewals/upcoming', { params: { days: 120 } });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Renewals due</h1></div><div class="page-head__sub">Domains, hosting, maintenance and subscriptions</div></div>
      <div class="page-head__actions"><a class="btn" href="#/operations/r/renewal_records">${icon('database')} Renewal records</a></div></div>
      ${card('Upcoming renewals', table([{ label: 'Renewal' }, { label: 'Client' }, { label: 'Due' }, { label: 'Selling price', right: true }, { label: 'Status' }, { label: 'Actions', right: true }], items.map((r) => `<tr>
        <td>${e(r.title)}<div class="small muted">${e(humanize(r.renewal_type))}${r.domain_name ? ` · ${e(r.domain_name)}` : ''}</div></td><td>${e(r.company_name ?? '')}</td><td>${e(formatDate(r.due_date))}</td><td class="num">${money(r.selling_price, r.currency)}</td><td>${badge(r.status)}</td>
        <td><div class="table__actions"><button class="btn btn--sm btn--primary" onclick="window.__reelAction('completeRenewal', '${r.id}')">Complete</button></div></td></tr>`), 'No renewals due.'))}`;
      actions.completeRenewal = (id) => app.openAction({
        title: 'Complete renewal',
        fields: [{ name: 'outcome', label: 'Outcome', type: 'select', options: ['Renewed', 'Not renewing', 'Transferred', 'Cancelled'], value: 'Renewed' }, { name: 'notes', label: 'Notes', type: 'textarea' }],
        submit: async (v) => { await api(`/api/v1/operations/renewals/${id}/complete`, { method: 'POST', body: v }); app.toast('Renewal completed', 'success'); app.reloadView(); },
      });
      break;
    }

    /* ------------------------------- Finance ------------------------------- */
    case 'finance/invoices': {
      const items = await list('/api/v1/finance/resources/invoices');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Invoices</h1></div><div class="page-head__sub">Numbers are assigned at issue · payments only count after verification</div></div>
      <div class="page-head__actions"><a class="btn" href="#/finance/r/invoices">${icon('database')} Record view</a></div></div>
      ${card('All invoices', table([{ label: 'Number' }, { label: 'Status' }, { label: 'Total', right: true }, { label: 'Balance', right: true }, { label: 'Due' }, { label: 'Actions', right: true }], items.map((i) => `<tr>
        <td>${e(i.invoice_number ?? 'Draft')}<div class="small muted">${e(i.currency ?? '')}</div></td><td>${badge(i.status)}</td><td class="num">${money(i.grand_total, i.currency)}</td><td class="num">${money(i.balance_due, i.currency)}</td><td>${e(i.due_date ? formatDate(i.due_date) : '')}</td>
        <td><div class="table__actions">
          ${i.status === 'Draft' ? actionBtn('Issue', 'issueInvoice', i.id, 'check', 'btn--sm btn--primary') : ''}
          ${!['Draft','Cancelled','Paid'].includes(i.status) ? actionBtn('Send', 'sendInvoice', i.id, 'send') : ''}
          ${!['Draft','Cancelled'].includes(i.status) ? actionBtn('Payment link', 'paymentLink', i.id, 'link') : ''}
          ${i.status !== 'Draft' ? `<button class="btn btn--sm" onclick="window.__reelAction('invoicePdf', '${i.id}')">PDF</button>` : ''}
          ${!['Cancelled','Paid'].includes(i.status) ? actionBtn('Cancel', 'cancelInvoice', i.id, 'x') : ''}
        </div></td></tr>`))) }`;
      actions.issueInvoice = async (id) => { await api(`/api/v1/finance/invoices/${id}/issue`, { method: 'POST', body: {} }); app.toast('Invoice issued', 'success'); app.reloadView(); };
      actions.sendInvoice = async (id) => { await api(`/api/v1/finance/invoices/${id}/send`, { method: 'POST', body: { method: 'manual', note: 'Sent by the finance team.' } }); app.toast('Delivery recorded', 'success'); app.reloadView(); };
      actions.paymentLink = async (id) => { const r = await api(`/api/v1/finance/invoices/${id}/payment-link`); app.openLinkResult('Payment link', r); };
      actions.invoicePdf = async (id) => { const blob = await apiBlob(`/api/v1/finance/invoices/${id}/pdf`); downloadBlob(blob, `invoice-${id.slice(0, 8)}.pdf`); };
      actions.cancelInvoice = (id) => app.openAction({ title: 'Cancel invoice', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: async (v) => { await api(`/api/v1/finance/invoices/${id}/cancel`, { method: 'POST', body: v }); app.toast('Invoice cancelled', 'success'); app.reloadView(); } });
      break;
    }
    case 'finance/payments': {
      const items = await list('/api/v1/finance/resources/payments');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Payments</h1></div><div class="page-head__sub">Verification updates the invoice, issues a receipt and writes the ledger</div></div></div>
      ${card('Payments', table([{ label: 'Reference' }, { label: 'Status' }, { label: 'Amount', right: true }, { label: 'Method' }, { label: 'Date' }, { label: 'Actions', right: true }], items.map((p) => `<tr>
        <td>${e(p.payment_reference)}<div class="small muted">${e(p.transaction_id ?? '')}</div></td><td>${badge(p.verification_status)}</td><td class="num">${money(p.amount, p.currency)}</td><td>${e(humanize(p.payment_method))}</td><td>${e(p.payment_date ? formatDate(p.payment_date) : '')}</td>
        <td><div class="table__actions">${p.verification_status === 'pending' ? actionBtn('Verify', 'verifyPayment', p.id, 'check', 'btn--sm btn--primary') + actionBtn('Fail', 'failPayment', p.id, 'x') : ''}</div></td></tr>`))) }`;
      actions.verifyPayment = async (id) => { await api(`/api/v1/finance/payments/${id}/verify`, { method: 'POST', body: {} }); app.toast('Payment verified · receipt issued', 'success'); app.reloadView(); };
      actions.failPayment = (id) => app.openAction({ title: 'Mark payment as failed', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], submit: async (v) => { await api(`/api/v1/finance/payments/${id}/fail`, { method: 'POST', body: v }); app.toast('Payment marked failed', 'success'); app.reloadView(); } });
      break;
    }
    case 'finance/reports': {
      const data = await api('/api/v1/finance/reports/overview');
      const rendered = dashboardHtml('Finance reports', `Aged receivables, profit & loss and VAT for the last 30 days`, { aged: data.aged, profit_and_loss: data.profit_and_loss, vat: data.vat, dashboard: data.dashboard });
      html = rendered.html; charts = rendered.charts;
      break;
    }
    case 'finance/recurring': {
      const items = await list('/api/v1/finance/resources/recurring_billing');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Recurring billing</h1></div><div class="page-head__sub">Generates draft invoices for due schedules</div></div>
      <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__reelAction('runBilling')">${icon('play')} Run billing now</button></div></div>
      ${card('Schedules', table([{ label: 'Description' }, { label: 'Status' }, { label: 'Amount', right: true }, { label: 'Next billing' }, { label: 'Generated' }], items.map((b) => `<tr><td>${e(b.description)}</td><td>${badge(b.status)}</td><td class="num">${money(b.amount, b.currency)}</td><td>${e(b.next_billing_date ? formatDate(b.next_billing_date) : '—')}</td><td>${e(b.invoices_generated ?? 0)}</td></tr>`), 'No recurring billing schedules.'))}`;
      actions.runBilling = async () => { const r = await api('/api/v1/finance/recurring-billing/run', { method: 'POST', body: {} }); app.toast(`${r.processed} schedule(s) processed`, 'success'); app.reloadView(); };
      break;
    }

    /* ------------------------------- Communications ------------------------------- */
    case 'communications/compose': {
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Compose email</h1></div><div class="page-head__sub">Saving a draft does not send it. Sending requires an approved message and a configured provider.</div></div></div>
      ${card('New email', `<div class="card__body">
        <div class="form-grid">
          <div class="field field--full"><label>To (comma separated)</label><input x-model="custom.to" placeholder="client@example.com" /></div>
          <div class="field"><label>Subject</label><input x-model="custom.subject" /></div>
          <div class="field"><label>Related type (optional)</label><input x-model="custom.relatedType" placeholder="invoice, project…" /></div>
          <div class="field field--full"><label>Message</label><textarea rows="8" x-model="custom.body"></textarea></div>
        </div>
        <div class="row mt-3"><button class="btn" onclick="window.__reelAction('saveDraft')">${icon('save')} Save draft</button></div>
        <div class="divider"></div>
        <div id="draft-result"></div>
      </div>`)}`;
      view.to = ''; view.subject = ''; view.body = ''; view.relatedType = ''; view.draft = app.custom?.draft ?? null;
      if (view.draft) html = html.replace('<div id="draft-result"></div>', draftResult(view.draft));
      actions.saveDraft = async () => {
        const v = app.custom;
        const draft = await api('/api/v1/communications/emails', { method: 'POST', body: { to_emails: v.to, subject: v.subject, body_text: v.body, related_type: v.relatedType || null } });
        v.draft = draft;
        app.toast('Draft saved', 'success');
        app.reloadView();
      };
      actions.approveDraft = async () => { const v = app.custom; if (!v.draft) return app.toast('Save the draft first', 'error'); const d = await api(`/api/v1/communications/emails/${v.draft.id}/approve`, { method: 'POST', body: {} }); v.draft = d; app.toast('Draft approved', 'success'); app.reloadView(); };
      actions.sendDraft = async () => { const v = app.custom; if (!v.draft) return app.toast('Save the draft first', 'error'); const r = await api(`/api/v1/communications/emails/${v.draft.id}/send`, { method: 'POST', body: {} }); v.draft = r; app.toast('Email sent by the provider', 'success'); app.reloadView(); };
      break;
    }
    case 'communications/discussions': {
      const items = await list('/api/v1/communications/resources/internal_discussions');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Internal discussions</h1></div><div class="page-head__sub">Team notes and decisions</div></div></div>
      ${card('Discussions', table([{ label: 'Title' }, { label: 'Category' }, { label: 'Status' }, { label: 'Created' }, { label: 'Actions', right: true }], items.map((d) => `<tr><td>${e(d.title)}<div class="small muted">${e(String(d.body ?? '').slice(0, 120))}</div></td><td>${badge(d.category)}</td><td>${badge(d.status)}</td><td>${e(dt(d.created_at))}</td><td><div class="table__actions"><button class="btn btn--sm" onclick="window.__reelAction('replyDiscussion', '${d.id}')">Reply</button></div></td></tr>`), 'No discussions yet. Create one from the discussions records page.'))}
      <a class="btn btn--primary mt-3" href="#/communications/r/internal_discussions">${icon('plus')} New discussion record</a>`;
      actions.replyDiscussion = (id) => app.openAction({ title: 'Reply to discussion', fields: [{ name: 'body', label: 'Reply', type: 'textarea', required: true }], submit: async (v) => { await api(`/api/v1/communications/discussions/${id}/replies`, { method: 'POST', body: v }); app.toast('Reply added', 'success'); app.reloadView(); } });
      break;
    }

    /* ------------------------------- Documents ------------------------------- */
    case 'documents/storage': {
      const data = await api('/api/v1/documents/storage/status');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Storage</h1></div><div class="page-head__sub">R2 in production · local signed-token driver in development</div></div></div>
      ${card('Storage status', `<div class="card__body"><dl class="kv">
        <dt>Driver</dt><dd>${badge(data.driver === 'r2' ? 'connected' : data.driver)} <span class="mono">${e(data.driver)}</span></dd>
        <dt>Configured</dt><dd>${data.configured ? '<span class="badge badge--success">Yes</span>' : '<span class="badge badge--warning">No</span>'}</dd>
        <dt>Bucket</dt><dd>${e(data.bucket ?? '—')}</dd>
        <dt>Missing</dt><dd>${(data.missing ?? []).map((m) => `<span class="pill">${e(m)}</span>`).join(' ') || '—'}</dd>
        <dt>Local driver allowed</dt><dd>${data.local_driver_allowed ? 'Yes (development only)' : 'No'}</dd>
      </dl></div>`)}`;
      break;
    }

    /* ------------------------------- HR ------------------------------- */
    case 'hr/directory': {
      const items = await api('/api/v1/hr/employees/directory');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>People directory</h1></div><div class="page-head__sub">${items.length} employee record(s)</div></div></div>
      ${card('Employees', table([{ label: 'Name' }, { label: 'Position' }, { label: 'Department' }, { label: 'Type' }, { label: 'Status' }, { label: 'Email' }], items.map((p) => `<tr><td><strong>${e(`${p.first_name} ${p.last_name}`)}</strong><div class="small muted">${e(p.employee_number ?? '')}</div></td><td>${e(p.position ?? '')}</td><td>${e(p.department ?? '')}</td><td>${badge(p.employment_type)}</td><td>${badge(p.status)}</td><td>${e(p.email ?? '')}</td></tr>`), 'No employees.'))}`;
      break;
    }
    case 'hr/leave': {
      const items = await list('/api/v1/hr/resources/leave_requests', { status: 'pending' });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Leave approvals</h1></div><div class="page-head__sub">${items.length} pending request(s)</div></div></div>
      ${card('Pending leave', table([{ label: 'Dates' }, { label: 'Days', right: true }, { label: 'Reason' }, { label: 'Actions', right: true }], items.map((l) => `<tr><td>${e(formatDate(l.start_date))} → ${e(formatDate(l.end_date))}</td><td class="num">${e(l.days)}</td><td>${e(l.reason ?? '')}</td><td><div class="table__actions"><button class="btn btn--sm btn--primary" onclick="window.__reelAction('decideLeave', '${l.id}', 'approved')">Approve</button><button class="btn btn--sm" onclick="window.__reelAction('decideLeave', '${l.id}', 'rejected')">Reject</button></div></td></tr>`), 'No pending leave requests.'))}`;
      actions.decideLeave = (id, decision) => app.openAction({ title: `${decision === 'approved' ? 'Approve' : 'Reject'} leave`, fields: [{ name: 'notes', label: 'Notes', type: 'textarea' }], submit: async (v) => { await api(`/api/v1/hr/leave-requests/${id}/decide`, { method: 'POST', body: { decision, notes: v.notes } }); app.toast(`Leave ${decision}`, 'success'); app.reloadView(); } });
      break;
    }
    case 'hr/timesheets': {
      const items = await list('/api/v1/hr/resources/timesheets', { status: 'submitted' });
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Timesheet approvals</h1></div><div class="page-head__sub">${items.length} submitted timesheet(s)</div></div></div>
      ${card('Submitted timesheets', table([{ label: 'Week' }, { label: 'Hours', right: true }, { label: 'Billable', right: true }, { label: 'Notes' }, { label: 'Actions', right: true }], items.map((t) => `<tr><td>${e(formatDate(t.week_start))} → ${e(formatDate(t.week_end))}</td><td class="num">${e(t.total_hours)}</td><td class="num">${e(t.billable_hours)}</td><td>${e(t.notes ?? '')}</td><td><div class="table__actions"><button class="btn btn--sm btn--primary" onclick="window.__reelAction('decideTimesheet', '${t.id}', 'approved')">Approve</button><button class="btn btn--sm" onclick="window.__reelAction('decideTimesheet', '${t.id}', 'rejected')">Reject</button></div></td></tr>`), 'No timesheets awaiting approval.'))}`;
      actions.decideTimesheet = (id, decision) => app.openAction({ title: `${decision === 'approved' ? 'Approve' : 'Reject'} timesheet`, fields: [{ name: 'notes', label: 'Notes', type: 'textarea' }], submit: async (v) => { await api(`/api/v1/hr/timesheets/${id}/decide`, { method: 'POST', body: { decision, notes: v.notes } }); app.toast(`Timesheet ${decision}`, 'success'); app.reloadView(); } });
      break;
    }

    /* ------------------------------- Automation ------------------------------- */
    case 'automation/workflows': {
      const items = await list('/api/v1/automation/resources/workflows');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Workflows</h1></div><div class="page-head__sub">${items.filter((w) => w.status === 'active').length} active · approval gates are respected</div></div>
      <div class="page-head__actions"><a class="btn" href="#/automation/r/workflows">${icon('plus')} Workflow records</a></div></div>
      ${card('All workflows', table([{ label: 'Name' }, { label: 'Trigger' }, { label: 'Status' }, { label: 'Version' }, { label: 'Last run' }, { label: 'Actions', right: true }], items.map((w) => `<tr>
        <td>${e(w.name)}<div class="small muted">${e(w.category ?? '')}${w.approval_gate ? ' · approval required' : ''}</div></td><td>${badge(w.trigger_type)}</td><td>${badge(w.status)}</td><td>v${e(w.version)}</td><td>${e(w.last_executed_at ? dt(w.last_executed_at) : 'Never')}</td>
        <td><div class="table__actions"><button class="btn btn--sm btn--primary" onclick="window.__reelAction('runWorkflow', '${w.id}')">${icon('play')} Run</button><a class="btn btn--sm" href="#/automation/r/workflow_executions">Runs</a></div></td></tr>`))) }`;
      actions.runWorkflow = async (id) => { const r = await api(`/api/v1/automation/workflows/${id}/run`, { method: 'POST', body: { payload: {} } }); app.toast(`Workflow ${r.status}`, 'success'); app.reloadView(); };
      break;
    }

    /* ------------------------------- System ------------------------------- */
    case 'system/settings': {
      const items = await api('/api/v1/system/settings');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Settings</h1></div><div class="page-head__sub">Organisation-wide configuration</div></div></div>
      ${card('System settings', table([{ label: 'Key' }, { label: 'Category' }, { label: 'Value' }, { label: 'Description' }, { label: 'Actions', right: true }], items.map((s) => `<tr><td><strong>${e(s.key)}</strong></td><td>${badge(s.category)}</td><td class="mono truncate" style="max-width:320px">${e(JSON.stringify(s.value))}</td><td class="small muted">${e(s.description ?? '')}</td><td><div class="table__actions"><button class="btn btn--sm" onclick="window.__reelAction('editSetting', '${e(s.key)}')">Edit</button></div></td></tr>`))) }`;
      actions.editSetting = (key) => {
        const setting = app.custom?.settings?.find((s) => s.key === key);
        app.openAction({
          title: `Edit ${key}`, fields: [{ name: 'value', label: 'Value (JSON)', type: 'textarea', value: JSON.stringify(setting?.value ?? {}, null, 2), required: true }],
          submit: async (v) => { let parsed; try { parsed = JSON.parse(v.value); } catch { throw new Error('Value must be valid JSON.'); } await api(`/api/v1/system/settings/${encodeURIComponent(key)}`, { method: 'PATCH', body: { value: parsed } }); app.toast('Setting updated', 'success'); app.reloadView(); },
        });
      };
      view.settings = items;
      break;
    }
    case 'system/organisation': {
      const org = await api('/api/v1/system/organisation');
      const fields = ['name', 'legal_name', 'registration_number', 'vat_number', 'email', 'phone', 'address_line1', 'city', 'province', 'postal_code', 'country', 'currency', 'timezone'];
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Organisation</h1></div><div class="page-head__sub">Details used on invoices, quotations and PDFs</div></div></div>
      ${card('Organisation profile', `<div class="card__body"><div class="form-grid">${fields.map((f) => `<div class="field"><label>${e(humanize(f))}</label><input x-model="custom.org.${f}" /></div>`).join('')}
        <div class="field field--full"><label class="checkbox"><input type="checkbox" x-model="custom.org.vat_registered" /> VAT registered</label></div>
      </div><div class="row mt-3"><button class="btn btn--primary" onclick="window.__reelAction('saveOrganisation')">${icon('save')} Save organisation</button></div></div>`)}`;
      view.org = { ...org };
      actions.saveOrganisation = async () => {
        const o = app.custom.org;
        const patch = {};
        for (const f of fields) if (o[f] !== undefined) patch[f] = o[f];
        patch.vat_registered = Boolean(o.vat_registered);
        await api('/api/v1/system/organisation', { method: 'PATCH', body: patch });
        app.toast('Organisation updated', 'success');
        app.reloadView();
      };
      break;
    }
    case 'system/users': {
      const data = await api('/api/v1/system/users');
      const roleData = await api('/api/v1/system/roles');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Users & portal access</h1></div><div class="page-head__sub">${data.users.length} staff account(s) · ${data.client_users.length} portal user(s)</div></div>
      <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__reelAction('inviteUser')">${icon('plus')} Invite user</button></div></div>
      ${card('Staff users', table([{ label: 'Name' }, { label: 'Email' }, { label: 'Roles' }, { label: 'Status' }, { label: 'Actions', right: true }], data.users.map((u) => `<tr><td><strong>${e(u.full_name)}</strong></td><td>${e(u.email)}</td><td>${(u.roles ?? []).map((r) => `<span class="pill">${e(r)}</span>`).join(' ')}</td><td>${badge(u.status)}</td>
        <td><div class="table__actions"><button class="btn btn--sm" onclick="window.__reelAction('setRoles', '${u.id}')">Roles</button><button class="btn btn--sm" onclick="window.__reelAction('linkPortal', '${u.id}')">Portal access</button></div></td></tr>`))) }
      ${card('Portal users', table([{ label: 'Name' }, { label: 'Company' }, { label: 'Portal role' }, { label: 'Active' }, { label: 'Actions', right: true }], data.client_users.map((cu) => `<tr><td>${e(cu.full_name)}<div class="small muted">${e(cu.email)}</div></td><td>${e(cu.company_name)}</td><td>${badge(cu.portal_role)}</td><td>${cu.is_active ? '<span class="badge badge--success">Yes</span>' : '<span class="badge">No</span>'}</td><td><button class="btn btn--sm" onclick="window.__reelAction('unlinkPortal', '${cu.id}')">Remove</button></td></tr>`), 'No portal users.'))}`;
      view.roles = roleData.roles;
      view.companies = await list('/api/v1/crm/resources/companies');
      actions.inviteUser = () => app.openAction({
        title: 'Invite user',
        description: 'Supabase sends the invitation email when Supabase Auth is configured. In local development a profile is created for the email.',
        fields: [
          { name: 'email', label: 'Email', type: 'text', required: true },
          { name: 'full_name', label: 'Full name', type: 'text' },
          { name: 'role_id', label: 'Role', type: 'select', options: app.custom.roles.map((r) => ({ value: r.id, label: r.name })) },
          { name: 'client_company_id', label: 'Portal company (optional)', type: 'select', options: app.custom.companies.map((c) => ({ value: c.id, label: c.__label ?? c.name ?? c.id })) },
          { name: 'portal_role', label: 'Portal role', type: 'select', options: ['owner', 'admin', 'member', 'finance', 'viewer'] },
        ],
        submit: async (v) => {
          const body = { ...v };
          if (!body.role_id) delete body.role_id;
          if (!body.client_company_id) { delete body.client_company_id; delete body.portal_role; }
          await api('/api/v1/system/users/invite', { method: 'POST', body });
          app.toast('User invited', 'success'); app.reloadView();
        },
      });
      actions.setRoles = (userId) => {
        const user = app.custom.users.find((u) => u.id === userId);
        app.openAction({
          title: `Roles for ${user?.full_name ?? userId}`,
          fields: [{ name: 'role_ids', label: 'Role IDs (comma separated)', type: 'text', value: (user?.role_ids ?? []).join(','), hint: `Available: ${app.custom.roles.map((r) => `${r.name} (${r.id.slice(0, 8)}…)`).join(', ')}` }],
          submit: async (v) => { const ids = String(v.role_ids).split(',').map((s) => s.trim()).filter(Boolean); await api(`/api/v1/system/users/${userId}/roles`, { method: 'PUT', body: { role_ids: ids } }); app.toast('Roles updated', 'success'); app.reloadView(); },
        });
      };
      actions.linkPortal = (userId) => app.openAction({
        title: 'Link portal access',
        fields: [
          { name: 'company_id', label: 'Company', type: 'select', options: app.custom.companies.map((c) => ({ value: c.id, label: c.__label ?? c.name ?? c.id })), required: true },
          { name: 'portal_role', label: 'Portal role', type: 'select', options: ['owner', 'admin', 'member', 'finance', 'viewer'], value: 'member' },
        ],
        submit: async (v) => { await api(`/api/v1/system/users/${userId}/portal-link`, { method: 'POST', body: v }); app.toast('Portal access linked', 'success'); app.reloadView(); },
      });
      actions.unlinkPortal = async (id) => { if (!confirm('Remove this portal user?')) return; await api(`/api/v1/system/portal-users/${id}`, { method: 'DELETE' }); app.toast('Portal user removed', 'success'); app.reloadView(); };
      view.users = data.users;
      break;
    }
    case 'system/roles': {
      const data = await api('/api/v1/system/roles');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Roles & permissions</h1></div><div class="page-head__sub">${data.roles.length} roles · ${data.permissions.length} permissions</div></div>
      <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__reelAction('createRole')">${icon('plus')} New role</button></div></div>
      <div class="grid grid--2">${data.roles.map((r) => card(`${r.name} ${r.is_system ? '<span class="badge">System</span>' : ''}`, `<div class="card__body"><p class="muted small">${e(r.description ?? '')}</p>
        <div class="row mb-2">${permissionCodes(r).slice(0, 12).map((p) => `<span class="pill mono">${e(p)}</span>`).join(' ')}${permissionCodes(r).length > 12 ? `<span class="pill">+${permissionCodes(r).length - 12} more</span>` : ''}</div>
        <div class="row"><button class="btn btn--sm" onclick="window.__reelAction('editRole', '${r.id}')">Edit permissions</button>${r.is_system ? '' : `<button class="btn btn--sm btn--danger" onclick="window.__reelAction('deleteRole', '${r.id}')">Delete</button>`}</div></div>`)).join('')}</div>`;
      view.roles = data.roles;
      view.permissions = data.permissions;
      actions.createRole = () => app.openAction({
        title: 'Create role',
        fields: [{ name: 'name', label: 'Role name', type: 'text', required: true }, { name: 'description', label: 'Description', type: 'text' }, { name: 'permission_codes', label: 'Permission codes (comma separated)', type: 'textarea', hint: 'Use crm.* style wildcards or exact codes such as finance.invoices.read.' }],
        submit: async (v) => {
          const ids = String(v.permission_codes ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((code) => app.custom.permissions.find((p) => p.code === code)?.id).filter(Boolean);
          await api('/api/v1/system/roles', { method: 'POST', body: { name: v.name, description: v.description, permission_ids: ids } });
          app.toast('Role created', 'success'); app.reloadView();
        },
      });
      actions.editRole = (id) => {
        const role = app.custom.roles.find((r) => r.id === id);
        app.openAction({
          title: `Edit ${role?.name ?? 'role'}`,
          fields: [{ name: 'permission_codes', label: 'Permission codes (comma separated)', type: 'textarea', value: permissionCodes(role ?? {}).join(',') }],
          submit: async (v) => {
            const ids = String(v.permission_codes ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((code) => app.custom.permissions.find((p) => p.code === code)?.id).filter(Boolean);
            await api(`/api/v1/system/roles/${id}`, { method: 'PUT', body: { permission_ids: ids } });
            app.toast('Role updated', 'success'); app.reloadView();
          },
        });
      };
      actions.deleteRole = async (id) => { if (!confirm('Delete this role?')) return; await api(`/api/v1/system/roles/${id}`, { method: 'DELETE' }); app.toast('Role deleted', 'success'); app.reloadView(); };
      break;
    }
    case 'system/integrations': {
      const data = await api('/api/v1/system/integrations');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Integrations</h1></div><div class="page-head__sub">Secrets live only in environment variables</div></div></div>
      ${card('Configured integrations', table([{ label: 'Name' }, { label: 'Category' }, { label: 'Enabled' }, { label: 'Status' }, { label: 'Actions', right: true }], data.integrations.map((i) => `<tr><td><strong>${e(i.name)}</strong><div class="small muted">${e(i.key)}</div></td><td>${badge(i.category)}</td><td>${i.is_enabled ? '<span class="badge badge--success">Yes</span>' : '<span class="badge">No</span>'}</td><td>${badge(i.status)}</td>
        <td><div class="table__actions"><button class="btn btn--sm" onclick="window.__reelAction('testIntegration', '${i.id}')">Test</button><button class="btn btn--sm" onclick="window.__reelAction('toggleIntegration', '${i.id}', ${!i.is_enabled})">${i.is_enabled ? 'Disable' : 'Enable'}</button></div></td></tr>`))) }
      ${card('Runtime status', `<div class="card__body"><dl class="kv">${Object.entries(data.runtime).map(([k, v]) => `<dt>${e(humanize(k))}</dt><dd>${v?.configured ? '<span class="badge badge--success">Configured</span>' : '<span class="badge badge--warning">Not configured</span>'}${v?.missing?.length ? `<span class="small muted"> · missing ${e(v.missing.join(', '))}</span>` : ''}${v?.driver ? ` · driver ${e(v.driver)}` : ''}${v?.provider ? ` · ${e(String(v.provider))}` : ''}</dd>`).join('')}</dl></div>`)}`;
      view.integrations = data.integrations;
      actions.testIntegration = async (id) => { const r = await api(`/api/v1/system/integrations/${id}/test`, { method: 'POST', body: {} }); app.toast(`${r.ok ? 'Passed' : 'Failed'}: ${r.message}`, r.ok ? 'success' : 'error'); };
      actions.toggleIntegration = async (id, enabled) => { await api(`/api/v1/system/integrations/${id}`, { method: 'PATCH', body: { is_enabled: enabled } }); app.toast('Integration updated', 'success'); app.reloadView(); };
      break;
    }
    case 'system/jobs': {
      const items = await api('/api/v1/system/jobs');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Background jobs</h1></div><div class="page-head__sub">PostgreSQL-backed queue processed by the worker cron</div></div>
      <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__reelAction('runJobs')">${icon('play')} Process jobs now</button><button class="btn" onclick="window.__reelAction('enqueueJob')">${icon('plus')} Enqueue job</button></div></div>
      ${card('Job queue', table([{ label: 'Type' }, { label: 'Status' }, { label: 'Attempts' }, { label: 'Scheduled' }, { label: 'Last error' }, { label: 'Actions', right: true }], items.map((j) => `<tr><td>${e(j.job_type)}</td><td>${badge(j.status)}</td><td>${e(j.attempts)}/${e(j.max_attempts)}</td><td>${e(dt(j.scheduled_at))}</td><td class="small muted truncate" style="max-width:300px">${e(j.last_error ?? '')}</td>
        <td><div class="table__actions">${['pending', 'failed', 'scheduled'].includes(j.status) ? actionBtn('Cancel', 'cancelJob', j.id, 'x') : ''}</div></td></tr>`), 'No jobs in the queue.'))}`;
      actions.runJobs = async () => { const r = await api('/api/v1/system/jobs/run', { method: 'POST', body: { limit: 10 } }); app.toast(`Processed ${r.processed ?? 0} job(s)`, 'success'); app.reloadView(); };
      actions.enqueueJob = () => app.openAction({
        title: 'Enqueue a background job',
        fields: [{ name: 'job_type', label: 'Job type', type: 'select', options: ['automation.scan', 'recurring.billing', 'export.csv', 'webhook.deliver'], required: true }, { name: 'payload', label: 'Payload (JSON)', type: 'textarea', value: '{}' }],
        submit: async (v) => { let payload = {}; try { payload = JSON.parse(v.payload || '{}'); } catch { throw new Error('Payload must be valid JSON.'); } await api('/api/v1/system/jobs', { method: 'POST', body: { job_type: v.job_type, payload } }); app.toast('Job enqueued', 'success'); app.reloadView(); },
      });
      actions.cancelJob = async (id) => { await api(`/api/v1/system/jobs/${id}/cancel`, { method: 'POST', body: {} }); app.toast('Job cancelled', 'success'); app.reloadView(); };
      break;
    }
    case 'system/import-export': {
      const exportsList = await list('/api/v1/system/resources/export_jobs');
      const importsList = await list('/api/v1/system/resources/import_jobs');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Import & export</h1></div><div class="page-head__sub">CSV only · imports are validated row by row</div></div></div>
      <div class="grid grid--2">
      ${card('Import CSV', `<div class="card__body">
        <div class="field"><label>Record type</label><input x-model="custom.importType" placeholder="companies, contacts, leads, services…" /></div>
        <div class="field mt-2"><label>CSV file</label><input type="file" accept=".csv,text/csv" @change="custom.actions.importFile($event)" /></div>
        <div class="callout mt-2">The first row must be the header. Column names are mapped to field names automatically (or send a column map via the API).</div>
        <div class="mt-2" x-show="custom.importResult"><pre class="mono" x-text="custom.importResult ? JSON.stringify(custom.importResult, null, 2) : ''"></pre></div>
      </div>`)}
      ${card('Export CSV', `<div class="card__body">
        <div class="field"><label>Record type</label><input x-model="custom.exportType" placeholder="invoices, payments, leads…" /></div>
        <div class="row mt-2"><button class="btn btn--primary" onclick="window.__reelAction('requestExport')">${icon('download')} Request export</button></div>
        <div class="callout mt-2">Exports run as background jobs. Process the queue, then the CSV is available on the export job.</div>
      </div>`)}
      ${card(`Recent export jobs (${exportsList.length})`, table([{ label: 'Type' }, { label: 'Status' }, { label: 'Rows' }, { label: 'Created' }, { label: 'Actions', right: true }], exportsList.slice(0, 10).map((x) => `<tr><td>${e(x.export_type)}</td><td>${badge(x.status)}</td><td>${e(x.row_count ?? '')}</td><td>${e(dt(x.created_at))}</td><td><button class="btn btn--sm" onclick="window.__reelAction('downloadExport', '${x.id}')">Download</button></td></tr>`)))}
      ${card(`Recent import jobs (${importsList.length})`, table([{ label: 'Type' }, { label: 'Status' }, { label: 'Rows' }, { label: 'Created' }], importsList.slice(0, 10).map((x) => `<tr><td>${e(x.import_type)}</td><td>${badge(x.status)}</td><td>${e(x.processed_rows ?? 0)}</td><td>${e(dt(x.created_at))}</td></tr>`)))}
      </div>`;
      view.importType = app.custom?.importType ?? 'companies';
      view.exportType = app.custom?.exportType ?? 'leads';
      view.importResult = app.custom?.importResult ?? null;
      actions.importFile = async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        const csv = await file.text();
        const type = app.custom.importType || 'companies';
        const result = await api('/api/v1/system/imports', { method: 'POST', body: { import_type: type, csv, file_name: file.name } });
        app.custom.importResult = { inserted: result.inserted_rows, updated: result.updated_rows, skipped: result.skipped_rows, errors: result.errors };
        app.toast(`Imported ${result.inserted_rows} row(s)`, 'success');
      };
      actions.requestExport = async () => {
        const type = app.custom.exportType || 'leads';
        await api('/api/v1/system/exports', { method: 'POST', body: { table: type } });
        await api('/api/v1/system/jobs/run', { method: 'POST', body: { limit: 10 } });
        app.toast('Export requested and queue processed', 'success');
        app.reloadView();
      };
      actions.downloadExport = async (id) => {
        const job = await api(`/api/v1/system/exports/${id}`);
        if (job.status !== 'completed' || !job.result?.csv) return app.toast('This export has not finished yet. Process the job queue first.', 'error');
        downloadBlob(new Blob([job.result.csv], { type: 'text/csv' }), `export-${job.export_type}-${id.slice(0, 8)}.csv`);
      };
      break;
    }
    case 'system/backups': {
      const data = await api('/api/v1/system/backups');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Backups</h1></div><div class="page-head__sub">Recorded backups of the database</div></div></div>
      <div class="callout callout--info mb-3">${icon('info')}<div>${e(data.note)}</div></div>
      ${card('Backup records', table([{ label: 'Type' }, { label: 'Status' }, { label: 'Size' }, { label: 'Location' }, { label: 'Created' }], (data.records ?? []).map((r) => `<tr><td>${e(r.backup_type ?? '')}</td><td>${badge(r.status)}</td><td>${e(r.size_bytes ? `${(Number(r.size_bytes) / 1024 / 1024).toFixed(1)} MB` : '')}</td><td>${e(r.storage_location ?? '')}</td><td>${e(dt(r.created_at))}</td></tr>`), 'No backup records yet. Add one from the backup records resource page.'))}
      <a class="btn mt-3" href="#/system/r/backup_records">${icon('plus')} Record a backup</a>`;
      break;
    }
    case 'system/health': {
      const data = await api('/api/v1/system/health/details');
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>System health</h1></div><div class="page-head__sub">Live status of the API, database and integrations</div></div></div>
      ${statGrid([{ label: 'Status', value: data.status }, { label: 'Database', value: data.database.ok ? 'Reachable' : 'Unreachable' }, { label: 'Migrations applied', value: data.database.migrations_applied }, { label: 'Response time', value: `${data.response_ms} ms` }])}
      <div class="grid grid--2">
        ${card('Runtime', `<div class="card__body"><dl class="kv"><dt>App</dt><dd>${e(data.app)} ${e(data.version)}</dd><dt>Environment</dt><dd>${e(data.environment)}</dd><dt>Runtime</dt><dd>${e(data.runtime)}</dd><dt>Auth mode</dt><dd>${e(data.auth_mode)}${data.local_auth_allowed ? ' (local development only)' : ''}</dd><dt>Latest migration</dt><dd>${e(data.database.latest_migration ?? '—')}</dd><dt>Database error</dt><dd>${e(data.database.error ?? 'none')}</dd></dl></div>`)}
        ${card('Integrations', `<div class="card__body"><dl class="kv">${Object.entries(data.integrations).map(([k, v]) => `<dt>${e(humanize(k))}</dt><dd>${v?.configured ? '<span class="badge badge--success">Configured</span>' : '<span class="badge badge--warning">Not configured</span>'}</dd>`).join('')}</dl></div>`)}
      </div>`;
      break;
    }

    default:
      // Unmapped custom section: show a real, honest page with links instead of pretending.
      html = `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(humanize(key))}</h1></div><div class="page-head__sub">${e(module)}</div></div></div>
      <div class="card"><div class="card__body"><div class="callout callout--info">${icon('info')}<div>This section has no dedicated screen yet. Use the records pages below, which are fully functional.</div></div>
      <div class="row mt-3"><a class="btn" href="#/${module}/dashboard">${icon('layout-dashboard')} Dashboard</a><a class="btn" href="#/${module}/r/${e(key)}">${icon('database')} Records</a></div></div></div>`;
  }

  view.html = html;
  view.charts = charts;
  return view;
}

/* ------------------------------- renderers ------------------------------- */

function chatHtml(app) {
  const messages = app.custom?.messages ?? [];
  const mode = app.custom?.mode;
  const note = app.custom?.note;
  return `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>AI assistant</h1></div><div class="page-head__sub">Grounded in your live data · actions always require approval ${mode ? `· mode: ${e(mode)}` : ''}</div></div>
  <div class="page-head__actions"><button class="btn" onclick="window.__reelAction('newChat')">${icon('plus')} New chat</button></div></div>
  ${note ? `<div class="callout callout--info mb-2">${icon('info')}<div>${e(note)}</div></div>` : ''}
  <div class="card"><div class="chat">
    <div class="chat__log" id="chat-log">
      <div class="empty" x-show="!custom?.messages?.length">${icon('sparkles')}<div>Ask about pipeline, cash, overdue invoices, projects, tickets or any client.</div><div class="small mt-1">Without an AI provider the assistant returns a deterministic briefing built from live data.</div></div>
      <template x-for="(m, index) in (custom?.messages ?? [])" :key="index">
        <div class="chat__msg" :class="'chat__msg--' + m.role" x-html="m.html || m.content"></div>
      </template>
      <div class="chat__msg chat__msg--assistant" x-show="custom?.sending"><span class="spinner"></span></div>
    </div>
    <div class="chat__composer">
      <textarea placeholder="Ask the assistant… (Enter to send, Shift+Enter for a new line)" x-model="custom.input" @keydown.enter.prevent="custom.actions.send()"></textarea>
      <button class="btn btn--primary" onclick="window.__reelAction('send')">${icon('send')} Send</button>
    </div>
  </div></div>`;
}

function renderCalendar(month, from, to, events) {
  const [year, mon] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, mon - 1, 1));
  const startOffset = first.getUTCDay(); // 0 = Sunday
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const cells = [];
  const today = new Date().toISOString().slice(0, 10);
  const prevMonthDays = new Date(Date.UTC(year, mon - 1, 0)).getUTCDate();
  for (let i = startOffset - 1; i >= 0; i--) cells.push({ day: prevMonthDays - i, other: true });
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${month}-${String(d).padStart(2, '0')}`;
    cells.push({ day: d, iso, today: iso === today, events: events.filter((ev) => ev.date === iso) });
  }
  while (cells.length % 7 !== 0) cells.push({ day: cells.length, other: true });
  return `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Calendar</h1></div><div class="page-head__sub">${e(from)} → ${e(to)} · ${events.length} event(s)</div></div>
  <div class="page-head__actions"><button class="btn" onclick="window.__reelAction('prevMonth')">${icon('chevron-right', '')} Previous</button><button class="btn" onclick="window.__reelAction('today')">Today</button><button class="btn" onclick="window.__reelAction('nextMonth')">Next</button></div></div>
  <div class="calendar">
    ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="calendar__dow">${d}</div>`).join('')}
    ${cells.map((cell) => `<div class="calendar__day ${cell.other ? 'calendar__day--other' : ''} ${cell.today ? 'calendar__day--today' : ''}">
      <div class="calendar__date">${cell.day}</div>
      ${(cell.events ?? []).slice(0, 4).map((ev) => `<span class="calendar__event calendar__event--${e(ev.type)}" title="${e(ev.title)}">${e(ev.time ? `${ev.time} ` : '')}${e(ev.title)}</span>`).join('')}
      ${(cell.events ?? []).length > 4 ? `<span class="small muted">+${cell.events.length - 4} more</span>` : ''}
    </div>`).join('')}
  </div>`;
}

function draftResult(draft) {
  return `<div class="card" style="box-shadow:none"><div class="card__body">
    <div class="row mb-2"><strong>${e(draft.subject)}</strong> ${badge(draft.status)}</div>
    <div class="small muted mb-2">To: ${e((draft.to_emails ?? []).join(', '))} · ${e(draft.from_email ?? '')}</div>
    <pre class="mono" style="white-space:pre-wrap">${e(draft.body_text ?? '')}</pre>
    <div class="row mt-2"><button class="btn btn--sm" onclick="window.__reelAction('approveDraft')">${icon('check')} Approve</button><button class="btn btn--sm btn--primary" onclick="window.__reelAction('sendDraft')">${icon('send')} Send via provider</button></div>
    <div class="small muted mt-1">Sending only succeeds when an email provider is configured and confirms the message.</div>
  </div></div>`;
}
