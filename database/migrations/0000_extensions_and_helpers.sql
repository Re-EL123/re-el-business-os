-- Re-EL Business OS — 0000 Extensions, schemas, helper functions
-- Compatible with Supabase PostgreSQL 15+ and PGlite (PostgreSQL 17 WASM) used for local development/testing.

-- gen_random_uuid() is built into PostgreSQL 13+ core (no extension required, works on Supabase and PGlite).

create schema if not exists app;
create schema if not exists auth;

-- Supabase provides auth.users and auth.uid(). Create minimal local equivalents when absent (local/test databases only).
do $reel$
begin
  if to_regclass('auth.users') is null then
    execute 'create table auth.users (
      id uuid primary key default gen_random_uuid(),
      email text unique,
      created_at timestamptz not null default now()
    )';
  end if;
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    execute $fn$
      create function auth.uid() returns uuid
      language sql stable
      as $body$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $body$
    $fn$;
  end if;
end
$reel$;

-- Automatically maintain updated_at on every table that has the column.
create or replace function app.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Immutability guard for audit and financial ledger tables.
create or replace function app.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'Table % is append-only: % is not permitted', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

-- ---------------------------------------------------------------------------
-- Concurrency-safe business record numbering
-- ---------------------------------------------------------------------------
create table if not exists document_sequences (
  key text primary key,
  prefix text not null,
  next_value bigint not null default 1,
  padding int not null default 5,
  reset_policy text not null default 'never' check (reset_policy in ('never', 'yearly')),
  last_reset_year int,
  description text,
  updated_at timestamptz not null default now()
);

insert into document_sequences (key, prefix, padding, reset_policy, description) values
  ('CLIENT',        'RE-CL-',        5, 'never',  'Client numbers'),
  ('LEAD',          'RE-LD-',        5, 'never',  'Lead numbers'),
  ('OPPORTUNITY',   'RE-OP-',        5, 'never',  'Opportunity numbers'),
  ('PROJECT',       'RE-PR-',        5, 'never',  'Project codes'),
  ('QUOTATION',     'RE-QT-{YYYY}-', 5, 'yearly', 'Quotation numbers'),
  ('PROPOSAL',      'RE-PP-',        5, 'never',  'Proposal numbers'),
  ('INVOICE',       'RE-INV-{YYYY}-',5, 'yearly', 'Invoice numbers'),
  ('CREDIT_NOTE',   'RE-CN-{YYYY}-', 5, 'yearly', 'Credit note numbers'),
  ('RECEIPT',       'RE-RC-{YYYY}-', 5, 'yearly', 'Receipt numbers'),
  ('TICKET',        'RE-ST-',        5, 'never',  'Support ticket numbers'),
  ('EXPENSE',       'RE-EX-{YYYY}-', 5, 'yearly', 'Expense numbers'),
  ('PROSPECT',      'RE-PS-',        5, 'never',  'Prospect numbers'),
  ('REQUEST',       'RE-SR-',        5, 'never',  'Service request numbers'),
  ('CONTRACT',      'RE-MC-',        5, 'never',  'Maintenance contract numbers'),
  ('SUBSCRIPTION',  'RE-SU-',        5, 'never',  'Subscription numbers'),
  ('KNOWLEDGE',     'RE-KB-',        5, 'never',  'Knowledge article numbers'),
  ('DOCUMENT',      'RE-DOC-',       5, 'never',  'Document numbers'),
  ('EMPLOYEE',      'RE-EMP-',       5, 'never',  'Employee numbers'),
  ('CONTRACTOR',    'RE-CTR-',       5, 'never',  'Contractor numbers'),
  ('APPROVAL',      'RE-AP-',        5, 'never',  'Approval references')
on conflict (key) do nothing;

create or replace function app.next_document_number(p_key text) returns text
language plpgsql as $$
declare
  s document_sequences%rowtype;
  v_year int := extract(year from now())::int;
  v_val bigint;
  v_prefix text;
begin
  insert into document_sequences (key, prefix) values (p_key, p_key)
  on conflict (key) do nothing;

  select * into s from document_sequences where key = p_key for update;

  v_prefix := replace(s.prefix, '{YYYY}', v_year::text);

  if s.reset_policy = 'yearly' and coalesce(s.last_reset_year, 0) <> v_year then
    v_val := 1;
    update document_sequences
      set next_value = 2, last_reset_year = v_year
      where key = p_key;
  else
    v_val := s.next_value;
    update document_sequences
      set next_value = next_value + 1, last_reset_year = coalesce(last_reset_year, v_year)
      where key = p_key;
  end if;

  return v_prefix || lpad(v_val::text, s.padding, '0');
end;
$$;
