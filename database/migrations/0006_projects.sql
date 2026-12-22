-- 0006 Project Management

create table if not exists project_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  category text,
  default_tasks jsonb not null default '[]'::jsonb,
  default_milestones jsonb not null default '[]'::jsonb,
  default_checklist jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists project_template_tasks (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references project_templates(id) on delete cascade,
  title text not null,
  description text,
  position int not null default 0,
  estimated_hours numeric(8,2),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  due_offset_days int,
  depends_on_position int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  project_code text unique not null default app.next_document_number('PROJECT'),
  name text not null,
  description text,
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  quotation_id uuid references quotations(id) on delete set null,
  project_manager_id uuid references profiles(id) on delete set null,
  project_status text not null default 'Draft' check (project_status in ('Draft','Awaiting approval','Awaiting payment','Ready','In progress','On hold','Under review','Completed','Cancelled')),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  start_date date,
  due_date date,
  completed_at timestamptz,
  budget numeric(14,2) not null default 0 check (budget >= 0),
  currency text not null default 'ZAR',
  progress int not null default 0 check (progress between 0 and 100),
  health text not null default 'on_track' check (health in ('on_track','at_risk','off_track')),
  template_id uuid references project_templates(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_projects_status on projects(project_status);
create index if not exists idx_projects_client on projects(client_id);
create index if not exists idx_projects_manager on projects(project_manager_id);

alter table quotations drop constraint if exists quotations_project_fk;
alter table quotations add constraint quotations_project_fk
  foreign key (project_id) references projects(id) on delete set null;
alter table activities drop constraint if exists activities_project_fk;
alter table activities add constraint activities_project_fk
  foreign key (project_id) references projects(id) on delete set null;

create table if not exists project_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  role text,
  allocation_percent int check (allocation_percent between 0 and 100),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, user_id)
);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  parent_task_id uuid references tasks(id) on delete set null,
  title text not null,
  description text,
  assigned_to uuid references profiles(id) on delete set null,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'To do' check (status in ('Backlog','To do','In progress','Blocked','In review','Completed','Cancelled')),
  start_date date,
  due_date date,
  completed_at timestamptz,
  estimated_hours numeric(8,2) not null default 0,
  actual_hours numeric(8,2) not null default 0,
  completion_percent int not null default 0 check (completion_percent between 0 and 100),
  tags text[] not null default '{}',
  position int not null default 0,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_tasks_project on tasks(project_id);
create index if not exists idx_tasks_assignee on tasks(assigned_to);
create index if not exists idx_tasks_status on tasks(status);
create index if not exists idx_tasks_due on tasks(due_date);

create table if not exists task_assignees (
  task_id uuid not null references tasks(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, user_id)
);

create table if not exists task_dependencies (
  task_id uuid not null references tasks(id) on delete cascade,
  depends_on_task_id uuid not null references tasks(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id)
);

create table if not exists task_comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references tasks(id) on delete cascade,
  body text not null,
  author_id uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists task_attachments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references tasks(id) on delete cascade,
  document_id uuid,
  file_name text,
  file_url text,
  uploaded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists milestones (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  description text,
  due_date date,
  completed_at timestamptz,
  completion_criteria text,
  approval_required boolean not null default false,
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  billing_trigger text,
  billing_amount numeric(14,2),
  status text not null default 'pending' check (status in ('pending','in_progress','completed','approved','cancelled')),
  position int not null default 0,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_milestones_project on milestones(project_id);

create table if not exists deliverables (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  milestone_id uuid references milestones(id) on delete set null,
  name text not null,
  description text,
  status text not null default 'pending' check (status in ('pending','submitted','in_review','revision_requested','approved','rejected')),
  due_date date,
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references profiles(id) on delete set null,
  client_visible boolean not null default true,
  document_id uuid,
  file_url text,
  feedback text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_deliverables_project on deliverables(project_id);

create table if not exists time_entries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  user_id uuid not null references profiles(id) on delete restrict,
  description text,
  entry_date date not null default current_date,
  start_time timestamptz,
  end_time timestamptz,
  duration_minutes int not null default 0 check (duration_minutes >= 0),
  billable boolean not null default true,
  hourly_rate numeric(14,2),
  currency text not null default 'ZAR',
  status text not null default 'draft' check (status in ('draft','submitted','approved','billed','rejected')),
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_time_entries_project on time_entries(project_id);
create index if not exists idx_time_entries_user on time_entries(user_id, entry_date);

create table if not exists project_checklists (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  title text not null,
  template_id uuid references project_templates(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists project_checklist_items (
  id uuid primary key default gen_random_uuid(),
  checklist_id uuid not null references project_checklists(id) on delete cascade,
  title text not null,
  category text not null default 'quality' check (category in ('quality','onboarding','handover','security','other')),
  position int not null default 0,
  is_required boolean not null default true,
  is_completed boolean not null default false,
  completed_at timestamptz,
  completed_by uuid references profiles(id) on delete set null,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quality_reviews (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  checklist_id uuid references project_checklists(id) on delete set null,
  review_type text not null default 'qa' check (review_type in ('qa','uat','security','performance','acceptance','handover','other')),
  reviewer_id uuid references profiles(id) on delete set null,
  status text not null default 'scheduled' check (status in ('scheduled','in_progress','passed','failed','waived')),
  summary text,
  findings jsonb not null default '[]'::jsonb,
  reviewed_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists project_status_history (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  from_status text,
  to_status text not null,
  note text,
  changed_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
