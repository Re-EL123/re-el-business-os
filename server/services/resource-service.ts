import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import type { AuthContext } from '../core/types.js';
import type { Ctx } from '../core/http.js';
import { tableConfig, LABEL_COLUMNS, SOFT_DELETE_TABLES, type TableConfig } from '../resources/registry.js';

export interface ColumnMeta {
  name: string;
  label: string;
  type: string;
  nullable: boolean;
  hasDefault: boolean;
  isPrimary: boolean;
  enumValues: string[];
  fk: { table: string; column: string } | null;
  computed?: boolean;
}

export interface ResourceMeta {
  resource: string;
  table: string;
  module: string;
  label: string;
  perm: string;
  columns: ColumnMeta[];
  searchFields: string[];
  can: { read: boolean; create: boolean; update: boolean; delete: boolean };
  readOnly: boolean;
  softDelete: boolean;
}

interface RawMeta {
  columns: ColumnMeta[];
  primaryKeys: string[];
  fkMap: Record<string, { table: string; column: string }>;
  enumMap: Record<string, string[]>;
  createdAt: number;
}

const metaCache = new Map<string, RawMeta>();
const META_TTL = 5 * 60 * 1000;

export function humanise(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/\b(id|url|vat|seo|r2|ip|mrr|utm)\b/gi, (m) => m.toUpperCase())
    .replace(/^\w/, (m) => m.toUpperCase());
}

function parseEnums(defs: string[]): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const def of defs) {
    const re = /\(\(?(\w+) = ANY \(ARRAY\[(.*?)\]\)\)?\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(def))) {
      const col = m[1];
      const vals = [...m[2].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'"));
      if (vals.length > 0) map[col] = vals;
    }
  }
  return map;
}

async function loadRawMeta(table: string): Promise<RawMeta> {
  const cached = metaCache.get(table);
  if (cached && Date.now() - cached.createdAt < META_TTL) return cached;

  const cols = await rows<any>(
    `select column_name, data_type, udt_name, is_nullable, column_default
     from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`,
    [table],
  );
  if (cols.length === 0) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');

  const pkRows = await rows<any>(
    `select a.attname as col
     from pg_index i
     join pg_class c on c.oid = i.indrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
     where i.indisprimary and n.nspname = 'public' and c.relname = $1`,
    [table],
  );
  const primaryKeys = pkRows.map((r) => r.col as string);

  const fkRows = await rows<any>(
    `select a1.attname as col, c2.relname as ref_table, a2.attname as ref_column
     from pg_constraint con
     join pg_class c1 on c1.oid = con.conrelid
     join pg_namespace n1 on n1.oid = c1.relnamespace
     join pg_class c2 on c2.oid = con.confrelid
     join pg_attribute a1 on a1.attrelid = con.conrelid and a1.attnum = con.conkey[1]
     join pg_attribute a2 on a2.attrelid = con.confrelid and a2.attnum = con.confkey[1]
     where con.contype = 'f' and n1.nspname = 'public' and c1.relname = $1`,
    [table],
  );
  const fkMap: Record<string, { table: string; column: string }> = {};
  for (const r of fkRows) fkMap[r.col] = { table: r.ref_table, column: r.ref_column };

  const checks = await rows<any>(
    `select pg_get_constraintdef(con.oid) as def
     from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
     where con.contype = 'c' and n.nspname = 'public' and c.relname = $1`,
    [table],
  );
  const enumMap = parseEnums(checks.map((r) => r.def as string));

  const columns: ColumnMeta[] = cols.map((c) => {
    const fk = fkMap[c.column_name] ?? null;
    return {
      name: c.column_name,
      label: humanise(c.column_name),
      type: c.data_type,
      nullable: c.is_nullable === 'YES',
      hasDefault: c.column_default !== null && c.column_default !== undefined,
      isPrimary: primaryKeys.includes(c.column_name),
      enumValues: enumMap[c.column_name] ?? [],
      fk,
      computed: fk !== null && !(tableConfig(table)?.labelField === c.column_name),
    };
  });

  const raw: RawMeta = { columns, primaryKeys, fkMap, enumMap, createdAt: Date.now() };
  metaCache.set(table, raw);
  return raw;
}

