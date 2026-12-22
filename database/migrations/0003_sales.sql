-- 0003 Sales & Deals

create table if not exists pipelines (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  pipeline_id uuid not null references pipelines(id) on delete cascade,
  name text not null,
  position int not null default 0,
  probability int not null default 0 check (probability between 0 and 100),
  is_won boolean not null default false,
  is_lost boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pipeline_id, name)
);

create table if not exists opportunities (
  id uuid primary key default gen_random_uuid(),
  opportunity_number text unique not null default app.next_document_number('OPPORTUNITY'),
  organisation_id uuid references companies(id) on delete set null,
  primary_contact_id uuid references contacts(id) on delete set null,
  lead_id uuid references leads(id) on delete set null,
  pipeline_id uuid references pipelines(id) on delete set null,
  pipeline_stage_id uuid references pipeline_stages(id) on delete set null,
  owner_id uuid references profiles(id) on delete set null,
  title text not null,
  description text,
  service_category text,
  estimated_value numeric(14,2) not null default 0 check (estimated_value >= 0),
  currency text not null default 'ZAR',
  probability int not null default 10 check (probability between 0 and 100),
  pipeline_stage text not null default 'New opportunity',
  status text not null default 'open' check (status in ('open','won','lost')),
  expected_close_date date,
  source text,
  competitor text,
  next_action text,
  next_follow_up timestamptz,
  loss_reason text,
  won_at timestamptz,
  lost_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_opportunities_stage on opportunities(pipeline_stage);
create index if not exists idx_opportunities_org on opportunities(organisation_id);
create index if not exists idx_opportunities_status on opportunities(status);

alter table leads drop constraint if exists leads_converted_opportunity_fk;
alter table leads add constraint leads_converted_opportunity_fk
  foreign key (converted_opportunity_id) references opportunities(id) on delete set null;
alter table activities drop constraint if exists activities_opportunity_fk;
alter table activities add constraint activities_opportunity_fk
  foreign key (opportunity_id) references opportunities(id) on delete set null;

create table if not exists opportunity_contacts (
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  role text,
  created_at timestamptz not null default now(),
  primary key (opportunity_id, contact_id)
);

create table if not exists opportunity_activities (
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  activity_id uuid not null references activities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (opportunity_id, activity_id)
);

create table if not exists service_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists services (
  id uuid primary key default gen_random_uuid(),
  service_code text unique,
  name text not null,
  category_id uuid references service_categories(id) on delete set null,
  description text,
  pricing_type text not null default 'custom_quotation' check (pricing_type in ('once_off','hourly','monthly_recurring','annual_recurring','custom_quotation')),
  base_price numeric(14,2) not null default 0 check (base_price >= 0),
  currency text not null default 'ZAR',
  unit text,
  delivery_estimate text,
  required_resources text,
  delivery_checklist jsonb not null default '[]'::jsonb,
  terms text,
  availability text not null default 'available' check (availability in ('available','limited','unavailable','archived')),
  status text not null default 'active' check (status in ('active','draft','archived')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_services_category on services(category_id);

create table if not exists service_prices (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references services(id) on delete cascade,
  name text not null,
  amount numeric(14,2) not null check (amount >= 0),
  currency text not null default 'ZAR',
  effective_from date not null default current_date,
  effective_to date,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quotation_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  content jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quotations (
  id uuid primary key default gen_random_uuid(),
  quotation_number text unique not null default app.next_document_number('QUOTATION'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  project_id uuid,
  title text not null,
  status text not null default 'Draft' check (status in ('Draft','Sent','Viewed','Accepted','Rejected','Expired','Revised')),
  revision int not null default 1,
  issue_date date not null default current_date,
  valid_until date,
  currency text not null default 'ZAR',
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total >= 0),
  tax_total numeric(14,2) not null default 0 check (tax_total >= 0),
  grand_total numeric(14,2) not null default 0 check (grand_total >= 0),
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  payment_terms text,
  terms_and_conditions text,
  notes text,
  client_details jsonb not null default '{}'::jsonb,
  company_details jsonb not null default '{}'::jsonb,
  sent_at timestamptz,
  viewed_at timestamptz,
  accepted_at timestamptz,
  accepted_by_name text,
  accepted_by_email text,
  revised_from_id uuid references quotations(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_quotations_opportunity on quotations(opportunity_id);
create index if not exists idx_quotations_client on quotations(client_id);
create index if not exists idx_quotations_status on quotations(status);

create table if not exists quotation_items (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references quotations(id) on delete cascade,
  service_id uuid references services(id) on delete set null,
  description text not null,
  quantity numeric(12,2) not null default 1 check (quantity > 0),
  unit_price numeric(14,2) not null default 0 check (unit_price >= 0),
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  line_total numeric(14,2) not null default 0,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quotation_versions (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references quotations(id) on delete cascade,
  revision int not null,
  snapshot jsonb not null,
  change_notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (quotation_id, revision)
);

create table if not exists proposals (
  id uuid primary key default gen_random_uuid(),
  proposal_number text unique not null default app.next_document_number('PROPOSAL'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  quotation_id uuid references quotations(id) on delete set null,
  title text not null,
  status text not null default 'Draft' check (status in ('Draft','In Review','Sent','Accepted','Rejected','Expired')),
  executive_summary text,
  client_requirements text,
  proposed_solution text,
  scope_of_work text,
  deliverables text,
  timeline text,
  pricing_summary text,
  payment_terms text,
  exclusions text,
  assumptions text,
  valid_until date,
  currency text not null default 'ZAR',
  total_value numeric(14,2) not null default 0 check (total_value >= 0),
  sent_at timestamptz,
  accepted_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists proposal_sections (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references proposals(id) on delete cascade,
  section_type text not null,
  title text not null,
  content text,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists proposal_acceptances (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references proposals(id) on delete cascade,
  accepted_by_name text not null,
  accepted_by_email text,
  signature_text text,
  ip_address text,
  notes text,
  accepted_at timestamptz not null default now()
);

create table if not exists deal_losses (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  reason text not null,
  competitor text,
  notes text,
  recorded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
