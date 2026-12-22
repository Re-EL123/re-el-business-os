-- 0009 Communications Centre

create table if not exists email_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  provider text not null default 'reel_mailer' check (provider in ('reel_mailer','resend','gmail','smtp','other')),
  from_name text,
  from_email text,
  reply_to text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  status text not null default 'disconnected' check (status in ('connected','disconnected','error')),
  last_error text,
  last_sync_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists message_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  channel text not null default 'email' check (channel in ('email','whatsapp','sms','internal')),
  category text not null default 'outreach' check (category in ('outreach','follow_up','transactional','marketing','support','notification')),
  subject text,
  body text not null,
  variables text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft','active','archived')),
  is_system boolean not null default false,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table outreach_steps drop constraint if exists outreach_steps_template_fk;
alter table outreach_steps add constraint outreach_steps_template_fk
  foreign key (message_template_id) references message_templates(id) on delete set null;
alter table outreach_campaigns drop constraint if exists outreach_campaigns_template_fk;
alter table outreach_campaigns add constraint outreach_campaigns_template_fk
  foreign key (message_template_id) references message_templates(id) on delete set null;

create table if not exists email_messages (
  id uuid primary key default gen_random_uuid(),
  direction text not null default 'outbound' check (direction in ('outbound','inbound')),
  account_id uuid references email_accounts(id) on delete set null,
  provider text,
  provider_message_id text,
  from_email text,
  from_name text,
  to_emails text[] not null default '{}',
  cc_emails text[] not null default '{}',
  bcc_emails text[] not null default '{}',
  subject text,
  body_text text,
  body_html text,
  status text not null default 'draft' check (status in ('draft','prepared','queued','sent','delivered','failed','received','bounced')),
  related_type text,
  related_id uuid,
  contact_id uuid references contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  campaign_id uuid references outreach_campaigns(id) on delete set null,
  thread_id text,
  reply_to_id uuid references email_messages(id) on delete set null,
  prepared_by uuid references profiles(id) on delete set null,
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  sent_at timestamptz,
  received_at timestamptz,
  error text,
  tracking jsonb not null default '{}'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_email_messages_company on email_messages(company_id);
create index if not exists idx_email_messages_status on email_messages(status);

create table if not exists email_attachments (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references email_messages(id) on delete cascade,
  document_id uuid,
  file_name text not null,
  content_type text,
  size_bytes bigint,
  r2_key text,
  created_at timestamptz not null default now()
);

create table if not exists communication_logs (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('email','whatsapp','phone_call','meeting','sms','internal','note','letter')),
  direction text not null default 'outbound' check (direction in ('inbound','outbound','internal')),
  subject text,
  summary text,
  body text,
  related_type text,
  related_id uuid,
  contact_id uuid references contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  client_id uuid references clients(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  occurred_at timestamptz not null default now(),
  duration_minutes int,
  outcome text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_comm_logs_channel on communication_logs(channel, occurred_at desc);

create table if not exists meetings (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  location text,
  meeting_link text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  agenda text,
  notes text,
  decisions text,
  status text not null default 'scheduled' check (status in ('scheduled','completed','cancelled','rescheduled','no_show')),
  google_event_id text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or ends_at >= starts_at)
);
create index if not exists idx_meetings_starts on meetings(starts_at);

create table if not exists meeting_participants (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references meetings(id) on delete cascade,
  profile_id uuid references profiles(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  email text,
  name text,
  response_status text not null default 'pending' check (response_status in ('pending','accepted','declined','tentative')),
  is_organiser boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists meeting_notes (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references meetings(id) on delete cascade,
  content text not null,
  decisions text,
  follow_up_tasks jsonb not null default '[]'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  category text not null default 'system' check (category in ('sales','crm','projects','finance','marketing','outreach','communications','automation','system','ai')),
  title text not null,
  body text,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  related_type text,
  related_id uuid,
  action_url text,
  is_read boolean not null default false,
  read_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_notifications_user on notifications(user_id, is_read, created_at desc);

create table if not exists notification_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  category text not null,
  in_app boolean not null default true,
  email boolean not null default true,
  whatsapp boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, category)
);

create table if not exists internal_discussions (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text,
  category text,
  related_type text,
  related_id uuid,
  author_id uuid references profiles(id) on delete set null,
  status text not null default 'open' check (status in ('open','resolved','archived')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists discussion_replies (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references internal_discussions(id) on delete cascade,
  author_id uuid references profiles(id) on delete set null,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
