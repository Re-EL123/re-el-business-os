import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows, query } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';

export function createKnowledgeRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('knowledge.articles.read', 'knowledge.*'), async (c) => {
    const stats = await row<any>(
      `select count(*)::int as total, count(*) filter (where status = 'published')::int as published,
              count(*) filter (where status = 'draft')::int as drafts, count(*) filter (where status = 'in_review')::int as in_review,
              count(*) filter (where review_due_at is not null and review_due_at <= current_date)::int as review_due
       from knowledge_articles where deleted_at is null`,
    );
    const byCategory = await rows<any>(
      `select coalesce(kc.name, 'Uncategorised') as category, count(*)::int as count
       from knowledge_articles ka left join knowledge_categories kc on kc.id = ka.category_id
       where ka.deleted_at is null group by 1 order by count desc`,
    );
    const pendingReview = await rows<any>(
      `select id, article_number, title, status, review_due_at, last_reviewed_at from knowledge_articles
       where deleted_at is null and (status = 'in_review' or (review_due_at is not null and review_due_at <= current_date + 30)) order by review_due_at asc nulls last limit 20`,
    );
    const feedback = await row<any>(`select count(*)::int as total, count(*) filter (where helpful)::int as helpful from knowledge_feedback`);
    const recent = await rows<any>(`select id, title, status, updated_at, version from knowledge_articles where deleted_at is null order by updated_at desc limit 10`);
    return ok(c, {
      stats: { total: stats?.total ?? 0, published: stats?.published ?? 0, drafts: stats?.drafts ?? 0, inReview: stats?.in_review ?? 0, reviewDue: stats?.review_due ?? 0 },
      byCategory, pendingReview, feedback: { total: feedback?.total ?? 0, helpful: feedback?.helpful ?? 0 }, recent,
    });
  });

  app.post('/articles/:id/publish', requirePermission('knowledge.articles.update', 'knowledge.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const article = await row<any>(`select * from knowledge_articles where id = $1 and deleted_at is null`, [id]);
    if (!article) throw ApiError.notFound('Knowledge article');
    if (article.status === 'published' && !body.force) throw ApiError.conflict('This article is already published. Use force to publish an update.', 'ARTICLE_ALREADY_PUBLISHED');
    if (article.status === 'archived') throw ApiError.conflict('Archived articles cannot be published. Restore it first.', 'ARTICLE_ARCHIVED');
    const nextVersion = Number(article.version ?? 1) + (article.status === 'published' ? 1 : 0);
    await query(
      `insert into knowledge_versions (article_id, version, title, content, change_notes, status, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [article.id, article.version ?? 1, article.title, article.content, body.change_notes ?? 'Published', 'published', c.get('auth').userId],
    ).catch(async () => {
      // Some schemas store the snapshot differently; record the audit trail regardless.
      await writeAudit(c, { action: 'knowledge.versions.snapshot_failed', entityType: 'knowledge_articles', entityId: id, module: 'knowledge', summary: 'Could not snapshot the article version before publishing' });
    });
    const updated = await row<any>(
      `update knowledge_articles set status = 'published', version = $2, last_reviewed_at = now(), review_due_at = current_date + interval '6 months', updated_at = now() where id = $1 returning *`,
      [id, nextVersion],
    );
    await writeAudit(c, { action: 'knowledge.articles.publish', entityType: 'knowledge_articles', entityId: id, module: 'knowledge', summary: `Published "${article.title}" (version ${nextVersion})`, before: { status: article.status }, after: { status: 'published' } });
    return ok(c, updated);
  });

  app.post('/articles/:id/feedback', requirePermission('knowledge.articles.read', 'knowledge.*'), async (c) => {
    const id = idParam(c);
    const body = await jsonBody(c);
    const article = await row<any>(`select id from knowledge_articles where id = $1 and deleted_at is null`, [id]);
    if (!article) throw ApiError.notFound('Knowledge article');
    const helpful = body.helpful === true;
    const created = await row<any>(
      `insert into knowledge_feedback (article_id, user_id, helpful, comments) values ($1,$2,$3,$4) returning *`,
      [id, c.get('auth').userId, helpful, body.comments ?? null],
    );
    return ok(c, created, {}, 201);
  });

  app.get('/articles/:id/full', requirePermission('knowledge.articles.read', 'knowledge.*'), async (c) => {
    const id = idParam(c);
    const article = await row<any>(
      `select ka.*, kc.name as category_name, p.full_name as author_name, o.full_name as owner_name
       from knowledge_articles ka left join knowledge_categories kc on kc.id = ka.category_id
       left join profiles p on p.id = ka.author_id left join profiles o on o.id = ka.owner_id
       where ka.id = $1 and ka.deleted_at is null`, [id],
    );
    if (!article) throw ApiError.notFound('Knowledge article');
    const versions = await rows<any>(`select * from knowledge_versions where article_id = $1 order by version desc`, [id]);
    const feedback = await rows<any>(`select kf.*, p.full_name from knowledge_feedback kf left join profiles p on p.id = kf.user_id where kf.article_id = $1 order by kf.created_at desc`, [id]);
    const tags = await rows<any>(`select t.* from knowledge_article_tags kat join knowledge_tags t on t.id = kat.tag_id where kat.article_id = $1`, [id]).catch(() => []);
    return ok(c, { ...article, versions, feedback, tags });
  });

  mountResourceRoutes(app, 'knowledge');
  return app;
}
