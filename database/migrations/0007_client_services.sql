-- 0007 Client Services & Retention

create table if not exists service_subscriptions (
  id uuid primary key default gen_random_uuid(),
  subscription_number text unique not null default app.next_document_number('SUBSCRIPTION'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  service_id uuid references services(id) on delete set null,
  name text not null,
  status text not null default 'pending' check (status in ('pending','active','paused','cancelled','expired')),
  start_date date,
  end_date date,
  renewal_date date,
  billing_amount numeric(14,2) not null default 0 check (billing_amount >= 0),
  currency text not null default 'ZAR',
  billing_frequency text not null default 'monthly' check (billing_frequency in ('monthly','quarterly','annual','once_off')),
  next_billing_date date,
  billing_status text not null default 'current' check (billing_status in ('current','due','overdue','paid','failed')),
  auto_renew boolean not null default true,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_subscriptions_client on service_subscriptions(client_id);
create index if not exists idx_subscriptions_status on service_subscriptions(status);

create table if not exists maintenance_contracts (
  id uuid primary key default gen_random_uuid(),
  contract_number text unique not null default app.next_document_number('CONTRACT'),
  client_id uuid references clients(id) on delete set null,
  subscription_id uuid references service_subscriptions(id) on delete set null,
  service_id uuid references services(id) on delete set null,
  monthly_fee numeric(14,2) not null default 0 check (monthly_fee >= 0),
  currency text not null default 'ZAR',
  start_date date,
  renewal_date date,
  service_scope text,
  support_hours text,
  support_limits text,
  response_time_hours int,
  status text not null default 'draft' check (status in ('draft','active','expired','cancelled')),
  payment_status text not null default 'current' check (payment_status in ('current','overdue','suspended')),
  document_id uuid,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists hosting_accounts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references clients(id) on delete set null,
  subscription_id uuid references service_subscriptions(id) on delete set null,
  provider text,
  plan_name text,
  server_location text,
  server_reference text,
  domain text,
  ip_address text,
  monthly_cost numeric(14,2) not null default 0,
  selling_price numeric(14,2) not null default 0,
  currency text not null default 'ZAR',
  start_date date,
  renewal_date date,
  status text not null default 'active' check (status in ('active','suspended','cancelled','expired')),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists domain_records (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references clients(id) on delete set null,
  domain_name text not null unique,
  registrar text,
  registration_date date,
  expiration_date date,
  renewal_cost numeric(14,2) not null default 0,
  selling_price numeric(14,2) not null default 0,
  currency text not null default 'ZAR',
  auto_renew boolean not null default true,
  renewal_status text not null default 'ok' check (renewal_status in ('ok','due_soon','overdue','renewed','cancelled')),
  hosting_provider text,
  server_details text,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_domains_expiry on domain_records(expiration_date);

create table if not exists renewal_records (
  id uuid primary key default gen_random_uuid(),
  renewal_type text not null default 'domain' check (renewal_type in ('domain','hosting','maintenance','subscription','other')),
  domain_record_id uuid references domain_records(id) on delete cascade,
  hosting_account_id uuid references hosting_accounts(id) on delete cascade,
  subscription_id uuid references service_subscriptions(id) on delete cascade,
  client_id uuid references clients(id) on delete set null,
  title text,
  due_date date not null,
  amount numeric(14,2) not null default 0,
  selling_price numeric(14,2) not null default 0,
  currency text not null default 'ZAR',
  status text not null default 'upcoming' check (status in ('upcoming','reminder_sent','in_progress','completed','skipped','failed')),
  reminder_days int not null default 30,
  completed_at timestamptz,
  outcome text,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_renewals_due on renewal_records(due_date);

create table if not exists support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_number text unique not null default app.next_document_number('TICKET'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  subject text not null,
  description text,
  category text,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent','critical')),
  status text not null default 'New' check (status in ('New','Open','In progress','Waiting for client','Waiting for internal team','Resolved','Closed')),
  assigned_to uuid references profiles(id) on delete set null,
  resolution text,
  resolved_at timestamptz,
  closed_at timestamptz,
  first_response_at timestamptz,
  client_visible boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_tickets_status on support_tickets(status);
create index if not exists idx_tickets_company on support_tickets(company_id);

create table if not exists support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references support_tickets(id) on delete cascade,
  body text not null,
  author_id uuid references profiles(id) on delete set null,
  author_name text,
  is_internal boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists support_attachments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references support_tickets(id) on delete cascade,
  message_id uuid references support_messages(id) on delete cascade,
  document_id uuid,
  file_name text,
  file_url text,
  uploaded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists service_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text unique not null default app.next_document_number('REQUEST'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  title text not null,
  description text,
  service_id uuid references services(id) on delete set null,
  status text not null default 'new' check (status in ('new','reviewing','approved','in_progress','completed','rejected')),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  requested_by uuid references profiles(id) on delete set null,
  assigned_to uuid references profiles(id) on delete set null,
  due_date date,
  completed_at timestamptz,
  response_notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists client_feedback (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references clients(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  satisfaction_rating int check (satisfaction_rating between 1 and 5),
  service_rating int check (service_rating between 1 and 5),
  project_rating int check (project_rating between 1 and 5),
  written_feedback text,
  improvement_suggestions text,
  testimonial_permission boolean not null default false,
  source text not null default 'manual',
  submitted_at timestamptz not null default now(),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
