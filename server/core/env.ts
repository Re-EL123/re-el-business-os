/** Environment helpers. Secrets are only ever read from process.env — never stored in the database or exposed to the browser. */

export const env = (key: string, fallback = ''): string => (process.env[key] ?? fallback).trim();
export const envBool = (key: string, fallback = false): boolean => {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};

export const isProduction = (): boolean => env('NODE_ENV', 'development') === 'production';
export const isVercel = (): boolean => Boolean(process.env.VERCEL);

export type AuthMode = 'supabase' | 'local';

/** Supabase Auth when configured; local dev auth only outside production. */
export function authMode(): AuthMode {
  const explicit = env('AUTH_MODE').toLowerCase();
  const deployed = isProduction() || isVercel();
  if (explicit === 'supabase' && env('SUPABASE_URL') && env('SUPABASE_ANON_KEY')) return 'supabase';
  if (explicit === 'local' && !deployed) return 'local';
  if (env('SUPABASE_URL') && env('SUPABASE_ANON_KEY')) return 'supabase';
  // Never fall back to local development auth in production or on Vercel.
  return deployed ? 'supabase' : 'local';
}

export function aiProvider(): string {
  return env('AI_PROVIDER').toLowerCase();
}

export const APP_NAME = 'Re-EL Business OS';
export const DEFAULT_CURRENCY = 'ZAR';
