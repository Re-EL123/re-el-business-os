import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../core/errors.js';
import { env, isProduction } from '../core/env.js';

export interface PaymentGatewayStatus {
  payfast: { configured: boolean; missing: string[] };
  yoco: { configured: boolean; missing: string[] };
}

export function paymentsStatus(): PaymentGatewayStatus {
  const pfMissing: string[] = [];
  for (const k of ['PAYFAST_MERCHANT_ID', 'PAYFAST_MERCHANT_KEY', 'PAYFAST_PASSPHRASE']) if (!env(k)) pfMissing.push(k);
  const yocoMissing: string[] = [];
  if (!env('YOCO_SECRET_KEY')) yocoMissing.push('YOCO_SECRET_KEY');
  if (!env('YOCO_WEBHOOK_SECRET')) yocoMissing.push('YOCO_WEBHOOK_SECRET');
  return { payfast: { configured: pfMissing.length === 0, missing: pfMissing }, yoco: { configured: yocoMissing.length === 0, missing: yocoMissing } };
}

function payfastBase(): string {
  return env('PAYFAST_MODE', 'sandbox') === 'live' ? 'https://www.payfast.co.za/eng/process' : 'https://sandbox.payfast.co.za/eng/process';
}

function payfastSignature(fields: Record<string, string>, passphrase: string): string {
  const ordered = Object.keys(fields)
    .filter((k) => k !== 'signature' && fields[k] !== '' && fields[k] !== undefined && fields[k] !== null)
    .sort()
    .map((k) => `${k}=${encodeURIComponent(fields[k].trim()).replace(/%20/g, '+')}`)
    .join('&');
  const withPass = passphrase ? `${ordered}&passphrase=${encodeURIComponent(passphrase.trim()).replace(/%20/g, '+')}` : ordered;
  return createHash('md5').update(withPass).digest('hex');
}

/**
 * Build a PayFast payment request. No network call — returns the process URL and signed fields
 * to be submitted by the browser (standard PayFast hosted checkout).
 */
export function buildPayfastPayment(input: { amount: number; itemName: string; invoiceId: string; email?: string | null; returnUrl: string; cancelUrl: string; notifyUrl: string }) {
  const status = paymentsStatus();
  if (!status.payfast.configured) throw ApiError.notConfigured('payfast', `PayFast is not configured. Missing: ${status.payfast.missing.join(', ')}.`);
  const fields: Record<string, string> = {
    merchant_id: env('PAYFAST_MERCHANT_ID'),
    merchant_key: env('PAYFAST_MERCHANT_KEY'),
    return_url: input.returnUrl,
    cancel_url: input.cancelUrl,
    notify_url: input.notifyUrl,
    name: 'Re-EL Branding & Technologies',
    email_confirmation: input.email ? '1' : '0',
    ...(input.email ? { confirmation_address: input.email } : {}),
    m_payment_id: input.invoiceId,
    amount: input.amount.toFixed(2),
    item_name: input.itemName.slice(0, 100),
  };
  fields.signature = payfastSignature(fields, env('PAYFAST_PASSPHRASE'));
  return { processUrl: payfastBase(), fields };
}

/** Verify a PayFast ITN: signature match + (in live mode) server-side validation call. */
export async function verifyPayfastItn(rawBody: string): Promise<{ valid: boolean; data: Record<string, string>; reason?: string }> {
  const params = new URLSearchParams(rawBody);
  const data: Record<string, string> = {};
  params.forEach((v, k) => (data[k] = v));
  if (!env('PAYFAST_MERCHANT_ID')) return { valid: false, data, reason: 'PayFast is not configured.' };
  if (data.merchant_id !== env('PAYFAST_MERCHANT_ID')) return { valid: false, data, reason: 'Merchant ID mismatch.' };
  const expected = payfastSignature(data, env('PAYFAST_PASSPHRASE'));
  if (!data.signature || data.signature.toLowerCase() !== expected.toLowerCase()) return { valid: false, data, reason: 'Invalid signature.' };
  if (env('PAYFAST_VALIDATE', isProduction() ? '1' : '0') === '1') {
    try {
      const res = await fetch(env('PAYFAST_MODE', 'sandbox') === 'live' ? 'https://www.payfast.co.za/eng/query/validate' : 'https://sandbox.payfast.co.za/eng/query/validate', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: rawBody,
      });
      const text = (await res.text()).trim().toUpperCase();
      if (text !== 'VALID') return { valid: false, data, reason: `PayFast validation returned ${text || 'empty'}.` };
    } catch (err) {
      return { valid: false, data, reason: `PayFast validation unreachable: ${(err as Error).message}` };
    }
  }
  return { valid: true, data };
}

/** Create a Yoco hosted checkout (online payment) via the Yoco Checkout API. */
export async function createYocoCheckout(input: { amountCents: number; currency: string; successUrl: string; cancelUrl: string; failureUrl: string; metadata?: Record<string, string> }) {
  const status = paymentsStatus();
  if (!env('YOCO_SECRET_KEY')) throw ApiError.notConfigured('yoco', `Yoco is not configured. Missing: ${status.yoco.missing.join(', ')}.`);
  const res = await fetch('https://payments.yoco.com/api/checkouts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env('YOCO_SECRET_KEY')}`, 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      amount: input.amountCents, currency: input.currency,
      successUrl: input.successUrl, cancelUrl: input.cancelUrl, failureUrl: input.failureUrl, metadata: input.metadata,
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, 'YOCO_CHECKOUT_FAILED', body?.detail || body?.message || `Yoco rejected the checkout request (HTTP ${res.status}).`);
  return { checkoutId: body.id as string, redirectUrl: body.redirectUrl as string };
}

/** Verify a Yoco webhook using the configured webhook secret (HMAC-SHA256 of the raw body). */
export function verifyYocoWebhook(rawBody: string, signatureHeader: string | undefined): boolean {
  const secret = env('YOCO_WEBHOOK_SECRET');
  if (!secret || !signatureHeader) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = signatureHeader.replace(/^sha256=/i, '').trim();
  if (expected.length !== provided.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  } catch {
    return false;
  }
}
