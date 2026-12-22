-- 0010 Document Management

create table if not exists document_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  parent_id uuid references document_categories(id) on delete set null,
  description text,
  storage_prefix text not null default 'company',
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists file_uploads (
  id uuid primary key default gen_random_uuid(),
  bucket text not null default 'documents',
  object_key text not null unique,
  original_name text not null,
  content_type text,
  size_bytes bigint,
  checksum text,
  storage_driver text not null default 'local' check (storage_driver in ('r2','local')),
  uploaded_by uuid references profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','uploaded','failed','deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  document_number text unique not null default app.next_document_number('DOCUMENT'),
  title text not null,
  description text,
  category_id uuid references document_categories(id) on delete set null,
  scope text not null default 'company' check (scope in ('company','clients','projects','finance','marketing','contracts','knowledge','hr')),
  r2_key text,
  file_url text,
  file_name text,
  mime_type text,
  size_bytes bigint,
  current_version int not null default 1,
  related_type text,
  related_id uuid,
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  invoice_id uuid references invoices(id) on delete set null,
  owner_id uuid references profiles(id) on delete set null,
  visibility text not null default 'internal' check (visibility in ('private','internal','client','public')),
  status text not null default 'active' check (status in ('draft','active','archived','superseded')),
  tags text[] not null default '{}',
  expires_at date,
  archived_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_documents_scope on documents(scope);
create index if not exists idx_documents_company on documents(company_id);
create index if not exists idx_documents_project on documents(project_id);
create index if not exists idx_documents_related on documents(related_type, related_id);

create table if not exists document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  version int not null,
  r2_key text,
  file_url text,
  file_name text,
  mime_type text,
  size_bytes bigint,
  change_notes text,
  uploaded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (document_id, version)
);

create table if not exists document_permissions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  role_id uuid references roles(id) on delete cascade,
  user_id uuid references profiles(id) on delete cascade,
  access_level text not null default 'view' check (access_level in ('view','download','edit','manage')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (role_id is not null or user_id is not null)
);

create table if not exists document_links (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  related_type text not null,
  related_id uuid not null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (document_id, related_type, related_id)
);
create index if not exists idx_document_links_related on document_links(related_type, related_id);
