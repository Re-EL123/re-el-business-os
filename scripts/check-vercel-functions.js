#!/usr/bin/env node
/**
 * Enforces the Vercel Hobby plan serverless-function limit:
 * at most 12 functions, defined by top-level files in api/ only.
 * Exits non-zero when the limit is exceeded or an unexpected entry point exists.
 */
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const API_DIR = join(ROOT, 'api');
const MAX_FUNCTIONS = 12;
const EXPECTED = [
  'auth', 'crm', 'sales', 'outreach', 'projects', 'finance', 'marketing',
  'operations', 'communications', 'ai', 'automation', 'system',
];

const problems = [];
const warnings = [];
let entries = [];
try {
  entries = readdirSync(API_DIR);
} catch {
  problems.push('The api/ directory does not exist.');
}

const functions = [];
const others = [];
for (const entry of entries) {
  const full = join(API_DIR, entry);
  const stat = statSync(full);
  if (stat.isDirectory()) {
    problems.push(`api/${entry} is a directory. Only top-level files are allowed in api/ (Vercel would count nested files as extra functions).`);
  } else if (/\.(ts|js|mjs|cjs)$/.test(entry)) {
    functions.push(entry.replace(/\.(ts|js|mjs|cjs)$/, ''));
  } else {
    others.push(entry);
  }
}

if (others.length) problems.push(`Unexpected files in api/: ${others.join(', ')}. Only the 12 function entry points are allowed.`);
if (functions.length > MAX_FUNCTIONS) problems.push(`${functions.length} serverless functions found, which exceeds the Vercel Hobby limit of ${MAX_FUNCTIONS}.`);
if (functions.length < MAX_FUNCTIONS) warnings.push(`Only ${functions.length}/${MAX_FUNCTIONS} expected functions exist.`);

const missing = EXPECTED.filter((name) => !functions.includes(name));
const unexpected = functions.filter((name) => !EXPECTED.includes(name));
if (missing.length) problems.push(`Missing expected function(s): ${missing.join(', ')}.`);
if (unexpected.length) problems.push(`Unexpected function(s): ${unexpected.join(', ')}.`);

// Each function must be a thin entry point (no business logic) and export a default handler.
for (const name of functions) {
  const source = readFileSync(join(API_DIR, `${name}.ts`), 'utf8');
  if (!/export default/.test(source)) problems.push(`api/${name}.ts does not export a default handler.`);
  if (source.split('\n').length > 30) warnings.push(`api/${name}.ts is longer than 30 lines. Keep business logic in server/.`);
  if (!/createFunctionApp\('([a-z]+)'\)/.test(source)) warnings.push(`api/${name}.ts does not use the shared createFunctionApp() factory.`);
}

// Mounted modules without their own function must be served by system.
const systemSource = readFileSync(join(API_DIR, 'system.ts'), 'utf8');
if (!systemSource.includes("createFunctionApp('system')")) problems.push('api/system.ts must use createFunctionApp(\'system\').');
for (const module of ['documents', 'hr', 'knowledge']) {
  if (!readFileSync(join(ROOT, 'vercel.json'), 'utf8').includes(`/api/v1/${module}/:path*`)) {
    problems.push(`vercel.json is missing the rewrite for /api/v1/${module} (served by the system function).`);
  }
}

console.log('');
console.log('Vercel serverless function check');
console.log('───────────────────────────────────────────────');
console.log(`api/ entry points: ${functions.length} / ${MAX_FUNCTIONS} allowed (Vercel Hobby)`);
for (const name of functions.sort()) console.log(`  • api/${name}.ts`);
console.log(`Top-level api/ sub-directories: ${entries.filter((x) => statSync(join(API_DIR, x)).isDirectory()).length}`);
console.log(`Mounted modules without their own function: documents, hr, knowledge → api/system.ts`);
for (const warning of warnings) console.log(`WARNING: ${warning}`);
if (problems.length) {
  console.log('');
  for (const problem of problems) console.log(`FAIL: ${problem}`);
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
