import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { rows } from '../core/db.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody, pdfResponse } from './helpers.js';
import {
  createQuotation, updateQuotation, reviseQuotation, sendQuotation, acceptQuotation, getQuotationFull, quotationPdf,
  createProposal, updateProposal, sendProposal, acceptProposal, getProposalFull, proposalPdf,
  moveOpportunityStage, loseOpportunity, winOpportunity, salesDashboard, openOpportunityBoard,
} from '../services/sales-service.js';

export function createSalesRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate);

  app.get('/dashboard', requirePermission('sales.opportunities.read', 'sales.quotations.read', 'sales.*'), async (c) => ok(c, await salesDashboard()));

  // ----- Opportunities -----
  app.get('/opportunities/board', requirePermission('sales.opportunities.read', 'sales.*'), async (c) => {
    const stages = await rows<any>(
      `select s.id, s.pipeline_id, s.name, s.position, s.probability, s.is_won, s.is_lost
       from pipeline_stages s join pipelines p on p.id = s.pipeline_id where p.is_default = true order by s.position`,
    );
    const opportunities = await openOpportunityBoard();
    const summary = await rows<any>(
      `select pipeline_stage, count(*)::int as count, coalesce(sum(estimated_value * probability / 100.0), 0) as weighted_value, coalesce(sum(estimated_value), 0) as total_value,
              coalesce(sum(estimated_value / nullif(probability, 0) * 100), 0) as pipeline_value
       from opportunities where deleted_at is null and status = 'open' group by pipeline_stage`,
    );
    return ok(c, { stages, opportunities, summary });
  });

  app.post('/opportunities/:id/stage', requirePermission('sales.opportunities.update', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    const stageId = String(body.pipeline_stage_id ?? body.stage_id ?? '');
    return ok(c, await moveOpportunityStage(c.get('auth'), idParam(c), stageId, c));
  });

  app.post('/opportunities/:id/lose', requirePermission('sales.opportunities.update', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await loseOpportunity(c.get('auth'), idParam(c), { loss_reason: String(body.loss_reason ?? ''), competitor: body.competitor ?? null, notes: body.notes ?? null }, c));
  });

  app.post('/opportunities/:id/win', requirePermission('sales.opportunities.update', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await winOpportunity(c.get('auth'), idParam(c), {
      quotation_id: body.quotation_id ?? null,
      project_template_id: body.project_template_id ?? null,
      project_manager_id: body.project_manager_id ?? null,
      project_name: body.project_name ?? null,
      due_date: body.due_date ?? null,
      create_invoice: body.create_invoice !== false,
      invoice_due_days: body.invoice_due_days !== undefined ? Number(body.invoice_due_days) : undefined,
      payment_terms: body.payment_terms ?? null,
      onboarding_notes: body.onboarding_notes ?? null,
    }, c);
    return ok(c, result, { note: 'Opportunity won. Project, onboarding tasks and invoice draft were created in one transaction.' });
  });

  // ----- Quotations -----
  app.post('/quotations', requirePermission('sales.quotations.create', 'sales.*'), async (c) => {
    const created = await createQuotation(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, {}, 201);
  });
  app.get('/quotations/:id/full', requirePermission('sales.quotations.read', 'sales.*'), async (c) => ok(c, await getQuotationFull(idParam(c))));
  app.patch('/quotations/:id', requirePermission('sales.quotations.update', 'sales.*'), async (c) => ok(c, await updateQuotation(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.put('/quotations/:id', requirePermission('sales.quotations.update', 'sales.*'), async (c) => ok(c, await updateQuotation(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.post('/quotations/:id/revise', requirePermission('sales.quotations.create', 'sales.*'), async (c) => ok(c, await reviseQuotation(c.get('auth'), idParam(c), await jsonBody(c), c), {}, 201));
  app.post('/quotations/:id/send', requirePermission('sales.quotations.send', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await sendQuotation(c.get('auth'), idParam(c), { method: body.method === 'manual' ? 'manual' : 'email', email: body.email, note: body.note }, c));
  });
  app.post('/quotations/:id/accept', requirePermission('sales.quotations.update', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    const auth = c.get('auth');
    return ok(c, await acceptQuotation(idParam(c), { accepted_by_name: String(body.accepted_by_name ?? auth.fullName), accepted_by_email: body.accepted_by_email ?? auth.email, note: body.note }, { auth, c, source: 'staff' }));
  });
  app.get('/quotations/:id/pdf', requirePermission('sales.quotations.read', 'sales.*'), async (c) => pdfResponse(c, await quotationPdf(idParam(c)), c.req.query('download') === '1' ? 'attachment' : 'inline'));

  // ----- Proposals -----
  app.post('/proposals', requirePermission('sales.proposals.create', 'sales.*'), async (c) => {
    const created = await createProposal(c.get('auth'), await jsonBody(c) as any, c);
    return ok(c, created, {}, 201);
  });
  app.get('/proposals/:id/full', requirePermission('sales.proposals.read', 'sales.*'), async (c) => ok(c, await getProposalFull(idParam(c))));
  app.patch('/proposals/:id', requirePermission('sales.proposals.update', 'sales.*'), async (c) => ok(c, await updateProposal(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.put('/proposals/:id', requirePermission('sales.proposals.update', 'sales.*'), async (c) => ok(c, await updateProposal(c.get('auth'), idParam(c), await jsonBody(c) as any, c)));
  app.post('/proposals/:id/send', requirePermission('sales.proposals.send', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    return ok(c, await sendProposal(c.get('auth'), idParam(c), { method: body.method === 'manual' ? 'manual' : 'email', email: body.email, note: body.note }, c));
  });
  app.post('/proposals/:id/accept', requirePermission('sales.proposals.update', 'sales.*'), async (c) => {
    const body = await jsonBody(c);
    const auth = c.get('auth');
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
    return ok(c, await acceptProposal(idParam(c), { accepted_by_name: String(body.accepted_by_name ?? auth.fullName), accepted_by_email: body.accepted_by_email ?? auth.email, signature_text: body.signature_text, notes: body.notes }, { auth, c, source: 'staff', ip }));
  });
  app.get('/proposals/:id/pdf', requirePermission('sales.proposals.read', 'sales.*'), async (c) => pdfResponse(c, await proposalPdf(idParam(c)), c.req.query('download') === '1' ? 'attachment' : 'inline'));

  mountResourceRoutes(app, 'sales');
  return app;
}
