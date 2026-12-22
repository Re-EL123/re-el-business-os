import Alpine from 'alpinejs';
import Chart from 'chart.js/auto';
import { api, authConfig, login, logout, me, session } from './api.js';
import { escapeHtml as e, formatDate, initials, singular } from './utils.js';
import { refreshIcons, autoRefreshIcons, icon } from './icons.js';
import { MODULES, OVERVIEW, parseHash, routeHash, moduleLabel } from './nav.js';
import { dashboardHtml } from './views/dashboard.js';
import {
  openResource, refreshResource, openResourceForm, saveResource, deleteResource, cellHtml, resourceHtml,
} from './views/resource.js';
import { openCustom } from './views/custom.js';

let activeCharts = [];
const CHART_COLORS = ['#050b36', '#ffd500', '#1d4ed8', '#0f8a4d', '#c02424', '#7c3aed', '#0891b2', '#b45309'];

function mountCharts(descriptors) {
  activeCharts.forEach((chart) => chart.destroy());
  activeCharts = [];
  for (const d of descriptors ?? []) {
    const el = document.getElementById(d.id);
    if (!el) continue;
    activeCharts.push(new Chart(el, {
      type: 'bar',
      data: {
        labels: d.labels,
        datasets: (d.series ?? []).map((s, i) => ({ label: s.label, data: s.data, backgroundColor: CHART_COLORS[i % CHART_COLORS.length], borderRadius: 6, maxBarThickness: 46 })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: (d.series ?? []).length > 1, position: 'bottom' } },
        scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { precision: 0 } } },
      },
    }));
  }
}

function errorHtml(err) {
  return `<div class="page-head"><div class="page-head__text"><div class="page-head__title"><h1>Something went wrong</h1></div></div></div>
  <div class="card"><div class="card__body">
    <div class="callout callout--danger">${icon('circle-alert')}<div><strong>${e(err.code ?? 'Error')}</strong><div>${e(err.message ?? String(err))}</div>${err.requestId ? `<div class="small mono mt-1">Request ${e(err.requestId)}</div>` : ''}</div></div>
    <div class="row mt-3"><button class="btn" onclick="window.__reelReload()">Try again</button><a class="btn btn--ghost" href="#/overview/dashboard">Back to dashboard</a></div>
  </div></div>`;
}

const DEV_ACCOUNTS = [
  { email: 'owner@reel.local', label: 'Owner', desc: 'Super Administrator · full access' },
  { email: 'sales@reel.local', label: 'Sales manager', desc: 'CRM, sales, outreach, marketing' },
  { email: 'finance@reel.local', label: 'Finance manager', desc: 'Finance, invoices and reports' },
  { email: 'pm@reel.local', label: 'Project manager', desc: 'Projects, operations, documents' },
  { email: 'client@reel.local', label: 'Client portal user', desc: 'Portal access for Acme Demo Manufacturing' },
];

