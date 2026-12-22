# Module Status

Status of every module as implemented in this repository. "Verified" means exercised by the
automated test suite and/or a browser smoke test.

| Module | Function | Backend | Frontend | Verified | Notes |
|--------|----------|---------|----------|----------|-------|
| CRM | `api/crm.ts` | ✅ | ✅ | ✅ | Leads, scoring (rules-based), conversion, clients, contacts, activities, follow-ups |
| Sales | `api/sales.ts` | ✅ | ✅ | ✅ | Pipeline board, quotations (revisions/PDF/accept), proposals (PDF/accept), atomic deal win |
| Outreach | `api/outreach.ts` | ✅ | ✅ | ✅ | Prospect board/convert, prepared messages, approval before send, provider-confirmed sends, suppression list |
| Marketing | `api/marketing.ts` | ✅ | ✅ | ✅ | Campaigns, content, calendar, SEO, attribution, manual publication recording (no publishing API) |
| Projects | `api/projects.ts` | ✅ | ✅ | ✅ | Projects, tasks, milestones, deliverables, time, QA, progress recalculation, my-work |
| Operations | `api/operations.ts` | ✅ | ✅ | ✅ | Tickets/messages/status, renewals, service requests, subscriptions, domains, hosting |
| Finance | `api/finance.ts` | ✅ | ✅ | ✅ | Invoices, payments, receipts, credit notes, expenses, recurring billing, VAT/P&L, payment links, webhooks |
| Communications | `api/communications.ts` | ✅ | ✅ | ✅ | Email drafts/approval/send, meetings, calendar, notifications, discussions |
| Documents | `api/system.ts` (`__m=documents`) | ✅ | ✅ | ✅ | Signed upload/download, versioning, archive; R2 in production, local driver in development |
| HR | `api/system.ts` (`__m=hr`) | ✅ | ✅ | ✅ | Employees, leave approvals, timesheet approvals, directory |
| Knowledge | `api/system.ts` (`__m=knowledge`) | ✅ | ✅ | ✅ | Articles, versions, publish, feedback |
| AI | `api/ai.ts` | ✅ | ✅ | ✅ | Assistant, offline rules briefing, agents, tools, approvals, usage. Real model calls need a provider key |
| Automation | `api/automation.ts` | ✅ | ✅ | ✅ | Workflows, approval gates, executions, schedules, scans, job processor |
| Administration | `api/system.ts` | ✅ | ✅ | ✅ | Users, roles, settings, organisation, integrations, jobs, imports/exports, audit, backups, health |
| Client Portal | `api/system.ts` (`/portal`) | ✅ | ✅ | ✅ | Company-scoped projects, deliverables, quotations, proposals, invoices, receipts, support, requests, documents, feedback, profile |
| Auth | `api/auth.ts` | ✅ | ✅ | ✅ | Supabase Auth in production; email-only local auth outside production |
| Background jobs | `api/automation.ts` | ✅ | ✅ | ✅ | PostgreSQL queue + Cloudflare Worker cron (local interval in dev) |

## Known limitations (honest status)

- No AI provider key → the assistant runs in deterministic offline rules mode with live-data
  briefings (clearly labelled). With a key the provider adapters are used.
- No social publishing API → publications are recorded manually with the real URL.
- LinkedIn/phone outreach are not integrated → scripts are prepared and outcomes logged
  manually; they are never marked as sent by a provider.
- Email requires a configured provider and verified sender; otherwise sending fails with a
  clear "not configured" error (manual delivery can be recorded, flagged as manual).
- Payment webhooks create **pending** payments only; verification is a human action.
- Backups are managed by the database provider (Supabase); the app records and displays
  backup records and says so.
- Real Google/WhatsApp/PayFast/Yoco/AI calls require credentials and network access.
