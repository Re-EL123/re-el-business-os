import { describe, expect, it, beforeAll } from 'vitest';
import { createTestApp, json, type TestContext } from './helpers';
import { getDb } from '../server/core/db';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});

async function call(path: string, init: RequestInit = {}) {
  const res = await ctx.request(path, init);
  const body = await json(res);
  return { res, body };
}

function expectOk(result: { res: Response; body: any }, statuses = [200, 201]) {
  expect(statuses, JSON.stringify(result.body)).toContain(result.res.status);
  expect(result.body.success).toBe(true);
  return result.body.data;
}

const RENEWAL_ID = 'eb0eb0eb-eb0e-4b0e-8b0e-eb0eb0eb0eb0';
const TICKET_ID = 'da0da0da-da0d-4a0d-8a0d-da0da0da0da0';
const ISSUED_INVOICE_ID = 'aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae';
const SUBMITTED_EXPENSE_ID = 'ba0ba0ba-ba0b-4a0b-8a0b-ba0ba0ba0ba0';

describe('Module actions: operations', () => {
  it('completes a renewal', async () => {
    const data = expectOk(await call(`/api/v1/operations/renewals/${RENEWAL_ID}/complete`, { method: 'POST', body: JSON.stringify({ outcome: 'Renewed', notes: 'Integration test' }) }));
    expect(data.status).toBe('completed');
  });

  it('adds a message to a ticket and changes its status', async () => {
    const message = expectOk(await call(`/api/v1/operations/tickets/${TICKET_ID}/messages`, { method: 'POST', body: JSON.stringify({ body: 'We are looking into this.', is_internal: false }) }), [201]);
    expect(message.message.body).toContain('looking into');
    const updated = expectOk(await call(`/api/v1/operations/tickets/${TICKET_ID}/status`, { method: 'POST', body: JSON.stringify({ status: 'In progress' }) }));
    expect(updated.status).toBe('In progress');
    const full = expectOk(await call(`/api/v1/operations/tickets/${TICKET_ID}/full`));
    expect(full.messages.length).toBeGreaterThan(0);
  });
});

