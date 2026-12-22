import { ApiError } from '../core/errors.js';
import { env } from '../core/env.js';

export function calendarStatus(): { configured: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID']) {
    if (!env(k)) missing.push(k);
  }
  return { configured: missing.length === 0, missing };
}

let cachedToken: { token: string; expires: number } | null = null;

async function googleAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 30_000) return cachedToken.token;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
      refresh_token: env('GOOGLE_REFRESH_TOKEN'), grant_type: 'refresh_token',
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new ApiError(502, 'GOOGLE_AUTH_FAILED', body.error_description || 'Google OAuth token refresh failed.');
  cachedToken = { token: body.access_token, expires: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cachedToken.token;
}

export interface CalendarEventInput {
  title: string;
  description?: string | null;
  location?: string | null;
  startsAt: string;
  endsAt?: string | null;
  attendees?: string[];
}

/** Create an event in the configured Google Calendar. Requires OAuth credentials. */
export async function createGoogleCalendarEvent(input: CalendarEventInput): Promise<{ eventId: string; htmlLink?: string }> {
  const status = calendarStatus();
  if (!status.configured) {
    throw ApiError.notConfigured('google_calendar', `Google Calendar is not configured. Set: ${status.missing.join(', ')}.`);
  }
  const token = await googleAccessToken();
  const calendarId = encodeURIComponent(env('GOOGLE_CALENDAR_ID'));
  const start = new Date(input.startsAt);
  const end = input.endsAt ? new Date(input.endsAt) : new Date(start.getTime() + 60 * 60 * 1000);
  const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      summary: input.title,
      description: input.description ?? undefined,
      location: input.location ?? undefined,
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
      attendees: input.attendees?.map((email) => ({ email })),
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, 'GOOGLE_CALENDAR_ERROR', body?.error?.message || `Google Calendar rejected the event (HTTP ${res.status}).`);
  return { eventId: body.id, htmlLink: body.htmlLink };
}

export function analyticsStatus(): { configured: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!env('GOOGLE_ANALYTICS_PROPERTY_ID') || !env('GOOGLE_SERVICE_ACCOUNT_JSON')) missing.push('GOOGLE_ANALYTICS_PROPERTY_ID + GOOGLE_SERVICE_ACCOUNT_JSON');
  if (!env('GOOGLE_SEARCH_CONSOLE_SITE_URL') || !env('GOOGLE_SERVICE_ACCOUNT_JSON')) missing.push('GOOGLE_SEARCH_CONSOLE_SITE_URL + GOOGLE_SERVICE_ACCOUNT_JSON');
  return { configured: missing.length === 0, missing };
}
