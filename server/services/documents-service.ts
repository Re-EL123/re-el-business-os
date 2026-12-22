import path from 'node:path';
import { ApiError } from '../core/errors.js';
import { query, row, rows, withTransaction } from '../core/db.js';
import { writeAudit } from '../core/audit.js';
import { hasPermission } from '../core/auth.js';
import { env, isProduction, isVercel } from '../core/env.js';
import type { Ctx } from '../core/http.js';
import type { AuthContext } from '../core/types.js';
import { createUploadUrl, createDownloadUrl, deleteObject, storageStatus } from '../integrations/storage.js';

function assertPerm(auth: AuthContext, perm: string): void {
  if (!hasPermission(auth, perm)) throw ApiError.forbidden(`You do not have permission to perform this action (requires ${perm}).`);
}

function safeFileName(name: string): string {
  const base = path.basename(String(name || 'file'));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
  return cleaned || 'file';
}

/** Step 1: request a short-lived upload URL. Creates a pending file_uploads row. */
export async function requestDocumentUpload(auth: AuthContext, input: { file_name: string; content_type: string; size_bytes: number; scope?: string }, c?: Ctx) {
  assertPerm(auth, 'documents.files.create');
  const fileName = safeFileName(input.file_name ?? '');
  const contentType = String(input.content_type ?? 'application/octet-stream').slice(0, 150);
  const sizeBytes = Math.round(Number(input.size_bytes));
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) throw ApiError.validation('A positive file size is required.', [{ field: 'size_bytes', message: 'Enter the file size in bytes.' }]);
  const now = new Date();
  const key = `documents/${now.getUTCFullYear()}/${crypto.randomUUID()}-${fileName}`;
  const presigned = await createUploadUrl({ key, contentType, sizeBytes });
  const upload = await row<any>(
    `insert into file_uploads (bucket, object_key, original_name, content_type, size_bytes, storage_driver, uploaded_by, status)
     values ('documents',$1,$2,$3,$4,$5,$6,'pending') returning *`,
    [key, fileName, contentType, sizeBytes, presigned.driver, auth.userId],
  );
  await writeAudit(c, { action: 'documents.upload.request', entityType: 'file_uploads', entityId: upload.id, module: 'documents', summary: `Requested upload URL for ${fileName}` });
  return { upload_id: upload.id, key, uploadUrl: presigned.uploadUrl, method: presigned.method, headers: presigned.headers, expiresIn: presigned.expiresIn, driver: presigned.driver };
}

