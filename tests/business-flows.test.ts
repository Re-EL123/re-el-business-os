import { describe, expect, it, beforeAll } from 'vitest';
import { createTestApp, json, loginAs, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});

const ACME_COMPANY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACME_CLIENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

describe('Business scenario: lead → quotation → won deal → invoice → verified payment', () => {
  it('runs the full revenue flow without inventing financial state', async () => {
    // 1. Create a lead through the validated quick-create endpoint.
    const leadRes = await ctx.request('/api/v1/crm/leads/quick', {
      method: 'POST',
      body: JSON.stringify({ title: 'Integration Test Co rebrand', contact_name: 'Test Contact', email: 'test@example.com', estimated_value: 20000 }),
    });
    const lead = await json(leadRes);
    expect(leadRes.status, JSON.stringify(lead)).toBe(201);
    const leadId = lead.data.id;

    // 2. Score the lead (transparent rules, not AI).
    const score = await json(await ctx.request(`/api/v1/crm/leads/${leadId}/score`, { method: 'POST', body: '{}' }));
    expect(score.data.breakdown.method).toBe('rules-based-v1');
    expect(score.data.lead.score).toBeGreaterThan(0);

    // 3. Convert it into an opportunity (company/contact created or linked).
    const converted = await json(await ctx.request(`/api/v1/crm/leads/${leadId}/convert`, { method: 'POST', body: JSON.stringify({ estimated_value: 20000 }) }));
    expect(converted.success, JSON.stringify(converted)).toBe(true);
    const opportunityId = converted.data.opportunity.id;

    // 4. Build a quotation for the same opportunity.
    const quotationRes = await ctx.request('/api/v1/sales/quotations', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Integration Test Co rebrand quotation',
        company_id: ACME_COMPANY, client_id: ACME_CLIENT, opportunity_id: opportunityId, currency: 'ZAR', tax_rate: 15,
        items: [
          { description: 'Brand identity', quantity: 1, unit_price: 10000, discount_percent: 0, tax_rate: 15 },
          { description: 'Print collateral', quantity: 2, unit_price: 2500, discount_percent: 10, tax_rate: 15 },
        ],
      }),
    });
    const quotation = await json(quotationRes);
    expect(quotationRes.status, JSON.stringify(quotation)).toBe(201);
    expect(Number(quotation.data.subtotal)).toBe(15000);
    expect(Number(quotation.data.discount_total)).toBe(500);
    expect(Number(quotation.data.tax_total)).toBeCloseTo(2175, 2);
    expect(Number(quotation.data.grand_total)).toBeCloseTo(16675, 2);

    // 5. Client accepts the quotation (staff-recorded acceptance).
    const accepted = await json(await ctx.request(`/api/v1/sales/quotations/${quotation.data.id}/accept`, { method: 'POST', body: JSON.stringify({ accepted_by_name: 'Test Contact', accepted_by_email: 'test@example.com', note: 'Accepted in integration test' }) }));
    expect(accepted.data.status).toBe('Accepted');

    // 6. Close the deal: project + invoice draft in one transaction.
    const wonRes = await ctx.request(`/api/v1/sales/opportunities/${opportunityId}/win`, {
      method: 'POST',
      body: JSON.stringify({ quotation_id: quotation.data.id, project_name: 'Integration Test Co project', create_invoice: true }),
    });
    const won = await json(wonRes);
    expect(wonRes.status, JSON.stringify(won)).toBe(200);
    const invoiceId = won.data.invoice?.id ?? won.data.invoice_id;
    expect(invoiceId).toBeTruthy();
    expect(won.data.project?.id ?? won.data.project_id).toBeTruthy();

    const invoiceFull = await json(await ctx.request(`/api/v1/finance/invoices/${invoiceId}/full`));
    expect(invoiceFull.data.status).toBe('Draft');
    expect(invoiceFull.data.invoice_number).toBeNull();

    // 7. Issue the invoice: a real number is assigned atomically.
    const issued = await json(await ctx.request(`/api/v1/finance/invoices/${invoiceId}/issue`, { method: 'POST', body: '{}' }));
    expect(issued.data.status).toBe('Issued');
    expect(issued.data.invoice_number).toMatch(/^RE-INV-/);
    const grandTotal = Number(issued.data.grand_total);

    // 8. Record a payment (pending) and verify it.
    const paymentRes = await ctx.request('/api/v1/finance/payments', {
      method: 'POST',
      body: JSON.stringify({ invoice_id: invoiceId, amount: grandTotal, payment_method: 'eft', transaction_id: 'TEST-EFT-1' }),
    });
    const payment = await json(paymentRes);
    expect(paymentRes.status, JSON.stringify(payment)).toBe(201);
    expect(payment.data.verification_status).toBe('pending');

    const verified = await json(await ctx.request(`/api/v1/finance/payments/${payment.data.id}/verify`, { method: 'POST', body: JSON.stringify({ notes: 'Bank statement matched' }) }));
    expect(verified.data.payment.verification_status).toBe('verified');
    expect(verified.data.receipt.receipt_number).toMatch(/^RE-RC-/);
    expect(verified.data.invoice.status).toBe('Paid');
    expect(Number(verified.data.invoice.balance_due)).toBe(0);

    // Overpayment must be rejected at verification time (the invoice is already fully paid).
    const overpay = await json(await ctx.request('/api/v1/finance/payments', { method: 'POST', body: JSON.stringify({ invoice_id: invoiceId, amount: 1, payment_method: 'eft' }) }));
    const overVerify = await ctx.request(`/api/v1/finance/payments/${overpay.data.id}/verify`, { method: 'POST', body: '{}' });
    expect(overVerify.status).toBe(422);
  });
});