export function clearMetaCache(): void {
  metaCache.clear();
}

export function can(meta: { perm: string }, action: 'read' | 'create' | 'update' | 'delete', auth: AuthContext): boolean {
  return hasPermission(auth, `${meta.perm}.${action}`);
}

function resolveConfig(table: string): TableConfig {
  const cfg = tableConfig(table);
  if (!cfg) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  return cfg;
}

function effectiveReadOnly(cfg: TableConfig): boolean {
  return Boolean(cfg.readOnly);
}

export async function getResourceMeta(table: string, auth: AuthContext, moduleKey?: string): Promise<ResourceMeta> {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  const raw = await loadRawMeta(table);
  const colNames = new Set(raw.columns.map((c) => c.name));
  const searchFields = (cfg.searchFields ?? raw.columns.filter((c) => ['text', 'character varying'].includes(c.type)).slice(0, 4).map((c) => c.name)).filter((f) => colNames.has(f));
  const isReadOnly = effectiveReadOnly(cfg);
  return {
    resource: table,
    table,
    module: cfg.module,
    label: cfg.label ?? humanise(table),
    perm: cfg.perm,
    columns: raw.columns.map((c) => ({ ...c, computed: c.fk !== null && c.isPrimary === false })),
    searchFields,
    can: {
      read: can(cfg, 'read', auth),
      create: !isReadOnly && !cfg.noCreate && can(cfg, 'create', auth),
      update: !isReadOnly && can(cfg, 'update', auth),
      delete: !isReadOnly && !cfg.noDelete && can(cfg, 'delete', auth),
    },
    readOnly: isReadOnly,
    softDelete: Boolean(cfg.softDelete || SOFT_DELETE_TABLES.has(table)),
  };
}

function labelSql(table: string, cfg: TableConfig, raw: RawMeta, alias = 't'): string {
  const cols = new Set(raw.columns.map((c) => c.name));
  if (cfg.labelTemplate) {
    const parts = cfg.labelTemplate.split(/\{(\w+)\}/g).map((part, i) => {
      if (i % 2 === 1) return cols.has(part) ? `coalesce(${alias}.${part}::text, '')` : "''";
      return `'${part.replace(/'/g, "''")}'`;
    });
    return `trim(concat(${parts.join(', ')}))`;
  }
  for (const c of [cfg.labelField, ...LABEL_COLUMNS]) {
    if (c && cols.has(c)) return `coalesce(${alias}.${c}::text, ${alias}.${raw.primaryKeys[0] ?? 'id'}::text)`;
  }
  return `${alias}.${raw.primaryKeys[0] ?? 'id'}::text`;
}

function assertPerm(cfg: TableConfig, action: 'read' | 'create' | 'update' | 'delete', auth: AuthContext): void {
  if (!can(cfg, action, auth)) {
    throw ApiError.forbidden(`You do not have permission to ${action} ${cfg.label ?? cfg.table} (requires ${cfg.perm}.${action}).`);
  }
}

function scopeCondition(cfg: TableConfig, raw: RawMeta, auth: AuthContext, params: unknown[], alias = 't'): string | null {
  if (!cfg.scope) return null;
  const cols = new Set(raw.columns.map((c) => c.name));
  const ownerCol = cols.has('user_id') ? 'user_id' : cols.has('profile_id') ? 'profile_id' : null;
  if (!ownerCol) return null;
  params.push(auth.userId);
  const own = `${alias}.${ownerCol} = $${params.length}`;
  if (cfg.scope === 'own') return own;
  if (cfg.scope === 'own_or_shared' && cols.has('is_shared')) return `(${own} or ${alias}.is_shared = true)`;
  if (cfg.scope === 'staff_or_own') {
    if (hasPermission(auth, `${cfg.perm}.update`) || hasPermission(auth, '*')) return null;
    return own;
  }
  return own;
}

interface WhereResult {
  sql: string;
  values: unknown[];
}

