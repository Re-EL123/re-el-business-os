/** Navigation configuration. Every entry resolves to a real view; unavailable capabilities are labelled. */

export const MODULES = [
  {
    key: 'crm', label: 'CRM', icon: 'users',
    custom: [
      { key: 'dashboard', label: 'CRM dashboard', icon: 'layout-dashboard' },
      { key: 'leads', label: 'Lead pipeline', icon: 'target' },
      { key: 'follow-ups', label: 'Follow-ups due', icon: 'clock' },
    ],
  },
  {
    key: 'sales', label: 'Sales', icon: 'trending-up',
    custom: [
      { key: 'dashboard', label: 'Sales dashboard', icon: 'layout-dashboard' },
      { key: 'pipeline', label: 'Opportunity board', icon: 'folder-kanban' },
      { key: 'quotations', label: 'Quotations', icon: 'file-text' },
      { key: 'proposals', label: 'Proposals', icon: 'clipboard-list' },
    ],
  },
  {
    key: 'outreach', label: 'Outreach', icon: 'send',
    custom: [
      { key: 'dashboard', label: 'Outreach dashboard', icon: 'layout-dashboard' },
      { key: 'prospects', label: 'Prospect board', icon: 'target' },
      { key: 'messages', label: 'Messages', icon: 'mail' },
      { key: 'channels', label: 'Channel status', icon: 'plug' },
    ],
  },
  {
    key: 'marketing', label: 'Marketing', icon: 'megaphone',
    custom: [
      { key: 'dashboard', label: 'Marketing dashboard', icon: 'layout-dashboard' },
      { key: 'calendar', label: 'Content calendar', icon: 'calendar' },
      { key: 'integrations', label: 'Integration status', icon: 'plug' },
    ],
  },
  {
    key: 'projects', label: 'Projects', icon: 'folder-kanban',
    custom: [
      { key: 'dashboard', label: 'Projects dashboard', icon: 'layout-dashboard' },
      { key: 'my-work', label: 'My work', icon: 'clipboard-list' },
    ],
  },
  {
    key: 'operations', label: 'Operations', icon: 'life-buoy',
    custom: [
      { key: 'dashboard', label: 'Operations dashboard', icon: 'layout-dashboard' },
      { key: 'tickets', label: 'Support tickets', icon: 'ticket' },
      { key: 'renewals', label: 'Renewals due', icon: 'refresh-cw' },
    ],
  },
  {
    key: 'finance', label: 'Finance', icon: 'wallet',
    custom: [
      { key: 'dashboard', label: 'Finance dashboard', icon: 'layout-dashboard' },
      { key: 'invoices', label: 'Invoices', icon: 'file-text' },
      { key: 'payments', label: 'Payments', icon: 'credit-card' },
      { key: 'reports', label: 'Reports & VAT', icon: 'bar-chart-3' },
      { key: 'recurring', label: 'Recurring billing', icon: 'refresh-cw' },
    ],
  },
  {
    key: 'communications', label: 'Communications', icon: 'message-square',
    custom: [
      { key: 'dashboard', label: 'Communications', icon: 'layout-dashboard' },
      { key: 'compose', label: 'Compose email', icon: 'mail' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar' },
      { key: 'discussions', label: 'Discussions', icon: 'message-square' },
    ],
  },
  {
    key: 'documents', label: 'Documents', icon: 'file-text',
    custom: [{ key: 'storage', label: 'Storage status', icon: 'hard-drive' }],
  },
  {
    key: 'hr', label: 'HR', icon: 'user-round',
    custom: [
      { key: 'dashboard', label: 'HR dashboard', icon: 'layout-dashboard' },
      { key: 'directory', label: 'People directory', icon: 'users' },
      { key: 'leave', label: 'Leave approvals', icon: 'calendar' },
      { key: 'timesheets', label: 'Timesheet approvals', icon: 'clock' },
    ],
  },
  {
    key: 'knowledge', label: 'Knowledge', icon: 'book-open',
    custom: [
      { key: 'dashboard', label: 'Knowledge dashboard', icon: 'layout-dashboard' },
      { key: 'articles', label: 'Browse articles', icon: 'book-open' },
    ],
  },
  {
    key: 'ai', label: 'AI Workspace', icon: 'sparkles',
    custom: [
      { key: 'assistant', label: 'Assistant', icon: 'sparkles' },
      { key: 'agents', label: 'Agents', icon: 'bot' },
      { key: 'approvals', label: 'Approvals', icon: 'shield-check' },
      { key: 'dashboard', label: 'Usage dashboard', icon: 'bar-chart-3' },
    ],
  },
  {
    key: 'automation', label: 'Automation', icon: 'workflow',
    custom: [
      { key: 'dashboard', label: 'Automation dashboard', icon: 'layout-dashboard' },
      { key: 'workflows', label: 'Workflows', icon: 'workflow' },
      { key: 'approvals', label: 'Approvals', icon: 'shield-check' },
      { key: 'executions', label: 'Executions', icon: 'list-checks' },
    ],
  },
  {
    key: 'system', label: 'Administration', icon: 'settings',
    custom: [
      { key: 'dashboard', label: 'Executive dashboard', icon: 'layout-dashboard' },
      { key: 'settings', label: 'Settings', icon: 'settings' },
      { key: 'organisation', label: 'Organisation', icon: 'building-2' },
      { key: 'users', label: 'Users & portal access', icon: 'users' },
      { key: 'roles', label: 'Roles & permissions', icon: 'lock' },
      { key: 'integrations', label: 'Integrations', icon: 'plug' },
      { key: 'jobs', label: 'Background jobs', icon: 'database' },
      { key: 'import-export', label: 'Import & export', icon: 'upload' },
      { key: 'audit', label: 'Audit log', icon: 'scroll-text' },
      { key: 'backups', label: 'Backups', icon: 'hard-drive' },
      { key: 'health', label: 'System health', icon: 'shield-check' },
    ],
  },
];

export const OVERVIEW = [
  { key: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' },
  { key: 'my-work', label: 'My work', icon: 'clipboard-list' },
  { key: 'calendar', label: 'Calendar', icon: 'calendar' },
  { key: 'notifications', label: 'Notifications', icon: 'bell' },
  { key: 'search', label: 'Global search', icon: 'search' },
  { key: 'assistant', label: 'AI assistant', icon: 'sparkles' },
  { key: 'reports', label: 'Reports', icon: 'bar-chart-3' },
];

export const MODULE_BY_KEY = Object.fromEntries(MODULES.map((m) => [m.key, m]));

/** Human label for a module key. */
export function moduleLabel(key) {
  if (key === 'overview') return 'Overview';
  return MODULE_BY_KEY[key]?.label ?? key;
}

/** Parse `#/module/section` (and `#/module/r/table`) into a route object. */
export function parseHash(hash) {
  const clean = String(hash || '').replace(/^#\/?/, '');
  const parts = clean.split('/').filter(Boolean).map(decodeURIComponent);
  const [module = 'overview', section = 'dashboard', ...rest] = parts;
  if (!MODULE_BY_KEY[module] && module !== 'overview') return { module: 'overview', kind: 'custom', key: 'dashboard', raw: clean };
  if (section === 'r' && rest[0]) return { module, kind: 'resource', key: rest[0], raw: clean };
  if (section === 'dashboard') return { module, kind: 'dashboard', key: 'dashboard', raw: clean };
  return { module, kind: 'custom', key: section, raw: clean };
}

export function routeHash(module, kind, key) {
  if (kind === 'dashboard') return `#/${module}/dashboard`;
  if (kind === 'resource') return `#/${module}/r/${key}`;
  return `#/${module}/${key}`;
}
