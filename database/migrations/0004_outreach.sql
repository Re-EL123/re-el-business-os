-- 0004 Outreach Centre

create table if not exists prospect_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  created_at timestamptz not null default now()
);

create table if not exists prospects (
  id uuid primary key default gen_random_uuid(),
  prospect_number text unique not null default app.next_document_number('PROSPECT'),
  company_name text not null,
  industry text,
  website text,
  location text,
  contact_person text,
  job_title text,
  email text,
  phone text,
  whatsapp text,
  social_profiles jsonb not null default '{}'::jsonb,
  research_notes text,
  identified_opportunities text,
  potential_services text,
  source_id uuid references prospect_sources(id) on delete set null,
  source_detail text,
  research_date date,
  qualification_score int not null default 0 check (qualification_score between 0 and 100),
  status text not null default 'new' check (status in ('new','researching','qualified','contacted','responded','meeting_booked','opportunity_created','not_interested','do_not_contact','archived')),
  assigned_to uuid references profiles(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  converted_lead_id uuid references leads(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_prospects_status on prospects(status);
create index if not exists idx_prospects_industry on prospects(industry);
create index if not exists idx_prospects_company on prospects(company_name);

create table if not exists prospect_research (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references prospects(id) on delete cascade,
  research_type text not null default 'manual' check (research_type in ('manual','ai','imported','website_scan')),
  verified_facts jsonb not null default '[]'::jsonb,
  observations jsonb not null default '[]'::jsonb,
  assumptions jsonb not null default '[]'::jsonb,
  opportunities jsonb not null default '[]'::jsonb,
  suggested_approach text,
  verified boolean not null default false,
  verified_by uuid references profiles(id) on delete set null,
  verified_at timestamptz,
  model text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_prospect_research_prospect on prospect_research(prospect_id);

create table if not exists outreach_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  objective text,
  target_industry text,
  target_location text,
  audience text,
  service_offering text,
  message_template_id uuid,
  owner_id uuid references profiles(id) on delete set null,
  start_date date,
  end_date date,
  status text not null default 'draft' check (status in ('draft','scheduled','active','paused','completed','archived')),
  daily_limit int not null default 25 check (daily_limit >= 0),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists outreach_campaign_members (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references outreach_campaigns(id) on delete cascade,
  prospect_id uuid not null references prospects(id) on delete cascade,
  status text not null default 'enrolled' check (status in ('enrolled','active','paused','responded','positive','negative','opted_out','converted','completed','bounced')),
  enrolled_at timestamptz not null default now(),
  stopped_at timestamptz,
  stop_reason text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, prospect_id)
);

create table if not exists outreach_sequences (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  campaign_id uuid references outreach_campaigns(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','active','paused','archived')),
  stop_on_reply boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists outreach_steps (
  id uuid primary key default gen_random_uuid(),
  sequence_id uuid not null references outreach_sequences(id) on delete cascade,
  step_number int not null check (step_number > 0),
  delay_days int not null default 0 check (delay_days >= 0),
  channel text not null default 'email' check (channel in ('email','whatsapp','linkedin','phone')),
  subject text,
  body text,
  message_template_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sequence_id, step_number)
);

create table if not exists outreach_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references outreach_campaigns(id) on delete set null,
  prospect_id uuid not null references prospects(id) on delete cascade,
  sequence_id uuid references outreach_sequences(id) on delete set null,
  step_id uuid references outreach_steps(id) on delete set null,
  channel text not null default 'email' check (channel in ('email','whatsapp','linkedin','phone','sms')),
  recipient text,
  subject text,
  body text,
  status text not null default 'draft' check (status in ('draft','prepared','queued','sent','delivered','bounced','replied','failed','cancelled')),
  provider text,
  provider_message_id text,
  prepared_by uuid references profiles(id) on delete set null,
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  sent_at timestamptz,
  error text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_outreach_messages_prospect on outreach_messages(prospect_id);
create index if not exists idx_outreach_messages_campaign on outreach_messages(campaign_id);

create table if not exists outreach_events (
  id uuid primary key default gen_random_uuid(),
  message_id uuid references outreach_messages(id) on delete cascade,
  prospect_id uuid references prospects(id) on delete cascade,
  campaign_id uuid references outreach_campaigns(id) on delete cascade,
  event_type text not null check (event_type in ('prepared','queued','sent','delivered','opened','clicked','replied','positive_reply','negative_reply','bounced','failed','opted_out','meeting_booked','opportunity_created','converted')),
  metadata jsonb not null default '{}'::jsonb,
  source text not null default 'internal',
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists idx_outreach_events_campaign on outreach_events(campaign_id);

create table if not exists follow_ups (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  notes text,
  prospect_id uuid references prospects(id) on delete set null,
  campaign_id uuid references outreach_campaigns(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  assigned_to uuid references profiles(id) on delete set null,
  due_at timestamptz not null default now(),
  completed_at timestamptz,
  status text not null default 'pending' check (status in ('pending','completed','snoozed','cancelled')),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_follow_ups_due on follow_ups(due_at);

create table if not exists suppression_list (
  id uuid primary key default gen_random_uuid(),
  email text,
  phone text,
  reason text,
  source text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (email is not null or phone is not null)
);
create unique index if not exists uq_suppression_email on suppression_list(lower(email)) where email is not null;
create unique index if not exists uq_suppression_phone on suppression_list(phone) where phone is not null;
