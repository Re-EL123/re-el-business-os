/** Shared formatting & DOM helpers (frontend). */

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(value, currency = 'ZAR') {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  try {
    return new Intl.NumberFormat('en-ZA', { style: 'currency', currency: currency || 'ZAR', maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

export function formatNumber(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('en-ZA', { maximumFractionDigits: digits }).format(n);
}

export function formatDate(value, withTime = false) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-ZA', { year: 'numeric', month: 'short', day: '2-digit', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

export function timeAgo(value) {
  if (!value) return '';
  const d = new Date(value).getTime();
  if (Number.isNaN(d)) return '';
  const seconds = Math.round((Date.now() - d) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(value);
}

export function humanize(key) {
  if (!key) return '';
  return String(key)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (m) => m.toUpperCase())
    .replace(/\bId\b/g, 'ID')
    .replace(/\bUrl\b/g, 'URL')
    .replace(/\bApi\b/g, 'API')
    .replace(/\bVat\b/g, 'VAT')
    .replace(/\bPdf\b/g, 'PDF')
    .replace(/\bSla\b/g, 'SLA');
}

export function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();
}

const SUCCESS = /^(active|paid|completed|complete|approved|accepted|won|published|sent|verified|delivered|resolved|closed|connected|ok|renewed|signed|converted|hired)$/i;
const WARNING = /^(pending|draft|queued|in progress|in_progress|processing|awaiting|awaiting_approval|awaiting payment|partially paid|scheduled|review|in review|in_review|submitted|on hold|paused|planned|prepared|reminder_sent|upcoming|waiting for client|waiting for internal team|open|new)$/i;
const DANGER = /^(failed|rejected|cancelled|canceled|overdue|error|blocked|lost|expired|suspended|bounced|do_not_contact|at_risk|off_track|critical|urgent|disconnected)$/i;

export function statusClass(status) {
  const s = String(status ?? '');
  if (SUCCESS.test(s)) return 'badge--success';
  if (DANGER.test(s)) return 'badge--danger';
  if (WARNING.test(s)) return 'badge--warning';
  if (!s) return '';
  return 'badge--info';
}

export function badge(status, extra = '') {
  if (status === null || status === undefined || status === '') return '<span class="muted">—</span>';
  return `<span class="badge ${statusClass(status)} ${extra}">${escapeHtml(humanize(status))}</span>`;
}

export function debounce(fn, wait = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function slug(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function shortId(id) {
  return id ? String(id).slice(0, 8) : '';
}

export function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''));
}

/** Render a display value for a table cell / detail view. */
export function displayValue(value, column = {}) {
  if (value === null || value === undefined || value === '') return '<span class="muted">—</span>';
  if (typeof value === 'boolean') return value ? '<span class="badge badge--success">Yes</span>' : '<span class="badge">No</span>';
  if (Array.isArray(value)) return value.length ? value.map((v) => `<span class="pill">${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</span>`).join(' ') : '<span class="muted">—</span>';
  if (typeof value === 'object') return `<code class="mono">${escapeHtml(JSON.stringify(value)).slice(0, 300)}</code>`;
  const name = String(column.name ?? '');
  if (column.format === 'money' || /(_amount|_total|_price|_value|_cost|balance_due|amount_paid|subtotal|grand_total|budget|spend|salary)$/.test(name)) {
    return escapeHtml(formatMoney(value));
  }
  if (/status$|_status$/.test(name) || name === 'priority') return badge(value);
  if (/_date$|_at$|^date$/.test(name) && /^\d{4}-\d{2}-\d{2}/.test(String(value))) return escapeHtml(formatDate(value, /_at$/.test(name)));
  if (/probability$|percent|_count$|^count$|_hours$|version$/.test(name) && !Number.isNaN(Number(value))) return escapeHtml(formatNumber(value));
  const text = String(value);
  if (column.type === 'enum' || text.length <= 120) return escapeHtml(text);
  return `<span title="${escapeHtml(text)}">${escapeHtml(text.slice(0, 120))}…</span>`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Naive but predictable English singular for UI labels ("Companies" → "Company"). */
export function singular(label) {
  const text = String(label ?? '').trim();
  if (/ies$/i.test(text)) return text.replace(/ies$/i, 'y');
  if (/(ses|xes|zes|ches|shes)$/i.test(text)) return text.replace(/es$/i, '');
  return text.replace(/s$/i, '');
}
