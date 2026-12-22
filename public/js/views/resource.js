import { api } from '../api.js';
import { escapeHtml, humanize, badge, displayValue, formatDate, singular } from '../utils.js';
import { icon } from '../icons.js';

const SKIP_FIELDS = new Set(['id', 'created_at', 'updated_at', 'created_by', 'deleted_at']);
const LONG_TEXT = /^(notes|description|body|content|summary|address|terms|reason|message|resolution|written_feedback|improvement_suggestions|excerpt|agenda|minutes|instructions|template|scope_of_work|executive_summary|proposed_solution|deliverables|timeline|pricing_summary|payment_terms|exclusions|assumptions)$/i;

export function fieldKind(column) {
  const t = String(column.type || '').toLowerCase();
  if (column.fk) return 'fk';
  if (column.enumValues?.length) return 'enum';
  if (t === 'boolean') return 'boolean';
  if (t === 'jsonb' || t === 'json') return 'json';
  if (t === 'ARRAY' || t === 'array') return 'array';
  if (t.includes('timestamp') || t === 'timestamptz') return 'datetime';
  if (t === 'date') return 'date';
  if (['numeric', 'integer', 'bigint', 'smallint', 'real', 'double precision'].includes(t)) return 'number';
  if (LONG_TEXT.test(column.name) || t === 'text' && String(column.label || '').length > 0 && LONG_TEXT.test(column.label)) return 'text-long';
  return 'text';
}

export function tableColumns(meta) {
  const cols = meta.columns.filter((c) => c.isPrimary || !['created_at', 'updated_at', 'created_by', 'deleted_at'].includes(c.name));
  const ideal = cols.filter((c) => !c.isPrimary && c.type !== 'jsonb' && !c.name.endsWith('_id'));
  const withIds = cols.filter((c) => !c.isPrimary && c.type !== 'jsonb');
  const chosen = (ideal.length >= 4 ? ideal : withIds).slice(0, 7);
  return chosen.length ? chosen : meta.columns.slice(0, 5);
}

export function formFields(meta) {
  return meta.columns
    .filter((c) => !c.isPrimary && !SKIP_FIELDS.has(c.name))
    .map((c) => ({ ...c, kind: fieldKind(c), required: !c.nullable && !c.hasDefault }));
}

export async function openResource(app, module, table) {
  const cacheKey = `${module}:${table}`;
  app.res = {
    module, table, loading: true, meta: null, rows: [], pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
    q: '', sort: '', page: 1, editing: false, editingId: null, form: {}, formFields: [], errors: {}, saving: false, detail: null, options: {}, optionsLoading: false,
  };
  let meta = app.metaCache[cacheKey];
  if (!meta) {
    meta = await api(`/api/v1/${module}/resources/${table}/meta`);
    app.metaCache[cacheKey] = meta;
  }
  app.res.meta = meta;
  app.res.formFields = formFields(meta);
  await refreshResource(app);
}

export async function refreshResource(app) {
  const res = app.res;
  if (!res?.meta) return;
  res.loading = true;
  try {
    const query = { page: res.page, limit: res.pagination.limit || 25, q: res.q || undefined, sort: res.sort || undefined };
    const envelope = await api(`/api/v1/${res.module}/resources/${res.table}`, { params: query, envelope: true });
    res.rows = envelope.data ?? [];
    res.pagination = envelope.pagination ?? res.pagination;
  } finally {
    res.loading = false;
  }
}

export async function loadFkOptions(app, meta, fields) {
  const res = app.res;
  for (const field of fields) {
    if (field.kind !== 'fk' || res.options[field.name]) continue;
    const key = `${meta.module}:${meta.resource}:${field.name}`;
    if (app.optionsCache[key]) { res.options[field.name] = app.optionsCache[key]; continue; }
    try {
      const options = await api(`/api/v1/${meta.module}/resources/${meta.resource}/options`, { params: { limit: 200 } });
      app.optionsCache[key] = options;
      res.options[field.name] = options;
    } catch {
      res.options[field.name] = [];
    }
  }
}

function toInputValue(value, field) {
  if (value === null || value === undefined) return '';
  if (field.kind === 'json') return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (field.kind === 'array') return Array.isArray(value) ? value.join(', ') : String(value);
  if (field.kind === 'datetime') return String(value).slice(0, 16);
  if (field.kind === 'date') return String(value).slice(0, 10);
  if (field.kind === 'boolean') return Boolean(value);
  return value;
}

