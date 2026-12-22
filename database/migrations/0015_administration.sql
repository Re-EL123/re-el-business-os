-- 0015 Administration

create table if not exists integrations (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  category text not null check (category in ('database','storage','email','messaging','calendar','payments','analytics','development','ai','other')),
  provider text,
  description text,
  status text not null default 'not_configured' check (status in ('not_configured','connected','error','disabled')),
  config jsonb not null default '{}'::jsonb,
  is_enabled boolean not null default false,
  last_tested_at timestamptz,
  last_test_result text,
  last_error text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists integration_accounts (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid not null references integrations(id) on delete cascade,
  name text not null,
  external_account_id text,
  status text not null default 'disconnected' check (status in ('connected','disconnected','error','expired')),
  scopes text[] not null default '{}',
  token_expires_at timestamptz,
  config jsonb not null default '{}'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  url text,
  source text not null check (source in ('email','whatsapp','payfast','yoco','calendar','generic')),
  secret_ref text,
  is_active boolean not null default true,
  last_received_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists webhook_events (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid references webhook_endpoints(id) on delete set null,
  source text not null,
  event_type text,
  provider_event_id text,
  signature_valid boolean not null default false,
  status text not null default 'received' check (status in ('received','processed','ignored','failed','duplicate')),
  payload jsonb not null default '{}'::jsonb,
  headers jsonb not null default '{}'::jsonb,
  error text,
  processed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_webhook_provider_event on webhook_events(source, provider_event_id) where provider_event_id is not null;

create table if not exists audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete set null,
  actor_email text,
  action text not null,
  entity_type text,
  entity_id uuid,
  module text,
  summary text,
  before_data jsonb,
  after_data jsonb,
  ip_address text,
  user_agent text,
  request_id text,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_created on audit_logs(created_at desc);
create index if not exists idx_audit_logs_entity on audit_logs(entity_type, entity_id);
create index if not exists idx_audit_logs_user on audit_logs(user_id);

create table if not exists system_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  category text not null default 'general',
  description text,
  is_secret boolean not null default false,
  updated_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists system_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null default 'info' check (event_type in ('info','warning','error','security','deployment')),
  source text,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_system_events_created on system_events(created_at desc);

create table if not exists backup_records (
  id uuid primary key default gen_random_uuid(),
  backup_type text not null check (backup_type in ('database','storage','export')),
  status text not null default 'scheduled' check (status in ('scheduled','running','completed','failed','verified')),
  started_at timestamptz,
  completed_at timestamptz,
  size_bytes bigint,
  location text,
  checksum text,
  notes text,
  verified_at timestamptz,
  verified_by uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists import_jobs (
  id uuid primary key default gen_random_uuid(),
  import_type text not null,
  file_name text,
  total_rows int not null default 0,
  processed_rows int not null default 0,
  inserted_rows int not null default 0,
  updated_rows int not null default 0,
  skipped_rows int not null default 0,
  error_rows int not null default 0,
  status text not null default 'uploaded' check (status in ('uploaded','mapping','validating','preview','importing','completed','failed','cancelled')),
  mapping jsonb not null default '{}'::jsonb,
  options jsonb not null default '{}'::jsonb,
  report jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists export_jobs (
  id uuid primary key default gen_random_uuid(),
  export_type text not null,
  format text not null default 'csv' check (format in ('csv','json')),
  filters jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed')),
  file_url text,
  row_count int,
  error text,
  created_by uuid references profiles(id) on delete set null,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