/** Step 2: register an uploaded file as a new document (or a new version of an existing document). */
export async function registerDocument(auth: AuthContext, input: {
  upload_id: string; title?: string; description?: string | null; category_id?: string | null; scope?: string; visibility?: string;
  client_id?: string | null; company_id?: string | null; project_id?: string | null; related_type?: string | null; related_id?: string | null;
  owner_id?: string | null; tags?: string[]; document_id?: string | null; change_notes?: string | null;
}, c?: Ctx) {
  assertPerm(auth, 'documents.documents.create');
  if (input.document_id) assertPerm(auth, 'documents.documents.update');
  return withTransaction(async () => {
    const upload = await row<any>(`select * from file_uploads where id = $1 for update`, [input.upload_id]);
    if (!upload) throw ApiError.notFound('Upload');
    if (upload.uploaded_by !== auth.userId && !hasPermission(auth, 'system.settings.update')) throw ApiError.forbidden('You can only register files that you uploaded.');
    if (upload.status !== 'pending' && upload.status !== 'uploaded') throw ApiError.conflict(`This upload is ${upload.status} and cannot be registered.`, 'UPLOAD_NOT_REGISTERED');

    if (input.document_id) {
      const doc = await row<any>(`select * from documents where id = $1 and deleted_at is null for update`, [input.document_id]);
      if (!doc) throw ApiError.notFound('Document');
      const nextVersion = Number(doc.current_version ?? 1) + 1;
      await query(
        `insert into document_versions (document_id, version, r2_key, file_name, mime_type, size_bytes, change_notes, uploaded_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [doc.id, nextVersion, upload.object_key, upload.original_name, upload.content_type, upload.size_bytes, input.change_notes ?? null, auth.userId],
      );
      const updated = await row<any>(
        `update documents set current_version = $2, r2_key = $3, file_name = $4, mime_type = $5, size_bytes = $6 where id = $1 returning *`,
        [doc.id, nextVersion, upload.object_key, upload.original_name, upload.content_type, upload.size_bytes],
      );
      await query(`update file_uploads set status = 'uploaded' where id = $1`, [upload.id]);
      await writeAudit(c, { action: 'documents.versions.create', entityType: 'documents', entityId: doc.id, module: 'documents', summary: `Added version ${nextVersion} to "${doc.title}"` });
      return { ...updated, version: nextVersion };
    }

    const title = String(input.title ?? upload.original_name ?? 'Untitled document').trim();
    if (!title) throw ApiError.validation('A document title is required.', [{ field: 'title', message: 'Title is required.' }]);
    const doc = await row<any>(
      `insert into documents (title, description, category_id, scope, r2_key, file_name, mime_type, size_bytes, current_version, related_type, related_id, client_id, company_id, project_id, owner_id, visibility, status, tags, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10,$11,$12,$13,$14,$15,'active',$16,$17) returning *`,
      [
        title, input.description ?? null, input.category_id ?? null, input.scope ?? 'company', upload.object_key, upload.original_name,
        upload.content_type, upload.size_bytes, input.related_type ?? null, input.related_id ?? null, input.client_id ?? null,
        input.company_id ?? null, input.project_id ?? null, input.owner_id ?? auth.userId, input.visibility ?? 'internal',
        input.tags ?? [], auth.userId,
      ],
    );
    await query(
      `insert into document_versions (document_id, version, r2_key, file_name, mime_type, size_bytes, change_notes, uploaded_by)
       values ($1,1,$2,$3,$4,$5,$6,$7)`,
      [doc.id, upload.object_key, upload.original_name, upload.content_type, upload.size_bytes, input.change_notes ?? 'Initial version', auth.userId],
    );
    if (input.related_type && input.related_id) {
      await query(`insert into document_links (document_id, related_type, related_id, created_by) values ($1,$2,$3,$4)`, [doc.id, input.related_type, input.related_id, auth.userId]);
    }
    await query(`update file_uploads set status = 'uploaded' where id = $1`, [upload.id]);
    await writeAudit(c, { action: 'documents.documents.create', entityType: 'documents', entityId: doc.id, module: 'documents', summary: `Registered document ${doc.document_number} — ${title}`, after: { id: doc.id, title, size_bytes: upload.size_bytes } });
    return doc;
  });
}

export async function getDocumentFull(id: string, clientCompanyIds?: string[]) {
  const doc = await row<any>(
    `select d.*, dc.name as category_name, p.full_name as owner_name
     from documents d left join document_categories dc on dc.id = d.category_id left join profiles p on p.id = d.owner_id
     where d.id = $1 and d.deleted_at is null`,
    [id],
  );
  if (!doc) throw ApiError.notFound('Document');
  if (clientCompanyIds && (!doc.company_id || !clientCompanyIds.includes(doc.company_id) || doc.visibility === 'private')) throw ApiError.notFound('Document');
  const versions = await rows<any>(`select id, document_id, version, file_name, mime_type, size_bytes, change_notes, uploaded_by, created_at from document_versions where document_id = $1 order by version desc`, [id]);
  const links = await rows<any>(`select * from document_links where document_id = $1`, [id]);
  return { ...doc, versions, links };
}

/** Download URL for the current version of a document. */
export async function documentDownloadUrl(auth: AuthContext, id: string, opts: { version?: number; expiresIn?: number } = {}, c?: Ctx) {
  assertPerm(auth, 'documents.documents.read');
  const doc = await row<any>(`select * from documents where id = $1 and deleted_at is null`, [id]);
  if (!doc) throw ApiError.notFound('Document');
  if (!doc.r2_key) throw ApiError.badRequest('DOCUMENT_HAS_NO_FILE', 'This document has no file stored.');
  let key = doc.r2_key as string;
  let fileName = doc.file_name as string | null;
  if (opts.version) {
    const ver = await row<any>(`select * from document_versions where document_id = $1 and version = $2`, [id, opts.version]);
    if (!ver) throw ApiError.notFound('Document version');
    key = ver.r2_key; fileName = ver.file_name;
  }
  const presigned = await createDownloadUrl(key, { fileName, expiresIn: opts.expiresIn });
  await writeAudit(c, { action: 'documents.documents.download', entityType: 'documents', entityId: id, module: 'documents', summary: `Generated download link for "${doc.title}"` });
  return { ...presigned, fileName, expires_at: new Date(Date.now() + presigned.expiresIn * 1000).toISOString() };
}

/** Archive (soft delete) a document and remove its current object from storage. */
export async function archiveDocument(auth: AuthContext, id: string, c?: Ctx) {
  assertPerm(auth, 'documents.documents.delete');
  const doc = await row<any>(`select * from documents where id = $1 and deleted_at is null for update`, [id]);
  if (!doc) throw ApiError.notFound('Document');
  await query(`update documents set status = 'archived', archived_at = now(), deleted_at = now() where id = $1`, [id]);
  if (doc.r2_key) {
    try { await deleteObject(doc.r2_key); } catch (err) { console.warn('[documents] storage delete failed', (err as Error).message); }
  }
  await writeAudit(c, { action: 'documents.documents.archive', entityType: 'documents', entityId: id, module: 'documents', summary: `Archived document "${doc.title}"` });
  return { id, archived: true };
}

export function documentsStorageInfo() {
  return storageStatus();
}

/** Local dev driver guard: never available on Vercel or in production. */
export function localDriverAllowed(): boolean {
  return !isProduction() && !isVercel();
}