export async function openResourceForm(app, mode, record = null) {
  const res = app.res;
  const meta = res.meta;
  const fields = res.formFields;
  const form = {};
  for (const f of fields) {
    const value = record ? record[f.name] : undefined;
    form[f.name] = toInputValue(value, f);
  }
  res.form = form;
  res.editing = true;
  res.editingId = record?.id ?? null;
  res.errors = {};
  res.mode = mode;
  await loadFkOptions(app, meta, fields);
}

export async function saveResource(app) {
  const res = app.res;
  res.saving = true;
  res.errors = {};
  try {
    const payload = {};
    for (const f of res.formFields) {
      const value = res.form[f.name];
      if (value === '' || value === undefined || value === null) continue;
      payload[f.name] = value;
    }
    if (res.editingId) {
      await api(`/api/v1/${res.module}/resources/${res.table}/${res.editingId}`, { method: 'PATCH', body: payload });
      app.toast(`${res.meta.label} updated`, 'success');
    } else {
      await api(`/api/v1/${res.module}/resources/${res.table}`, { method: 'POST', body: payload });
      app.toast(`${res.meta.label} created`, 'success');
    }
    res.editing = false;
    res.editingId = null;
    await refreshResource(app);
  } catch (err) {
    res.errors = err.fieldErrors ?? {};
    if (!Object.keys(res.errors).length) res.errors = { _form: err.message };
    app.toast(err.message, 'error');
  } finally {
    res.saving = false;
  }
}

export async function deleteResource(app, record) {
  if (!confirm(`Delete "${record.__label ?? record.id}"? ${app.res.meta.softDelete ? 'It will be archived and can be restored by an administrator.' : 'This cannot be undone.'}`)) return;
  try {
    await api(`/api/v1/${app.res.module}/resources/${app.res.table}/${record.id}`, { method: 'DELETE' });
    app.toast(`${app.res.meta.label} deleted`, 'success');
    app.res.detail = null;
    await refreshResource(app);
  } catch (err) {
    app.toast(err.message, 'error');
  }
}

export function cellHtml(app, record, column) {
  return displayValue(record[column.name], column);
}

/* ------------------------------- Templates ------------------------------- */

