#!/usr/bin/env node
/**
 * Validates environment configuration without ever printing secret values.
 * - Loads .env (if present) without overriding real process env.
 * - Fails on malformed values.
 * - In production, fails when critical configuration is missing.
 * - In development, reports which optional integrations are not configured.
 */
import { readFileSync, existsSync } from 'node:fs';

const ROOT = process.cwd();
if (existsSync(`${ROOT}/.env`)) {
  for (const line of readFileSync(`${ROOT}/.env`, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^["']|["']$/g, '');
  }
}

const env = (key) => (process.env[key] ?? '').trim();
const isProduction = env('NODE_ENV') === 'production';
const errors = [];
const warnings = [];
const notes = [];

function checkUrl(key, { required = false } = {}) {
  const value = env(key);
  if (!value) { if (required) errors.push(`${key} is required but is not set.`); return false; }
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) errors.push(`${key} must be an http(s) URL.`);
    return true;
  } catch { errors.push(`${key} is not a valid URL.`); return false; }
}

function checkMinLength(key, min, { required = false } = {}) {
  const value = env(key);
  if (!value) { if (required) errors.push(`${key} is required but is not set.`); return false; }
  if (value.length < min) errors.push(`${key} must be at least ${min} characters long.`);
  return true;
}

if (!['development', 'test', 'production'].includes(env('NODE_ENV') || 'development')) errors.push('NODE_ENV must be development, test or production.');
checkUrl('APP_URL');
checkUrl('DATABASE_URL');
checkUrl('SUPABASE_URL');
if (env('DATABASE_SSL') && !['disable', 'require', 'verify-full'].includes(env('DATABASE_SSL'))) errors.push('DATABASE_SSL must be disable, require or verify-full.');
if (env('DATABASE_POOL_MAX') && !/^\d+$/.test(env('DATABASE_POOL_MAX'))) errors.push('DATABASE_POOL_MAX must be an integer.');
if (env('MAX_UPLOAD_BYTES') && !/^\d+$/.test(env('MAX_UPLOAD_BYTES'))) errors.push('MAX_UPLOAD_BYTES must be an integer (bytes).');

// Auth: Supabase when configured, local only outside production.
const supabaseConfigured = Boolean(env('SUPABASE_URL') && env('SUPABASE_ANON_KEY'));
if (supabaseConfigured && !env('SUPABASE_SERVICE_ROLE_KEY')) warnings.push('SUPABASE_SERVICE_ROLE_KEY is not set: user invitations and admin auth updates will not work.');
if (isProduction && !supabaseConfigured && env('AUTH_MODE') !== 'local') errors.push('Production requires Supabase Auth (SUPABASE_URL + SUPABASE_ANON_KEY) or an explicitly configured AUTH_MODE.');
if (isProduction && env('AUTH_MODE') === 'local') errors.push('AUTH_MODE=local is not allowed in production.');
if (isProduction) checkMinLength('AUTH_SECRET', 32, { required: true });
else if (env('AUTH_SECRET') && env('AUTH_SECRET').length < 32) warnings.push('AUTH_SECRET is shorter than 32 characters. Use a long random value before deploying.');
if (!isProduction && !env('AUTH_SECRET')) notes.push('AUTH_SECRET is not set: a development-only fallback secret is used for local auth and file tokens.');

// Database is mandatory in production.
if (isProduction && !env('DATABASE_URL')) errors.push('DATABASE_URL is required in production (Supabase connection string or pooler).');
if (!isProduction && !env('DATABASE_URL')) notes.push('DATABASE_URL is not set: local development uses the embedded PGlite database.');

// Storage: R2 in production, local driver only in development.
const r2Keys = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'];
const r2Missing = r2Keys.filter((k) => !env(k));
if (isProduction && r2Missing.length) errors.push(`Cloudflare R2 is required in production. Missing: ${r2Missing.join(', ')}.`);
else if (r2Missing.length) notes.push(`R2 storage is not configured (${r2Missing.join(', ')}): development uses the local signed-token storage driver.`);

// Email provider (Re-EL Mailer primary, Resend fallback).
const emailConfigured = Boolean(env('REEL_MAILER_URL') && env('REEL_MAILER_API_KEY')) || Boolean(env('RESEND_API_KEY'));
if (!emailConfigured) (isProduction ? errors : notes).push(`${isProduction ? 'An email provider is required' : 'No email provider configured'} (REEL_MAILER_URL + REEL_MAILER_API_KEY, or RESEND_API_KEY).`);
if (!env('EMAIL_FROM_ADDRESS') && !env('REEL_MAILER_FROM')) warnings.push('EMAIL_FROM_ADDRESS (or REEL_MAILER_FROM) is not set: emails cannot be sent until a verified sender exists.');
checkUrl('REEL_MAILER_URL');

// Worker secret is required for the Cloudflare cron in production.
if (isProduction && !env('WORKER_SECRET')) errors.push('WORKER_SECRET is required in production so the Cloudflare Worker can call the job processor.');
else if (!env('WORKER_SECRET')) notes.push('WORKER_SECRET is not set: the worker cron endpoint will reject requests.');

// Payment gateways: optional, but a partially configured gateway is an error.
if (env('PAYFAST_MERCHANT_ID') && (!env('PAYFAST_MERCHANT_KEY') || !env('PAYFAST_PASSPHRASE'))) errors.push('PayFast is partially configured: PAYFAST_MERCHANT_KEY and PAYFAST_PASSPHRASE are required with PAYFAST_MERCHANT_ID.');
if (env('YOCO_SECRET_KEY') && !env('YOCO_WEBHOOK_SECRET')) warnings.push('YOCO_WEBHOOK_SECRET is not set: Yoco webhooks cannot be verified.');

// AI providers: optional. Validate AI_PROVIDER if given.
const aiProviders = ['openai', 'anthropic', 'google', 'openai_compatible'];
if (env('AI_PROVIDER') && !aiProviders.includes(env('AI_PROVIDER').toLowerCase())) errors.push(`AI_PROVIDER must be one of: ${aiProviders.join(', ')}.`);
const anyAi = Boolean(env('OPENAI_API_KEY') || env('ANTHROPIC_API_KEY') || env('GEMINI_API_KEY') || env('GOOGLE_AI_API_KEY') || (env('OPENAI_COMPATIBLE_BASE_URL') && env('OPENAI_COMPATIBLE_API_KEY')));
if (!anyAi) notes.push('No AI provider key is configured: the assistant runs in offline rules mode with live-data briefings.');

console.log('');
console.log('Environment validation');
console.log('───────────────────────────────────────────────');
console.log(`Mode: ${isProduction ? 'PRODUCTION' : env('NODE_ENV') || 'development'}`);
console.log(`Auth: ${supabaseConfigured ? 'Supabase Auth' : 'local development auth'}`);
console.log(`Database: ${env('DATABASE_URL') ? 'PostgreSQL via DATABASE_URL' : 'embedded PGlite'}`);
console.log(`Storage: ${r2Missing.length ? 'local development driver' : 'Cloudflare R2'}`);
console.log(`Email: ${emailConfigured ? 'configured' : 'not configured'}`);
console.log(`AI: ${anyAi ? 'provider key present' : 'offline rules mode'}`);
for (const note of notes) console.log(`INFO: ${note}`);
for (const warning of warnings) console.log(`WARNING: ${warning}`);
if (errors.length) {
  console.log('');
  for (const error of errors) console.log(`FAIL: ${error}`);
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
