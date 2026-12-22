# Changelog

All notable changes to Re-EL Business OS are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/); this project follows
semantic versioning.

## [1.0.0] — 2026-12-22

### Added

- **Platform**: modular monolith on Hono + PostgreSQL (Supabase) deployed as exactly 12
  Vercel functions; static Alpine.js/Chart.js/Lucide frontend bundled with Vite; client
  portal; Cloudflare Worker cron for background jobs.
- **Database**: 21 migrations, 178 domain tables, UUID keys, timestamps, soft deletes,
  CHECK constraints, Row Level Security, audit logs, append-only financial ledger,
  concurrency-safe document numbering, multi-currency fields. Reference seed data and a
  separate development seed.
- **Auth & access**: Supabase Auth verification (production) with first-user bootstrap,
  local development sign-in, session revocation, RBAC permission matcher, portal and
  worker-secret middleware.
- **CRM**: companies, contacts, leads with transparent rules-based scoring, lead
  conversion, clients, activities and follow-ups.
- **Sales**: pipeline board, opportunities, quotations (revisions, versions, PDFs,
  acceptance), proposals (sections, PDFs, acceptance), atomic "deal won" transaction that
  creates the project, onboarding tasks, client record and invoice draft.
- **Finance**: invoices (draft/issue/send/cancel/PDF/payment links), payments (record,
  verify → receipt + ledger, fail), credit notes, expenses approval, recurring billing,
  aged receivables, profit & loss, VAT report, PayFast/Yoco webhooks.
- **Outreach**: prospects, conversion, prepared messages, human approval, provider-confirmed
  sends, event logging, suppression list.
- **Marketing**: campaigns, content, calendar, SEO, metrics, attribution, manual
  publication recording (no publishing API).
- **Projects**: projects from templates, tasks, milestones, deliverables, time entries,
  QA checklists, progress recalculation.
- **Operations**: support tickets and messages, renewals, service requests, subscriptions,
  domains, hosting.
- **Communications**: email drafts, approval, provider sending, manual delivery logging,
  meetings, unified calendar, notifications, discussions.
- **Documents**: signed upload/download, versioning, archive; R2 in production, local
  signed-token driver in development.
- **HR & Knowledge**: employees, leave and timesheet approvals, articles, versions,
  publication and feedback.
- **AI**: agent registry, permission-scoped read/execute tools, approval workflow for
  execute tools, usage/cost tracking, dashboards, offline rules-based briefing when no
  provider is configured, and provider adapters (OpenAI, Anthropic, Google, OpenAI-compatible).
- **Automation**: workflow engine with triggers, conditions, actions, retries, execution
  steps, error records, approval gates, schedules, template workflows, and a PostgreSQL
  job queue processed by the worker cron.
- **Administration**: users, roles/permissions, settings, organisation, integrations with
  read-only tests, background jobs, CSV import/export, global search, audit, backups info,
  system health.
- **Scripts**: `check-vercel-functions.js`, `validate-environment.js`,
  `validate-migrations.js`, `deployment-check.js`.
- **Tests**: 74 Vitest tests covering calculations, API smoke, RBAC, end-to-end business
  scenarios, AI approvals, automation approvals, documents, jobs, imports and PDFs.
- **Docs**: README, architecture, master plan, progress, module status, database schema,
  API reference, deployment guide, security checklist, testing report, changelog.

### Notes

- Real provider calls (email, WhatsApp, Google, payment gateways, AI models) require
  credentials and are reported honestly as not configured until supplied.
