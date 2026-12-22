import { escapeHtml, humanize, formatDate, formatMoney, formatNumber, displayValue } from '../utils.js';

const HIDDEN_KEYS = /^(generated_at|greeting_name|timestamp|request_id|__)/i;

function isScalar(v) {
  return ['number', 'string', 'boolean'].includes(typeof v) || v === null;
}

function flattenRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = v.name ?? v.label ?? v.title ?? v.stage ?? JSON.stringify(v);
    } else out[k] = v;
  }
  return out;
}

function statCard(label, value, hint = '') {
  return `<div class="card stat"><div class="stat__label">${escapeHtml(humanize(label))}</div><div class="stat__value">${escapeHtml(String(value))}</div>${hint ? `<div class="stat__hint">${escapeHtml(hint)}</div>` : ''}</div>`;
}

function statValue(value, key) {
  if (typeof value === 'number') {
    if (/_value$|_total$|amount|revenue|outstanding|balance|spend|budget|cost|forecast|pipeline|payroll/i.test(key)) return formatMoney(value);
    return formatNumber(value, Number.isInteger(value) ? 0 : 2);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (/^\d{4}-\d{2}-\d{2}T/.test(String(value))) return formatDate(value, true);
  return String(value);
}

function statGroupCard(key, entries) {
  return `<div class="card"><div class="card__head"><div class="card__title">${escapeHtml(humanize(key))}</div></div><div class="card__body">
    <dl class="kv">${entries.map(([k, v]) => `<dt>${escapeHtml(humanize(k))}</dt><dd>${escapeHtml(statValue(v, k))}</dd>`).join('')}</dl>
  </div></div>`;
}

function tableCard(key, array) {
  if (!array.length) return '';
  const rows = array.slice(0, 8).map(flattenRow);
  const keys = Object.keys(rows[0]).filter((k) => !['id', 'created_at', 'updated_at', 'deleted_at'].includes(k)).slice(0, 6);
  if (!keys.length) return '';
  return `<div class="card"><div class="card__head"><div class="card__title">${escapeHtml(humanize(key))}</div><div class="card__sub">${array.length} row(s)</div></div>
    <div class="table-wrap"><table class="table"><thead><tr>${keys.map((k) => `<th>${escapeHtml(humanize(k))}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${keys.map((k) => `<td>${displayValue(r[k], { name: k })}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}

function pillsCard(key, array) {
  return `<div class="card"><div class="card__head"><div class="card__title">${escapeHtml(humanize(key))}</div></div><div class="card__body row">${array.slice(0, 30).map((v) => `<span class="pill">${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</span>`).join('')}</div></div>`;
}

/**
 * Generic dashboard renderer: turns any dashboard JSON into stat cards, tables and charts
 * without inventing values. Every number shown comes straight from the API response.
 * Top-level scalars become the headline stat row; nested scalars are grouped per section.
 */
export function dashboardHtml(title, subtitle, data) {
  const stats = [];
  const cards = [];
  const charts = [];

  const walk = (key, value, depth) => {
    if (HIDDEN_KEYS.test(String(key))) return;
    if (value === null || value === undefined) return;
    if (typeof value === 'number') {
      if (depth === 0) stats.push({ label: key, value: statValue(value, key) });
      return;
    }
    if (typeof value === 'boolean') {
      if (depth === 0) stats.push({ label: key, value: value ? 'Yes' : 'No' });
      return;
    }
    if (typeof value === 'string') {
      if (depth === 0 && /^\d{4}-\d{2}-\d{2}T/.test(value)) stats.push({ label: key, value: formatDate(value, true) });
      return;
    }
    if (Array.isArray(value)) {
      if (!value.length) return;
      if (typeof value[0] !== 'object') { cards.push(pillsCard(key, value)); return; }
      const sample = flattenRow(value[0]);
      const numericKeys = Object.keys(sample).filter((k) => typeof sample[k] === 'number');
      const labelKey = Object.keys(sample).find((k) => typeof sample[k] === 'string' && !/_at$|date$/i.test(k));
      if (labelKey && numericKeys.length && charts.length < 4) {
        charts.push({
          id: `chart-${charts.length}`,
          title: humanize(key),
          labels: value.slice(0, 12).map((r) => String(flattenRow(r)[labelKey] ?? '')),
          series: numericKeys.slice(0, 2).map((nk) => ({ label: humanize(nk), data: value.slice(0, 12).map((r) => Number(flattenRow(r)[nk]) || 0) })),
        });
      }
      cards.push(tableCard(key, value));
      return;
    }
    if (typeof value === 'object') {
      const entries = Object.entries(value).filter(([k, v]) => v !== null && v !== undefined && v !== '' && !HIDDEN_KEYS.test(k));
      const scalars = entries.filter(([, v]) => isScalar(v));
      const complex = entries.filter(([, v]) => !isScalar(v));
      if (scalars.length) {
        if (depth === 0) for (const [k, v] of scalars) stats.push({ label: k, value: statValue(v, k) });
        else cards.push(statGroupCard(key, scalars));
      }
      for (const [k, v] of complex) walk(k, v, depth + 1);
    }
  };

  for (const [k, v] of Object.entries(data ?? {})) walk(k, v, 0);

  const html = `
  <div class="page-head">
    <div class="page-head__text">
      <div class="page-head__title"><h1>${escapeHtml(title)}</h1></div>
      <div class="page-head__sub">${escapeHtml(subtitle ?? '')}${data?.generated_at ? ` · generated ${escapeHtml(formatDate(data.generated_at, true))}` : ''}</div>
    </div>
    <div class="page-head__actions">
      <button class="btn" onclick="window.__reelReload()"><i data-lucide="refresh-cw"></i> Refresh</button>
    </div>
  </div>
  ${stats.length ? `<div class="grid grid--4 mb-3">${stats.slice(0, 12).map((s) => statCard(s.label, s.value)).join('')}</div>` : ''}
  ${charts.length ? `<div class="grid grid--2 mb-3">${charts.map((ch) => `<div class="card"><div class="card__head"><div class="card__title">${escapeHtml(ch.title)}</div></div><div class="card__body"><div class="chart-box"><canvas id="${ch.id}"></canvas></div></div></div>`).join('')}</div>` : ''}
  <div class="grid grid--2">${cards.join('')}</div>
  `;
  return { html, charts };
}
