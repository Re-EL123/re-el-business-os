/**
 * API client: fetch wrapper with bearer token handling, standard envelope
 * unwrapping, error normalisation and Supabase refresh-token support.
 */

// The staff app and the client portal share an origin but must not share a session.
let sessionPrefix = 'reel.';
export function configureSession(prefix) { sessionPrefix = prefix; }
const tokenKey = () => `${sessionPrefix}access_token`;
const refreshKey = () => `${sessionPrefix}refresh_token`;
const userKey = () => `${sessionPrefix}user`;

export const session = {
  get token() { return localStorage.getItem(tokenKey()) || ''; },
  get refreshToken() { return localStorage.getItem(refreshKey()) || ''; },
  get user() {
    try { return JSON.parse(localStorage.getItem(userKey()) || 'null'); } catch { return null; }
  },
  save({ token, refresh_token, user }) {
    if (token) localStorage.setItem(tokenKey(), token);
    if (refresh_token) localStorage.setItem(refreshKey(), refresh_token);
    if (user) localStorage.setItem(userKey(), JSON.stringify(user));
  },
  setUser(user) { if (user) localStorage.setItem(userKey(), JSON.stringify(user)); },
  clear() {
    localStorage.removeItem(tokenKey());
    localStorage.removeItem(refreshKey());
    localStorage.removeItem(userKey());
  },
};

/** Base URL of the API when the frontend is hosted separately (GitHub Pages). Empty = same origin. */
const API_BASE = String((import.meta.env?.VITE_API_BASE_URL) || window.__REEL_API_BASE__ || '').replace(/\/$/, '');
export function apiUrl(path) {
  return API_BASE ? `${API_BASE}${path.startsWith('/') ? path : `/${path}`}` : new URL(path, window.location.origin).toString();
}

export class ApiError extends Error {
  constructor(status, code, message, details = [], requestId = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
  get fieldErrors() {
    const map = {};
    for (const d of this.details ?? []) if (d && d.field) map[d.field] = d.message;
    return map;
  }
}

let refreshing = null;

async function refreshSession() {
  if (!session.refreshToken) return false;
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refresh_token: session.refreshToken }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.success) return false;
        session.save({ token: body.data.token, refresh_token: body.data.refresh_token });
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

/**
 * Call the API. Returns the unwrapped `data` by default; use `envelope: true`
 * for the full response (pagination, meta).
 */
export async function api(path, { method = 'GET', body, params, envelope = false, retry = true, signal } = {}) {
  const url = new URL(apiUrl(path));
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) value.forEach((v) => url.searchParams.append(key, v));
      else url.searchParams.set(key, String(value));
    }
  }
  const headers = {};
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  let payload;
  if (body !== undefined) {
    if (body instanceof FormData) payload = body;
    else { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res;
  try {
    res = await fetch(url.toString(), { method, headers, body: payload, signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'The server could not be reached. Check your connection and try again.');
  }

  if (res.status === 401 && retry) {
    const refreshed = await refreshSession();
    if (refreshed) return api(path, { method, body, params, envelope, retry: false, signal });
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!res.ok) throw new ApiError(res.status, 'REQUEST_FAILED', `The request failed (HTTP ${res.status}).`);
    return res;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) {
    const error = data?.error ?? {};
    if (res.status === 401) session.clear();
    throw new ApiError(res.status, error.code || 'REQUEST_FAILED', error.message || `The request failed (HTTP ${res.status}).`, error.details ?? [], error.requestId ?? data?.meta?.requestId ?? null);
  }
  return envelope ? data : data.data;
}

/** Fetch a binary endpoint (PDF, CSV, file) with the bearer token and return a Blob. */
export async function apiBlob(path, { method = 'GET' } = {}) {
  const headers = session.token ? { authorization: `Bearer ${session.token}` } : {};
  const res = await fetch(apiUrl(path), { method, headers });
  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const body = await res.json().catch(() => null);
      throw new ApiError(res.status, body?.error?.code || 'REQUEST_FAILED', body?.error?.message || `The request failed (HTTP ${res.status}).`);
    }
    throw new ApiError(res.status, 'REQUEST_FAILED', `The request failed (HTTP ${res.status}).`);
  }
  return res.blob();
}

export async function login(email, password) {
  const data = await api('/api/v1/auth/login', { method: 'POST', body: { email, password }, retry: false });
  session.save({ token: data.token, refresh_token: data.refresh_token, user: data.user });
  return data;
}

export async function logout() {
  try { await api('/api/v1/auth/logout', { method: 'POST', retry: false }); } catch { /* best effort */ }
  session.clear();
}

export async function authConfig() {
  return api('/api/v1/auth/config', { retry: false });
}

export async function me() {
  const data = await api('/api/v1/auth/me');
  session.setUser(data.user);
  return data;
}
