import { serve } from '@hono/node-server';
import { createDevApp } from './app.js';
import { closeDb, getDb } from './core/db.js';
import { ensurePeriodicJobs, processJobs } from './jobs/processor.js';

const port = Number(process.env.PORT ?? 8787);
const app = createDevApp();

async function bootstrapDatabase() {
  try {
    await getDb();
    console.log('[dev] database ready (PostgreSQL via DATABASE_URL or local PGlite)');
  } catch (err) {
    console.error('[dev] database initialisation failed:', (err as Error).message);
  }
}

let processing = false;
async function tick() {
  if (processing) return;
  processing = true;
  try {
    await ensurePeriodicJobs();
    const result = await processJobs({ limit: 5, workerId: 'dev-interval' });
    if (result.processed > 0) console.log(`[dev] processed ${result.processed} background job(s)`);
  } catch (err) {
    console.error('[dev] background job processing failed:', (err as Error).message);
  } finally {
    processing = false;
  }
}

await bootstrapDatabase();

serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
  console.log(`[dev] Re-EL Business OS API listening on http://127.0.0.1:${info.port}`);
  console.log('[dev] Auth mode:', process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY ? 'supabase' : 'local (development only)');
});

// Local development only: process the PostgreSQL job queue on an interval.
// In production the Cloudflare Worker cron calls /api/v1/automation/process-jobs.
const timer = setInterval(tick, 60_000);
timer.unref();
void tick();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  console.log(`\n[dev] ${signal} received, shutting down`);
  await closeDb().catch(() => null);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
