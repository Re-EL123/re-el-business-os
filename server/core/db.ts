import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient } from 'pg';
import { env, isProduction, isVercel } from './env.js';
import { ApiError } from './errors.js';
import type { Db, QueryResult } from './types.js';

let pool: Pool | null = null;
let testDb: Db | null = null;
const txStore = new AsyncLocalStorage<Db>();

function wrapPgClient(client: PoolClient): Db {
  const db: Db = {
    kind: 'pg',
    async query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await client.query(sql, params as any[]);
      return { rows: res.rows as T[], rowCount: res.rowCount ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
    transaction: (inner) => inner(db),
  };
  return db;
}

function getPool(): Pool {
  if (!pool) {
    const connectionString = env('DATABASE_URL');
    if (!connectionString) throw new Error('DATABASE_URL is not configured');
    pool = new Pool({
      connectionString,
      max: Number(env('DATABASE_POOL_MAX', '5')),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      ssl: env('DATABASE_SSL', '') === 'disable' || connectionString.includes('localhost') ? undefined : { rejectUnauthorized: false },
    });
    pool.on('error', (err) => console.error('[db] idle client error', err.message));
  }
  return pool;
}

const pgDb: Db = {
  kind: 'pg',
  async query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await getPool().query(sql, params as any[]);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? 0 };
  },
  async exec(sql: string): Promise<void> {
    await getPool().query(sql);
  },
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    const tx = wrapPgClient(client);
    try {
      await client.query('begin');
      const result = await fn(tx);
      await client.query('commit');
      return result;
    } catch (err) {
      try {
        await client.query('rollback');
      } catch {
        /* ignore rollback failure */
      }
      throw err;
    } finally {
      client.release();
    }
  },
};

/** Inject a database (tests). Pass null to reset. */
export function setTestDb(db: Db | null): void {
  testDb = db;
}

export function hasDatabaseConfig(): boolean {
  return Boolean(testDb || env('DATABASE_URL') || (!isVercel() && !isProduction()));
}

/**
 * Resolve the active database connection.
 * - Test database if injected
 * - PostgreSQL via DATABASE_URL (Supabase connection string / pooler) in production
 * - PGlite (local PostgreSQL WASM) for local development when DATABASE_URL is absent
 */
export async function getDb(): Promise<Db> {
  const tx = txStore.getStore();
  if (tx) return tx;
  if (testDb) return testDb;
  if (env('DATABASE_URL')) return pgDb;
  if (isVercel() || isProduction()) {
    throw new ApiError(503, 'DATABASE_NOT_CONFIGURED', 'The database is not configured. Set DATABASE_URL and run the migrations.');
  }
  // Dynamically resolved so serverless bundlers do not include the local PGlite engine.
  const modulePath = ['./local-db'].join('');
  const mod = (await import(/* @vite-ignore */ modulePath)) as typeof import('./local-db.js');
  return mod.getLocalDb();
}

/** Run a function inside a database transaction. Nested calls reuse the active transaction. */
export async function withTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  const existing = txStore.getStore();
  if (existing) return fn(existing);
  const db = await getDb();
  return db.transaction((tx) => txStore.run(tx, () => fn(tx)));
}

export async function query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
  const db = await getDb();
  return db.query<T>(sql, params);
}

export async function rows<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await query<T>(sql, params)).rows;
}

export async function row<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
  const res = await query<T>(sql, params);
  return res.rows[0] ?? null;
}

export async function exec(sql: string, params: unknown[] = []): Promise<number> {
  const db = await getDb();
  const res = await db.query(sql, params);
  return res.rowCount;
}

/** Small helper for parameter placeholders: returns $n and pushes the value. */
export class Params {
  values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/** Reset the pg pool (tests / graceful shutdown). */
export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
