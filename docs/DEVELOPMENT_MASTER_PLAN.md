# Development Master Plan

The delivery plan for Re-EL Business OS, from foundation to production. Status reflects
what is actually built and verified in this repository.

Legend: ✅ done · 🟡 partially done (needs external credentials or follow-up) · ⬜ planned

## Phase 0 — Foundation & constraints ✅

- Node.js 20+ project, TypeScript, ESM.
- Vercel Hobby constraint (max 12 functions) enforced by `scripts/check-vercel-functions.js`.
- Brand tokens (navy `#050B36`, yellow `#FFD500`, white, black) and the official logo.
- `.env.example`, `.gitignore`, scripts, docs skeleton.

## Phase 1 — Database & schema ✅

- 21 migrations, 178 domain tables, UUID keys, timestamps, soft deletes, CHECK constraints.
- Concurrency-safe numbering (`app.next_document_number`).
- Append-only audit and financial ledger.
- Row Level Security policies and helper functions.
- Reference seed (roles, permissions, pipeline, AI agents, workflow templates, message
  templates, knowledge articles, settings, integrations).
- Development seed kept separate (`database/seeds/dev_seed.sql`).

## Phase 2 — Core API & security ✅

- Hono apps, request IDs, JSON error envelope, security headers, structured logging.
- Supabase Auth verification (with cache and JWT fast path), local development auth,
  session revocation, profile bootstrap for first user.
- RBAC permission matcher mirroring `app.has_permission`, portal middleware, worker secret.
- Audit logging and system events.

## Phase 3 — Resource engine ✅

- Runtime schema introspection → metadata (columns, enums, FKs, PKs).
- Generic list/get/create/update/delete/options with search, filters, sort, pagination.
- Soft delete and permission-aware capabilities per module.

## Phase 4 — Business modules ✅

- CRM (lead scoring/convert), Sales (quotations, proposals, pipeline, atomic deal win),
  Outreach (prospects, prepared messages, provider-confirmed sends), Marketing (content,
  manual publication recording, attribution), Projects (projects/tasks/progress),
  Operations (tickets, renewals, requests), Finance (invoices, payments, receipts, credit
  notes, expenses, recurring billing, VAT/P&L), Communications (email, meetings, calendar,
  notifications, discussions), Documents (upload/register/version/download), HR, Knowledge.

## Phase 5 — AI layer ✅ / 🟡

- ✅ Agent registry, permission-scoped tools, read tools executing directly, write tools
  creating approvals, approval execution, usage and dashboards, offline rules briefing.
- 🟡 Real model calls require an AI provider key (adapters implemented and unit-wired).

## Phase 6 — Automation ✅

- Workflow engine (triggers, conditions, actions, retries, execution steps, errors).
- Approval gates with `workflow_approvals`.
- Record-event dispatch, date/overdue scans, schedules, template workflows.
- PostgreSQL job queue + Cloudflare Worker cron.

## Phase 7-9 integration (§17)

- Supabase (DB + Auth), Cloudflare R2, Re-EL Mailer (primary) / Resend, WhatsApp Cloud API,
  Google Calendar/Search Console/Analytics, PayFast, Yoco, GitHub token presence, AI providers.
- Every adapter reports configuration honestly; no metrics are fabricated.
- 🟡 Real end-to-end checks need the user's credentials.

## Phase 8 — Frontend ✅

- Staff SPA: navigation for every module and resource, metadata-driven lists/forms,
  dashboards with real charts, pipeline board, invoices/payments, AI assistant, workflow
  actions, settings, users/roles, integrations, jobs, import/export, calendar, command palette.
- Client portal: dashboard, projects/deliverables, quotations, proposals, invoices,
  receipts, support, service requests, documents, feedback, profile.
- Responsive, branded, accessible labels, no dead links (unimplemented capabilities are
  labelled).

## Phase 9 — Workers & background ✅

- `job_queue` processor with `FOR UPDATE SKIP LOCKED`, retries/backoff and handlers.
- Cloudflare Worker cron (`workers/cron`) calling the bounded processor endpoint.
- Local development interval processing.

## Phase 10 — Testing, docs, deployment ✅ / 🟡

- ✅ Vitest unit/integration/business-scenario/security/portal tests (see TESTING_REPORT).
- ✅ Type-check, build, function/migration/environment/deployment checks.
- ✅ Full documentation set.
- 🟡 Live deployment and provider verification require the user's Vercel/Supabase/R2/email/
  payment/AI credentials and a real domain.

## Post-launch roadmap ⬜

- Provider-specific e2e tests once credentials exist.
- Optional email open/click tracking (only with a real tracking provider).
- Social publishing integrations (currently manual publication recording only).
- Advanced reporting/BI and saved views polish.
