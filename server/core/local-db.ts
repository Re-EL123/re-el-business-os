import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Db, QueryResult } from './types.js';

/**
 * Local development / test database powered by PGlite (real PostgreSQL compiled to WASM).
 * This module is only loaded lazily when DATABASE_URL is not configured and we are not on Vercel.
 */

let instance: PGlite | null = null;
let initPromise: Promise<PGlite> | null = null;

function wrap(pg: PGlite): Db {
  return {
    kind: 'pglite',
    async query<T = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res: any = await pg.query(sql, params as any[]);
      return { rows: (res.rows ?? []) as T[], rowCount: res.affectedRows ?? res.rowCount ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await pg.exec(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      let result!: T;
      await pg.transaction(async (tx: any) => {
        const txDb: Db = {
          kind: 'pglite',
          async query<R = any>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
            const res: any = await tx.query(sql, params as any[]);
            return { rows: (res.rows ?? []) as R[], rowCount: res.affectedRows ?? res.rowCount ?? 0 };
          },
          async exec(sql: string) {
            await tx.exec(sql);
          },
          transaction: (inner) => inner(txDb),
        };
        result = await fn(txDb);
      });
      return result;
    },
  };
}

async function applyMigrations(pg: PGlite): Promise<void> {
  const root = process.cwd();
  const migrationsDir = path.join(root, 'database', 'migrations');
  const seedPath = path.join(root, 'database', 'seeds', 'dev_seed.sql');

  await pg.exec(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now()
  );`);

  const applied = new Set<string>(
    (await pg.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name),
  );

  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(migrationsDir, file), 'utf8');
    try {
      await pg.exec(sql);
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
    await pg.query('insert into schema_migrations (name) values ($1) on conflict do nothing', [file]);
  }

  const shouldSeed = process.env.DEV_SEED !== '0' && process.env.PGLITE_MEMORY !== '1';
  if (shouldSeed && existsSync(seedPath) && !applied.has('dev_seed.sql')) {
    const sql = await readFile(seedPath, 'utf8');
    try {
      await pg.exec(sql);
      await pg.query("insert into schema_migrations (name) values ('dev_seed.sql') on conflict do nothing");
    } catch (err) {
      console.warn(`[local-db] dev seed skipped: ${(err as Error).message}`);
    }
  }
}

export async function getLocalDb(): Promise<Db> {
  if (instance) return wrap(instance);
  if (!initPromise) {
    initPromise = (async () => {
      const memory = process.env.PGLITE_MEMORY === '1' || process.env.NODE_ENV === 'test';
      let pg: PGlite;
      if (memory) {
        pg = new PGlite();
      } else {
        const dataDir = process.env.PGLITE_DATA_DIR || path.join(process.cwd(), '.data', 'pglite');
        await mkdir(dataDir, { recursive: true });
        pg = new PGlite(dataDir);
      }
      await pg.waitReady;
      await applyMigrations(pg);
      return pg;
    })();
  }
  instance = await initPromise;
  return wrap(instance);
}

/** Create an isolated in-memory database and apply all migrations + optional seed. Used by tests. */
export async function createEphemeralDb(options: { seed?: boolean } = {}): Promise<Db> {
  const pg = new PGlite();
  await pg.waitReady;
  const root = process.cwd();
  const migrationsDir = path.join(root, 'database', 'migrations');
  await pg.exec(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());`);
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(path.join(migrationsDir, file), 'utf8');
    try {
      await pg.exec(sql);
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
    await pg.query('insert into schema_migrations (name) values ($1)', [file]);
  }
  if (options.seed) {
    const seedPath = path.join(root, 'database', 'seeds', 'dev_seed.sql');
    if (existsSync(seedPath)) {
      const sql = await readFile(seedPath, 'utf8');
      await pg.exec(sql);
    }
  }
  return wrap(pg);
}

/** Reset module state (tests). */
export function resetLocalDb(): void {
  instance = null;
  initPromise = null;
}
