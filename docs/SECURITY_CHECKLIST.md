# Security Checklist

## Implemented in the codebase ✅

### Authentication
- Supabase Auth in production (`/auth/v1/user` verification, 60s cache, optional JWT fast path).
- No custom password storage; local email-only auth is enabled **only** outside production.
- HS256 local tokens with issuer/audience/expiry and server-side session revocation.
- First-user bootstrap is the only automatic role escalation, and it only happens when no profiles exist.
- Logout revokes local sessions; Supabase logout calls the provider.
- Password recovery always returns the same response (no account enumeration).

### Authorisation
- Central permission matcher (exact, `module.*`, `resource.*`, `*`) mirroring `app.has_permission`.
- Every module router requires authentication; sensitive endpoints require explicit permissions.
- Service layer re-checks permissions (defence in depth on direct service calls).
- Client portal: `requirePortal` + server-derived company/contact scope from `client_users`; record lookups are scoped (cross-tenant reads return 404).
- Row Level Security policies for direct Supabase access; anon has no table access.

### Input & output
- Zod validation for typed bodies/queries; services validate business rules.
- Parameterised SQL everywhere (no string interpolation of user input into SQL).
- Identifiers (table/column names) come from the registry and are regex-guarded.
- Escaped HTML in the frontend (`escapeHtml`) for all rendered data.
- Generic error messages for 5xx responses; no stack traces or SQL leaked to clients.

### Data protection
- Secrets are only read from environment variables; integration rows never store secrets.
- `.env*` and `.data/` are gitignored; deployment check fails if secrets are tracked.
- Audit logging of sensitive actions (login, access denied, CRUD, approvals, sends).
- Append-only audit and financial ledger (mutation-blocking trigger).
- Soft deletes preserve history; financial documents are cancelled, not deleted.
- Signed, expiring storage URLs (R2 presigned / HMAC local tokens).
- Upload keys are sanitised and size-limited (`MAX_UPLOAD_BYTES`).

### Integrations
- Email marked sent only after the provider returns a message id.
- Webhooks verify signatures (PayFast fields, Yoco HMAC) and record events; they only create pending payments.
- Worker endpoint requires `x-worker-secret` with constant-time comparison.
- Manual delivery/publication recording is explicitly flagged as manual.
- Security headers: nosniff, DENY framing, referrer policy, permissions policy, no-store for API responses.

### Abuse & reliability
- Request IDs on every response; bounded list limits (max 200) and import row limits.
- Transactions for multi-step financial/deal operations; row locks prevent double-processing.
- Job retries with backoff and permanent-failure logging.

## Operational tasks before/at go-live ⬜

- [ ] Set a strong `AUTH_SECRET` (32+ random chars) even when using Supabase.
- [ ] Restrict Supabase network access / rotate keys; never expose the service-role key.
- [ ] Configure R2 bucket CORS and least-privilege tokens.
- [ ] Set `WORKER_SECRET` and rotate it periodically.
- [ ] Configure email domain SPF/DKIM/DMARC; verify the sender.
- [ ] Configure PayFast/Yoco production credentials and webhook URLs.
- [ ] Review role grants with the business owner (least privilege).
- [ ] Enable Supabase backups/PITR and record the policy in the app.
- [ ] Add rate limiting/WAF at the edge (Vercel/Cloudflare) for the public auth endpoints.
- [ ] Run a penetration test and a POPIA/data-protection review.
- [ ] Confirm the legal retention policy for financial records (South Africa: typically 5 years).

## Notes

- Rate limiting for login is delegated to Supabase Auth (production) and the edge; the app
  itself does not implement an in-memory limiter (serverless instances do not share memory).
- RLS is defence in depth: the API uses a privileged connection and enforces RBAC itself.
