# API Reference

Base path: `/api/v1`. In production each module is served by its Vercel function
(`api/<module>.ts`); documents, HR and knowledge are served by the system function
(`/api/v1/documents`, `/api/v1/hr`, `/api/v1/knowledge`).

## Authentication

All endpoints except the public ones below require `Authorization: Bearer <token>`.

- Production: Supabase Auth access token (verified against Supabase).
- Development: HS256 token issued by `POST /api/v1/auth/login` (email only, no password).

Public endpoints: `GET /auth/config`, `POST /auth/login`, `POST /auth/refresh`,
`POST /auth/forgot-password`, `GET /system/health`, `GET /health`, `POST /finance/webhooks/payfast`,
`POST /finance/webhooks/yoco`, `PUT|GET /documents/local*` (development storage driver only),
and `POST /automation/process-jobs` (requires the `x-worker-secret` header instead of a user session).

## Response envelope

```json
{ "success": true, "data": { }, "meta": { "timestamp": "2026-01-01T00:00:00.000Z" } }
```

Lists add pagination:

```json
{ "success": true, "data": [], "pagination": { "page": 1, "limit": 25, "total": 0, "totalPages": 1 } }
```

Errors:

```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [{ "field": "email", "message": "…" }], "requestId": "…" }, "meta": { "timestamp": "…" } }
```

Common codes: `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT`/`DUPLICATE_RECORD`
(409), `VALIDATION_ERROR`/`CONSTRAINT_VIOLATION` (422), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500),
`DATABASE_NOT_CONFIGURED` (503), `<INTEGRATION>_NOT_CONFIGURED` (422).

## Resource engine (every module)

Mounted under `/<module>/resources` for each module:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/resources` | Resources visible to the caller with `can` flags |
| GET | `/resources/:resource/meta` | Columns, enums, foreign keys, search fields, capabilities |
| GET | `/resources/:resource/options?q=&limit=&ids=&f_<col>=` | Lightweight options for selects |
| GET | `/resources/:resource` | Paginated list (`page`, `limit`, `q`, `sort`, `order`, column filters, `field__gte/lte/gt/lt/neq/ilike/in`, `include_deleted`) |
| POST | `/resources/:resource` | Create |
| GET | `/resources/:resource/:id` | Read one |
| PATCH | `/resources/:resource/:id` | Update |
| DELETE | `/resources/:resource/:id?hard=true` | Soft delete (hard delete requires `system.settings.update`) |

Example:

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "https://app.example.com/api/v1/finance/resources/invoices?status=Issued&page=1&limit=25"
```

## Module endpoints

Paths are relative to the module prefix (e.g. `/api/v1/crm/dashboard`).

### ai

| Method | Path |
|--------|------|
| GET | `/status` |
| GET | `/dashboard` |
| POST | `/chat` |
| GET | `/conversations/mine` |
| GET | `/conversations/:id/full` |
| POST | `/conversations/:id/archive` |
| GET | `/agents` |
| POST | `/agents/:id/run` |
| GET | `/approvals` |
| POST | `/approvals/:id/decide` |
| GET | `/executions/mine` |
| GET | `/executions/:id/full` |

### auth

| Method | Path |
|--------|------|
| GET | `/config` |
| POST | `/login` |
| POST | `/refresh` |
| POST | `/logout` |
| GET | `/me` |
| POST | `/forgot-password` |

### automation

| Method | Path |
|--------|------|
| POST | `/process-jobs` |
| GET | `/dashboard` |
| POST | `/workflows/validate` |
| POST | `/workflows` |
| PUT | `/workflows/:id` |
| POST | `/workflows/:id/duplicate` |
| POST | `/workflows/:id/run` |
| POST | `/workflows/:id/test` |
| GET | `/executions/:id/full` |
| GET | `/approvals` |
| POST | `/approvals/:id/decide` |
| POST | `/scan` |