Alpine.data('shell', () => ({
  /* ------------------------------- state ------------------------------- */
  ready: false,
  booting: true,
  authCfg: { auth_mode: 'local', local_login_available: false },
  loginEmail: '',
  loginPassword: '',
  loginError: '',
  loggingIn: false,
  devAccounts: DEV_ACCOUNTS,

  user: null,
  profile: null,
  org: null,
  prefs: null,
  unread: 0,
  features: {},

  navModules: [],
  navOpenState: {},
  navHtml: '',
  sidebarOpen: false,

  route: { module: 'overview', kind: 'custom', key: 'dashboard' },
  viewHtml: '',
  viewCharts: [],
  viewMount: null,
  loadingView: false,

  res: null,
  custom: null,
  metaCache: {},
  optionsCache: {},

  action: null,
  result: null,
  paletteOpen: false,
  paletteQuery: '',
  toasts: [],

  /* ------------------------------- boot ------------------------------- */
  async boot() {
    window.__reelReload = () => this.reloadView();
    window.__reelAction = (name, ...args) => {
      const action = this.custom?.actions?.[name];
      if (!action) { this.toast(`Action "${name}" is not available on this screen.`, 'error'); return; }
      return Promise.resolve(action(...args)).catch((err) => this.toast(err.message, 'error'));
    };
    window.addEventListener('hashchange', () => this.handleHash());
    window.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); this.openPalette(); }
      if (event.key === 'Escape') { this.paletteOpen = false; }
    });
    try {
      this.authCfg = await authConfig();
    } catch { /* API unreachable: the login form still renders */ }
    if (session.token) {
      try { await this.afterLogin(); } catch (err) { console.error('[app] restore session failed', err); session.clear(); this.ready = false; }
    }
    this.booting = false;
  },

  async submitLogin() {
    this.loginError = '';
    if (!this.loginEmail.trim()) { this.loginError = 'Enter your email address.'; return; }
    this.loggingIn = true;
    try {
      await login(this.loginEmail.trim(), this.loginPassword || undefined);
      await this.afterLogin();
    } catch (err) {
      this.loginError = err.message;
    } finally {
      this.loggingIn = false;
    }
  },

  fillAccount(email) { this.loginEmail = email; this.loginPassword = ''; },

  async afterLogin() {
    const meData = await me();
    this.user = meData.user;
    this.profile = meData.profile;
    let boot = null;
    try {
      boot = await api('/api/v1/system/bootstrap');
    } catch (err) {
      // Portal-only users may not have access to staff bootstrap; the portal is a separate app.
      if (!String(err.code ?? '').includes('FORBIDDEN')) throw err;
    }
    if (boot) {
      this.org = boot.organisation;
      this.prefs = boot.preferences;
      this.unread = boot.unread_notifications ?? 0;
      this.features = boot.features ?? {};
    }
    await this.loadNav();
    this.ready = true;
    if (!location.hash) location.hash = '#/overview/dashboard';
    await this.handleHash();
  },

  async loadNav() {
    const modules = await Promise.all(MODULES.map(async (m) => {
      let resources = [];
      try {
        resources = await api(`/api/v1/${m.key}/resources`);
      } catch { resources = []; }
      return { ...m, resources: Array.isArray(resources) ? resources : [] };
    }));
    this.navModules = modules;
    this.renderNav();
  },

  renderNav() {
    const groups = [];
    const current = this.route;
    const overviewItems = OVERVIEW.map((o) => `<a class="nav-item ${current.module === 'overview' && current.key === o.key ? 'nav-item--active' : ''}" href="#/overview/${o.key}">${icon(o.icon)}<span>${e(o.label)}</span></a>`).join('');
    groups.push(`<div class="nav-group nav-group--open">
      <button class="nav-group__toggle" @click="toggleGroup('overview')">${icon('layout-dashboard')} Overview <span class="chevron">${icon('chevron-right')}</span></button>
      <div class="nav-group__items">${overviewItems}</div>
    </div>`);

    for (const mod of this.navModules) {
      const open = this.navOpenState[mod.key] ?? (current.module === mod.key);
      const customItems = (mod.custom ?? []).filter((item) => item.key !== 'dashboard' || true).map((item) => {
        const active = current.module === mod.key && ((item.key === 'dashboard' && current.kind === 'dashboard') || (current.kind === 'custom' && current.key === item.key));
        return `<a class="nav-item ${active ? 'nav-item--active' : ''}" href="${routeHash(mod.key, item.key === 'dashboard' ? 'dashboard' : 'custom', item.key)}">${icon(item.icon)}<span>${e(item.label)}</span></a>`;
      }).join('');

      const resourceGroups = {};
      for (const r of mod.resources ?? []) {
        if (!r.can?.read) continue;
        const group = r.group || 'Records';
        (resourceGroups[group] ??= []).push(r);
      }
      const resourceHtml = Object.entries(resourceGroups).map(([group, items]) => {
        const gkey = `${mod.key}:${group}`;
        const gopen = this.navOpenState[gkey] === true;
        return `<div class="nav-group" style="margin-left:6px">
          <button class="nav-group__toggle" style="padding:6px 10px;font-size:11px" @click="toggleGroup('${gkey}')">${icon(gopen ? 'chevron-down' : 'chevron-right')} ${e(group)} <span style="margin-left:auto;opacity:.6">${items.length}</span></button>
          ${gopen ? `<div class="nav-group__items">${items.map((r) => `<a class="nav-item nav-item--sub ${current.module === mod.key && current.kind === 'resource' && current.key === r.resource ? 'nav-item--active' : ''}" href="#/${mod.key}/r/${r.resource}">${e(r.label)}</a>`).join('')}</div>` : ''}
        </div>`;
      }).join('');

      groups.push(`<div class="nav-group ${open ? 'nav-group--open' : ''}">
        <button class="nav-group__toggle" @click="toggleGroup('${mod.key}')">${icon(mod.icon)} ${e(mod.label)} <span class="chevron">${icon('chevron-right')}</span></button>
        ${open ? `<div class="nav-group__items">${customItems}${resourceHtml}</div>` : ''}
      </div>`);
    }
    this.navHtml = groups.join('');
    Alpine.nextTick(() => refreshIcons());
  },

  toggleGroup(key) {
    this.navOpenState[key] = this.navOpenState[key] === false ? true : false;
    this.renderNav();
  },

  toggleSidebar() { this.sidebarOpen = !this.sidebarOpen; },

  async logoutNow() {
    await logout();
    this.user = null;
    this.ready = false;
    location.hash = '';
    location.reload();
  },

  /* ------------------------------- routing ------------------------------- */
  async handleHash() {
    const route = parseHash(location.hash);
    this.route = route;
    this.sidebarOpen = false;
    this.renderNav();
    await this.openRoute(route);
  },

  async openRoute(route) {
    this.loadingView = true;
    try {
      if (route.module === 'overview' && route.kind === 'dashboard') {
        const view = await openCustom(this, 'overview', 'dashboard');
        this.setView(view);
      } else if (route.kind === 'dashboard') {
        const data = await api(`/api/v1/${route.module}/dashboard`);
        this.setView(dashboardHtml(`${moduleLabel(route.module)} dashboard`, 'Live figures from your database', data));
      } else if (route.kind === 'resource') {
        await openResource(this, route.module, route.key);
        this.setView({ html: resourceHtml(this) });
      } else {
        const view = await openCustom(this, route.module, route.key);
        if (view?.redirect) {
          await openResource(this, view.redirect[0], view.redirect[1]);
          this.route = { module: view.redirect[0], kind: 'resource', key: view.redirect[1] };
          this.setView({ html: resourceHtml(this) });
        } else if (view) {
          this.custom = view;
          this.setView(view);
        }
      }
    } catch (err) {
      console.error(err);
      this.setView({ html: errorHtml(err) });
    } finally {
      this.loadingView = false;
    }
  },

  setView(view) {
    this.viewHtml = view?.html ?? '';
    this.viewCharts = view?.charts ?? [];
    this.viewMount = view?.mount ?? null;
    Alpine.nextTick(() => {
      refreshIcons();
      if (this.viewCharts.length) mountCharts(this.viewCharts);
      if (typeof this.viewMount === 'function') this.viewMount();
      document.querySelector('.content')?.scrollTo?.({ top: 0 });
      window.scrollTo({ top: 0 });
    });
  },

  reloadView() { return this.handleHash(); },

  sectionTitle() {
    if (this.route.kind === 'resource') return this.res?.meta?.label ?? this.route.key;
    if (this.route.kind === 'dashboard') return 'Dashboard';
    const custom = this.navModules.flatMap((m) => m.custom ?? []).find((item) => item.key === this.route.key);
    if (custom) return custom.label;
    return String(this.route.key ?? '').replace(/-/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
  },

  /* ------------------------------- resources ------------------------------- */
  async refreshResource() { await refreshResource(this); },
  async searchResource() { this.res.page = 1; await refreshResource(this); },
  async gotoPage(page) { this.res.page = Math.max(1, page); await refreshResource(this); },
  col(name) { return this.res.meta.columns.find((c) => c.name === name) ?? { name }; },
  singular,
  cell(record, column) { return cellHtml(this, record, column); },
  viewRecord(record) { this.res.detail = record; },
  async openForm(mode, record = null) { await openResourceForm(this, mode, record); },
  closeForm() { this.res.editing = false; this.res.editingId = null; this.res.errors = {}; },
  async submitForm() { await saveResource(this); },
  async removeRecord(record) { await deleteResource(this, record); },

  /* ------------------------------- action modal ------------------------------- */
  openAction(config) {
    const values = {};
    for (const field of config.fields ?? []) {
      values[field.name] = field.value ?? (field.type === 'checkbox' ? false : '');
    }
    this.action = { title: config.title, description: config.description, fields: config.fields ?? [], submit: config.submit, values, error: '', saving: false };
  },
  async runAction() {
    const cfg = this.action;
    if (!cfg) return;
    for (const field of cfg.fields) {
      if (field.required && (cfg.values[field.name] === '' || cfg.values[field.name] === null || cfg.values[field.name] === undefined)) {
        cfg.error = `${field.label} is required.`;
        return;
      }
    }
    cfg.error = '';
    cfg.saving = true;
    try {
      await cfg.submit(cfg.values);
      this.action = null;
    } catch (err) {
      cfg.error = err.message;
      cfg.saving = false;
    }
  },
  closeAction() { this.action = null; },

  /* ------------------------------- result modal ------------------------------- */
  showResult(title, data) {
    this.result = { title, data, json: JSON.stringify(data, null, 2), links: extractLinks(data) };
  },
  openLinkResult(title, data) {
    this.result = { title, data, json: JSON.stringify(data, null, 2), links: extractLinks(data) };
  },
  closeResult() { this.result = null; },

  /* ------------------------------- palette ------------------------------- */
  openPalette() { this.paletteOpen = true; this.paletteQuery = ''; },
  closePalette() { this.paletteOpen = false; },
  paletteItems() {
    const q = this.paletteQuery.trim().toLowerCase();
    const items = [];
    for (const o of OVERVIEW) items.push({ label: o.label, group: 'Overview', href: `#/overview/${o.key}` });
    for (const m of this.navModules) {
      for (const item of m.custom ?? []) items.push({ label: item.label, group: moduleLabel(m.key), href: item.key === 'dashboard' ? `#/${m.key}/dashboard` : `#/${m.key}/${item.key}` });
      for (const r of m.resources ?? []) if (r.can?.read) items.push({ label: r.label, group: `${moduleLabel(m.key)} · records`, href: `#/${m.key}/r/${r.resource}` });
    }
    const filtered = q ? items.filter((i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)) : items;
    return filtered.slice(0, 14);
  },
  goPalette(href) { this.paletteOpen = false; location.hash = href; },

  /* ------------------------------- toasts ------------------------------- */
  toast(message, type = 'info') {
    const id = Math.random().toString(36).slice(2);
    this.toasts.push({ id, message, type });
    setTimeout(() => { this.toasts = this.toasts.filter((t) => t.id !== id); }, 6000);
  },
  dismissToast(id) { this.toasts = this.toasts.filter((t) => t.id !== id); },
}));

function extractLinks(data) {
  const links = [];
  const visit = (value, key = '') => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string' && /^https?:\/\//.test(value)) links.push({ label: key || 'Link', href: value });
    else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) visit(v, k);
  };
  visit(data);
  return links;
}

Alpine.start();
autoRefreshIcons();

export { e, formatDate, initials };