async function buildWhere(table: string, cfg: TableConfig, raw: RawMeta, auth: AuthContext, queryParams: Record<string, string>, opts: { includeDeleted?: boolean; qOverride?: string } = {}): Promise<WhereResult> {
  const cols = new Map(raw.columns.map((c) => [c.name, c]));
  const clauses: string[] = [];
  const values: unknown[] = [];
  const alias = 't';

  const scope = scopeCondition(cfg, raw, auth, values, alias);
  if (scope) clauses.push(scope);

  if (SOFT_DELETE_TABLES.has(table) && !opts.includeDeleted && !queryParams.include_deleted) {
    clauses.push(`${alias}.deleted_at is null`);
  }

  const reserved = new Set(['page', 'limit', 'offset', 'q', 'search', 'sort', 'order', 'include_deleted', 'format', 'view', 'fields']);
  const search = opts.qOverride ?? queryParams.q ?? queryParams.search;
  if (search && search.trim()) {
    const fields = (cfg.searchFields ?? raw.columns.filter((c) => ['text', 'character varying'].includes(c.type)).slice(0, 3).map((c) => c.name)).filter((f) => cols.has(f));
    if (fields.length > 0) {
      values.push(`%${search.trim().replace(/[%_]/g, (m) => `\\${m}`)}%`);
      const p = `$${values.length}`;
      clauses.push(`(${fields.map((f) => `${alias}.${f}::text ilike ${p} escape '\\'`).join(' or ')})`);
    }
  }

  for (const [key, rawVal] of Object.entries(queryParams)) {
    if (reserved.has(key)) continue;
    let col = key;
    let op: string | null = null;
    const m = key.match(/^(.+)__(gte|lte|gt|lt|neq|ilike|in)$/);
    if (m) {
      col = m[1];
      op = m[2];
    }
    if (!cols.has(col)) continue;
    const value = typeof rawVal === 'string' ? rawVal : String(rawVal);
    if (value === '') continue;
    if (value === 'null' && !op) {
      clauses.push(`${alias}.${col} is null`);
      continue;
    }
    if (op === 'in') {
      const list = value.split(',').map((v) => v.trim()).filter(Boolean);
      if (list.length === 0) continue;
      values.push(list);
      clauses.push(`${alias}.${col} = any($${values.length})`);
      continue;
    }
    if (op === 'gte') { values.push(value); clauses.push(`${alias}.${col} >= $${values.length}`); continue; }
    if (op === 'lte') { values.push(value); clauses.push(`${alias}.${col} <= $${values.length}`); continue; }
    if (op === 'gt') { values.push(value); clauses.push(`${alias}.${col} > $${values.length}`); continue; }
    if (op === 'lt') { values.push(value); clauses.push(`${alias}.${col} < $${values.length}`); continue; }
    if (op === 'neq') { values.push(value); clauses.push(`${alias}.${col} <> $${values.length}`); continue; }
    if (op === 'ilike') { values.push(`%${value}%`); clauses.push(`${alias}.${col}::text ilike $${values.length}`); continue; }
    if (value.includes(',') && (cols.get(col)?.type === 'text' || cols.get(col)?.type === 'character varying')) {
      const list = value.split(',').map((v) => v.trim()).filter(Boolean);
      values.push(list);
      clauses.push(`${alias}.${col} = any($${values.length})`);
      continue;
    }
    if (col === 'id' && !/^[0-9a-f-]{36}$/i.test(value) && !raw.primaryKeys.includes('id')) continue;
    values.push(value);
    clauses.push(`${alias}.${col} = $${values.length}`);
  }

  return { sql: clauses.length ? `where ${clauses.join(' and ')}` : '', values };
}

