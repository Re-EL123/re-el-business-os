# Testing Report

Date: 2026-12-22 · Framework: **Vitest** · Database: **PGlite** (real PostgreSQL compiled to
WASM, all migrations + development seed applied per file) · HTTP: **Hono `app.request`**
(the real routers, middleware, auth and services).

## Automated suite

| File | Tests | Coverage |
|------|-------|----------|
| `tests/finance-calc.test.ts` | 6 | Line totals, discounts, per-line tax, default tax rate, invalid lines, rounding, invoice status derivation, weighted tax rate |
| `tests/smoke.test.ts` | 27 | Public health; 401 without token; all 14 module dashboards/status endpoints; resource registry for every module; resource metadata; JSON 404; auth/me; RBAC (portal user limited, finance manager can access finance but not update the organisation); invalid token |
| `tests/business-flows.test.ts` | 8 | Lead → score → convert → quotation (server totals) → acceptance → atomic win (project + invoice draft) → issue → payment → verify (receipt, ledger, Paid, balance 0) → overpayment rejected; marketing → manual publication + attribution; project delivery + progress; AI offline briefing; AI approval executes only after approval; workflow approval gate; workflow validation; portal tenant isolation + staff endpoint denial |
| `tests/documents-jobs.test.ts` | 6 | Signed local upload/register/list/download, tampered token rejected, CSV export job processed by the queue, worker-secret protection, CSV import, real PDF generation (`%PDF`, >1 KB) |
| `tests/module-actions.test.ts` | 17 | Renewal completion; ticket message/status; leave decision (+409 on re-decide); timesheet decision; knowledge publish/feedback; email draft → approval → honest provider failure (status failed); meeting on the calendar; manual publication recording (+URL validation); credit note issue against an invoice; expense approval; recurring billing run; outreach prepare/approve/send failure; automation scan; settings update; role create/update/delete; integration test; backups info; global search |
| `tests/function-routing.test.ts` | 10 | Vercel `__p`/`__m` rewrite normalisation for single-module functions, resource sub-paths, documents/HR/knowledge via the system function, rejected module, preserved query parameters, JSON error envelope, worker-secret entry point, public health, CORS preflight, no local sign-in in production |

**Total: 74 tests in 6 files.**

```bash
npm run test
```

## Static checks

| Command | Result |
|---------|--------|
| `npm run typecheck` | PASS |
| `npm run check:functions` | PASS (12/12 functions, 0 nested api entries) |
| `npm run check:migrations` | PASS (21 contiguous migrations) |
| `npm run check:env` | PASS in development (unconfigured integrations reported) |
| `npm run check:deploy` | PASS (after docs are present) |
| `npm run build` | PASS (Vite: SPA + portal bundles) |

## Browser smoke test

Chromium (via the desktop browser tooling) against the running dev servers:

- Sign-in with a development account, session restore after reload.
- Executive dashboard with real seeded figures and four Chart.js charts.
- CRM → Companies: list, create through the generated form (record persisted and shown).
- Sales → Opportunity board: stages, cards, win/lose/move actions.
- AI assistant: message sent, offline rules briefing from live data rendered in the chat.
- Client portal: separate login, dashboard with real project/invoice data, invoice detail
  with line items and totals.
- No uncaught JavaScript errors after the fixes (`field.fk` guard, icon refresh).

## Not covered (requires external credentials)

- Real email delivery, WhatsApp messages, Google APIs, PayFast/Yoco checkouts, AI completions.
- Live Supabase Auth (the token verification path is implemented but only local tokens were exercised).
- Load/performance testing against a production database.

## Performance notes

- Dashboards are aggregate SQL queries; resource lists are paginated (max 200 rows).
- Employee/workload aggregates are indexed on foreign keys and status columns.
- Functions are bounded (no long-running worker on Vercel); the job batch is capped at 50.
- Frontend: Vite bundles the SPA at ~319 KB JS (100 KB gzip) and the portal at ~25 KB.
