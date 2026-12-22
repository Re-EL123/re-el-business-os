import { describe, expect, it, beforeAll } from 'vitest';
import { createTestApp, json, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
  process.env.WORKER_SECRET = 'test-worker-secret';
});

describe('Document storage (local development driver with signed tokens)', () => {
  it('uploads, registers, lists and downloads a document', async () => {
    const requested = await json(await ctx.request('/api/v1/documents/upload-url', {
      method: 'POST', body: JSON.stringify({ file_name: 'brief.txt', content_type: 'text/plain', size_bytes: 11 }),
    }));
    expect(requested.success, JSON.stringify(requested)).toBe(true);
    expect(requested.data.driver).toBe('local');
    expect(requested.data.uploadUrl).toContain('token=');

    const upload = await ctx.app.request(requested.data.uploadUrl, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'hello world' });
    expect(upload.status, await upload.text()).toBe(200);

    const registered = await json(await ctx.request('/api/v1/documents/register', {
      method: 'POST',
      body: JSON.stringify({ upload_id: requested.data.upload_id, title: 'Integration brief', scope: 'company', visibility: 'internal' }),
    }));
    expect(registered.success, JSON.stringify(registered)).toBe(true);
    const docId = registered.data.id;
    expect(registered.data.document_number).toMatch(/^RE-DOC-/);

    const full = await json(await ctx.request(`/api/v1/documents/${docId}/full`));
    expect(full.data.title).toBe('Integration brief');
    expect(full.data.versions.length).toBe(1);

    const download = await json(await ctx.request(`/api/v1/documents/${docId}/download-url`));
    const file = await ctx.app.request(download.data.url);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('hello world');
  });

  it('rejects an upload token that was tampered with', async () => {
    const requested = await json(await ctx.request('/api/v1/documents/upload-url', { method: 'POST', body: JSON.stringify({ file_name: 'x.txt', content_type: 'text/plain', size_bytes: 3 }) }));
    const tampered = requested.data.uploadUrl.replace(/token=[a-f0-9]+/, 'token=0000000000000000000000000000000000000000');
    const res = await ctx.app.request(tampered, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'abc' });
    expect(res.status).toBe(401);
  });
});

describe('Background job queue', () => {
  it('processes a CSV export job and stores the result', async () => {
    const requested = await json(await ctx.request('/api/v1/system/exports', { method: 'POST', body: JSON.stringify({ table: 'leads', format: 'csv' }) }));
    expect(requested.success, JSON.stringify(requested)).toBe(true);
    const exportId = requested.data.export_job.id;

    const run = await json(await ctx.request('/api/v1/system/jobs/run', { method: 'POST', body: JSON.stringify({ limit: 10 }) }));
    expect(run.success).toBe(true);

    const exportJob = await json(await ctx.request(`/api/v1/system/exports/${exportId}`));
    expect(exportJob.data.status).toBe('completed');
    expect(String(exportJob.data.result?.csv ?? '')).toContain('title');
  });

  it('requires the worker secret for the cron entry point', async () => {
    const denied = await ctx.app.request('/api/v1/automation/process-jobs', { method: 'POST', body: '{}' });
    expect(denied.status).toBe(401);

    const allowed = await ctx.app.request('/api/v1/automation/process-jobs', { method: 'POST', headers: { 'x-worker-secret': 'test-worker-secret', 'content-type': 'application/json' }, body: JSON.stringify({ limit: 5 }) });
    const body = await json(allowed);
    expect(allowed.status).toBe(200);
    expect(body.success).toBe(true);
  });
});

describe('CSV import', () => {
  it('imports companies from CSV and reports the row results', async () => {
    const csv = 'name,industry,city\nImport One,Retail,Durban\nImport Two,Finance,Pretoria\n';
    const res = await ctx.request('/api/v1/system/imports', { method: 'POST', body: JSON.stringify({ import_type: 'companies', csv, file_name: 'companies.csv' }) });
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(body.data.inserted_rows).toBe(2);
    expect(body.data.skipped_rows).toBe(0);
  });
});

describe('Invoice PDF generation', () => {
  it('renders a real PDF for an issued invoice', async () => {
    const created = await json(await ctx.request('/api/v1/finance/invoices', {
      method: 'POST',
      body: JSON.stringify({ company_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', client_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', items: [{ description: 'PDF test line', quantity: 1, unit_price: 100, tax_rate: 15 }] }),
    }));
    const issued = await json(await ctx.request(`/api/v1/finance/invoices/${created.data.id}/issue`, { method: 'POST', body: '{}' }));
    expect(issued.data.invoice_number).toMatch(/^RE-INV-/);
    const pdf = await ctx.request(`/api/v1/finance/invoices/${created.data.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('%PDF');
    expect(bytes.byteLength).toBeGreaterThan(1000);
  });
});
