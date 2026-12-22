import { Hono } from 'hono';
import { authenticate, requirePortal } from '../core/auth.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { jsonBody, pdfResponse } from './helpers.js';
import {
  portalBootstrap, portalDashboard, portalProjects, portalProjectDetail, portalDeliverableDecision,
  portalQuotations, portalQuotationDetail, portalAcceptQuotation, portalProposals, portalProposalDetail, portalAcceptProposal,
  portalInvoices, portalInvoiceDetail, portalReceipts, portalTickets, portalCreateTicket, portalTicketDetail, portalReplyTicket,
  portalServiceRequests, portalCreateServiceRequest, portalDocuments, portalDocumentDownload, portalSubmitFeedback, portalUpdateProfile,
  quotationPdf, proposalPdf, invoicePdf,
} from '../services/portal-service.js';

/**
 * Client portal API. Mounted by the system function under /api/v1/system/portal.
 * Every call is scoped server-side to the companies/contacts linked to the signed-in
 * client user (client_users) — clients can never request another tenant's records.
 */
export function createPortalRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', authenticate, requirePortal());

  app.get('/bootstrap', async (c) => ok(c, await portalBootstrap(c.get('auth'))));
  app.get('/dashboard', async (c) => ok(c, await portalDashboard(c.get('auth'))));

  app.get('/projects', async (c) => ok(c, await portalProjects(c.get('auth'))));
  app.get('/projects/:id', async (c) => ok(c, await portalProjectDetail(c.get('auth'), idParam(c))));
  app.post('/deliverables/:id/decision', async (c) => {
    const body = await jsonBody(c);
    const decision = body.decision === 'request_revision' ? 'request_revision' : 'approve';
    return ok(c, await portalDeliverableDecision(c.get('auth'), idParam(c), { decision, note: body.note }, c));
  });

  app.get('/quotations', async (c) => ok(c, await portalQuotations(c.get('auth'))));
  app.get('/quotations/:id', async (c) => ok(c, await portalQuotationDetail(c.get('auth'), idParam(c), { mark_viewed: c.req.query('mark_viewed') === '1' })));
  app.post('/quotations/:id/accept', async (c) => {
    const body = await jsonBody(c);
    return ok(c, await portalAcceptQuotation(c.get('auth'), idParam(c), { accepted_by_name: String(body.accepted_by_name ?? ''), accepted_by_email: body.accepted_by_email, note: body.note }, c));
  });
  app.get('/quotations/:id/pdf', async (c) => pdfResponse(c, await quotationPdf(idParam(c), c.get('auth').clientCompanyIds)));

  app.get('/proposals', async (c) => ok(c, await portalProposals(c.get('auth'))));
  app.get('/proposals/:id', async (c) => ok(c, await portalProposalDetail(c.get('auth'), idParam(c))));
  app.post('/proposals/:id/accept', async (c) => {
    const body = await jsonBody(c);
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
    const result = await portalAcceptProposal(c.get('auth'), idParam(c), { accepted_by_name: String(body.accepted_by_name ?? ''), accepted_by_email: body.accepted_by_email, signature_text: body.signature_text, notes: body.notes }, c);
    return ok(c, { ...(result as object), ip_recorded: Boolean(ip) });
  });
  app.get('/proposals/:id/pdf', async (c) => pdfResponse(c, await proposalPdf(idParam(c), c.get('auth').clientCompanyIds)));

  app.get('/invoices', async (c) => ok(c, await portalInvoices(c.get('auth'))));
  app.get('/invoices/:id', async (c) => ok(c, await portalInvoiceDetail(c.get('auth'), idParam(c))));
  app.get('/invoices/:id/pdf', async (c) => pdfResponse(c, await invoicePdf(idParam(c), c.get('auth').clientCompanyIds)));
  app.get('/receipts', async (c) => ok(c, await portalReceipts(c.get('auth'))));

  app.get('/tickets', async (c) => ok(c, await portalTickets(c.get('auth'))));
  app.post('/tickets', async (c) => {
    const body = await jsonBody(c);
    const created = await portalCreateTicket(c.get('auth'), { subject: String(body.subject ?? ''), description: String(body.description ?? ''), category: body.category, priority: body.priority }, c);
    return ok(c, created, {}, 201);
  });
  app.get('/tickets/:id', async (c) => ok(c, await portalTicketDetail(c.get('auth'), idParam(c))));
  app.post('/tickets/:id/reply', async (c) => {
    const body = await jsonBody(c);
    return ok(c, await portalReplyTicket(c.get('auth'), idParam(c), String(body.body ?? ''), c), {}, 201);
  });

  app.get('/service-requests', async (c) => ok(c, await portalServiceRequests(c.get('auth'))));
  app.post('/service-requests', async (c) => {
    const body = await jsonBody(c);
    const created = await portalCreateServiceRequest(c.get('auth'), { title: String(body.title ?? ''), description: body.description, priority: body.priority }, c);
    return ok(c, created, {}, 201);
  });

  app.get('/documents', async (c) => ok(c, await portalDocuments(c.get('auth'))));
  app.get('/documents/:id/download', async (c) => ok(c, await portalDocumentDownload(c.get('auth'), idParam(c), c)));

  app.post('/feedback', async (c) => {
    const body = await jsonBody(c);
    const created = await portalSubmitFeedback(c.get('auth'), {
      project_id: body.project_id ?? null, satisfaction_rating: body.satisfaction_rating !== undefined ? Number(body.satisfaction_rating) : undefined,
      service_rating: body.service_rating !== undefined ? Number(body.service_rating) : undefined, project_rating: body.project_rating !== undefined ? Number(body.project_rating) : undefined,
      written_feedback: body.written_feedback, improvement_suggestions: body.improvement_suggestions, testimonial_permission: Boolean(body.testimonial_permission),
    }, c);
    return ok(c, created, {}, 201);
  });

  app.patch('/profile', async (c) => {
    const body = await jsonBody(c);
    return ok(c, await portalUpdateProfile(c.get('auth'), { full_name: body.full_name, phone: body.phone, job_title: body.job_title, timezone: body.timezone }, c));
  });

  return app;
}
