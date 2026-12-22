import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { rows } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import { markContentPublished, marketingDashboard } from '../services/marketing-service.js';
import { analyticsStatus, calendarStatus } from '../integrations/calendar.js';

export function createMarketingRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('marketing.campaigns.read', 'marketing.content.read', 'marketing.analytics.read', 'marketing.*'), async (c) => ok(c, await marketingDashboard()));

  app.get('/content/:id/full', requirePermission('marketing.content.read', 'marketing.*'), async (c) => {
    const id = idParam(c);
    const { row } = await import('../core/db.js');
    const content = await row<any>(
      `select ci.*, u.full_name as owner_name, ca.name as campaign_name
       from content_items ci left join profiles u on u.id = ci.owner_id
       left join marketing_campaigns ca on ca.id = ci.campaign_id
       where ci.id = $1 and ci.deleted_at is null`, [id],
    );
    if (!content) throw (await import('../core/errors.js')).ApiError.notFound('Content item');
    const publications = await rows<any>(`select * from content_publications where content_item_id = $1 order by created_at desc`, [id]);
    const calendar = await rows<any>(`select * from content_calendar where content_item_id = $1 order by scheduled_date asc`, [id]);
    const assets = await rows<any>(`select ca.*, ba.name as asset_name, ba.asset_type from content_assets ca left join brand_assets ba on ba.id = ca.brand_asset_id where ca.content_item_id = $1`, [id]);
    return ok(c, { ...content, publications, calendar, assets });
  });

  /** Record a MANUAL publication. No social platform API is connected; nothing is auto-published. */
  app.post('/content/:id/mark-published', requirePermission('marketing.content.update', 'marketing.*'), async (c) => {
    const body = await jsonBody(c);
    const updated = await markContentPublished(c.get('auth'), idParam(c), { published_url: String(body.published_url ?? ''), channel: body.channel, note: body.note }, c);
    return ok(c, updated, { note: 'Publication was recorded manually. No external publishing API was called.' });
  });

  app.get('/calendar/upcoming', requirePermission('marketing.calendar.read', 'marketing.content.read', 'marketing.*'), async (c) => {
    const days = Math.min(180, Math.max(1, Number(c.req.query('days') ?? 60)));
    const items = await rows<any>(
      `select cc.id, cc.scheduled_date, cc.scheduled_time, cc.channel, cc.status, cc.notes, ci.id as content_item_id, ci.title, ci.content_type, ci.status as content_status
       from content_calendar cc join content_items ci on ci.id = cc.content_item_id
       where cc.scheduled_date between current_date - 7 and current_date + ($1 || ' days')::int
       order by cc.scheduled_date asc, cc.scheduled_time asc nulls first`, [String(days)],
    );
    return ok(c, items);
  });

  app.get('/integrations/status', requirePermission('marketing.analytics.read', 'marketing.campaigns.read', 'marketing.*'), async (c) => ok(c, {
    analytics: analyticsStatus(),
    calendar: calendarStatus(),
    publishing: { configured: false, note: 'No social media publishing API is connected. Publications are recorded manually with the live URL.' },
  }));

  mountResourceRoutes(app, 'marketing');
  return app;
}
