# Architecture

Re-EL Business OS is a **modular monolith**: one codebase, one PostgreSQL database and one
API, split into modules with clear boundaries. It is deployed as exactly **12 Vercel
serverless functions** (the Vercel Hobby plan limit), a static frontend and a Cloudflare
Worker cron.

```
┌─────────────────────────────── Browser ───────────────────────────────┐
│  Staff SPA (public/index.html)          Client portal (portal.html)    │
│  Alpine.js · Chart.js · Lucide · Fetch API                             │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ HTTPS /api/v1/...
┌───────────────────────────────▼───────────────────────────────────────┐
│  Vercel (12 functions in api/)                                         │
│  auth crm sales outreach projects finance marketing operations         │
│  communications ai automation system                                  │
│  Hono routers → services (business logic) → integrations (adapters)   │
└───────┬───────────────────────┬───────────────────────┬───────────────┘
        │                       │                       │
┌───────▼────────┐     ┌────────▼─────────┐    ┌────────▼──────────────┐
│ Supabase       │     │ Cloudflare R2    │    │ Providers             │
│ PostgreSQL+Auth│     │ files            │    │ Re-EL Mailer/Resend,  │
└───────▲────────┘     └──────────────────┘    │ WhatsApp, Google,     │
        │                                     │ PayFast, Yoco, AI     │
┌───────┴────────┐                            └───────────────────────┘
│ job_queue      │◄── Cloudflare Worker cron (every 5 min)
│ (PostgreSQL)   │    POST /api/v1/automation/process-jobs
└────────────────┘
```

## Layers

| Layer | Location | Responsibility |
|-------|----------|----------------|
| Function entry | `api/*.ts` | 12 thin Vercel handlers; no business logic |
| Function wiring | `server/functions/` | Per-function Hono app, rewrite normalisation |
| Routing | `server/routes/` | HTTP validation, permissions, resource engine |
| Services | `server/services/` | Business rules and transactions |
| Integrations | `server/integrations/` | Provider adapters (email, storage, payments, calendar, WhatsApp, AI, PDF) |
| Access | `server/core/auth.ts` | Token verification, auth context, RBAC helpers |
| Data | `server/core/db.ts` | PostgreSQL pool, transactions, test injection |
| Metadata | `server/resources/registry.ts` | Table → module/permission/label/scope configuration |

## The 12-function topology

| Function | Serves |
|----------|--------|
| `auth` | `/api/v1/auth/*` (login, logout, refresh, me, forgot-password, config) |
| `crm` | `/api/v1/crm/*` |
| `sales` | `/api/v1/sales/*` |
| `outreach` | `/api/v1/outreach/*` |
| `projects` | `/api/v1/projects/*` |
| `finance` | `/api/v1/finance/*` |
| `marketing` | `/api/v1/marketing/*` |
| `operations` | `/api/v1/operations/*` |
| `communications` | `/api/v1/communications/*` |
| `ai` | `/api/v1/ai/*` |
| `automation` | `/api/v1/automation/*` (incl. worker `process-jobs`) |
| `system` | `/api/v1/system/*`, `/api/v1/documents/*`, `/api/v1/hr/*`, `/api/v1/knowledge/*`, `/api/v1/system/portal/*` |

Vercel cannot route a wildcard path to a function and keep the sub-path, so
`vercel.json` rewrites `/api/v1/<module>/:path*` to `/api/<fn>?__p=:path*`.
`server/functions/module-app.ts` rebuilds the internal path from `__p` (and `__m` for the
modules served by the system function) before handing the request to Hono. In local
development the same routers are mounted directly under `/api/v1`, `/api`, `/v1` and `/`.

## Request lifecycle

1. `api/<fn>.ts` → `createFunctionApp(name)`.
2. Middleware: request id, JSON error envelope, request logging, security headers.
3. Rewrite normalisation (`__p` / `__m`) → `inner.fetch(request)`.
4. Module router: `authenticate` (Supabase token or local dev token) → `requirePermission`.
5. Handler → service (validates business rules, runs a transaction, writes audit).
6. Response envelope `{ success, data, meta }` or `{ success:false, error }`.

## Data model

- 21 migrations create **178 domain tables** plus `schema_migrations`.
- Every business table has UUID primary keys, `created_at`/`updated_at`, and where relevant
  `created_by`, `status`, soft-delete `deleted_at`.
- Concurrency-safe numbering via `app.next_document_number(key)` on `document_sequences`
  (row lock, yearly reset support).
- An append-only financial ledger (`financial_transactions`) with a mutation-blocking
  trigger and unique `(transaction_type, reference_type, reference_id)`.
- Row Level Security policies (`0017`) mirror the API permission model for direct
  Supabase access. The API connects as a privileged role and enforces RBAC explicitly.

## Metadata-driven resource engine

`server/resources/registry.ts` maps each table to a module, permission namespace and UI
label. At runtime the engine introspects PostgreSQL (`information_schema`, `pg_constraint`)
to discover columns, enums, foreign keys and primary keys, then exposes generic CRUD,
search, pagination, filter operators (`field`, `field__gte`, `field__in`, …), option lists
and metadata. This keeps every table reachable from the UI without hand-written screens,
while specialised workflows (finance, sales, AI, portal) use dedicated services.

## Background processing

`job_queue` lives in PostgreSQL. Jobs are enqueued by the API and claimed with
`FOR UPDATE SKIP LOCKED`. The Cloudflare Worker (`workers/cron`) calls
`POST /api/v1/automation/process-jobs` with `x-worker-secret` every 5 minutes; the Vercel
function processes a bounded batch and returns. No long-running worker runs on Vercel.
Local development processes the queue on an interval instead.

## Frontend

Static HTML5 + CSS3 + Alpine.js + Chart.js + Lucide, bundled by Vite from `public/`.
Navigation is generated from module metadata plus the live `/resources` catalogue, so
every entry resolves to a real screen and is permission-filtered. Resource screens, forms
and tables are metadata-driven; dashboards chart real API data. The portal is a separate
Alpine app (`public/portal.html` + `portal.js`) with its own session namespace.

## Integrations are adapters

Every external provider lives behind an adapter that reports whether it is configured:
email (Re-EL Mailer primary, Resend fallback), R2 storage (local signed-token driver in
development only), WhatsApp Cloud API, Google Calendar/Analytics/Search Console, PayFast
and Yoco, and AI providers (OpenAI, Anthropic, Google, OpenAI-compatible). When a provider
is not configured the API returns an honest "not configured" response instead of
pretending.

## Security model

- Supabase Auth in production; local email-only auth only outside production.
- JWT verification (Supabase `/auth/v1/user` with cache, or `SUPABASE_JWT_SECRET` fast path;
  HS256 local tokens with session revocation).
- RBAC in the API (exact, `module.*`, `resource.*`, `*`) and RLS in PostgreSQL.
- Portal isolation is enforced server-side from `client_users` (never from request input).
- Zod validation, parameterised SQL, audit logs, append-only ledger, signed storage URLs,
  worker-secret-protected cron endpoint, webhook signature verification.
