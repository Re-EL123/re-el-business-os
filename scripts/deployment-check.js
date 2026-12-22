#!/usr/bin/env node
/**
 * Pre-deployment readiness check. Verifies the deployment contract:
 *  - Node.js version, required project files and docs
 *  - vercel.json is valid and rewrites every module to exactly one function
 *  - the 12-function limit holds (delegates to check-vercel-functions.js)
 *  - environment variables are valid (delegates to validate-environment.js)
 *  - no secret files are tracked by git
 * Exits non-zero on any failure.
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const problems = [];
const warnings = [];

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) problems.push(`Node.js ${process.versions.node} is too old. Re-EL Business OS requires Node.js >= 20.`);

const REQUIRED_FILES = [
  'package.json', 'vercel.json', 'vite.config.ts', 'tsconfig.json', '.env.example', '.gitignore',
  'public/index.html', 'public/portal.html',
  'server/app.ts', 'server/dev.ts', 'server/functions/apps.ts',
  'database/migrations',
];
for (const file of REQUIRED_FILES) if (!existsSync(`${ROOT}/${file}`)) problems.push(`Missing required file: ${file}.`);

const REQUIRED_DOCS = [
  'README.md', 'CHANGELOG.md', 'docs/DEVELOPMENT_MASTER_PLAN.md', 'docs/DEVELOPMENT_PROGRESS.md', 'docs/MODULE_STATUS.md',
  'docs/DATABASE_SCHEMA.md', 'docs/API_REFERENCE.md', 'docs/ARCHITECTURE.md', 'docs/DEPLOYMENT_GUIDE.md',
  'docs/SECURITY_CHECKLIST.md', 'docs/TESTING_REPORT.md',
];
for (const doc of REQUIRED_DOCS) if (!existsSync(`${ROOT}/${doc}`)) problems.push(`Missing required documentation: ${doc}.`);

// vercel.json contract
let vercel = null;
try { vercel = JSON.parse(readFileSync(`${ROOT}/vercel.json`, 'utf8')); } catch (err) { problems.push(`vercel.json is not valid JSON: ${err.message}`); }
if (vercel) {
  const rewrites = (vercel.rewrites ?? []).map((r) => `${r.source} -> ${r.destination}`).join('\n');
  const modules = ['auth', 'crm', 'sales', 'outreach', 'projects', 'finance', 'marketing', 'operations', 'communications', 'ai', 'automation', 'system', 'documents', 'hr', 'knowledge'];
  for (const module of modules) if (!rewrites.includes(`/api/v1/${module}/:path*`)) problems.push(`vercel.json has no rewrite for /api/v1/${module}/:path*.`);
  if (!rewrites.includes('/portal')) problems.push('vercel.json has no /portal rewrite for the client portal.');
  if (vercel.outputDirectory !== 'dist') problems.push('vercel.json outputDirectory must be "dist" (the Vite build output).');
}

// .gitignore must protect secrets and local data
const gitignore = existsSync(`${ROOT}/.gitignore`) ? readFileSync(`${ROOT}/.gitignore`, 'utf8') : '';
for (const pattern of ['.env', '.data']) if (!gitignore.includes(pattern)) problems.push(`.gitignore must ignore ${pattern}.`);

// package.json scripts
try {
  const pkg = JSON.parse(readFileSync(`${ROOT}/package.json`, 'utf8'));
  for (const script of ['dev', 'build', 'typecheck', 'test', 'verify', 'check:functions', 'check:env', 'check:migrations', 'check:deploy']) {
    if (!pkg.scripts?.[script]) problems.push(`package.json is missing the "${script}" script.`);
  }
  if (!pkg.dependencies?.['@hono/node-server']) warnings.push('@hono/node-server should be a runtime dependency (used by the Vercel entry points).');
} catch (err) { problems.push(`package.json is invalid: ${err.message}`); }

// Secrets must not be committed.
try {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  const leaked = tracked.filter((f) => /(^|\/)\.env($|\.)|\.data\/|\.pem$|\.key$/.test(f) && f !== '.env.example');
  for (const file of leaked) problems.push(`Sensitive file is tracked by git: ${file}.`);
} catch { warnings.push('Not a git repository (or git is unavailable): skipped the tracked-secret check.'); }

// Delegate the function-limit and environment checks.
function run(script) {
  try {
    execFileSync(process.execPath, [script], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' });
    return true;
  } catch (err) {
    problems.push(`${script} failed:\n${(err.stdout ?? '').trim()}`);
    return false;
  }
}
const functionsOk = run('scripts/check-vercel-functions.js');
const envOk = run('scripts/validate-environment.js');

console.log('');
console.log('Deployment readiness check');
console.log('───────────────────────────────────────────────');
console.log(`Node.js: ${process.versions.node}`);
console.log(`Functions check: ${functionsOk ? 'PASS' : 'FAIL'}`);
console.log(`Environment check: ${envOk ? 'PASS' : 'FAIL'}`);
console.log(`Docs present: ${REQUIRED_DOCS.every((d) => existsSync(`${ROOT}/${d}`)) ? 'yes' : 'no'}`);
for (const warning of warnings) console.log(`WARNING: ${warning}`);
if (problems.length) {
  console.log('');
  for (const problem of problems) console.log(`FAIL: ${problem}`);
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