### communications

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| POST | `/emails` |
| POST | `/emails/from-template` |
| GET | `/emails/:id/full` |
| PATCH | `/emails/:id` |
| POST | `/emails/:id/approve` |
| POST | `/emails/:id/send` |
| POST | `/emails/:id/log-delivery` |
| GET | `/email-provider/status` |
| POST | `/email-provider/test` |
| GET | `/notifications/mine` |
| GET | `/notifications/unread-count` |
| POST | `/notifications/:id/read` |
| POST | `/notifications/read-all` |
| POST | `/meetings` |
| GET | `/meetings/:id/full` |
| GET | `/calendar` |
| GET | `/integrations/status` |
| POST | `/discussions/:id/replies` |
| GET | `/discussions/:id/full` |

### crm

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| GET | `/leads/pipeline` |
| POST | `/leads/:id/convert` |
| POST | `/leads/:id/score` |
| GET | `/follow-ups/due` |
| POST | `/leads/quick` |

### documents

| Method | Path |
|--------|------|
| PUT | `/local-upload/*` |
| GET | `/local/*` |
| GET | `/storage/status` |
| POST | `/upload-url` |
| POST | `/register` |
| GET | `/:id/full` |
| GET | `/:id/download-url` |
| POST | `/:id/archive` |

### finance

| Method | Path |
|--------|------|
| POST | `/webhooks/payfast` |
| POST | `/webhooks/yoco` |
| GET | `/dashboard` |
| POST | `/invoices` |
| GET | `/invoices/:id/full` |
| PATCH | `/invoices/:id` |
| PUT | `/invoices/:id` |
| POST | `/invoices/:id/issue` |
| POST | `/invoices/:id/send` |
| POST | `/invoices/:id/cancel` |
| GET | `/invoices/:id/pdf` |
| POST | `/invoices/:id/payment-link` |
| POST | `/payments` |
| GET | `/payments/:id/full` |
| POST | `/payments/:id/verify` |
| POST | `/payments/:id/fail` |
| POST | `/credit-notes` |
| POST | `/credit-notes/:id/issue` |
| POST | `/expenses/:id/approve` |
| POST | `/recurring-billing/run` |
| GET | `/reports/aged-receivables` |
| GET | `/reports/profit-loss` |
| GET | `/reports/vat` |
| GET | `/reports/overview` |
| GET | `/payments/gateway-status` |
| POST | `/webhooks/events/:id/reprocess` |

### hr

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| POST | `/leave-requests/:id/decide` |
| POST | `/timesheets/:id/decide` |
| GET | `/employees/directory` |

### knowledge

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| POST | `/articles/:id/publish` |
| POST | `/articles/:id/feedback` |
| GET | `/articles/:id/full` |

### marketing

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| GET | `/content/:id/full` |
| POST | `/content/:id/mark-published` |
| GET | `/calendar/upcoming` |
| GET | `/integrations/status` |

### operations

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| POST | `/renewals/:id/complete` |
| GET | `/renewals/upcoming` |
| GET | `/tickets/:id/full` |
| POST | `/tickets/:id/messages` |
| POST | `/tickets/:id/status` |
| POST | `/service-requests/:id/status` |

### outreach

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| GET | `/prospects/board` |
| POST | `/suppressions/check` |
| POST | `/prospects/:id/convert` |
| POST | `/messages/prepare` |
| GET | `/messages/:id/full` |
| POST | `/messages/:id/approve` |
| POST | `/messages/:id/send` |
| POST | `/messages/:id/events` |
| GET | `/channels/status` |

### portal

| Method | Path |
|--------|------|
| GET | `/bootstrap` |
| GET | `/dashboard` |
| GET | `/projects` |
| GET | `/projects/:id` |
| POST | `/deliverables/:id/decision` |
| GET | `/quotations` |
| GET | `/quotations/:id` |
| POST | `/quotations/:id/accept` |
| GET | `/quotations/:id/pdf` |
| GET | `/proposals` |
| GET | `/proposals/:id` |
| POST | `/proposals/:id/accept` |
| GET | `/proposals/:id/pdf` |
| GET | `/invoices` |
| GET | `/invoices/:id` |
| GET | `/invoices/:id/pdf` |
| GET | `/receipts` |
| GET | `/tickets` |
| POST | `/tickets` |
| GET | `/tickets/:id` |
| POST | `/tickets/:id/reply` |
| GET | `/service-requests` |
| POST | `/service-requests` |
| GET | `/documents` |
| GET | `/documents/:id/download` |
| POST | `/feedback` |
| PATCH | `/profile` |

