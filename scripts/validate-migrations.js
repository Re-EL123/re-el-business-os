#!/usr/bin/env node
/**
 * Static validation of database migrations:
 *  - files are named NNNN_description.sql and numbered contiguously from 0000
 *  - no duplicate numbers, no empty files
 *  - every statement is terminated with a semicolon
 *  - destructive statements are reported (they must be intentional and reviewed)
 * For a real apply test, run the test suite (PGlite applies every migration).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'database', 'migrations');
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const errors = [];
const warnings = [];
const seen = new Map();

for (const file of files) {
  const match = file.match(/^(\d{4})_([a-z0-9_]+)\.sql$/);
  if (!match) { errors.push(`${file}: name must match NNNN_description.sql (lowercase, underscores).`); continue; }
  const number = Number(match[1]);
  if (seen.has(number)) errors.push(`${file}: duplicate migration number ${match[1]} (also ${seen.get(number)}).`);
  seen.set(number, file);
  const sql = readFileSync(join(DIR, file), 'utf8');
  if (!sql.trim()) errors.push(`${file}: file is empty.`);
  const withoutComments = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (withoutComments && !/;\s*$/.test(withoutComments)) errors.push(`${file}: the last statement is not terminated with a semicolon.`);
  if (/\bdrop\s+table\b(?!\s+if\s+exists)/i.test(sql)) warnings.push(`${file}: contains DROP TABLE without IF EXISTS. Confirm this is intentional.`);
  if (/\btruncate\b/i.test(sql)) warnings.push(`${file}: contains TRUNCATE. Confirm this is intentional.`);
  if (/\bdelete\s+from\b/i.test(sql) && !/where/i.test(sql)) warnings.push(`${file}: contains DELETE without WHERE. Confirm this is intentional.`);
}

const numbers = [...seen.keys()].sort((a, b) => a - b);
for (let i = 0; i < numbers.length; i++) {
  if (numbers[i] !== i) { errors.push(`Missing migration number ${String(i).padStart(4, '0')}: migrations must be contiguous.`); break; }
}

console.log('');
console.log('Migration validation');
console.log('───────────────────────────────────────────────');
console.log(`Directory: database/migrations`);
console.log(`Migrations: ${files.length}`);
console.log(`Range: ${files[0] ?? '—'} → ${files[files.length - 1] ?? '—'}`);
for (const warning of warnings) console.log(`WARNING: ${warning}`);
if (errors.length) {
  console.log('');
  for (const error of errors) console.log(`FAIL: ${error}`);
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
