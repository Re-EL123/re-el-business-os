import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { row, rows, query } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody, intParam } from './helpers.js';
import { aiChat, aiDashboard, aiStatusSummary, decideAiApproval, getConversationFull, listAiApprovals, runAgent, toolDefinitionsForAgent } from '../services/ai-service.js';

export function createAiRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/status', requirePermission('ai.assistant.use', 'ai.agents.read', 'ai.*'), async (c) => ok(c, await aiStatusSummary(c.get('auth'))));
  app.get('/dashboard', requirePermission('ai.executions.read', 'ai.*'), async (c) => ok(c, await aiDashboard()));

  app.post('/chat', requirePermission('ai.assistant.use', 'ai.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await aiChat(c.get('auth'), {
      message: String(body.message ?? ''), conversation_id: body.conversation_id ?? null,
      agent_id: body.agent_id ?? null, agent_slug: body.agent_slug ?? null,
      context_type: body.context_type ?? null, context_id: body.context_id ?? null, trigger: 'chat',
    }, {}, c);
    return ok(c, result);
  });

  app.get('/conversations/mine', requirePermission('ai.assistant.use', 'ai.*'), async (c) => {
    const list = await rows<any>(
      `select c.id, c.title, c.status, c.last_message_at, c.created_at, a.name as agent_name, a.slug as agent_slug,
              (select count(*)::int from ai_messages m where m.conversation_id = c.id) as message_count
       from ai_conversations c left join ai_agents a on a.id = c.agent_id
       where c.user_id = $1 order by c.last_message_at desc nulls last limit $2`,
      [c.get('auth').userId, intParam(c, 'limit', 50, 1, 100)],
    );
    return ok(c, list);
  });

  app.get('/conversations/:id/full', requirePermission('ai.assistant.use', 'ai.*'), async (c) => ok(c, await getConversationFull(c.get('auth'), idParam(c))));

  app.post('/conversations/:id/archive', requirePermission('ai.assistant.use', 'ai.*'), async (c) => {
    const id = idParam(c);
    const convo = await row<any>(`select * from ai_conversations where id = $1`, [id]);
    if (!convo) throw (await import('../core/errors.js')).ApiError.notFound('Conversation');
    if (convo.user_id !== c.get('auth').userId) throw (await import('../core/errors.js')).ApiError.forbidden('You can only archive your own conversations.');
    const updated = await row<any>(`update ai_conversations set status = 'archived' where id = $1 returning *`, [id]);
    return ok(c, updated);
  });

  app.get('/agents', requirePermission('ai.agents.read', 'ai.*'), async (c) => {
    const agents = await rows<any>(`select id, slug, name, description, category, icon, is_active, max_steps, allowed_tools, permissions, requires_approval_for from ai_agents order by is_system desc, name asc`);
    const auth = c.get('auth');
    return ok(c, agents.map((a) => ({ ...a, available_tools: a.is_active ? toolDefinitionsForAgent(a, auth).map((t) => t.name) : [] })));
  });

  app.post('/agents/:id/run', requirePermission('ai.agents.execute', 'ai.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await runAgent(c.get('auth'), c.req.param('id'), {
      prompt: String(body.prompt ?? ''), conversation_id: body.conversation_id ?? null,
      context_type: body.context_type ?? null, context_id: body.context_id ?? null,
    }, c);
    return ok(c, result);
  });

  app.get('/approvals', requirePermission('ai.approvals.read', 'ai.*'), async (c) => ok(c, await listAiApprovals()));

  app.post('/approvals/:id/decide', requirePermission('ai.approvals.decide', 'ai.*'), async (c) => {
    const body = await jsonBody(c);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    return ok(c, await decideAiApproval(c.get('auth'), idParam(c), { decision, notes: body.notes }, c));
  });

  app.get('/executions/mine', requirePermission('ai.assistant.use', 'ai.*'), async (c) => {
    const list = await rows<any>(
      `select e.id, e.trigger, e.category, e.status, e.prompt, e.provider, e.model, e.tokens_in, e.tokens_out, e.estimated_cost, e.created_at, e.completed_at, a.name as agent_name
       from ai_executions e left join ai_agents a on a.id = e.agent_id where e.user_id = $1 order by e.created_at desc limit 50`,
      [c.get('auth').userId],
    );
    return ok(c, list);
  });

  app.get('/executions/:id/full', requirePermission('ai.executions.read', 'ai.*'), async (c) => {
    const id = idParam(c);
    const execution = await row<any>(
      `select e.*, a.name as agent_name, p.full_name as user_name from ai_executions e left join ai_agents a on a.id = e.agent_id left join profiles p on p.id = e.user_id where e.id = $1`, [id],
    );
    if (!execution) throw (await import('../core/errors.js')).ApiError.notFound('AI execution');
    const toolCalls = await rows<any>(`select * from ai_tool_calls where execution_id = $1 order by created_at asc`, [id]);
    const approvals = await rows<any>(`select * from ai_approvals where execution_id = $1 order by created_at asc`, [id]);
    return ok(c, { ...execution, tool_calls: toolCalls, approvals });
  });

  mountResourceRoutes(app, 'ai');
  return app;
}