### projects

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| POST | `/projects` |
| GET | `/projects/:id/overview` |
| POST | `/tasks/:id/status` |
| POST | `/tasks/:id/progress` |
| POST | `/checklist-items/:id/toggle` |
| POST | `/tasks/:id/timer/stop` |
| GET | `/my-work` |

### sales

| Method | Path |
|--------|------|
| GET | `/dashboard` |
| GET | `/opportunities/board` |
| POST | `/opportunities/:id/stage` |
| POST | `/opportunities/:id/lose` |
| POST | `/opportunities/:id/win` |
| POST | `/quotations` |
| GET | `/quotations/:id/full` |
| PATCH | `/quotations/:id` |
| PUT | `/quotations/:id` |
| POST | `/quotations/:id/revise` |
| POST | `/quotations/:id/send` |
| POST | `/quotations/:id/accept` |
| GET | `/quotations/:id/pdf` |
| POST | `/proposals` |
| GET | `/proposals/:id/full` |
| PATCH | `/proposals/:id` |
| PUT | `/proposals/:id` |
| POST | `/proposals/:id/send` |
| POST | `/proposals/:id/accept` |
| GET | `/proposals/:id/pdf` |

### system

| Method | Path |
|--------|------|
| GET | `/health` |
| GET | `/health/details` |
| GET | `/bootstrap` |
| GET | `/dashboard` |
| GET | `/reports/overview` |
| GET | `/search` |
| GET | `/organisation` |
| PATCH | `/organisation` |
| GET | `/settings` |
| PATCH | `/settings/:key` |
| GET | `/users` |
| POST | `/users/invite` |
| PATCH | `/users/:id` |
| PUT | `/users/:id/roles` |
| POST | `/users/:id/portal-link` |
| DELETE | `/portal-users/:id` |
| GET | `/roles` |
| POST | `/roles` |
| PUT | `/roles/:id` |
| DELETE | `/roles/:id` |
| GET | `/integrations` |
| PATCH | `/integrations/:id` |
| POST | `/integrations/:id/test` |
| GET | `/jobs` |
| POST | `/jobs` |
| POST | `/jobs/run` |
| POST | `/jobs/:id/cancel` |
| POST | `/imports` |
| POST | `/exports` |
| GET | `/exports/:id` |
| GET | `/backups` |
| POST | `/metadata-cache/reset` |



## PDFs and downloads

- `GET /sales/quotations/:id/pdf`, `GET /sales/proposals/:id/pdf`, `GET /finance/invoices/:id/pdf`
  return `application/pdf` (add `?download=1` for an attachment disposition).
- Portal equivalents: `/system/portal/quotations/:id/pdf`, `/system/portal/proposals/:id/pdf`,
  `/system/portal/invoices/:id/pdf`.
- Document downloads return short-lived signed URLs (`/documents/:id/download-url`,
  `/system/portal/documents/:id/download`).

## Webhooks

- `POST /finance/webhooks/payfast` — PayFast ITN. Signature verified; in live mode the
  server also validates with PayFast. A valid completion only creates a **pending** payment
  (a human verifies it). Always answered with `OK`/`INVALID`.
- `POST /finance/webhooks/yoco` — Yoco webhook. HMAC-SHA256 verified with `YOCO_WEBHOOK_SECRET`;
  creates a pending payment for successful checkouts.

## Worker

`POST /automation/process-jobs` with header `x-worker-secret: $WORKER_SECRET` and optional
`{ "limit": 15 }`. Claims and processes a bounded batch of `job_queue` jobs. Used by the
Cloudflare Worker cron (`workers/cron`).
