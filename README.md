# Re-EL Business OS

**Integrated Business Management & Operations Platform** for Re-EL Branding & Technologies.

A modular monolith: one PostgreSQL database, one Hono API (deployed as exactly 12 Vercel
serverless functions), one static Alpine.js frontend, a client portal and a Cloudflare
Worker cron for background jobs.

<p align="center"><img src="public/assets/branding/reel-business-os-logo.png" alt="Re-EL Business OS" width="120" /></p>

---

## Modules

| # | Module | Function | What it covers |
|---|--------|----------|----------------|
| 1 | CRM | `api/crm.ts` | Companies, contacts, leads + scoring, clients, activities, relationships |
| 2 | Sales | `api/sales.ts` | Pipeline, opportunities, quotations, proposals, service catalogue |
| 3 | Outreach | `api/outreach.ts` | Prospects, campaigns, sequences, messages, suppression list |
| 4 | Marketing | `api/marketing.ts` | Campaigns, content, calendar, SEO, metrics, attribution |
| 5 | Projects | `api/projects.ts` | Projects, tasks, milestones, deliverables, time, QA checklists |
| 6 | Operations | `api/operations.ts` | Support tickets, service requests, renewals, hosting/domains, subscriptions |
| 7 | Finance | `api/finance.ts` | Invoices, payments, receipts, credit notes, expenses, recurring billing, VAT/P&L |
| 8 | Communications | `api/communications.ts` | Email drafts/sending, meetings, calendar, notifications, discussions |
| 9 | Documents | `api/system.ts` (`__m=documents`) | Versioned documents, uploads, signed download URLs |
| 10 | HR | `api/system.ts` (`__m=hr`) | Employees, leave, timesheets, performance |
| 11 | Knowledge | `api/system.ts` (`__m=knowledge`) | SOPs, playbooks, versions, feedback |
| 12 | AI | `api/ai.ts` | Assistant, agents, tool use, human-approved actions, usage |
| 13 | Automation | `api/automation.ts` | Workflows, approval gates, executions, schedules, job processor |
| 14 | Administration | `api/system.ts` | Users, roles, settings, integrations, jobs, imports/exports, audit, backups |
| 15 | Client Services | `api/system.ts` (`/portal`) | Client portal: projects, deliverables, quotations, proposals, invoices, support |
| 16 | Auth | `api/auth.ts` | Supabase Auth (production) / local development sign-in |

## Quick start (local development)

Requirements: **Node.js 20+** (developed on Node 24).

```bash
npm install
cp .env.example .env        # optional locally: defaults work out of the box
npm run dev                # API on :8787 (embedded PGlite) + Vite on :5173
```

Open <http://localhost:5173>. In local mode (no `DATABASE_URL`, no Supabase keys) the
database is an embedded PostgreSQL (PGlite) created and migrated automatically, the
development seed is loaded, and sign-in is email-only.

Development accounts (seeded):

| Email | Role |
|-------|------|
| `owner@reel.local` | Super Administrator · Business Owner |
| `sales@reel.local` | Sales Manager |
| `finance@reel.local` | Finance Manager |
| `pm@reel.local` | Project Manager |
| `client@reel.local` | Client portal user (Acme Demo Manufacturing) |

The client portal is at <http://localhost:5173/portal.html>.

## Hosting split (GitHub Pages frontend + Vercel API)

The static frontend can be hosted on **GitHub Pages** while the API runs on **Vercel**:

1. Deploy the API to Vercel (`vercel --prod`) and note the production URL.
2. Set the repository variable `REEL_API_BASE_URL` to that URL
   (`gh variable set REEL_API_BASE_URL --body "https://your-app.vercel.app"`).
3. Set `CORS_ORIGINS` on Vercel to the Pages origin (e.g. `https://<owner>.github.io`).
4. Enable Pages with **Source: GitHub Actions**; `.github/workflows/pages.yml` builds the
   frontend with the correct base path and API URL and deploys it.

Locally nothing changes: `npm run dev` serves the frontend on Vite and proxies `/api` to the
local API.

## Production database & services

Set these in Vercel (see [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)):

- `DATABASE_URL` — Supabase PostgreSQL connection string
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` — Supabase Auth
- `R2_*` — Cloudflare R2 for file storage
- `REEL_MAILER_URL` + `REEL_MAILER_API_KEY` (or `RESEND_API_KEY`) — email
- `WORKER_SECRET` — shared secret used by the Cloudflare Worker cron
- Optional: WhatsApp, Google, PayFast/Yoco, AI provider keys

Apply migrations with the Supabase CLI or `psql` (never at runtime):

```bash
for f in database/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done
```

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev` | API + frontend dev servers |
| `npm run build` | Type-check and build the frontend (Vite → `dist/`) |
| `npm run typecheck` | TypeScript check of the server, functions and tests |
| `npm run test` | Vitest suite (PGlite + Hono request tests) |
| `npm run check:functions` | Enforce the 12-function Vercel Hobby limit |
| `npm run check:env` | Validate environment configuration |
| `npm run check:migrations` | Validate migration files |
| `npm run check:deploy` | Full deployment readiness check |
| `npm run verify` | All checks + tests + build |

## Project structure

```
api/                 12 Vercel function entry points (thin wrappers only)
server/
  app.ts             development API aggregator (all modules, multiple prefixes)
  dev.ts             local server + interval job processing
  functions/         per-function Hono apps and __p/__m rewrite normalisation
  routes/            module routers (resource engine + specialised endpoints)
  services/          business logic (finance, sales, CRM, AI, automation, portal…)
  integrations/      adapters: email, storage, payments, calendar, WhatsApp, AI, PDF
  jobs/              PostgreSQL-backed job queue processor
  resources/         table → module/permission/label registry
  core/              env, db, auth, RBAC, errors, HTTP helpers, audit
database/
  migrations/        21 SQL migrations (schemas, RLS, seed reference data)
  seeds/             development seed (never applied in production)
public/              static frontend (HTML, CSS, Alpine.js, Chart.js, Lucide)
scripts/             function limit, environment, migration and deployment checks
tests/               Vitest unit/integration/business-scenario tests
workers/cron/        Cloudflare Worker cron → POST /api/v1/automation/process-jobs
docs/                architecture, API, schema, deployment, security, testing
```

## Design principles

- **No fabricated data.** Every number shown comes from the database or a real provider
  response. Messages are only marked sent after a provider confirms them, publications
  are recorded manually with a real URL, and unconfigured integrations are labelled.
- **Server-authoritative money.** All totals, discounts, tax, numbering and payment
  allocation are computed on the server inside transactions.
- **Least privilege.** RBAC in the API and RLS in PostgreSQL; portal users are scoped to
  their own company server-side.
- **Honest status.** Features that need external credentials say so instead of pretending.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design.
