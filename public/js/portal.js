import Alpine from 'alpinejs';
import { api, apiBlob, authConfig, configureSession, login, logout, session } from './api.js';
import { escapeHtml as e, formatDate, formatMoney, badge, humanize, downloadBlob } from './utils.js';
import { refreshIcons, autoRefreshIcons, icon } from './icons.js';

// Separate session namespace so staff and portal logins do not overwrite each other.
configureSession('reel.portal.');

const money = (v, cur) => formatMoney(v, cur || 'ZAR');
const dt = (v) => (v ? formatDate(v, true) : '—');
const d = (v) => (v ? formatDate(v) : '—');

const NAV = [
  { key: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' },
  { key: 'projects', label: 'Projects', icon: 'folder-kanban' },
  { key: 'quotations', label: 'Quotations', icon: 'file-text' },
  { key: 'proposals', label: 'Proposals', icon: 'clipboard-list' },
  { key: 'invoices', label: 'Invoices', icon: 'receipt' },
  { key: 'receipts', label: 'Receipts', icon: 'credit-card' },
  { key: 'tickets', label: 'Support', icon: 'life-buoy' },
  { key: 'requests', label: 'Service requests', icon: 'send' },
  { key: 'documents', label: 'Documents', icon: 'file-text' },
  { key: 'feedback', label: 'Feedback', icon: 'message-square' },
  { key: 'profile', label: 'Profile', icon: 'user-round' },
];

function card(title, body, extra = '') {
  return `<div class="card"><div class="card__head"><div class="card__title">${e(title)}</div><div style="flex:1"></div>${extra}</div>${body}</div>`;
}

function table(headers, rowsHtml, empty = 'Nothing here yet.') {
  if (!rowsHtml.length) return `<div class="empty">${icon('inbox')}<div>${e(empty)}</div></div>`;
  return `<div class="table-wrap"><table class="table"><thead><tr>${headers.map((h) => `<th>${e(h.label ?? h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml.join('')}</tbody></table></div>`;
}

function statGrid(items) {
  return `<div class="grid grid--4 mb-3">${items.map((s) => `<div class="card stat"><div class="stat__label">${e(s.label)}</div><div class="stat__value">${e(String(s.value))}</div>${s.hint ? `<div class="stat__hint">${e(s.hint)}</div>` : ''}</div>`).join('')}</div>`;
}

function kv(pairs) {
  return `<dl class="kv">${pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<dt>${e(humanize(k))}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

function lineItems(items, currency) {
  if (!items?.length) return '<div class="empty">No line items.</div>';
  return table(['Description', 'Qty', 'Unit price', 'Discount', 'Tax', 'Line total'], items.map((it) => `<tr><td>${e(it.description ?? '')}</td><td>${e(it.quantity)}</td><td>${money(it.unit_price, currency)}</td><td>${e(it.discount_percent ?? 0)}%</td><td>${e(it.tax_rate ?? 0)}%</td><td>${money(it.line_total, currency)}</td></tr>`));
}

function totalsBlock(record) {
  return `<div class="mt-3" style="max-width:340px;margin-left:auto">
    ${kv([
      ['Subtotal', money(record.subtotal, record.currency)],
      ['Discount', money(record.discount_total, record.currency)],
      ['Tax', money(record.tax_total, record.currency)],
      ['Grand total', `<strong>${money(record.grand_total, record.currency)}</strong>`],
      record.amount_paid !== undefined ? ['Paid', money(record.amount_paid, record.currency)] : null,
      record.credit_total ? ['Credits', money(record.credit_total, record.currency)] : null,
      record.balance_due !== undefined ? ['Balance due', `<strong>${money(record.balance_due, record.currency)}</strong>`] : null,
    ].filter(Boolean))}
  </div>`;
}

Alpine.data('portalApp', () => ({
  ready: false,
  booting: true,
  authCfg: { auth_mode: 'local', local_login_available: false },
  loginEmail: '',
  loginPassword: '',
  loginError: '',
  loggingIn: false,

  companies: [],
  memberships: [],
  profile: null,
  settings: {},

  nav: NAV,
  section: 'dashboard',
  recordId: null,
  viewHtml: '',
  loading: false,
  actions: {},

  feedback: { satisfaction: '', service: '', project: '', written: '', improvements: '', testimonial: false },
  ticketReply: '',
  toasts: [],
  action: null,

  async boot() {
    window.__portalAction = (name, ...args) => Promise.resolve(this.actions?.[name]?.(...args)).catch((err) => this.toast(err.message, 'error'));
    window.addEventListener('hashchange', () => this.navigate());
    try { this.authCfg = await authConfig(); } catch { /* offline */ }
    if (session.token) {
      try { await this.afterLogin(); } catch { this.ready = false; }
    }
    this.booting = false;
  },

  async submitLogin() {
    this.loginError = '';
    this.loggingIn = true;
    try {
      await login(this.loginEmail.trim(), this.loginPassword || undefined);
      await this.afterLogin();
    } catch (err) {
      this.loginError = err.message;
    } finally { this.loggingIn = false; }
  },

  async afterLogin() {
    const boot = await api('/api/v1/system/portal/bootstrap');
    this.companies = boot.companies ?? [];
    this.memberships = boot.memberships ?? [];
    this.profile = boot.profile;
    this.settings = boot.settings ?? {};
    this.ready = true;
    if (!location.hash) location.hash = '#/dashboard';
    await this.navigate();
  },

  async logoutNow() { await logout(); this.ready = false; location.hash = ''; location.reload(); },

  navigate() {
    const parts = String(location.hash || '#/dashboard').replace(/^#\/?/, '').split('/').filter(Boolean);
    this.section = parts[0] || 'dashboard';
    this.recordId = parts[1] || null;
    return this.load();
  },

  async load() {
    this.loading = true;
    try {
      const result = await this.render(this.section, this.recordId);
      this.viewHtml = result.html;
      this.actions = { ...this.sharedActions, ...(result.actions ?? {}) };
    } catch (err) {
      this.viewHtml = `<div class="card"><div class="card__body"><div class="callout callout--danger">${e(err.message)}</div><button class="btn mt-3" onclick="location.reload()">Try again</button></div></div>`;
    } finally {
      this.loading = false;
      Alpine.nextTick(() => refreshIcons());
    }
  },

  toast(message, type = 'info') {
    const id = Math.random().toString(36).slice(2);
    this.toasts.push({ id, message, type });
    setTimeout(() => { this.toasts = this.toasts.filter((t) => t.id !== id); }, 6000);
  },

  openAction(config) {
    const values = {};
    for (const f of config.fields ?? []) values[f.name] = f.value ?? (f.type === 'checkbox' ? false : '');
    this.action = { ...config, values, error: '', saving: false };
  },
  closeAction() { this.action = null; },
  async runAction() {
    const cfg = this.action;
    cfg.saving = true; cfg.error = '';
    try { await cfg.submit(cfg.values); this.action = null; } catch (err) { cfg.error = err.message; cfg.saving = false; }
  },

  async render(section, id) {
    switch (section) {
      /* ------------------------------ Dashboard ------------------------------ */
      case 'dashboard': {
        const data = await api('/api/v1/system/portal/dashboard');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Welcome, ${e(this.profile?.full_name ?? '')}</h1></div><div class="page-head__sub">${e(this.companies.map((c) => c.name).join(', '))}</div></div></div>
          ${statGrid([
            { label: 'Active projects', value: data.projects.active, hint: `${data.projects.avg_progress}% average progress` },
            { label: 'Outstanding', value: money(data.invoices.outstanding_amount), hint: `${data.invoices.outstanding_count} invoice(s)` },
            { label: 'Awaiting your review', value: data.deliverables.awaiting_review, hint: `${data.deliverables.revisions} revision(s) requested` },
            { label: 'Open tickets', value: data.tickets.open_count, hint: data.invoices.next_due_date ? `Next invoice due ${d(data.invoices.next_due_date)}` : '' },
          ])}
          <div class="grid grid--2">
            ${card('Recent projects', table(['Project', 'Status', 'Progress'], data.recentProjects.map((p) => `<tr><td><a href="#/projects/${p.id}">${e(p.name)}</a><div class="small muted">${e(p.project_code ?? '')}</div></td><td>${badge(p.project_status)}</td><td>${e(p.progress)}%</td></tr>`), 'No projects yet.'))}
            ${card('Outstanding invoices', table(['Invoice', 'Due', 'Balance'], data.outstandingInvoices.map((i) => `<tr><td><a href="#/invoices/${i.id}">${e(i.invoice_number ?? '')}</a></td><td>${d(i.due_date)}</td><td>${money(i.balance_due, i.currency)}</td></tr>`), 'No outstanding invoices.'))}
            ${card('Quotations awaiting response', table(['Quotation', 'Valid until', 'Total'], data.pendingQuotations.map((q) => `<tr><td><a href="#/quotations/${q.id}">${e(q.quotation_number ?? '')}</a><div class="small muted">${e(q.title ?? '')}</div></td><td>${d(q.valid_until)}</td><td>${money(q.grand_total, q.currency)}</td></tr>`), 'Nothing pending.'))}
            ${card('Recent activity', `<div class="list">${data.recentActivity.map((a) => `<div class="list__item"><div class="list__main"><div class="list__title">${e(a.subject)}</div><div class="list__meta">${e(formatDate(a.occurred_at, true))}</div></div></div>`).join('') || '<div class="empty">No activity.</div>'}</div>`)}
          </div>`,
        };
      }

      /* ------------------------------ Projects ------------------------------ */
      case 'projects': {
        if (id) return this.projectDetail(id);
        const items = await api('/api/v1/system/portal/projects');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Projects</h1></div><div class="page-head__sub">Your projects with Re-EL</div></div></div>
          ${card('Projects', table(['Project', 'Status', 'Dates', 'Progress', ''], items.map((p) => `<tr><td><a href="#/projects/${p.id}">${e(p.name)}</a><div class="small muted">${e(p.project_code ?? '')}</div></td><td>${badge(p.project_status)}</td><td>${d(p.start_date)} → ${d(p.due_date)}</td><td>${e(p.progress)}%</td><td><a class="btn btn--sm" href="#/projects/${p.id}">Open</a></td></tr>`), 'No projects yet.'))}`,
        };
      }

      /* ------------------------------ Quotations ------------------------------ */
      case 'quotations': {
        if (id) return this.quotationDetail(id);
        const items = await api('/api/v1/system/portal/quotations');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Quotations</h1></div><div class="page-head__sub">Accept a quotation to move your project forward</div></div></div>
          ${card('Quotations', table(['Quotation', 'Status', 'Valid until', 'Total', ''], items.map((q) => `<tr><td><a href="#/quotations/${q.id}">${e(q.quotation_number ?? '')}</a><div class="small muted">${e(q.title ?? '')}</div></td><td>${badge(q.status)}</td><td>${d(q.valid_until)}</td><td>${money(q.grand_total, q.currency)}</td><td><a class="btn btn--sm" href="#/quotations/${q.id}">View</a></td></tr>`), 'No quotations yet.'))}`,
        };
      }

      /* ------------------------------ Proposals ------------------------------ */
      case 'proposals': {
        if (id) return this.proposalDetail(id);
        const items = await api('/api/v1/system/portal/proposals');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Proposals</h1></div><div class="page-head__sub">Review and accept proposals</div></div></div>
          ${card('Proposals', table(['Proposal', 'Status', 'Valid until', 'Value', ''], items.map((p) => `<tr><td><a href="#/proposals/${p.id}">${e(p.proposal_number ?? '')}</a><div class="small muted">${e(p.title ?? '')}</div></td><td>${badge(p.status)}</td><td>${d(p.valid_until)}</td><td>${money(p.total_value, p.currency)}</td><td><a class="btn btn--sm" href="#/proposals/${p.id}">View</a></td></tr>`), 'No proposals yet.'))}`,
        };
      }

      /* ------------------------------ Invoices ------------------------------ */
      case 'invoices': {
        if (id) return this.invoiceDetail(id);
        const items = await api('/api/v1/system/portal/invoices');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Invoices</h1></div><div class="page-head__sub">Issued invoices and balances</div></div></div>
          ${card('Invoices', table(['Invoice', 'Status', 'Issued', 'Due', 'Total', 'Balance'], items.map((i) => `<tr><td><a href="#/invoices/${i.id}">${e(i.invoice_number ?? '')}</a></td><td>${badge(i.status)}</td><td>${d(i.issue_date)}</td><td>${d(i.due_date)}</td><td>${money(i.grand_total, i.currency)}</td><td>${money(i.balance_due, i.currency)}</td></tr>`), 'No invoices yet.'))}`,
        };
      }

      /* ------------------------------ Receipts ------------------------------ */
      case 'receipts': {
        const items = await api('/api/v1/system/portal/receipts');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Receipts</h1></div><div class="page-head__sub">Proof of payments received</div></div></div>
          ${card('Receipts', table(['Receipt', 'Amount', 'Invoice', 'Issued'], items.map((r) => `<tr><td>${e(r.receipt_number)}</td><td>${money(r.amount, r.currency)}</td><td>${e(r.invoice_number ?? '')}</td><td>${d(r.issued_at ?? r.created_at)}</td></tr>`), 'No receipts yet.'))}`,
        };
      }

      /* ------------------------------ Support ------------------------------ */
      case 'tickets': {
        if (id) return this.ticketDetail(id);
        const items = await api('/api/v1/system/portal/tickets');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Support</h1></div><div class="page-head__sub">Open a ticket or follow up on an existing one</div></div>
          <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__portalAction('newTicket')">${icon('plus')} New ticket</button></div></div>
          ${card('Your tickets', table(['Ticket', 'Subject', 'Status', 'Priority', 'Updated'], items.map((t) => `<tr><td><a href="#/tickets/${t.id}">${e(t.ticket_number ?? '')}</a></td><td>${e(t.subject)}</td><td>${badge(t.status)}</td><td>${badge(t.priority)}</td><td>${dt(t.updated_at)}</td></tr>`), 'No tickets yet.'))}`,
        };
      }

      /* ------------------------------ Service requests ------------------------------ */
      case 'requests': {
        const items = await api('/api/v1/system/portal/service-requests');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Service requests</h1></div><div class="page-head__sub">Request a new service or change</div></div>
          <div class="page-head__actions"><button class="btn btn--primary" onclick="window.__portalAction('newRequest')">${icon('plus')} New request</button></div></div>
          ${card('Requests', table(['Number', 'Title', 'Status', 'Priority', 'Created'], items.map((r) => `<tr><td>${e(r.request_number ?? '')}</td><td>${e(r.title)}</td><td>${badge(r.status)}</td><td>${badge(r.priority)}</td><td>${d(r.created_at)}</td></tr>`), 'No service requests yet.'))}`,
        };
      }

      /* ------------------------------ Documents ------------------------------ */
      case 'documents': {
        const items = await api('/api/v1/system/portal/documents');
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Documents</h1></div><div class="page-head__sub">Files shared with your organisation</div></div></div>
          ${card('Shared documents', table(['Document', 'File', 'Size', 'Updated', ''], items.map((doc) => `<tr><td>${e(doc.title)}<div class="small muted">${e(doc.description ?? '')}</div></td><td>${e(doc.file_name ?? '')}</td><td>${doc.size_bytes ? `${(Number(doc.size_bytes) / 1024).toFixed(0)} KB` : ''}</td><td>${d(doc.updated_at)}</td><td><button class="btn btn--sm" onclick="window.__portalAction('downloadDoc', '${doc.id}')">Download</button></td></tr>`), 'No documents shared yet.'))}`,
        };
      }

      /* ------------------------------ Feedback ------------------------------ */
      case 'feedback': {
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Feedback</h1></div><div class="page-head__sub">Tell us how we are doing</div></div></div>
          ${card('Submit feedback', `<div class="card__body">
            <div class="form-grid">
              <div class="field"><label>Satisfaction (1–5)</label><input type="number" min="1" max="5" x-model="feedback.satisfaction" /></div>
              <div class="field"><label>Service (1–5)</label><input type="number" min="1" max="5" x-model="feedback.service" /></div>
              <div class="field"><label>Project delivery (1–5)</label><input type="number" min="1" max="5" x-model="feedback.project" /></div>
              <div class="field field--full"><label>What went well or could improve?</label><textarea x-model="feedback.written"></textarea></div>
              <div class="field field--full"><label>Improvement suggestions</label><textarea x-model="feedback.improvements"></textarea></div>
              <div class="field field--full"><label class="checkbox"><input type="checkbox" x-model="feedback.testimonial" /> You may use this as a testimonial</label></div>
            </div>
            <div class="row mt-3"><button class="btn btn--primary" onclick="window.__portalAction('submitFeedback')">${icon('send')} Send feedback</button></div>
          </div>`)}`,
        };
      }

      /* ------------------------------ Profile ------------------------------ */
      case 'profile': {
        return {
          html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Profile</h1></div><div class="page-head__sub">Your portal account</div></div></div>
          ${card('Your details', `<div class="card__body"><div class="form-grid">
            <div class="field"><label>Full name</label><input x-model="profile.full_name" /></div>
            <div class="field"><label>Email</label><input value="${e(this.profile?.email ?? '')}" disabled /></div>
            <div class="field"><label>Phone</label><input x-model="profile.phone" /></div>
            <div class="field"><label>Job title</label><input x-model="profile.job_title" /></div>
          </div>
          <div class="row mt-3"><button class="btn btn--primary" onclick="window.__portalAction('saveProfile')">${icon('save')} Save profile</button></div></div>`)}
          ${card('Your organisation', `<div class="card__body">${this.memberships.map((m) => `<div class="row mb-1"><strong>${e(m.company_name)}</strong><span class="badge">${e(m.portal_role)}</span></div>`).join('') || '<span class="muted">No company linked.</span>'}</div>`)}`,
        };
      }

      default:
        return { html: `<div class="card"><div class="card__body">Page not found. <a href="#/dashboard">Back to dashboard</a></div></div>` };
    }
  },

  /* ------------------------------ detail renderers ------------------------------ */
  async projectDetail(id) {
    const p = await api(`/api/v1/system/portal/projects/${id}`);
    return {
      html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(p.name)}</h1></div><div class="page-head__sub">${e(p.project_code ?? '')} · ${e(p.project_status ?? '')}</div></div>
      <div class="page-head__actions"><a class="btn" href="#/projects">Back to projects</a></div></div>
      ${statGrid([{ label: 'Status', value: p.project_status }, { label: 'Progress', value: `${p.progress}%` }, { label: 'Due', value: p.due_date ? formatDate(p.due_date) : '—' }, { label: 'Health', value: humanize(p.health ?? '') }])}
      <div class="grid grid--2">
        ${card('Milestones', table(['Milestone', 'Due', 'Status'], (p.milestones ?? []).map((m) => `<tr><td>${e(m.name)}</td><td>${d(m.due_date)}</td><td>${badge(m.status)}</td></tr>`), 'No milestones.'))}
        ${card('Tasks', table(['Task', 'Status', 'Due'], (p.tasks ?? []).map((t) => `<tr><td>${e(t.title)}</td><td>${badge(t.status)}</td><td>${d(t.due_date)}</td></tr>`), 'No visible tasks.'))}
        ${card('Deliverables awaiting your review', table(['Deliverable', 'Status', 'Actions'], (p.deliverables ?? []).map((x) => `<tr><td>${e(x.name)}</td><td>${badge(x.status)}</td><td>${['submitted', 'in_review'].includes(x.status) ? `<button class="btn btn--sm btn--primary" onclick="window.__portalAction('approveDeliverable', '${x.id}')">Approve</button> <button class="btn btn--sm" onclick="window.__portalAction('revisionDeliverable', '${x.id}')">Request revision</button>` : ''}</td></tr>`), 'Nothing to review.'))}
      </div>`,
      actions: {
        approveDeliverable: async (deliverableId) => { await api(`/api/v1/system/portal/deliverables/${deliverableId}/decision`, { method: 'POST', body: { decision: 'approve' } }); this.toast('Deliverable approved', 'success'); this.load(); },
        revisionDeliverable: async (deliverableId) => { await api(`/api/v1/system/portal/deliverables/${deliverableId}/decision`, { method: 'POST', body: { decision: 'request_revision', note: 'Revision requested from the portal' } }); this.toast('Revision requested', 'success'); this.load(); },
      },
    };
  },

  async quotationDetail(id) {
    const q = await api(`/api/v1/system/portal/quotations/${id}`, { params: { mark_viewed: 1 } });
    const canAccept = ['Sent', 'Viewed'].includes(q.status);
    return {
      html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(q.quotation_number ?? 'Quotation')}</h1></div><div class="page-head__sub">${e(q.title ?? '')} ${badge(q.status)}</div></div>
      <div class="page-head__actions"><a class="btn" href="#/quotations">Back</a><button class="btn" onclick="window.__portalAction('downloadQuotation', '${q.id}')">Download PDF</button>${canAccept ? `<button class="btn btn--accent" onclick="window.__portalAction('acceptQuotation', '${q.id}')">Accept quotation</button>` : ''}</div></div>
      <div class="card"><div class="card__body">
        ${kv([['Issue date', d(q.issue_date)], ['Valid until', d(q.valid_until)], ['Currency', e(q.currency ?? '')], ['Notes', e(q.notes ?? '')]])}
        <div class="divider"></div>
        ${lineItems(q.items, q.currency)}
        ${totalsBlock(q)}
      </div></div>`,
      actions: {
        downloadQuotation: async (qid) => { const blob = await apiBlob(`/api/v1/system/portal/quotations/${qid}/pdf`); downloadBlob(blob, `quotation-${qid.slice(0, 8)}.pdf`); },
        acceptQuotation: (qid) => this.openAction({
          title: 'Accept quotation',
          fields: [{ name: 'accepted_by_name', label: 'Your full name', type: 'text', required: true, value: this.profile?.full_name ?? '' }, { name: 'accepted_by_email', label: 'Email', type: 'text', value: this.profile?.email ?? '' }, { name: 'note', label: 'Note (optional)', type: 'textarea' }],
          submit: async (values) => { await api(`/api/v1/system/portal/quotations/${qid}/accept`, { method: 'POST', body: values }); this.toast('Quotation accepted', 'success'); this.load(); },
        }),
      },
    };
  },

  async proposalDetail(id) {
    const p = await api(`/api/v1/system/portal/proposals/${id}`);
    const sections = [
      ['Executive summary', p.executive_summary], ['Client requirements', p.client_requirements], ['Proposed solution', p.proposed_solution],
      ['Scope of work', p.scope_of_work], ['Deliverables', p.deliverables], ['Timeline', p.timeline], ['Pricing summary', p.pricing_summary],
      ['Payment terms', p.payment_terms], ['Exclusions', p.exclusions], ['Assumptions', p.assumptions],
    ].filter(([, v]) => v && String(v).trim());
    const canAccept = p.status === 'Sent';
    return {
      html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(p.proposal_number ?? 'Proposal')}</h1></div><div class="page-head__sub">${e(p.title ?? '')} ${badge(p.status)}</div></div>
      <div class="page-head__actions"><a class="btn" href="#/proposals">Back</a><button class="btn" onclick="window.__portalAction('downloadProposal', '${p.id}')">Download PDF</button>${canAccept ? `<button class="btn btn--accent" onclick="window.__portalAction('acceptProposal', '${p.id}')">Accept proposal</button>` : ''}</div></div>
      <div class="card"><div class="card__body">
        ${kv([['Valid until', d(p.valid_until)], ['Value', money(p.total_value, p.currency)]])}
        ${sections.map(([title, content]) => `<div class="mt-3"><h3>${e(title)}</h3><p style="white-space:pre-wrap">${e(String(content))}</p></div>`).join('')}
        ${(p.sections ?? []).map((s) => `<div class="mt-3"><h3>${e(s.title)}</h3><p style="white-space:pre-wrap">${e(s.content ?? '')}</p></div>`).join('')}
      </div></div>`,
      actions: {
        downloadProposal: async (pid) => { const blob = await apiBlob(`/api/v1/system/portal/proposals/${pid}/pdf`); downloadBlob(blob, `proposal-${pid.slice(0, 8)}.pdf`); },
        acceptProposal: (pid) => this.openAction({
          title: 'Accept proposal',
          fields: [{ name: 'accepted_by_name', label: 'Your full name', type: 'text', required: true, value: this.profile?.full_name ?? '' }, { name: 'accepted_by_email', label: 'Email', type: 'text', value: this.profile?.email ?? '' }, { name: 'signature_text', label: 'Signature (type your name)', type: 'text' }, { name: 'notes', label: 'Notes', type: 'textarea' }],
          submit: async (values) => { await api(`/api/v1/system/portal/proposals/${pid}/accept`, { method: 'POST', body: values }); this.toast('Proposal accepted', 'success'); this.load(); },
        }),
      },
    };
  },

  async invoiceDetail(id) {
    const inv = await api(`/api/v1/system/portal/invoices/${id}`);
    return {
      html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(inv.invoice_number ?? 'Invoice')}</h1></div><div class="page-head__sub">${badge(inv.status)} ${inv.due_date ? `· due ${d(inv.due_date)}` : ''}</div></div>
      <div class="page-head__actions"><a class="btn" href="#/invoices">Back</a><button class="btn" onclick="window.__portalAction('downloadInvoice', '${inv.id}')">Download PDF</button></div></div>
      <div class="card"><div class="card__body">
        ${kv([['Issue date', d(inv.issue_date)], ['Due date', d(inv.due_date)], ['Currency', e(inv.currency ?? '')], ['Notes', e(inv.notes ?? '')], ['Terms', e(inv.terms ?? '')]])}
        <div class="divider"></div>
        ${lineItems(inv.items, inv.currency)}
        ${totalsBlock(inv)}
      </div></div>`,
      actions: {
        downloadInvoice: async (iid) => { const blob = await apiBlob(`/api/v1/system/portal/invoices/${iid}/pdf`); downloadBlob(blob, `invoice-${iid.slice(0, 8)}.pdf`); },
      },
    };
  },

  async ticketDetail(id) {
    const t = await api(`/api/v1/system/portal/tickets/${id}`);
    return {
      html: `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>${e(t.ticket_number ?? 'Ticket')} · ${e(t.subject)}</h1></div><div class="page-head__sub">${badge(t.status)} ${badge(t.priority)}</div></div>
      <div class="page-head__actions"><a class="btn" href="#/tickets">Back</a></div></div>
      <div class="card"><div class="card__body">
        <p style="white-space:pre-wrap">${e(t.description ?? '')}</p>
        <div class="divider"></div>
        <div class="stack">${(t.messages ?? []).map((m) => `<div class="chat__msg ${m.author_id === this.profile?.id ? 'chat__msg--user' : 'chat__msg--assistant'}"><div class="small muted mb-1">${e(m.author_profile_name ?? m.author_name ?? 'Support')} · ${e(dt(m.created_at))}</div>${e(m.body)}</div>`).join('') || '<div class="empty">No replies yet.</div>'}</div>
        <div class="field mt-3"><label>Reply</label><textarea x-model="ticketReply"></textarea></div>
        <button class="btn btn--primary mt-2" onclick="window.__portalAction('replyTicket', '${t.id}')">${icon('send')} Send reply</button>
      </div></div>`,
      actions: {
        replyTicket: async (tid) => { const body = String(this.ticketReply ?? '').trim(); if (!body) return this.toast('Write a reply first', 'error'); await api(`/api/v1/system/portal/tickets/${tid}/reply`, { method: 'POST', body: { body } }); this.ticketReply = ''; this.toast('Reply sent', 'success'); this.load(); },
      },
    };
  },

  /* ------------------------------ shared actions ------------------------------ */
  get sharedActions() {
    return {
      downloadDoc: async (id) => { const r = await api(`/api/v1/system/portal/documents/${id}/download`); window.open(r.url, '_blank', 'noopener'); },
      newTicket: () => this.openAction({
        title: 'New support ticket',
        fields: [{ name: 'subject', label: 'Subject', type: 'text', required: true }, { name: 'description', label: 'Describe the issue', type: 'textarea', required: true }, { name: 'category', label: 'Category', type: 'select', options: ['General', 'Website', 'Branding', 'Hosting', 'Billing', 'Other'], value: 'General' }, { name: 'priority', label: 'Priority', type: 'select', options: ['low', 'normal', 'high', 'urgent'], value: 'normal' }],
        submit: async (v) => { await api('/api/v1/system/portal/tickets', { method: 'POST', body: v }); this.toast('Ticket created', 'success'); this.load(); },
      }),
      newRequest: () => this.openAction({
        title: 'New service request',
        fields: [{ name: 'title', label: 'Title', type: 'text', required: true }, { name: 'description', label: 'Description', type: 'textarea' }, { name: 'priority', label: 'Priority', type: 'select', options: ['low', 'normal', 'high', 'urgent'], value: 'normal' }],
        submit: async (v) => { await api('/api/v1/system/portal/service-requests', { method: 'POST', body: v }); this.toast('Service request submitted', 'success'); this.load(); },
      }),
      submitFeedback: async () => {
        const f = this.feedback;
        await api('/api/v1/system/portal/feedback', { method: 'POST', body: { satisfaction_rating: f.satisfaction ? Number(f.satisfaction) : undefined, service_rating: f.service ? Number(f.service) : undefined, project_rating: f.project ? Number(f.project) : undefined, written_feedback: f.written, improvement_suggestions: f.improvements, testimonial_permission: Boolean(f.testimonial) } });
        this.feedback = { satisfaction: '', service: '', project: '', written: '', improvements: '', testimonial: false };
        this.toast('Thank you for your feedback', 'success');
        this.load();
      },
      saveProfile: async () => {
        const updated = await api('/api/v1/system/portal/profile', { method: 'PATCH', body: { full_name: this.profile.full_name, phone: this.profile.phone, job_title: this.profile.job_title } });
        this.profile = { ...this.profile, ...updated };
        this.toast('Profile updated', 'success');
      },
    };
  },
}));

Alpine.start();
autoRefreshIcons();
