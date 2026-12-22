import { Hono } from 'hono';
import { authenticate, requirePermission } from '../core/auth.js';
import { ApiError } from '../core/errors.js';
import { ok, idParam, type AppEnv } from '../core/http.js';
import { mountResourceRoutes } from './resource-routes.js';
import { jsonBody } from './helpers.js';
import {
  requestDocumentUpload, registerDocument, getDocumentFull, documentDownloadUrl, archiveDocument, documentsStorageInfo, localDriverAllowed,
} from '../services/documents-service.js';
import { localGet, localPut, verifyLocalDownloadToken } from '../integrations/storage.js';

export function createDocumentsRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // ----- Local development storage driver (token-signed; never available in production or on Vercel) -----
  app.put('/local-upload/*', async (c) => {
    if (!localDriverAllowed()) throw ApiError.notFound('Route');
    const key = decodeURIComponent(c.req.path.split('/local-upload/')[1] ?? '');
    const expires = Number(c.req.query('expires'));
    const token = c.req.query('token') ?? '';
    if (!key || !verifyLocalDownloadToken(key, expires, token)) throw ApiError.unauthorized('Invalid or expired upload token.', 'INVALID_UPLOAD_TOKEN');
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength === 0) throw ApiError.badRequest('EMPTY_FILE', 'The uploaded file is empty.');
    const contentType = c.req.header('content-type') || 'application/octet-stream';
    const result = await localPut(key, body, contentType);
    return ok(c, { key, ...result });
  });

  app.get('/local/*', async (c) => {
    if (!localDriverAllowed()) throw ApiError.notFound('Route');
    const key = decodeURIComponent(c.req.path.split('/local/')[1] ?? '');
    const expires = Number(c.req.query('expires'));
    const token = c.req.query('token') ?? '';
    if (!key || !verifyLocalDownloadToken(key, expires, token)) throw ApiError.unauthorized('Invalid or expired download token.', 'INVALID_DOWNLOAD_TOKEN');
    const file = await localGet(key);
    return new Response(file.data as unknown as BodyInit, { headers: { 'Content-Type': file.contentType, 'Cache-Control': 'private, max-age=60', 'Content-Disposition': 'inline' } });
  });

  // ----- Authenticated document API -----
  app.use('*', authenticate);

  app.get('/storage/status', requirePermission('documents.documents.read', 'documents.*'), async (c) => ok(c, { ...documentsStorageInfo(), local_driver_allowed: localDriverAllowed() }));

  app.post('/upload-url', requirePermission('documents.files.create', 'documents.*'), async (c) => {
    const body = await jsonBody(c);
    const result = await requestDocumentUpload(c.get('auth'), {
      file_name: String(body.file_name ?? ''), content_type: String(body.content_type ?? 'application/octet-stream'),
      size_bytes: Number(body.size_bytes ?? 0), scope: body.scope,
    }, c);
    return ok(c, result, { note: 'Upload the file bytes to uploadUrl with the given method and headers, then register the upload.' }, 201);
  });

  app.post('/register', requirePermission('documents.documents.create', 'documents.*'), async (c) => {
    const body = await jsonBody(c);
    const doc = await registerDocument(c.get('auth'), body as any, c);
    return ok(c, doc, {}, 201);
  });

  app.get('/:id/full', requirePermission('documents.documents.read', 'documents.*'), async (c) => ok(c, await getDocumentFull(idParam(c))));

  app.get('/:id/download-url', requirePermission('documents.documents.read', 'documents.*'), async (c) => {
    const version = c.req.query('version') ? Number(c.req.query('version')) : undefined;
    return ok(c, await documentDownloadUrl(c.get('auth'), idParam(c), { version }, c));
  });

  app.post('/:id/archive', requirePermission('documents.documents.delete', 'documents.*'), async (c) => ok(c, await archiveDocument(c.get('auth'), idParam(c), c)));

  mountResourceRoutes(app, 'documents');
  return app;
}
