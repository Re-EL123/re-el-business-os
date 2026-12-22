-- 0012 Knowledge Centre

create table if not exists knowledge_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  description text,
  position int not null default 0,
  icon text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists knowledge_tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists knowledge_articles (
  id uuid primary key default gen_random_uuid(),
  article_number text unique not null default app.next_document_number('KNOWLEDGE'),
  title text not null,
  slug text not null unique,
  category_id uuid references knowledge_categories(id) on delete set null,
  summary text,
  content text,
  content_format text not null default 'markdown' check (content_format in ('markdown','html','text')),
  tags text[] not null default '{}',
  author_id uuid references profiles(id) on delete set null,
  owner_id uuid references profiles(id) on delete set null,
  version int not null default 1,
  status text not null default 'draft' check (status in ('draft','in_review','approved','published','archived')),
  classification text not null default 'sop' check (classification in ('policy','sop','playbook','guideline','standard','guide','troubleshooting','training','product','lesson')),
  department text,
  last_reviewed_at timestamptz,
  review_due_at date,
  related_type text,
  related_id uuid,
  is_ai_assistable boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_knowledge_status on knowledge_articles(status);
create index if not exists idx_knowledge_category on knowledge_articles(category_id);

create table if not exists knowledge_article_tags (
  article_id uuid not null references knowledge_articles(id) on delete cascade,
  tag_id uuid not null references knowledge_tags(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (article_id, tag_id)
);

create table if not exists knowledge_versions (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references knowledge_articles(id) on delete cascade,
  version int not null,
  title text not null,
  content text,
  change_notes text,
  status text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (article_id, version)
);

create table if not exists knowledge_feedback (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references knowledge_articles(id) on delete cascade,
  user_id uuid references profiles(id) on delete set null,
  helpful boolean not null,
  comments text,
  created_at timestamptz not null default now()
);
