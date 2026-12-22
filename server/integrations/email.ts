import { ApiError } from '../core/errors.js';
import { env } from '../core/env.js';

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  cc?: string | string[];
  bcc?: string | string[];
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  mailboxId?: string;
}

export interface SendEmailResult {
  provider: 'reel_mailer' | 'resend';
  providerMessageId: string;
  response?: unknown;
}

export interface EmailProviderStatus {
  configured: boolean;
  provider: 'reel_mailer' | 'resend' | null;
  fromAddress: string | null;
  missing: string[];
}

export function emailProviderStatus(): EmailProviderStatus {
  const mailerUrl = env('REEL_MAILER_URL');
  const mailerKey = env('REEL_MAILER_API_KEY');
  if (mailerUrl && mailerKey) {
    return { configured: true, provider: 'reel_mailer', fromAddress: env('REEL_MAILER_FROM') || env('EMAIL_FROM_ADDRESS') || null, missing: [] };
  }
  if (env('RESEND_API_KEY')) {
    return { configured: true, provider: 'resend', fromAddress: env('EMAIL_FROM_ADDRESS') || env('RESEND_FROM') || null, missing: [] };
  }
  const missing: string[] = [];
  if (!mailerUrl) missing.push('REEL_MAILER_URL');
  if (!mailerKey) missing.push('REEL_MAILER_API_KEY');
  missing.push('RESEND_API_KEY');
  return { configured: false, provider: null, fromAddress: env('EMAIL_FROM_ADDRESS') || null, missing };
}

function formatFrom(fromEmail: string, fromName?: string): string {
  const name = fromName || env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies');
  return fromEmail ? `${name} <${fromEmail}>` : name;
}

function extractProviderId(body: any): string | null {
  const id = body?.id ?? body?.messageId ?? body?.message_id ?? body?.data?.id ?? body?.data?.messageId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export function assertEmailConfigured(): EmailProviderStatus {
  const status = emailProviderStatus();
  if (!status.configured) {
    throw ApiError.notConfigured(
      'email',
      `No email provider is configured. Set REEL_MAILER_URL and REEL_MAILER_API_KEY (primary) or RESEND_API_KEY. Missing: ${status.missing.join(', ')}.`,
    );
  }
  if (!status.fromAddress) {
    throw ApiError.notConfigured('email', 'EMAIL_FROM_ADDRESS (or REEL_MAILER_FROM) must be configured so emails come from a verified sender.');
  }
  return status;
}

/** Send via the configured provider. Throws unless the provider confirms acceptance and returns a message id. */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const status = assertEmailConfigured();
  const recipients = (Array.isArray(input.to) ? input.to : [input.to]).map((e) => e.trim()).filter(Boolean);
  if (recipients.length === 0) throw ApiError.badRequest('RECIPIENTS_REQUIRED', 'At least one recipient email address is required.');
  const fromEmail = input.fromEmail || status.fromAddress!;
  const fromName = input.fromName || env('EMAIL_FROM_NAME', 'Re-EL Branding & Technologies');

  if (status.provider === 'reel_mailer') {
    const base = env('REEL_MAILER_URL').replace(/\/$/, '');
    const path = env('REEL_MAILER_SEND_PATH', '/api/send');
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env('REEL_MAILER_API_KEY')}`,
          'x-api-key': env('REEL_MAILER_API_KEY'),
        },
        body: JSON.stringify({
          action: 'send',
          mailboxId: input.mailboxId || env('REEL_MAILER_MAILBOX_ID') || undefined,
          from: formatFrom(fromEmail, fromName),
          to: recipients,
          cc: input.cc ? (Array.isArray(input.cc) ? input.cc : [input.cc]) : undefined,
          bcc: input.bcc ? (Array.isArray(input.bcc) ? input.bcc : [input.bcc]) : undefined,
          subject: input.subject,
          text: input.text,
          html: input.html,
          replyTo: input.replyTo,
        }),
      });
    } catch (err) {
      throw new ApiError(502, 'EMAIL_PROVIDER_UNREACHABLE', `Re-EL Mailer could not be reached: ${(err as Error).message}`);
    }
    const body: any = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = body?.error?.message || body?.message || body?.error || `Re-EL Mailer rejected the message (HTTP ${res.status}).`;
      throw new ApiError(502, 'EMAIL_SEND_FAILED', String(msg));
    }
    const id = extractProviderId(body);
    if (!id) throw new ApiError(502, 'EMAIL_SEND_UNCONFIRMED', 'Re-EL Mailer responded without a message id — delivery could not be confirmed.');
    return { provider: 'reel_mailer', providerMessageId: id, response: body };
  }

  // Resend
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env('RESEND_API_KEY')}` },
      body: JSON.stringify({
        from: formatFrom(fromEmail, fromName),
        to: recipients,
        cc: input.cc ? (Array.isArray(input.cc) ? input.cc : [input.cc]) : undefined,
        bcc: input.bcc ? (Array.isArray(input.bcc) ? input.bcc : [input.bcc]) : undefined,
        subject: input.subject,
        text: input.text,
        html: input.html,
        reply_to: input.replyTo,
      }),
    });
  } catch (err) {
    throw new ApiError(502, 'EMAIL_PROVIDER_UNREACHABLE', `Resend could not be reached: ${(err as Error).message}`);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.message || body?.error?.message || `Resend rejected the message (HTTP ${res.status}).`;
    throw new ApiError(502, 'EMAIL_SEND_FAILED', String(msg));
  }
  const id = extractProviderId(body);
  if (!id) throw new ApiError(502, 'EMAIL_SEND_UNCONFIRMED', 'Resend responded without a message id — delivery could not be confirmed.');
  return { provider: 'resend', providerMessageId: id, response: body };
}

/** Render simple {{variable}} placeholders in templates. */
export function renderEmailTemplate(text: string | null | undefined, variables: Record<string, unknown>): string {
  if (!text) return '';
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) => {
    const value = variables[key];
    return value === null || value === undefined ? '' : String(value);
  });
}

/** Connectivity check against the configured provider. Makes a read-only request; never sends mail. */
export async function testEmailProvider(): Promise<{ ok: boolean; message: string }> {
  const status = emailProviderStatus();
  if (!status.configured || !status.provider) return { ok: false, message: `No email provider configured. Missing: ${status.missing.join(', ')}.` };
  if (!status.fromAddress) return { ok: false, message: 'EMAIL_FROM_ADDRESS (or REEL_MAILER_FROM) is not set.' };
  try {
    if (status.provider === 'reel_mailer') {
      const base = env('REEL_MAILER_URL').replace(/\/$/, '');
      const path = env('REEL_MAILER_HEALTH_PATH', '/api/health');
      const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${env('REEL_MAILER_API_KEY')}`, 'x-api-key': env('REEL_MAILER_API_KEY') } });
      if (res.ok) return { ok: true, message: `Re-EL Mailer health endpoint responded OK (${res.status}). No test email was sent.` };
      return { ok: false, message: `Re-EL Mailer responded HTTP ${res.status} at ${path}. If the service is running, set REEL_MAILER_HEALTH_PATH to its health endpoint.` };
    }
    const res = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}` } });
    const body: any = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, message: `Resend API accepted the API key (${Array.isArray(body?.data) ? body.data.length : 0} domain(s) returned). No test email was sent.` };
    return { ok: false, message: `Resend API returned HTTP ${res.status}: ${body?.message || body?.error?.message || 'request rejected'}.` };
  } catch (err) {
    return { ok: false, message: `Provider could not be reached: ${(err as Error).message}` };
  }
}

export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#111">${escaped.replace(/\n/g, '<br>')}</div>`;
}
