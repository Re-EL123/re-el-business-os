import type { Ctx } from '../core/http.js';
import { ApiError } from '../core/errors.js';

/** Read a JSON body without schema validation (services perform their own validation). */
export async function jsonBody(c: Ctx): Promise<Record<string, any>> {
  const text = await c.req.text();
  if (!text || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw ApiError.badRequest('INVALID_BODY', 'The request body must be a JSON object.');
    }
    return parsed as Record<string, any>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw ApiError.badRequest('INVALID_JSON', 'The request body is not valid JSON.');
  }
}

/** Return a generated PDF as a binary HTTP response. */
export function pdfResponse(c: Ctx, pdf: { bytes: Uint8Array; fileName: string }, mode: 'inline' | 'attachment' = 'inline'): Response {
  const safeName = pdf.fileName.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return new Response(pdf.bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${mode}; filename="${safeName}"`,
      'Content-Length': String(pdf.bytes.byteLength),
      'Cache-Control': 'no-store',
    },
  });
}

export function boolParam(c: Ctx, name: string): boolean {
  const v = c.req.query(name);
  return v === '1' || v === 'true' || v === 'yes';
}

export function intParam(c: Ctx, name: string, fallback: number, min = 0, max = 1000): number {
  const n = Number(c.req.query(name));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