export function resourceHtml(app) {
  const res = app.res;
  if (!res?.meta) return `<div class="loading-block"><span class="spinner"></span> Loading…</div>`;
  const meta = res.meta;
  const columns = tableColumns(meta);
  return `
  <div class="page-head">
    <div class="page-head__text">
      <div class="page-head__title"><h1>${escapeHtml(meta.label)}</h1></div>
      <div class="page-head__sub">${escapeHtml(meta.perm)} · ${res.pagination.total ?? 0} record(s)${meta.readOnly ? ' · managed through its dedicated workflow' : ''}</div>
    </div>
    <div class="page-head__actions">
      ${meta.can.create ? `<button class="btn btn--primary" @click="openForm('create')">${icon('plus')} New ${escapeHtml(singular(meta.label))}</button>` : ''}
      <button class="btn" @click="refreshResource()">${icon('refresh-cw')} Refresh</button>
    </div>
  </div>

  <div class="card">
    <div class="table-toolbar">
      <div class="table-toolbar__search" style="flex:1">
        <input placeholder="Search ${escapeHtml(meta.searchFields?.join(', ') || meta.label)}…" x-model="res.q" @keydown.enter="searchResource()" />
      </div>
      <button class="btn btn--sm" @click="searchResource()">${icon('search')} Search</button>
      <span class="muted small" x-show="res.q">Filtered by “<span x-text="res.q"></span>”</span>
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr>
          <th>Record</th>
          ${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}
          <th class="right">Actions</th>
        </tr></thead>
        <tbody>
          <template x-for="record in res.rows" :key="record.id">
            <tr>
              <td><strong x-text="record.__label || record.id"></strong></td>
              ${columns.map((c) => `<td x-html="cell(record, col('${c.name}'))"></td>`).join('')}
              <td>
                <div class="table__actions">
                  <button class="btn btn--sm btn--ghost" title="View" @click="viewRecord(record)">${icon('eye')}</button>
                  ${meta.can.update ? `<button class="btn btn--sm btn--ghost" title="Edit" @click="openForm('edit', record)">${icon('pencil')}</button>` : ''}
                  ${meta.can.delete ? `<button class="btn btn--sm btn--ghost" title="Delete" @click="removeRecord(record)">${icon('trash-2')}</button>` : ''}
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div x-show="res.loading" class="loading-block"><span class="spinner"></span> Loading records…</div>
      <div x-show="!res.loading && res.rows.length === 0" class="empty">
        ${icon('inbox')}
        <div>No records found.</div>
        <div class="small mt-1" x-show="res.q">Try clearing the search filter.</div>
      </div>
    </div>
    <div class="pagination">
      <span x-text="'Page ' + res.pagination.page + ' of ' + res.pagination.totalPages + ' · ' + res.pagination.total + ' total'"></span>
      <button class="btn btn--sm" :disabled="res.pagination.page <= 1" @click="gotoPage(res.pagination.page - 1)">Previous</button>
      <button class="btn btn--sm" :disabled="res.pagination.page >= res.pagination.totalPages" @click="gotoPage(res.pagination.page + 1)">Next</button>
    </div>
  </div>

  <template x-if="res.editing">
    <div class="overlay" @click.self="closeForm()">
      <div class="modal modal--wide">
        <div class="modal__head">
          <div class="modal__title" x-text="(res.editingId ? 'Edit ' : 'New ') + singular(res.meta.label)"></div>
          <div style="flex:1"></div>
          <button class="icon-btn" @click="closeForm()">${icon('x')}</button>
        </div>
        <div class="modal__body">
          <div class="callout callout--danger mb-3" x-show="res.errors._form" x-text="res.errors._form"></div>
          <div class="form-grid">
            <template x-for="field in res.formFields" :key="field.name">
              <div class="field" :class="{ 'field--full': ['text-long','json'].includes(field.kind) }">
                <label x-text="field.label + (field.required ? ' *' : '')"></label>

                <template x-if="field.kind === 'enum'">
                  <select x-model="res.form[field.name]">
                    <option value="">Select…</option>
                    <template x-for="opt in field.enumValues" :key="opt"><option :value="opt" x-text="opt"></option></template>
                  </select>
                </template>

                <template x-if="field.kind === 'fk'">
                  <select x-model="res.form[field.name]">
                    <option value="">Select…</option>
                    <template x-for="opt in (res.options[field.name] || [])" :key="opt.id"><option :value="opt.id" x-text="opt.label"></option></template>
                  </select>
                </template>

                <template x-if="field.kind === 'boolean'">
                  <label class="checkbox"><input type="checkbox" x-model="res.form[field.name]" /> <span>Enabled</span></label>
                </template>

                <template x-if="field.kind === 'json'">
                  <textarea x-model="res.form[field.name]" rows="5" placeholder='{ "key": "value" }'></textarea>
                </template>

                <template x-if="field.kind === 'text-long'">
                  <textarea x-model="res.form[field.name]" rows="4"></textarea>
                </template>

                <template x-if="['date'].includes(field.kind)">
                  <input type="date" x-model="res.form[field.name]" />
                </template>
                <template x-if="field.kind === 'datetime'">
                  <input type="datetime-local" x-model="res.form[field.name]" />
                </template>
                <template x-if="field.kind === 'number'">
                  <input type="number" step="any" x-model="res.form[field.name]" />
                </template>
                <template x-if="['text','array'].includes(field.kind)">
                  <input type="text" x-model="res.form[field.name]" :placeholder="field.kind === 'array' ? 'Comma-separated values' : ''" />
                </template>

                <div class="field__hint" x-show="field.fk" x-text="field.fk ? 'References ' + field.fk.table + '.' + field.fk.column : ''"></div>
                <div class="field__error" x-show="res.errors[field.name]" x-text="res.errors[field.name]"></div>
              </div>
            </template>
          </div>
        </div>
        <div class="modal__foot">
          <button class="btn" @click="closeForm()">Cancel</button>
          <button class="btn btn--primary" :disabled="res.saving" @click="submitForm()"><span x-show="!res.saving">Save</span><span x-show="res.saving">Saving…</span></button>
        </div>
      </div>
    </div>
  </template>

  <template x-if="res.detail">
    <div class="drawer-overlay" @click.self="res.detail = null"></div>
  </template>
  <template x-if="res.detail">
    <aside class="drawer">
      <div class="drawer__head">
        <div class="modal__title" x-text="singular(res.meta.label) + ' details'"></div>
        <div style="flex:1"></div>
        <button class="icon-btn" @click="res.detail = null">${icon('x')}</button>
      </div>
      <div class="drawer__body">
        <dl class="kv">
          <template x-for="field in res.meta.columns" :key="field.name">
            <div style="display: contents">
              <dt x-text="field.label"></dt>
              <dd x-html="cell(res.detail, field)"></dd>
            </div>
          </template>
        </dl>
      </div>
      <div class="drawer__foot">
        <button class="btn" @click="res.detail = null">Close</button>
        <button class="btn btn--primary" x-show="res.meta.can.update" @click="openForm('edit', res.detail)">${icon('pencil')} Edit</button>
      </div>
    </aside>
  </template>
  `;
}

export { badge, formatDate, humanize };
