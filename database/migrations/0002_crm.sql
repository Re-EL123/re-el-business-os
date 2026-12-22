-- 0002 CRM & Relationships

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  trading_name text,
  registration_number text,
  industry text,
  business_type text,
  website text,
  email text,
  phone text,
  address_line1 text,
  address_line2 text,
  city text,
  province text,
  postal_code text,
  country text not null default 'South Africa',
  company_size text,
  description text,
  social_profiles jsonb not null default '{}'::jsonb,
  relationship_owner_id uuid references profiles(id) on delete set null,
  relationship_status text not null default 'prospect' check (relationship_status in ('prospect','client','former_client','partner','supplier','contractor','agency','vendor','other')),
  source text,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_companies_name on companies(name);
create index if not exists idx_companies_status on companies(relationship_status);

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  first_name text not null,
  last_name text,
  display_name text,
  email text,
  secondary_email text,
  phone text,
  whatsapp text,
  job_title text,
  organisation_id uuid references companies(id) on delete set null,
  contact_type text,
  industry text,
  source text,
  website text,
  linkedin_url text,
  location text,
  country text default 'South Africa',
  preferred_channel text check (preferred_channel in ('email','phone','whatsapp','sms','linkedin','in_person')),
  consent_status text not null default 'unknown' check (consent_status in ('unknown','granted','withdrawn','expired')),
  consent_recorded_at timestamptz,
  relationship_status text not null default 'active' check (relationship_status in ('new','active','inactive','former','do_not_contact')),
  notes text,
  owner_id uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_contacts_email on contacts(lower(email));
create index if not exists idx_contacts_phone on contacts(phone);
create index if not exists idx_contacts_org on contacts(organisation_id);
create index if not exists idx_contacts_name on contacts(lower(first_name || ' ' || coalesce(last_name, '')));

create table if not exists company_contacts (
  company_id uuid not null references companies(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  role text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (company_id, contact_id)
);

create table if not exists relationship_tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  colour text not null default '#64748B',
  category text not null default 'relationship' check (category in ('relationship','industry','segmentation','compliance','other')),
  description text,
  created_at timestamptz not null default now()
);

create table if not exists contact_tags (
  contact_id uuid not null references contacts(id) on delete cascade,
  tag_id uuid not null references relationship_tags(id) on delete cascade,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (contact_id, tag_id)
);

create table if not exists contact_notes (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references contacts(id) on delete cascade,
  company_id uuid references companies(id) on delete cascade,
  body text not null,
  is_pinned boolean not null default false,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists lead_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  channel text,
  description text,
  created_at timestamptz not null default now()
);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  lead_number text unique not null default app.next_document_number('LEAD'),
  title text not null,
  contact_id uuid references contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  contact_name text,
  email text,
  phone text,
  source_id uuid references lead_sources(id) on delete set null,
  source text,
  status text not null default 'New' check (status in ('New','Researching','Qualified','Unqualified','Contacted','Interested','Converted','Disqualified','Archived')),
  service_interest text,
  estimated_value numeric(14,2) not null default 0 check (estimated_value >= 0),
  currency text not null default 'ZAR',
  score int not null default 0 check (score between 0 and 100),
  score_breakdown jsonb not null default '{}'::jsonb,
  owner_id uuid references profiles(id) on delete set null,
  notes text,
  next_follow_up timestamptz,
  converted_opportunity_id uuid,
  converted_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_leads_status on leads(status);
create index if not exists idx_leads_contact on leads(contact_id);
create index if not exists idx_leads_company on leads(company_id);

create table if not exists lead_scores (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  score_type text not null check (score_type in ('service_interest','business_fit','budget','engagement','response','urgency','purchase_readiness','manual')),
  points int not null,
  reason text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_lead_scores_lead on lead_scores(lead_id);

create table if not exists clients (
  id uuid primary key default gen_random_uuid(),
  client_number text unique not null default app.next_document_number('CLIENT'),
  company_id uuid not null references companies(id) on delete restrict,
  primary_contact_id uuid references contacts(id) on delete set null,
  account_manager_id uuid references profiles(id) on delete set null,
  status text not null default 'active' check (status in ('onboarding','active','at_risk','former','partner')),
  relationship_start date not null default current_date,
  relationship_end date,
  lifetime_value numeric(14,2) not null default 0,
  billing_email text,
  billing_address text,
  payment_terms_days int not null default 30 check (payment_terms_days >= 0),
  health_score int check (health_score between 0 and 100),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_clients_company on clients(company_id);
create unique index if not exists uq_clients_company_active on clients(company_id) where deleted_at is null and status <> 'former';

create table if not exists client_contacts (
  client_id uuid not null references clients(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  role text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (client_id, contact_id)
);

create table if not exists client_users (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  client_id uuid references clients(id) on delete set null,
  portal_role text not null default 'member' check (portal_role in ('owner','admin','member','finance','viewer')),
  is_active boolean not null default true,
  invited_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (profile_id, company_id)
);
create index if not exists idx_client_users_company on client_users(company_id);

create table if not exists relationships (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references contacts(id) on delete cascade,
  company_id uuid references companies(id) on delete cascade,
  related_contact_id uuid references contacts(id) on delete set null,
  related_company_id uuid references companies(id) on delete set null,
  relationship_type text not null default 'contact_of' check (relationship_type in ('contact_of','employee_of','owner_of','decision_maker','influencer','partner','supplier','contractor','referral_source','introduced_by','other')),
  status text not null default 'active' check (status in ('active','inactive','ended')),
  started_at date,
  ended_at date,
  strength text check (strength in ('weak','moderate','strong')),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists activities (
  id uuid primary key default gen_random_uuid(),
  activity_type text not null check (activity_type in ('call','email','whatsapp','meeting','note','task','quotation','proposal','project','payment','support_ticket','follow_up','status_change','conversion','system','sms','document')),
  subject text not null,
  description text,
  occurred_at timestamptz not null default now(),
  due_at timestamptz,
  completed_at timestamptz,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent','critical')),
  contact_id uuid references contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  lead_id uuid references leads(id) on delete set null,
  client_id uuid references clients(id) on delete set null,
  opportunity_id uuid,
  project_id uuid,
  invoice_id uuid,
  assigned_to uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_activities_contact on activities(contact_id, occurred_at desc);
create index if not exists idx_activities_company on activities(company_id, occurred_at desc);
create index if not exists idx_activities_type on activities(activity_type);
