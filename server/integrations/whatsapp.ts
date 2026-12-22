import { ApiError } from '../core/errors.js';
import { env } from '../core/env.js';

export interface WhatsAppStatus {
  configured: boolean;
  missing: string[];
  phoneNumberId: string | null;
}

export function whatsappStatus(): WhatsAppStatus {
  const token = env('WHATSAPP_ACCESS_TOKEN');
  const phoneId = env('WHATSAPP_PHONE_NUMBER_ID');
  const missing: string[] = [];
  if (!token) missing.push('WHATSAPP_ACCESS_TOKEN');
  if (!phoneId) missing.push('WHATSAPP_PHONE_NUMBER_ID');
  return { configured: missing.length === 0, missing, phoneNumberId: phoneId || null };
}

export interface SendWhatsAppInput {
  to: string; // E.164 phone number
  body?: string;
  templateName?: string;
  languageCode?: string;
  templateVariables?: string[];
}

/** Send via the official WhatsApp Business Platform (Meta Cloud API). No unofficial automation or scraping is used. */
export async function sendWhatsApp(input: SendWhatsAppInput): Promise<{ provider: 'whatsapp_cloud'; providerMessageId: string }> {
  const status = whatsappStatus();
  if (!status.configured) {
    throw ApiError.notConfigured('whatsapp', `WhatsApp Business Platform is not configured. Set: ${status.missing.join(', ')}. Only approved WhatsApp Business Platform templates/messages can be sent.`);
  }
  const to = input.to.replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (!/^\d{8,15}$/.test(to)) throw ApiError.badRequest('INVALID_PHONE', 'A valid international phone number is required.');
  const version = env('WHATSAPP_API_VERSION', 'v21.0');
  let payload: Record<string, unknown>;
  if (input.templateName) {
    payload = {
      messaging_product: 'whatsapp', to, type: 'template',
      template: {
        name: input.templateName,
        language: { code: input.languageCode || env('WHATSAPP_TEMPLATE_LANGUAGE', 'en') },
        components: input.templateVariables?.length ? [{ type: 'body', parameters: input.templateVariables.map((text) => ({ type: 'text', text })) }] : [],
      },
    };
  } else {
    payload = { messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: false, body: input.body ?? '' } };
  }
  let res: Response;
  try {
    res = await fetch(`https://graph.facebook.com/${version}/${status.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env('WHATSAPP_ACCESS_TOKEN')}` },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new ApiError(502, 'WHATSAPP_UNREACHABLE', `WhatsApp Business Platform could not be reached: ${(err as Error).message}`);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.error?.message || `WhatsApp rejected the message (HTTP ${res.status}).`;
    throw new ApiError(502, 'WHATSAPP_SEND_FAILED', String(msg));
  }
  const id = body?.messages?.[0]?.id;
  if (!id) throw new ApiError(502, 'WHATSAPP_SEND_UNCONFIRMED', 'WhatsApp responded without a message id — delivery could not be confirmed.');
  return { provider: 'whatsapp_cloud', providerMessageId: String(id) };
}
