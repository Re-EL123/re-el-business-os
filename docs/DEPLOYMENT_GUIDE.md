# Deployment Guide

Production target: **Vercel** (12 functions + static frontend), **Supabase** (PostgreSQL +
Auth), **Cloudflare R2** (files), **Cloudflare Worker** (cron), plus optional email,
WhatsApp, Google, PayFast/Yoco and AI providers.

## 1. Prerequisites

- Node.js 20+ locally, a Vercel account (Hobby supports 12 functions), a Supabase project,
  a Cloudflare account with an R2 bucket.
- Repo cloned and `npm install` run.

## 2. Supabase

1. Create a project and copy the PostgreSQL connection string (Settings → Database).
   Use the pooler connection string for serverless (`?sslmode=require`).
2. Copy Project URL, anon key and service_role key (Settings → API).
3. Apply the migrations (once, from your machine):
   ```bash
   export DATABASE_URL="postgresql://…supabase…"
   for f in database/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
   ```
   The migrations create `auth`-compatible objects only if absent, so they are safe on
   Supabase. Do **not** run the development seed in production.
4. Create your first user in Supabase Auth (or invite one). The first authenticated user is
   automatically given the Super Administrator and Business Owner roles.

## 3. Cloudflare R2

1. Create a bucket (e.g. `reel-documents`).
2. Create an API token with object read/write for that bucket.
3. Collect `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`.
4. Configure CORS on the bucket to allow `PUT`/`GET` from your app origin.

## 4. Email

Primary: Re-EL Mailer (`REEL_MAILER_URL`, `REEL_MAILER_API_KEY`, optional
`REEL_MAILER_SEND_PATH`, `REEL_MAILER_HEALTH_PATH`, `REEL_MAILER_MAILBOX_ID`,
`REEL_MAILER_FROM`). Fallback: Resend (`RESEND_API_KEY`, `RESEND_FROM`). Set
`EMAIL_FROM_ADDRESS` / `EMAIL_FROM_NAME` to a verified sender.

## 5. Vercel

```bash
npm i -g vercel
vercel link
```

Set the environment variables (Production and Preview) from `.env.example`:

```bash
vercel env add DATABASE_URL
vercel env add SUPABASE_URL
vercel env add SUPABASE_ANON_KEY
vercel env add SUPABASE_SERVICE_ROLE_KEY
vercel env add AUTH_SECRET            # long random string (32+ chars)
vercel env add R2_ACCOUNT_ID
vercel env add R2_ACCESS_KEY_ID
vercel env add R2_SECRET_ACCESS_KEY
vercel env add R2_BUCKET_NAME
vercel env add REEL_MAILER_URL
vercel env add REEL_MAILER_API_KEY
vercel env add EMAIL_FROM_ADDRESS
vercel env add WORKER_SECRET
vercel env add APP_URL                # https://your-domain
```

Deploy:

```bash
npm run verify      # functions/migrations/env/typecheck/tests/build
vercel --prod
```

`vercel.json` builds with Vite into `dist/`, rewrites `/api/v1/<module>/*` to the 12 functions,
serves the portal at `/portal`, and falls back to the SPA for other routes.
`check-vercel-functions.js` fails the build if more than 12 functions or nested `api/`
entries are ever added.

## 6. Cloudflare Worker cron

```bash
cd workers/cron
npx wrangler login
npx wrangler secret put APP_URL        # https://your-domain
npx wrangler secret put WORKER_SECRET  # same value as Vercel WORKER_SECRET
npx wrangler deploy
```

The cron runs every 5 minutes and calls `POST /api/v1/automation/process-jobs` with the
worker secret. It does not store business data.

## 7. Optional integrations

| Feature | Variables |
|---------|-----------|
| WhatsApp Business | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `WHATSAPP_TEMPLATE_LANGUAGE` |
| Google Calendar / Search Console / Analytics | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_CALENDAR_ID`, `GOOGLE_SEARCH_CONSOLE_SITE_URL`, `GOOGLE_ANALYTICS_PROPERTY_ID` (or `GOOGLE_SERVICE_ACCOUNT_JSON`) |
| PayFast | `PAYFAST_MERCHANT_ID`, `PAYFAST_MERCHANT_KEY`, `PAYFAST_PASSPHRASE`, `PAYFAST_MODE`, `PAYFAST_VALIDATE` |
| Yoco | `YOCO_SECRET_KEY`, `YOCO_WEBHOOK_SECRET` |
| AI | `AI_PROVIDER`, `AI_MODEL` and the matching key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_AI_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`) |
| GitHub | `GITHUB_TOKEN` |

Unconfigured integrations are shown as "Not configured" in the app; nothing is faked.

## 8. Domain & post-deployment checks

1. Point the domain to Vercel and set `APP_URL` accordingly.
2. `curl https://your-domain/api/v1/system/health` → `{ success: true }`.
3. Sign in, confirm the dashboard, create a record, upload a document.
4. In Administration → Integrations, run the read-only tests (email provider check never sends mail).
5. Confirm the Worker runs (`wrangler tail`) and jobs appear in Administration → Background jobs.
6. Client portal: link a company to a portal user in Administration → Users & portal access,
   then sign in at `/portal`.

## 9. Rollback & backups

- Vercel keeps previous deployments; roll back from the dashboard.
- Database backups/PITR are managed by Supabase (Database → Backups). The app records and
  displays backup records but cannot dump PostgreSQL from a serverless function.
- Migrations are forward-only; take a backup before applying new ones.
