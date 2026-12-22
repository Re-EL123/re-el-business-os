#!/usr/bin/env node
/**
 * Apply the SQL migrations to a PostgreSQL database (Supabase, Neon, or any Postgres).
 *
 *   DATABASE_URL="postgresql://…" node scripts/apply-migrations.mjs
 *
 * - Creates the `schema_migrations` ledger if missing.
 * - Applies pending files in order, each inside its own transaction.
 * - Re-running is safe: applied migrations are skipped.
 * - Never prints the connection string.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required (connection string to the target PostgreSQL database).');
  process.exit(1);
}

const dir = path.join(process.cwd(), 'database', 'migrations');
const client = new Client({
  connectionString: url,
  ssl: process.env.DATABASE_SSL === 'disable' ? undefined : { rejectUnauthorized: false },
});

await client.connect();
let applied = 0;
let skipped = 0;
try {
  await client.query(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now()
  )`);
  const existing = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error('No migration files found in database/migrations.');

  for (const file of files) {
    if (existing.has(file)) {
      skipped++;
      continue;
    }
    const sql = await readFile(path.join(dir, file), 'utf8');
    process.stdout.write(`Applying ${file} … `);
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [file]);
      await client.query('commit');
      console.log('ok');
      applied++;
    } catch (err) {
      await client.query('rollback').catch(() => {});
      console.log('FAILED');
      throw new Error(`${file}: ${err.message}`);
    }
  }
  console.log(`\nMigrations: ${applied} applied, ${skipped} already present, ${files.length} total.`);
} finally {
  await client.end();
}
