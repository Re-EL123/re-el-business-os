/**
 * Cloudflare Worker: cron scheduler for Re-EL Business OS.
 *
 * It only calls the bounded job processor endpoint; the actual jobs run in the
 * Vercel function against PostgreSQL. No business data is stored in the Worker.
 *
 * Required configuration (wrangler secret / vars):
 *   APP_URL        e.g. https://app.reel.example
 *   WORKER_SECRET  shared secret, must match the Vercel environment variable
 *
 * Deploy with `wrangler deploy` (see wrangler.toml) after setting the secrets.
 */

interface Env {
  APP_URL: string;
  WORKER_SECRET: string;
  JOB_BATCH_LIMIT?: string;
}

interface ScheduledController {
  scheduledTime: number;
  cron: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

async function processJobs(env: Env, reason: string): Promise<void> {
  const base = String(env.APP_URL ?? '').replace(/\/$/, '');
  if (!base) throw new Error('APP_URL is not configured for the worker.');
  if (!env.WORKER_SECRET) throw new Error('WORKER_SECRET is not configured for the worker.');
  const limit = Math.min(50, Math.max(1, Number(env.JOB_BATCH_LIMIT ?? 15)));

  const res = await fetch(`${base}/api/v1/automation/process-jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-secret': env.WORKER_SECRET },
    body: JSON.stringify({ limit, reason }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Job processor responded ${res.status}: ${text.slice(0, 300)}`);
  console.log(`[cron] processed jobs (${reason}): ${text.slice(0, 300)}`);
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(processJobs(env, `cron:${controller.cron}`));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response(JSON.stringify({ ok: true, worker: 'reel-cron' }), { headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/run' && request.method === 'POST') {
      try {
        await processJobs(env, 'manual');
        return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }
    return new Response('Re-EL cron worker. POST /run or use the cron trigger.', { status: 404 });
  },
};