describe('Business scenario: marketing attribution to sales', () => {
  it('records a manual publication and attributes a lead and opportunity', async () => {
    const campaignRes = await ctx.request('/api/v1/marketing/resources/marketing_campaigns', {
      method: 'POST',
      body: JSON.stringify({ name: 'Attribution campaign', objective: 'Generate leads', channel: 'social', status: 'active', budget: 5000, start_date: new Date().toISOString().slice(0, 10) }),
    });
    const campaign = await json(campaignRes);
    expect(campaignRes.status, JSON.stringify(campaign)).toBe(201);
    const campaignId = campaign.data.id;

    const contentRes = await ctx.request('/api/v1/marketing/resources/content_items', {
      method: 'POST',
      body: JSON.stringify({ title: 'Attribution post', content_type: 'social_post', channel: 'linkedin', status: 'Approved', campaign_id: campaignId }),
    });
    const content = await json(contentRes);
    expect(contentRes.status, JSON.stringify(content)).toBe(201);

    // Manual publication: requires a real URL, and records that no API was called.
    const published = await json(await ctx.request(`/api/v1/marketing/content/${content.data.id}/mark-published`, {
      method: 'POST', body: JSON.stringify({ published_url: 'https://example.com/posts/attribution', note: 'Posted by hand' }),
    }));
    expect(published.data.status).toBe('Published');

    // A lead and an opportunity attributed to the campaign.
    const leadRes = await ctx.request('/api/v1/crm/resources/leads', { method: 'POST', body: JSON.stringify({ title: 'Attributed lead', status: 'New', source: 'LinkedIn', campaign_id: campaignId }) });
    const lead = await json(leadRes);
    expect(leadRes.status, JSON.stringify(lead)).toBe(201);
    await ctx.request('/api/v1/sales/resources/opportunities', {
      method: 'POST',
      body: JSON.stringify({ title: 'Attributed opportunity', status: 'open', organisation_id: ACME_COMPANY, estimated_value: 12000, currency: 'ZAR', probability: 20, pipeline_stage: 'New opportunity', campaign_id: campaignId }),
    });

    const dashboard = await json(await ctx.request('/api/v1/marketing/dashboard'));
    expect(dashboard.data.attribution.leads).toBeGreaterThanOrEqual(1);
    expect(dashboard.data.attribution.opportunities).toBeGreaterThanOrEqual(1);
  });
});

describe('Business scenario: project delivery', () => {
  it('creates a project, completes a task and recalculates progress', async () => {
    const projectRes = await ctx.request('/api/v1/projects/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Delivery test project', client_id: ACME_CLIENT, company_id: ACME_COMPANY, budget: 5000, due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10) }),
    });
    const project = await json(projectRes);
    expect(projectRes.status, JSON.stringify(project)).toBe(201);
    const projectId = project.data.id;

    const taskRes = await ctx.request('/api/v1/projects/resources/tasks', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, title: 'Deliver the thing', priority: 'high', status: 'To do' }),
    });
    const task = await json(taskRes);
    expect(taskRes.status, JSON.stringify(task)).toBe(201);

    const done = await json(await ctx.request(`/api/v1/projects/tasks/${task.data.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'Completed' }) }));
    expect(done.data.task.status).toBe('Completed');
    expect(done.data.project_progress).toBeGreaterThanOrEqual(0);

    const overview = await json(await ctx.request(`/api/v1/projects/projects/${projectId}/overview`));
    expect(overview.data.name).toBe('Delivery test project');
    expect(overview.data.tasks.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Business scenario: AI-assisted operations (offline rules + human-approved action)', () => {
  it('answers with a deterministic live-data briefing when no AI provider is configured', async () => {
    const chat = await json(await ctx.request('/api/v1/ai/chat', { method: 'POST', body: JSON.stringify({ message: 'Give me an overview of the business' }) }));
    expect(chat.data.configured).toBe(false);
    expect(chat.data.mode).toBe('offline-rules');
    expect(chat.data.briefing).toBeTruthy();
    expect(chat.data.message.content).toContain('rules-based');
  });

  it('executes an AI-proposed action only after a human approves it', async () => {
    const { getDb } = await import('../server/core/db');
    const db = await getDb();
    const ownerId = ctx.user.userId;
    const execution = await db.query<{ id: string }>(
      `insert into ai_executions (user_id, trigger, category, status, prompt, provider, model, currency)
       values ($1,'chat','execute','awaiting_approval','Create a follow-up task','offline','rules','ZAR') returning id`,
      [ownerId],
    );
    const executionId = execution.rows[0].id;
    const approval = await db.query<{ id: string }>(
      `insert into ai_approvals (execution_id, requested_by, action_type, summary, payload, status)
       values ($1,$2,'create_task','Create task "AI approved follow-up"',$3::jsonb,'pending') returning id`,
      [executionId, ownerId, JSON.stringify({ arguments: { title: 'AI approved follow-up', priority: 'high' } })],
    );
    const approvalId = approval.rows[0].id;

    // Nothing is executed before approval.
    const before = await db.query(`select id from tasks where title = 'AI approved follow-up'`);
    expect(before.rows.length).toBe(0);

    const decided = await json(await ctx.request(`/api/v1/ai/approvals/${approvalId}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved', notes: 'Looks good' }) }));
    expect(decided.success, JSON.stringify(decided)).toBe(true);
    expect(decided.data.status).toBe('approved');
    expect(decided.data.result.task_id).toBeTruthy();

    const after = await db.query(`select id from tasks where title = 'AI approved follow-up'`);
    expect(after.rows.length).toBe(1);
  });
});