function sanitiseRow(table: string, raw: RawMeta, input: Record<string, unknown>, mode: 'create' | 'update', cfg: TableConfig, auth: AuthContext): Record<string, unknown> {
  const cols = new Map(raw.columns.map((c) => [c.name, c]));
  const protectedSet = new Set([...['id', 'created_at', 'updated_at', 'created_by'], ...(cfg.protectedFields ?? [])]);
  const out: Record<string, unknown> = {};
  const errors: Array<{ field: string; message: string }> = [];

  for (const [key, value] of Object.entries(input)) {
    if (protectedSet.has(key)) continue;
    const col = cols.get(key);
    if (!col) continue;
    out[key] = coerce(col, value, errors);
  }

  if (mode === 'create') {
    for (const col of raw.columns) {
      if (col.isPrimary) continue;
      if (['created_at', 'updated_at', 'created_by'].includes(col.name)) continue;
      if (!col.nullable && !col.hasDefault && out[col.name] === undefined) {
        errors.push({ field: col.name, message: `${col.label} is required.` });
      }
    }
    if (cols.has('created_by') && !(cfg.label === 'Notifications' || table === 'audit_logs')) out.created_by = auth.userId;
    if (cfg.scope && cols.has('user_id')) out.user_id = auth.userId;
    if (table === 'notifications') out.user_id = auth.userId;
    if (table === 'saved_views' && cols.has('user_id')) out.user_id = auth.userId;
  }

  if (errors.length > 0) throw ApiError.validation('Please correct the highlighted fields.', errors);
  return out;
}

function coerce(col: ColumnMeta, value: unknown, errors: Array<{ field: string; message: string }>): unknown {
  if (value === undefined) return undefined;
  if (value === null) {
    if (!col.nullable) errors.push({ field: col.name, message: `${col.label} cannot be empty.` });
    return null;
  }
  const t = col.type;
  if (value === '' && !['text'].includes(t)) {
    if (!col.nullable) {
      errors.push({ field: col.name, message: `${col.label} cannot be empty.` });
      return null;
    }
    return null;
  }
  if (['numeric', 'integer', 'bigint', 'smallint'].includes(col.type) || ['numeric', 'int4', 'int8', 'int2', 'float8'].includes((col as any).udt_name)) {
    const n = Number(value);
    if (!Number.isFinite(n)) {
      errors.push({ field: col.name, message: `${col.label} must be a number.` });
      return value;
    }
    return n;
  }
  if (t === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (['true', '1', 'yes', 'on'].includes(String(value).toLowerCase())) return true;
    if (['false', '0', 'no', 'off'].includes(String(value).toLowerCase())) return false;
    errors.push({ field: col.name, message: `${col.label} must be true or false.` });
    return value;
  }
  if (t === 'jsonb' || t === 'json') {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        errors.push({ field: col.name, message: `${col.label} must be valid JSON.` });
        return null;
      }
    }
    return value;
  }
  if (t === 'ARRAY') {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return value.split(',').map((s) => s.trim()).filter(Boolean);
    return [value];
  }
  if (col.enumValues.length > 0 && typeof value === 'string') {
    // Enum checks that include extra logic (ranges) are harmless; only validate when value isn't in the parsed list and type is text.
    if (!col.enumValues.includes(value)) {
      errors.push({ field: col.name, message: `${col.label} must be one of: ${col.enumValues.join(', ')}.` });
    }
    return value;
  }
  return value;
}

