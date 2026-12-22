-- 0005 Marketing & Growth

create table if not exists marketing_strategies (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  period_start date,
  period_end date,
  objectives text,
  target_audiences jsonb not null default '[]'::jsonb,
  personas jsonb not null default '[]'::jsonb,
  channel_plan jsonb not null default '[]'::jsonb,
  budget numeric(14,2) not null default 0 check (budget >= 0),
  currency text not null default 'ZAR',
  status text not null default 'draft' check (status in ('draft','active','completed','archived')),
  owner_id uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  objective text,
  strategy_id uuid references marketing_strategies(id) on delete set null,
  channel text not null default 'multi' check (channel in ('multi','social','email','whatsapp','ads','seo','content','event','other')),
  status text not null default 'draft' check (status in ('draft','planned','active','paused','completed','cancelled')),
  start_date date,
  end_date date,
  budget numeric(14,2) not null default 0 check (budget >= 0),
  spend numeric(14,2) not null default 0 check (spend >= 0),
  currency text not null default 'ZAR',
  target_audience text,
  offer text,
  owner_id uuid references profiles(id) on delete set null,
  goals text,
  metrics_summary jsonb not null default '{}'::jsonb,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists marketing_channels (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  type text,
  is_active boolean not null default true,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists content_items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  content_type text not null default 'social_post' check (content_type in ('social_post','article','blog','promo','video','advertisement','email','whatsapp_broadcast','case_study','announcement')),
  channel text,
  status text not null default 'Idea' check (status in ('Idea','Planned','Draft','In Production','Review','Approved','Scheduled','Published','Archived')),
  body text,
  excerpt text,
  media_url text,
  campaign_id uuid references marketing_campaigns(id) on delete set null,
  author_id uuid references profiles(id) on delete set null,
  owner_id uuid references profiles(id) on delete set null,
  scheduled_for timestamptz,
  published_at timestamptz,
  published_url text,
  tags text[] not null default '{}',
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_content_items_status on content_items(status);
create index if not exists idx_content_items_campaign on content_items(campaign_id);

create table if not exists brand_assets (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  asset_type text not null default 'other' check (asset_type in ('logo','product_logo','colour_palette','font','guideline','advertisement','photography','illustration','video','template','other')),
  file_url text,
  r2_key text,
  colour_values jsonb not null default '[]'::jsonb,
  tags text[] not null default '{}',
  description text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists content_assets (
  id uuid primary key default gen_random_uuid(),
  content_item_id uuid not null references content_items(id) on delete cascade,
  brand_asset_id uuid references brand_assets(id) on delete set null,
  url text,
  asset_type text,
  caption text,
  created_at timestamptz not null default now()
);

create table if not exists content_calendar (
  id uuid primary key default gen_random_uuid(),
  content_item_id uuid not null references content_items(id) on delete cascade,
  channel text,
  scheduled_date date not null,
  scheduled_time time,
  status text not null default 'planned' check (status in ('planned','scheduled','published','cancelled')),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_content_calendar_date on content_calendar(scheduled_date);

create table if not exists content_publications (
  id uuid primary key default gen_random_uuid(),
  content_item_id uuid not null references content_items(id) on delete cascade,
  channel text not null,
  status text not null default 'scheduled' check (status in ('scheduled','published','failed','cancelled')),
  external_id text,
  published_url text,
  error text,
  published_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists seo_pages (
  id uuid primary key default gen_random_uuid(),
  domain text not null,
  page_url text not null,
  page_title text,
  meta_description text,
  target_keywords text[] not null default '{}',
  content_status text not null default 'active' check (content_status in ('active','draft','noindex','redirected','removed')),
  indexing_status text not null default 'unknown' check (indexing_status in ('indexed','not_indexed','excluded','unknown','error')),
  technical_issues jsonb not null default '[]'::jsonb,
  internal_links int,
  backlinks int,
  search_performance jsonb not null default '{}'::jsonb,
  last_crawled_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (domain, page_url)
);

create table if not exists seo_keywords (
  id uuid primary key default gen_random_uuid(),
  keyword text not null,
  page_id uuid references seo_pages(id) on delete cascade,
  search_volume int,
  difficulty numeric(5,2),
  current_position numeric(6,1),
  target_position numeric(6,1),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists seo_observations (
  id uuid primary key default gen_random_uuid(),
  page_id uuid references seo_pages(id) on delete cascade,
  observation_type text not null default 'note' check (observation_type in ('issue','opportunity','note')),
  severity text check (severity in ('low','medium','high','critical')),
  description text not null,
  source text not null default 'manual' check (source in ('manual','search_console','ai','crawl')),
  status text not null default 'open' check (status in ('open','in_progress','resolved','dismissed')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists marketing_metrics (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references marketing_campaigns(id) on delete cascade,
  content_item_id uuid references content_items(id) on delete set null,
  channel text,
  metric_date date not null default current_date,
  metric_name text not null check (metric_name in ('reach','impressions','clicks','engagements','leads','conversions','spend','revenue','video_views','followers')),
  value numeric(16,2) not null default 0,
  source text not null default 'manual' check (source in ('manual','integration','import')),
  recorded_by uuid references profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_marketing_metrics_campaign on marketing_metrics(campaign_id, metric_date);

create table if not exists competitors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  website text,
  industry text,
  location text,
  strengths text,
  weaknesses text,
  offerings text,
  pricing_notes text,
  market_position text,
  source text,
  last_researched_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