describe('Business scenario: automation with an approval gate', () => {
  it('waits for approval before running workflow actions', async () => {
    const created = await json(await ctx.request('/api/v1/automation/workflows', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Approval gate test', status: 'active', trigger_type: 'manual', trigger_config: {}, conditions: [],
        actions: [{ type: 'create_notification', config: { fallback_role: 'Sales Manager', category: 'automation', title: 'Approved workflow ran', body: 'The approval gate was passed.' } }],
        approval_gate: true,
      }),
    }));
    expect(created.success, JSON.stringify(created)).toBe(true);
    const workflowId = created.data.id;

    const run = await json(await ctx.request(`/api/v1/automation/workflows/${workflowId}/run`, { method: 'POST', body: JSON.stringify({ payload: {} }) }));
    expect(run.data.status).toBe('awaiting_approval');

    const approvals = await json(await ctx.request('/api/v1/automation/approvals'));
    const approval = approvals.data.find((a: any) => a.workflow_id === workflowId && a.status === 'pending');
    expect(approval).toBeTruthy();

    const decided = await json(await ctx.request(`/api/v1/automation/approvals/${approval.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved', notes: 'Approved in test' }) }));
    expect(decided.success, JSON.stringify(decided)).toBe(true);

    const execution = await json(await ctx.request(`/api/v1/automation/executions/${run.data.executionId}/full`));
    expect(execution.data.status).toBe('completed');
  });

  it('validates workflow definitions before saving', async () => {
    const invalid = await json(await ctx.request('/api/v1/automation/workflows/validate', { method: 'POST', body: JSON.stringify({ trigger_type: 'not_a_trigger', actions: [{ type: 'explode' }] }) }));
    expect(invalid.data.valid).toBe(false);
    expect(invalid.data.errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Portal isolation', () => {
  it('only shows the client their own company records', async () => {
    const client = await loginAs(ctx.app, 'client@reel.local');
    const headers = { authorization: `Bearer ${client.token}` };
    const bootstrap = await json(await ctx.app.request('/api/v1/system/portal/bootstrap', { headers }));
    expect(bootstrap.data.companies.map((c: any) => c.id)).toEqual([ACME_COMPANY]);

    // Create a second tenant invoice as staff.
    const otherCompany = await json(await ctx.request('/api/v1/crm/resources/companies', { method: 'POST', body: JSON.stringify({ name: 'Other Tenant Ltd', relationship_status: 'client' }) }));
    const otherInvoice = await json(await ctx.request('/api/v1/finance/invoices', {
      method: 'POST',
      body: JSON.stringify({ company_id: otherCompany.data.id, items: [{ description: 'Other tenant work', quantity: 1, unit_price: 1000, tax_rate: 15 }] }),
    }));
    await ctx.request(`/api/v1/finance/invoices/${otherInvoice.data.id}/issue`, { method: 'POST', body: '{}' });

    // The client cannot read the other tenant's invoice through the portal.
    const denied = await ctx.app.request(`/api/v1/system/portal/invoices/${otherInvoice.data.id}`, { headers });
    expect(denied.status).toBe(404);

    // Staff-only endpoints are closed to portal users.
    const staffEndpoint = await ctx.app.request('/api/v1/finance/dashboard', { headers });
    expect(staffEndpoint.status).toBe(403);
  });
});
