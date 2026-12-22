-- 0016 Job queue, shared support tables

create table if not exists job_queue (
  id uuid primary key default gen_random_uuid(),
  job_type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','processing','completed','failed','cancelled','scheduled')),
  priority int not null default 5,
  attempts int not null default 0,
  max_attempts int not null default 3,
  idempotency_key text unique,
  scheduled_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  failed_at timestamptz,
  last_error text,
  locked_by text,
  locked_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_job_queue_due on job_queue(status, priority, scheduled_at);

create table if not exists saved_views (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  module text not null,
  name text not null,
  filters jsonb not null default '{}'::jsonb,
  sort jsonb not null default '{}'::jsonb,
  is_shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, module, name)
);

create table if not exists custom_field_definitions (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null,
  name text not null,
  label text not null,
  field_type text not null default 'text' check (field_type in ('text','textarea','number','date','boolean','select','multi_select','url','email')),
  options jsonb not null default '[]'::jsonb,
  is_required boolean not null default false,
  position int not null default 0,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (entity_type, name)
);

create table if not exists custom_field_values (
  id uuid primary key default gen_random_uuid(),
  definition_id uuid not null references custom_field_definitions(id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  value jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (definition_id, entity_id)
);
create index if not exists idx_custom_field_values_entity on custom_field_values(entity_type, entity_id);

create table if not exists objectives (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  objective_type text not null default 'quarterly' check (objective_type in ('monthly','quarterly','annual','custom')),
  period_start date,
  period_end date,
  owner_id uuid references profiles(id) on delete set null,
  category text,
  target_value numeric(16,2) not null default 0,
  current_value numeric(16,2) not null default 0,
  unit text,
  status text not null default 'draft' check (status in ('draft','active','achieved','missed','archived')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists key_results (
  id uuid primary key default gen_random_uuid(),
  objective_id uuid not null references objectives(id) on delete cascade,
  title text not null,
  target_value numeric(16,2) not null default 0,
  current_value numeric(16,2) not null default 0,
  unit text,
  status text not null default 'not_started' check (status in ('not_started','on_track','at_risk','off_track','achieved')),
  due_date date,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists record_links (
  id uuid primary key default gen_random_uuid(),
  source_type text not null,
  source_id uuid not null,
  target_type text not null,
  target_id uuid not null,
  relationship text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (source_type, source_id, target_type, target_id, relationship)
);
create index if not exists idx_record_links_source on record_links(source_type, source_id);
create index if not exists idx_record_links_target on record_links(target_type, target_id);

-- Generic updated_at triggers for every table that has the column.
do $trg$
declare t record;
begin
  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'updated_at' and tb.table_type = 'BASE TABLE'
  loop
    execute format('drop trigger if exists trg_%I_updated_at on %I', t.table_name, t.table_name);
    execute format('create trigger trg_%I_updated_at before update on %I for each row execute function app.set_updated_at()', t.table_name, t.table_name);
  end loop;
end
$trg$;
