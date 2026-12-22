-- 0011 Human Resources

create table if not exists skills (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists employees (
  id uuid primary key default gen_random_uuid(),
  employee_number text unique not null default app.next_document_number('EMPLOYEE'),
  profile_id uuid references profiles(id) on delete set null,
  first_name text not null,
  last_name text,
  email text,
  phone text,
  position text,
  department text,
  employment_type text not null default 'full_time' check (employment_type in ('full_time','part_time','contract','intern','owner')),
  start_date date,
  end_date date,
  status text not null default 'active' check (status in ('active','on_leave','suspended','terminated')),
  manager_id uuid references employees(id) on delete set null,
  monthly_cost numeric(14,2),
  currency text not null default 'ZAR',
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists contractors (
  id uuid primary key default gen_random_uuid(),
  contractor_number text unique not null default app.next_document_number('CONTRACTOR'),
  profile_id uuid references profiles(id) on delete set null,
  name text not null,
  company_name text,
  email text,
  phone text,
  service_category text,
  hourly_rate numeric(14,2),
  currency text not null default 'ZAR',
  contract_start date,
  contract_end date,
  status text not null default 'active' check (status in ('active','inactive','completed','terminated')),
  payment_terms text,
  tax_reference text,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists employee_skills (
  employee_id uuid not null references employees(id) on delete cascade,
  skill_id uuid not null references skills(id) on delete cascade,
  proficiency int not null default 3 check (proficiency between 1 and 5),
  years_experience numeric(4,1),
  created_at timestamptz not null default now(),
  primary key (employee_id, skill_id)
);

create table if not exists work_allocations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  user_id uuid not null references profiles(id) on delete cascade,
  allocated_hours numeric(8,2) not null default 0,
  allocation_percent int check (allocation_percent between 0 and 100),
  start_date date,
  end_date date,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_work_alloc_user on work_allocations(user_id);

create table if not exists timesheets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  week_start date not null,
  week_end date not null,
  total_hours numeric(8,2) not null default 0,
  billable_hours numeric(8,2) not null default 0,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected')),
  submitted_at timestamptz,
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, week_start)
);

create table if not exists leave_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  days_per_year numeric(5,1) not null default 0,
  is_paid boolean not null default true,
  requires_approval boolean not null default true,
  colour text not null default '#2875CE',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  leave_type_id uuid not null references leave_types(id) on delete restrict,
  start_date date not null,
  end_date date not null,
  days numeric(5,1) not null check (days > 0),
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  decision_notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);

create table if not exists performance_reviews (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  reviewer_id uuid references profiles(id) on delete set null,
  period_start date,
  period_end date,
  review_date date,
  objectives_score int check (objectives_score between 1 and 5),
  quality_score int check (quality_score between 1 and 5),
  delivery_score int check (delivery_score between 1 and 5),
  communication_score int check (communication_score between 1 and 5),
  contributions_score int check (contributions_score between 1 and 5),
  development_score int check (development_score between 1 and 5),
  overall_score numeric(4,2),
  strengths text,
  improvements text,
  agreed_objectives text,
  employee_comments text,
  status text not null default 'draft' check (status in ('draft','in_progress','completed','acknowledged')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text,
  category text,
  audience text not null default 'all' check (audience in ('all','employees','contractors','managers')),
  pinned boolean not null default false,
  published_at timestamptz,
  expires_at timestamptz,
  author_id uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
