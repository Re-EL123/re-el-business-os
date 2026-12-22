-- 0014 Automation Centre

create table if not exists workflows (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  category text,
  status text not null default 'draft' check (status in ('draft','active','paused','archived')),
  version int not null default 1,
  trigger_type text not null default 'manual' check (trigger_type in ('record_created','record_updated','status_changed','date_reached','time_elapsed','payment_received','invoice_overdue','task_completed','milestone_completed','client_response_received','webhook_received','manual')),
  trigger_config jsonb not null default '{}'::jsonb,
  conditions jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  approval_gate boolean not null default false,
  max_retries int not null default 3 check (max_retries between 0 and 10),
  timeout_seconds int not null default 60 check (timeout_seconds between 1 and 900),
  execution_count int not null default 0,
  last_executed_at timestamptz,
  last_execution_status text,
  is_template boolean not null default false,
  template_key text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_workflows_status on workflows(status);
create index if not exists idx_workflows_trigger on workflows(trigger_type);

create table if not exists workflow_versions (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  version int not null,
  snapshot jsonb not null,
  change_notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workflow_id, version)
);

create table if not exists workflow_triggers (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  trigger_type text not null,
  config jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_conditions (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  field text not null,
  operator text not null check (operator in ('equals','not_equals','contains','not_contains','greater_than','less_than','greater_or_equal','less_or_equal','is_empty','is_not_empty','in','changed_to','changed_from')),
  value jsonb,
  logical_group text not null default 'and' check (logical_group in ('and','or')),
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_actions (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  action_type text not null check (action_type in ('create_record','update_record','assign_user','create_task','generate_document','prepare_email','send_email','create_notification','schedule_follow_up','invoke_ai_agent','call_external_api','generate_report')),
  config jsonb not null default '{}'::jsonb,
  position int not null default 0,
  requires_approval boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_executions (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  workflow_version int not null default 1,
  trigger_type text not null,
  trigger_payload jsonb not null default '{}'::jsonb,
  triggered_by uuid references profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','running','awaiting_approval','completed','failed','cancelled','skipped')),
  idempotency_key text,
  context jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms int,
  error text,
  retry_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_workflow_executions_workflow on workflow_executions(workflow_id, created_at desc);
create unique index if not exists uq_workflow_exec_idempotency on workflow_executions(workflow_id, idempotency_key) where idempotency_key is not null;

create table if not exists workflow_execution_steps (
  id uuid primary key default gen_random_uuid(),
  execution_id uuid not null references workflow_executions(id) on delete cascade,
  step_number int not null default 0,
  step_type text not null check (step_type in ('trigger','condition','action','approval')),
  action_type text,
  config jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','running','completed','failed','skipped','awaiting_approval')),
  output jsonb,
  error text,
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_schedules (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  schedule_type text not null default 'once' check (schedule_type in ('once','interval','cron')),
  run_at timestamptz,
  interval_minutes int check (interval_minutes is null or interval_minutes > 0),
  cron_expression text,
  timezone text not null default 'Africa/Johannesburg',
  next_run_at timestamptz,
  last_run_at timestamptz,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_workflow_schedules_next on workflow_schedules(next_run_at) where is_active = true;

create table if not exists workflow_approvals (
  id uuid primary key default gen_random_uuid(),
  execution_id uuid not null references workflow_executions(id) on delete cascade,
  step_id uuid references workflow_execution_steps(id) on delete set null,
  workflow_id uuid not null references workflows(id) on delete cascade,
  requested_by uuid references profiles(id) on delete set null,
  title text not null,
  summary text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired')),
  decided_by uuid references profiles(id) on delete set null,
  decided_at timestamptz,
  decision_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_errors (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid references workflows(id) on delete cascade,
  execution_id uuid references workflow_executions(id) on delete cascade,
  step_id uuid references workflow_execution_steps(id) on delete set null,
  error_code text,
  message text not null,
  payload jsonb not null default '{}'::jsonb,
  resolved boolean not null default false,
  resolved_by uuid references profiles(id) on delete set null,
  resolved_at timestamptz,
  retry_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