function isUuid(v: unknown): boolean {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function pkWhere(raw: RawMeta, idValue: string | Record<string, string>, values: unknown[]): string {
  if (raw.primaryKeys.length === 0) throw ApiError.badRequest('RESOURCE_NO_PRIMARY_KEY', 'This resource does not support direct record access.');
  if (raw.primaryKeys.length === 1) {
    const pk = raw.primaryKeys[0];
    const col = raw.columns.find((c) => c.name === pk)!;
    values.push(col.type === 'uuid' ? idValue : idValue);
    return `t.${pk} = $${values.length}`;
  }
  throw ApiError.badRequest('COMPOSITE_KEY', 'Composite-key resources are managed through their parent record.');
}

export async function listResource(table: string, auth: AuthContext, queryParams: Record<string, string>, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  assertPerm(cfg, 'read', auth);
  const raw = await loadRawMeta(table);

  const page = Math.max(1, parseInt(queryParams.page ?? '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(queryParams.limit ?? '25', 10) || 25));
  const offset = (page - 1) * limit;

  const where = await buildWhere(table, cfg, raw, auth, queryParams);
  const colNames = new Set(raw.columns.map((c) => c.name));
  const pk = raw.primaryKeys[0] ?? 'id';

  let sortCol = cfg.orderBy ?? (colNames.has('created_at') ? 'created_at' : pk);
  let sortDir = 'desc';
  const sortParam = queryParams.sort;
  if (sortParam) {
    const desc = sortParam.startsWith('-');
    const candidate = desc ? sortParam.slice(1) : sortParam;
    if (colNames.has(candidate)) {
      sortCol = candidate;
      sortDir = queryParams.order === 'asc' || queryParams.order === 'desc' ? queryParams.order : (desc ? 'desc' : 'asc');
    }
  } else if (queryParams.order === 'asc' || queryParams.order === 'desc') {
    sortDir = queryParams.order;
  }

  const labelExpr = labelSql(table, cfg, raw);
  const selectExtra = colNames.has('id') ? '' : '';
  const countRes = await row<{ count: number }>(`select count(*)::int as count from public.${table} t ${where.sql}`, where.values);
  const total = countRes?.count ?? 0;

  const listValues = [...where.values, limit, offset];
  const data = await rows<any>(
    `select t.*, ${labelExpr} as __label ${selectExtra} from public.${table} t ${where.sql} order by t.${sortCol} ${sortDir} nulls last, t.${pk} asc limit $${listValues.length - 1} offset $${listValues.length}`,
    listValues,
  );

  return {
    data,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    resource: table,
    meta: { label: cfg.label, labelField: cfg.labelTemplate ?? cfg.labelField ?? null },
  };
}

export async function getResource(table: string, auth: AuthContext, id: string, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  assertPerm(cfg, 'read', auth);
  const raw = await loadRawMeta(table);
  const values: unknown[] = [];
  const pk = pkWhere(raw, id, values);
  const scope = scopeCondition(cfg, raw, auth, values, 't');
  const includeDeleted = !SOFT_DELETE_TABLES.has(table);
  const record = await row<any>(
    `select t.*, ${labelSql(table, cfg, raw)} as __label from public.${table} t where ${pk} ${scope ? `and ${scope}` : ''} ${includeDeleted ? '' : 'and t.deleted_at is null'}`,
    values,
  );
  if (!record) throw ApiError.notFound(cfg.label ?? 'Record');
  return record;
}

function emitEvent(c: Ctx | undefined, trigger: 'record_created' | 'record_updated' | 'record_deleted', table: string, record: any, before: any, auth: AuthContext) {
  if (!c) return;
  // Dynamic import avoids a circular dependency between resource service and automation engine.
  import('./automation-engine.js')
    .then((mod) => mod.dispatchRecordEvent({ trigger, table, record, before, auth, c }))
    .catch((err) => console.error('[automation] dispatch failed', (err as Error).message));
}

export async function createResource(table: string, auth: AuthContext, input: Record<string, unknown>, c?: Ctx, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  if (effectiveReadOnly(cfg)) throw ApiError.badRequest('RESOURCE_READ_ONLY', `${cfg.label} are managed through their dedicated workflow and cannot be created directly.`);
  assertPerm(cfg, 'create', auth);
  const raw = await loadRawMeta(table);
  const data = sanitiseRow(table, raw, input, 'create', cfg, auth);

  const keys = Object.keys(data);
  const values = Object.values(data);
  let created: any;
  if (keys.length === 0) {
    created = await row<any>(`insert into public.${table} default values returning *`);
  } else {
    const placeholders = keys.map((k) => {
      const col = raw.columns.find((cc) => cc.name === k)!;
      if (col.type === 'jsonb' || col.type === 'json') return `$${keys.indexOf(k) + 1}::jsonb`;
      return `$${keys.indexOf(k) + 1}`;
    });
    created = await row<any>(`insert into public.${table} (${keys.join(', ')}) values (${placeholders.join(', ')}) returning *`, values);
  }
  const full = created ? { ...created, __label: await fetchLabel(table, cfg, raw, created) } : created;
  await writeAudit(c, {
    action: `${cfg.module}.${table}.create`, entityType: table, entityId: created?.id ?? null, module: cfg.module,
    summary: `Created ${cfg.label} ${full?.__label ?? ''}`.trim(), after: created,
  });
  emitEvent(c, 'record_created', table, created, null, auth);
  return full;
}

async function fetchLabel(table: string, cfg: TableConfig, raw: RawMeta, record: any): Promise<string> {
  if (!record) return '';
  if (raw.primaryKeys.length === 1) {
    try {
      const values: unknown[] = [];
      const pk = pkWhere(raw, record[raw.primaryKeys[0]], values);
      const r = await row<{ label: string }>(`select ${labelSql(table, cfg, raw)} as label from public.${table} t where ${pk}`, values);
      return r?.label ?? '';
    } catch {
      return String(record.id ?? '');
    }
  }
  return String(record.id ?? '');
}

export async function updateResource(table: string, auth: AuthContext, id: string, input: Record<string, unknown>, c?: Ctx, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  if (effectiveReadOnly(cfg)) throw ApiError.badRequest('RESOURCE_READ_ONLY', `${cfg.label} are managed through their dedicated workflow and cannot be edited directly.`);
  assertPerm(cfg, 'update', auth);
  const raw = await loadRawMeta(table);
  const before = await getResource(table, auth, id, moduleKey);
  const data = sanitiseRow(table, raw, input, 'update', cfg, auth);
  const keys = Object.keys(data);
  if (keys.length === 0) return before;

  const values: unknown[] = [];
  const sets = keys.map((k, i) => {
    const col = raw.columns.find((cc) => cc.name === k)!;
    values.push(data[k]);
    return `${k} = $${i + 1}${col.type === 'jsonb' || col.type === 'json' ? '::jsonb' : ''}`;
  });
  const pk = pkWhere(raw, id, values);
  const scope = scopeCondition(cfg, raw, auth, values, 't');
  const updated = await row<any>(
    `update public.${table} t set ${sets.join(', ')} where ${pk} ${scope ? `and ${scope}` : ''} returning t.*`,
    values,
  );
  if (!updated) throw ApiError.notFound(cfg.label ?? 'Record');
  const full = { ...updated, __label: await fetchLabel(table, cfg, raw, updated) };
  await writeAudit(c, {
    action: `${cfg.module}.${table}.update`, entityType: table, entityId: updated.id ?? id, module: cfg.module,
    summary: `Updated ${cfg.label} ${full.__label}`.trim(), before, after: updated,
  });
  emitEvent(c, 'record_updated', table, updated, before, auth);
  return full;
}

export async function deleteResource(table: string, auth: AuthContext, id: string, c?: Ctx, opts: { hard?: boolean } = {}, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  if (effectiveReadOnly(cfg)) throw ApiError.badRequest('RESOURCE_READ_ONLY', `${cfg.label} cannot be deleted directly.`);
  if (cfg.noDelete) throw ApiError.badRequest('DELETE_NOT_ALLOWED', `${cfg.label} cannot be deleted.`);
  assertPerm(cfg, 'delete', auth);
  const raw = await loadRawMeta(table);
  const before = await getResource(table, auth, id, moduleKey);
  const values: unknown[] = [];
  const pk = pkWhere(raw, id, values);
  const scope = scopeCondition(cfg, raw, auth, values, 't');
  const soft = SOFT_DELETE_TABLES.has(table) && !opts.hard;

  if (soft) {
    const updated = await row<any>(`update public.${table} t set deleted_at = now() where ${pk} ${scope ? `and ${scope}` : ''} returning t.*`, values);
    if (!updated) throw ApiError.notFound(cfg.label ?? 'Record');
  } else {
    const deleted = await row<any>(`delete from public.${table} t where ${pk} ${scope ? `and ${scope}` : ''} returning t.*`, values);
    if (!deleted) throw ApiError.notFound(cfg.label ?? 'Record');
  }
  await writeAudit(c, {
    action: `${cfg.module}.${table}.delete`, entityType: table, entityId: id, module: cfg.module,
    summary: `${soft ? 'Archived' : 'Deleted'} ${cfg.label} ${before.__label ?? ''}`.trim(), before,
  });
  emitEvent(c, 'record_deleted', table, before, before, auth);
  return { id, deleted: true, soft };
}

export async function resourceOptions(table: string, auth: AuthContext, params: { q?: string; limit?: number; ids?: string[]; filters?: Record<string, string> }, moduleKey?: string) {
  const cfg = resolveConfig(table);
  if (moduleKey && cfg.module !== moduleKey) throw ApiError.notFound(`Resource "${table}"`, 'RESOURCE_NOT_FOUND');
  assertPerm(cfg, 'read', auth);
  const raw = await loadRawMeta(table);
  const limit = Math.min(100, Math.max(1, params.limit ?? 50));
  const values: unknown[] = [];
  const clauses: string[] = [];
  const scope = scopeCondition(cfg, raw, auth, values, 't');
  if (scope) clauses.push(scope);
  if (SOFT_DELETE_TABLES.has(table)) clauses.push('t.deleted_at is null');
  const pkCol = raw.columns.find((c) => c.name === (raw.primaryKeys[0] ?? 'id'));
  if (params.ids && params.ids.length > 0) {
    values.push(params.ids);
    clauses.push(`t.${pkCol?.name ?? 'id'} = any($${values.length})`);
  }
  if (params.q && params.q.trim()) {
    const fields = (cfg.searchFields ?? raw.columns.filter((c) => ['text', 'character varying'].includes(c.type)).slice(0, 3).map((c) => c.name)).filter((f) => raw.columns.some((c) => c.name === f));
    const labelCols = fields.length ? fields : [cfg.labelField, ...LABEL_COLUMNS].filter((f): f is string => Boolean(f) && raw.columns.some((c) => c.name === f));
    if (labelCols.length) {
      values.push(`%${params.q.trim()}%`);
      clauses.push(`(${labelCols.map((f) => `t.${f}::text ilike $${values.length}`).join(' or ')})`);
    }
  }
  for (const [k, v] of Object.entries(params.filters ?? {})) {
    if (!raw.columns.some((c) => c.name === k) || v === '' || v === undefined) continue;
    values.push(v);
    clauses.push(`t.${k} = $${values.length}`);
  }
  const labelExpr = labelSql(table, cfg, raw);
  const where = clauses.length ? `where ${clauses.join(' and ')}` : '';
  values.push(limit);
  const list = await rows<any>(`select t.${pkCol?.name ?? 'id'} as value, ${labelExpr} as label from public.${table} t ${where} order by label asc limit $${values.length}`, values);
  return list;
}

/** Small helper used by other services to insert child rows with created_by and return them. */
export async function insertRow<T = any>(table: string, data: Record<string, unknown>, auth?: AuthContext): Promise<T> {
  const keys = Object.keys(data);
  const values = Object.values(data);
  const placeholders = keys.map((k, i) => (data[k] !== null && typeof data[k] === 'object' && !Array.isArray(data[k]) ? `$${i + 1}::jsonb` : `$${i + 1}`));
  const r = await row<T>(`insert into public.${table} (${keys.join(', ')}) values (${placeholders.join(', ')}) returning *`, values);
  return r as T;
}

export async function updateRow<T = any>(table: string, id: string, data: Record<string, unknown>, idCol = 'id'): Promise<T | null> {
  const keys = Object.keys(data);
  if (keys.length === 0) return null;
  const values: unknown[] = [];
  const sets = keys.map((k, i) => {
    values.push(data[k]);
    return `${k} = $${i + 1}${data[k] !== null && typeof data[k] === 'object' && !Array.isArray(data[k]) ? '::jsonb' : ''}`;
  });
  values.push(id);
  return row<T>(`update public.${table} set ${sets.join(', ')} where ${idCol} = $${values.length} returning *`, values);
}

export { withTransaction };
