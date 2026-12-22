import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

/**
 * Record publication of content. There is no social CMS/publishing API connected, so this endpoint
 * only records a MANUAL publication with the URL where it was published. It never claims automatic publishing.
 */
export async function markContentPublished(auth: AuthContext, id: string, input: { published_url: string; channel?: string; note?: string }, c?: Ctx) {
  assertPerm(auth, 'marketing.content.update');
  const url = String(input.published_url ?? '').trim();
  if (!/^https?:\/\/.+/i.test(url)) throw ApiError.validation('A valid published URL (http or https) is required to record a manual publication.', [{ field: 'published_url', message: 'Enter the URL where the content was published.' }]);
  return withTransaction(async () => {
    const content = await row<any>(`select * from content_items where id = $1 and deleted_at is null for update`, [id]);
    if (!content) throw ApiError.notFound('Content item');
    if (content.status === 'Archived') throw ApiError.conflict('Archived content cannot be published.', 'CONTENT_ARCHIVED');
    if (content.status === 'Published' && content.published_url && content.published_url !== url) {
      throw ApiError.conflict('This content is already marked as published at a different URL.', 'CONTENT_ALREADY_PUBLISHED');
    }
    const updated = await row<any>(
      `update content_items set status = 'Published', published_at = coalesce(published_at, now()), published_url = $2 where id = $1 returning *`,
      [id, url],
    );
    await query(
      `insert into content_publications (content_item_id, channel, published_url, status, external_id, error, published_at, created_by)
       values ($1,$2,$3,'published',$4,$5,now(),$6)`,
      [id, input.channel || content.channel || 'other', url, null, `Recorded manually by ${auth.email}. No external publishing API was called. ${input.note ?? ''}`.trim(), auth.userId],
    );
    await query(`update content_calendar set status = 'published' where content_item_id = $1 and status in ('planned','scheduled')`, [id]);
    await writeAudit(c, { action: 'marketing.content.mark_published', entityType: 'content_items', entityId: id, module: 'marketing', summary: `Recorded manual publication of "${content.title}" at ${url}`, before: { status: content.status }, after: { status: 'Published', published_url: url } });
    return updated;
  });
}

export async function marketingDashboard() {
  const campaignStats = await rows<any>(
    `select status, count(*)::int as count, coalesce(sum(budget),0) as budget, coalesce(sum(spend),0) as spend from marketing_campaigns where deleted_at is null group by 1 order by 1`,
  );
  const contentStats = await rows<any>(`select status, count(*)::int as count from content_items where deleted_at is null group by 1 order by 1`);
  const upcoming = await rows<any>(
    `select cc.id, cc.scheduled_date, cc.scheduled_time, cc.channel, cc.status, ci.id as content_item_id, ci.title
     from content_calendar cc join content_items ci on ci.id = cc.content_item_id
     where cc.scheduled_date >= current_date and cc.status in ('planned','scheduled') order by cc.scheduled_date asc limit 15`,
  );
  const metricRows = await rows<any>(
    `select metric_name, coalesce(sum(value),0) as total, count(*)::int as entries, max(metric_date) as latest_date
     from marketing_metrics where metric_date >= current_date - 30 group by 1 order by 1`,
  );
  const byChannel = await rows<any>(
    `select coalesce(channel, 'Unspecified') as channel, coalesce(sum(value),0) as total
     from marketing_metrics where metric_name in ('leads','conversions') and metric_date >= current_date - 30 group by 1 order by total desc`,
  );
  const seoOpen = await row<any>(`select count(*) filter (where status in ('open','in_progress'))::int as open_issues from seo_observations`);
  const attributedLeads = await row<any>(`select count(*)::int as count from leads where campaign_id is not null and deleted_at is null`);
  const attributedOpps = await row<any>(`select count(*)::int as count, coalesce(sum(estimated_value),0) as value, count(*) filter (where status = 'won')::int as won from opportunities where campaign_id is not null and deleted_at is null`);
  return {
    campaigns: campaignStats.map((c) => ({ status: c.status, count: c.count, budget: Number(c.budget), spend: Number(c.spend) })),
    content: contentStats.map((c) => ({ status: c.status, count: c.count })),
    upcoming, metrics: metricRows.map((m) => ({ metric_name: m.metric_name, total: Number(m.total), entries: m.entries, latest_date: m.latest_date })),
    leadsByChannel: byChannel.map((c) => ({ channel: c.channel, total: Number(c.total) })),
    seoOpenIssues: Number(seoOpen?.open_issues ?? 0),
    attribution: { leads: Number(attributedLeads?.count ?? 0), opportunities: Number(attributedOpps?.count ?? 0), pipelineValue: Number(attributedOpps?.value ?? 0), won: Number(attributedOpps?.won ?? 0) },
    note: 'Metrics are shown exactly as recorded manually or imported from connected integrations. Nothing is estimated or generated.',
  };
}