describe('Module actions: HR', () => {
  it('decides a leave request', async () => {
    const leaveType = expectOk(await call('/api/v1/hr/resources/leave_types', { method: 'POST', body: JSON.stringify({ name: 'Annual leave' }) }), [201]);
    const request = expectOk(await call('/api/v1/hr/resources/leave_requests', {
      method: 'POST',
      body: JSON.stringify({ user_id: ctx.user.userId, leave_type_id: leaveType.id, start_date: '2027-01-05', end_date: '2027-01-06', days: 2, reason: 'Integration test' }),
    }), [201]);
    const decided = expectOk(await call(`/api/v1/hr/leave-requests/${request.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved', notes: 'Approved in test' }) }));
    expect(decided.status).toBe('approved');
    const again = await call(`/api/v1/hr/leave-requests/${request.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) });
    expect(again.res.status).toBe(409);
  });

  it('decides a submitted timesheet', async () => {
    const sheet = expectOk(await call('/api/v1/hr/resources/timesheets', {
      method: 'POST',
      body: JSON.stringify({ user_id: ctx.user.userId, week_start: '2026-12-14', week_end: '2026-12-20', total_hours: 40, billable_hours: 32 }),
    }), [201]);
    const db = await getDb();
    await db.query(`update timesheets set status = 'submitted' where id = $1`, [sheet.id]);
    const decided = expectOk(await call(`/api/v1/hr/timesheets/${sheet.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved' }) }));
    expect(decided.status).toBe('approved');
  });
});

describe('Module actions: knowledge', () => {
  it('publishes an article and accepts feedback', async () => {
    const article = expectOk(await call('/api/v1/knowledge/resources/knowledge_articles', {
      method: 'POST',
      body: JSON.stringify({ title: 'Integration article', slug: `integration-article-${Date.now()}`, content: 'Body', status: 'draft', classification: 'guide', content_format: 'markdown' }),
    }), [201]);
    const published = expectOk(await call(`/api/v1/knowledge/articles/${article.id}/publish`, { method: 'POST', body: JSON.stringify({ change_notes: 'First publication' }) }));
    expect(published.status).toBe('published');
    const feedback = expectOk(await call(`/api/v1/knowledge/articles/${article.id}/feedback`, { method: 'POST', body: JSON.stringify({ helpful: true, comments: 'Clear and useful' }) }), [201]);
    expect(feedback.helpful).toBe(true);
    const full = expectOk(await call(`/api/v1/knowledge/articles/${article.id}/full`));
    expect(full.feedback.length).toBe(1);
  });
});

describe('Module actions: communications', () => {
  it('creates, approves a draft and fails honestly when no email provider is configured', async () => {
    const draft = expectOk(await call('/api/v1/communications/emails', { method: 'POST', body: JSON.stringify({ to_emails: 'client@example.com', subject: 'Integration email', body_text: 'Hello from the test suite.' }) }), [201]);
    expect(draft.status).toBe('draft');
    const approved = expectOk(await call(`/api/v1/communications/emails/${draft.id}/approve`, { method: 'POST', body: '{}' }));
    expect(approved.status).toBe('queued');
    const send = await call(`/api/v1/communications/emails/${draft.id}/send`, { method: 'POST', body: '{}' });
    expect(send.res.status).toBe(422);
    expect(String(send.body.error.code)).toContain('EMAIL_NOT_CONFIGURED');
    const stored = expectOk(await call(`/api/v1/communications/emails/${draft.id}/full`));
    expect(stored.status).toBe('failed');
  });

  it('schedules a meeting and returns it on the calendar', async () => {
    const starts = new Date(Date.now() + 86400000).toISOString();
    const meeting = expectOk(await call('/api/v1/communications/meetings', { method: 'POST', body: JSON.stringify({ title: 'Integration meeting', starts_at: starts, attendees: [] }) }), [201]);
    const day = starts.slice(0, 10);
    const calendar = expectOk(await call('/api/v1/communications/calendar', { params: undefined } as any).catch(async () => call(`/api/v1/communications/calendar?from=${day}&to=${day}`)));
    expect(calendar.events.some((ev: any) => ev.id === meeting.id)).toBe(true);
  });
});

describe('Module actions: marketing', () => {
  it('records a manual publication with the real URL', async () => {
    const content = expectOk(await call('/api/v1/marketing/resources/content_items', { method: 'POST', body: JSON.stringify({ title: 'Manual publication', content_type: 'article', status: 'Approved' }) }), [201]);
    const published = expectOk(await call(`/api/v1/marketing/content/${content.id}/mark-published`, { method: 'POST', body: JSON.stringify({ published_url: 'https://example.com/manual-publication', note: 'Posted by hand' }) }));
    expect(published.status).toBe('Published');
    const rejected = await call(`/api/v1/marketing/content/${content.id}/mark-published`, { method: 'POST', body: JSON.stringify({ published_url: 'not-a-url' }) });
    expect(rejected.res.status).toBe(422);
  });
});

describe('Module actions: finance', () => {
  it('creates and issues a credit note against an issued invoice', async () => {
    const cn = expectOk(await call('/api/v1/finance/credit-notes', { method: 'POST', body: JSON.stringify({ invoice_id: ISSUED_INVOICE_ID, reason: 'Integration test credit', items: [{ description: 'Partial credit', quantity: 1, unit_price: 500, tax_rate: 15 }] }) }), [201]);
    expect(cn.status).toBe('draft');
    const issued = expectOk(await call(`/api/v1/finance/credit-notes/${cn.id}/issue`, { method: 'POST', body: '{}' }));
    expect(issued.credit_note.status).toBe('applied');
    expect(Number(issued.invoice.credit_total)).toBeGreaterThan(0);
  });

  it('approves a submitted expense', async () => {
    const approved = expectOk(await call(`/api/v1/finance/expenses/${SUBMITTED_EXPENSE_ID}/approve`, { method: 'POST', body: JSON.stringify({ decision: 'approved', notes: 'Valid receipt' }) }));
    expect(approved.status).toBe('approved');
  });

  it('runs recurring billing without inventing invoices', async () => {
    const result = expectOk(await call('/api/v1/finance/recurring-billing/run', { method: 'POST', body: '{}' }));
    expect(result.processed).toBe(0);
  });
});

describe('Module actions: outreach', () => {
  it('prepares and approves a message, then fails honestly when the provider is missing', async () => {
    const prospect = expectOk(await call('/api/v1/outreach/resources/prospects', { method: 'POST', body: JSON.stringify({ company_name: 'Integration Prospect', contact_person: 'Test Person', email: 'prospect@example.com' }) }), [201]);
    const prepared = expectOk(await call('/api/v1/outreach/messages/prepare', { method: 'POST', body: JSON.stringify({ prospect_id: prospect.id, channel: 'email', subject: 'Hello', body: 'A short intro message.' }) }), [201]);
    expect(prepared.status).toBe('prepared');
    const approved = expectOk(await call(`/api/v1/outreach/messages/${prepared.id}/approve`, { method: 'POST', body: '{}' }));
    expect(approved.status).toBe('queued');
    const send = await call(`/api/v1/outreach/messages/${prepared.id}/send`, { method: 'POST', body: '{}' });
    expect(send.res.status).toBe(422);
    const after = expectOk(await call(`/api/v1/outreach/messages/${prepared.id}/full`));
    expect(after.status).toBe('failed');
    expect(after.error).toBeTruthy();
  });
});

describe('Module actions: automation & administration', () => {
  it('runs the date/overdue scan', async () => {
    const result = expectOk(await call('/api/v1/automation/scan', { method: 'POST', body: '{}' }));
    expect(result).toHaveProperty('date_reached');
    expect(result).toHaveProperty('invoice_overdue');
  });

  it('updates a setting and a role, then deletes the role', async () => {
    expectOk(await call('/api/v1/system/settings/portal_settings', { method: 'PATCH', body: JSON.stringify({ value: { welcome_message: 'Welcome to the integration test portal.', allow_asset_upload: true, allow_quote_acceptance: true } }) }));
    const settings = expectOk(await call('/api/v1/system/settings'));
    expect(settings.find((s: any) => s.key === 'portal_settings').value.welcome_message).toContain('integration test');

    const rolesData = expectOk(await call('/api/v1/system/roles'));
    const wildcard = rolesData.permissions.find((p: any) => p.code === 'crm.*');
    const role = expectOk(await call('/api/v1/system/roles', { method: 'POST', body: JSON.stringify({ name: 'Integration Test Role', description: 'Temporary', permission_ids: wildcard ? [wildcard.id] : [] }) }), [201]);
    const updated = expectOk(await call(`/api/v1/system/roles/${role.id}`, { method: 'PUT', body: JSON.stringify({ description: 'Updated description' }) }));
    expect(updated.description).toBe('Updated description');
    expectOk(await call(`/api/v1/system/roles/${role.id}`, { method: 'DELETE' }));
  });

  it('runs an integration test honestly (email is not configured)', async () => {
    const integrations = expectOk(await call('/api/v1/system/integrations'));
    const email = integrations.integrations.find((i: any) => i.key === 'email' || i.category === 'email');
    if (!email) return;
    const result = expectOk(await call(`/api/v1/system/integrations/${email.id}/test`, { method: 'POST', body: '{}' }));
    expect(typeof result.ok).toBe('boolean');
    expect(result.message).toBeTruthy();
  });

  it('returns backup information with an honest note', async () => {
    const data = expectOk(await call('/api/v1/system/backups'));
    expect(Array.isArray(data.records)).toBe(true);
    expect(data.note).toContain('database provider');
  });

  it('searches across modules', async () => {
    const data = expectOk(await call('/api/v1/system/search?q=Acme'));
    expect(data.groups.length).toBeGreaterThan(0);
  });
});
