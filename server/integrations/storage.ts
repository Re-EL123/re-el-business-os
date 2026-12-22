import { createHmac } from 'node:crypto';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ApiError } from '../core/errors.js';
import { env, isProduction, isVercel } from '../core/env.js';

export interface StorageStatus {
  configured: boolean;
  driver: 'r2' | 'local' | null;
  bucket: string | null;
  missing: string[];
}

export function storageStatus(): StorageStatus {
  const account = env('R2_ACCOUNT_ID');
  const key = env('R2_ACCESS_KEY_ID');
  const secret = env('R2_SECRET_ACCESS_KEY');
  const bucket = env('R2_BUCKET_NAME');
  if (account && key && secret && bucket) return { configured: true, driver: 'r2', bucket, missing: [] };
  if (!isProduction() && !isVercel()) return { configured: true, driver: 'local', bucket: 'local-dev', missing: [] };
  const missing: string[] = [];
  if (!account) missing.push('R2_ACCOUNT_ID');
  if (!key) missing.push('R2_ACCESS_KEY_ID');
  if (!secret) missing.push('R2_SECRET_ACCESS_KEY');
  if (!bucket) missing.push('R2_BUCKET_NAME');
  return { configured: false, driver: null, bucket: null, missing };
}

let client: S3Client | null = null;
function r2Client(): S3Client {
  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY') },
    });
  }
  return client;
}

function requireStorage(): StorageStatus {
  const status = storageStatus();
  if (!status.configured) {
    throw ApiError.notConfigured('storage', `Document storage is not configured. Set: ${status.missing.join(', ')}.`);
  }
  return status;
}

function localRoot(): string {
  return env('LOCAL_UPLOAD_DIR') || path.join(process.cwd(), '.data', 'uploads');
}

function safeKey(key: string): string {
  const clean = key.replace(/^\/+/, '');
  if (clean.includes('..') || clean.includes('\0')) throw ApiError.badRequest('INVALID_STORAGE_KEY', 'Invalid storage key.');
  return clean;
}

function localToken(key: string, expires: number): string {
  const secret = env('AUTH_SECRET') || 'reel-local-dev-secret-change-me-not-for-production';
  return createHmac('sha256', secret).update(`${key}:${expires}`).digest('hex').slice(0, 40);
}

export function verifyLocalDownloadToken(key: string, expires: number, token: string): boolean {
  if (!Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  const expected = localToken(key, expires);
  if (expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

export interface PresignedUpload {
  driver: 'r2' | 'local';
  uploadUrl: string;
  method: 'PUT' | 'POST';
  headers: Record<string, string>;
  key: string;
  expiresIn: number;
}

export async function createUploadUrl(input: { key: string; contentType: string; sizeBytes: number }): Promise<PresignedUpload> {
  const status = requireStorage();
  const key = safeKey(input.key);
  if (input.sizeBytes > Number(env('MAX_UPLOAD_BYTES', String(50 * 1024 * 1024)))) {
    throw ApiError.badRequest('FILE_TOO_LARGE', 'The file exceeds the maximum allowed upload size.');
  }
  if (status.driver === 'r2') {
    const cmd = new PutObjectCommand({ Bucket: env('R2_BUCKET_NAME'), Key: key, ContentType: input.contentType });
    const uploadUrl = await getSignedUrl(r2Client(), cmd, { expiresIn: 600 });
    return { driver: 'r2', uploadUrl, method: 'PUT', headers: { 'Content-Type': input.contentType }, key, expiresIn: 600 };
  }
  // Local development driver: upload to our dev API endpoint with a short-lived token.
  const expires = Math.floor(Date.now() / 1000) + 600;
  const token = localToken(key, expires);
  return {
    driver: 'local', uploadUrl: `/api/v1/documents/local-upload/${encodeURIComponent(key).replace(/%2F/g, '/')}?expires=${expires}&token=${token}`,
    method: 'PUT', headers: { 'Content-Type': input.contentType }, key, expiresIn: 600,
  };
}

export async function createDownloadUrl(key: string, opts: { fileName?: string | null; expiresIn?: number } = {}): Promise<{ url: string; expiresIn: number; driver: string }> {
  const status = requireStorage();
  const clean = safeKey(key);
  const expiresIn = Math.min(3600, Math.max(60, opts.expiresIn ?? 300));
  if (status.driver === 'r2') {
    const cmd = new GetObjectCommand({
      Bucket: env('R2_BUCKET_NAME'), Key: clean,
      ResponseContentDisposition: opts.fileName ? `attachment; filename="${opts.fileName.replace(/["\r\n]/g, '')}"` : undefined,
    });
    const url = await getSignedUrl(r2Client(), cmd, { expiresIn });
    return { url, expiresIn, driver: 'r2' };
  }
  const expires = Math.floor(Date.now() / 1000) + expiresIn;
  return { url: `/api/v1/documents/local/${clean.split('/').map(encodeURIComponent).join('/')}?expires=${expires}&token=${localToken(clean, expires)}`, expiresIn, driver: 'local' };
}

export async function deleteObject(key: string): Promise<void> {
  const status = requireStorage();
  const clean = safeKey(key);
  if (status.driver === 'r2') {
    await r2Client().send(new DeleteObjectCommand({ Bucket: env('R2_BUCKET_NAME'), Key: clean }));
  } else {
    const { unlink } = await import('node:fs/promises');
    await unlink(path.join(localRoot(), clean)).catch(() => null);
  }
}

export async function testStorage(): Promise<{ ok: boolean; message: string }> {
  const status = storageStatus();
  if (!status.configured) return { ok: false, message: `Not configured. Missing: ${status.missing.join(', ')}` };
  if (status.driver === 'local') return { ok: true, message: 'Local development storage driver is active (.data/uploads). Configure R2 for production.' };
  try {
    await r2Client().send(new HeadBucketCommand({ Bucket: env('R2_BUCKET_NAME') }));
    return { ok: true, message: `Connected to R2 bucket "${env('R2_BUCKET_NAME')}".` };
  } catch (err) {
    return { ok: false, message: `R2 check failed: ${(err as Error).message}` };
  }
}

// ----- Local development driver helpers (used only by /documents/local routes) -----
export async function localPut(key: string, body: Uint8Array, contentType: string): Promise<{ size: number }> {
  const clean = safeKey(key);
  const target = path.join(localRoot(), clean);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, body);
  await writeFile(`${target}.meta.json`, JSON.stringify({ contentType, size: body.byteLength, updatedAt: new Date().toISOString() }));
  return { size: body.byteLength };
}

export async function localGet(key: string): Promise<{ data: Buffer; contentType: string }> {
  const clean = safeKey(key);
  const target = path.join(localRoot(), clean);
  try {
    const data = await readFile(target);
    let contentType = 'application/octet-stream';
    try {
      const meta = JSON.parse(await readFile(`${target}.meta.json`, 'utf8'));
      if (meta?.contentType) contentType = meta.contentType;
    } catch { /* default */ }
    return { data, contentType };
  } catch {
    throw ApiError.notFound('File', 'FILE_NOT_FOUND');
  }
}

export { localToken };
