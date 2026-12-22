-- 0013 AI Intelligence Layer

create table if not exists ai_provider_configs (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('openai','anthropic','google','openai_compatible')),
  name text not null,
  base_url text,
  default_model text,
  models text[] not null default '{}',
  is_active boolean not null default true,
  is_default boolean not null default false,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_agents (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text,
  category text,
  instructions text not null,
  provider text,
  model text,
  temperature numeric(3,2) not null default 0.30 check (temperature between 0 and 2),
  max_tokens int not null default 2000 check (max_tokens > 0),
  allowed_tools text[] not null default '{}',
  permissions text[] not null default '{}',
  execution_limit_per_day int not null default 100,
  max_steps int not null default 8 check (max_steps between 1 and 30),
  requires_approval_for text[] not null default '{execute}',
  is_active boolean not null default true,
  is_system boolean not null default false,
  icon text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_agent_versions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references ai_agents(id) on delete cascade,
  version int not null,
  snapshot jsonb not null,
  change_notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (agent_id, version)
);

create table if not exists ai_agent_tools (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references ai_agents(id) on delete cascade,
  tool_name text not null,
  is_enabled boolean not null default true,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, tool_name)
);

create table if not exists ai_conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'New conversation',
  user_id uuid not null references profiles(id) on delete cascade,
  agent_id uuid references ai_agents(id) on delete set null,
  context_type text,
  context_id uuid,
  status text not null default 'active' check (status in ('active','archived')),
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ai_conversations_user on ai_conversations(user_id, updated_at desc);

create table if not exists ai_executions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references ai_agents(id) on delete set null,
  user_id uuid references profiles(id) on delete set null,
  conversation_id uuid references ai_conversations(id) on delete set null,
  trigger text not null default 'chat' check (trigger in ('chat','manual','automation','api','scheduled')),
  category text not null default 'read' check (category in ('read','prepare','execute')),
  status text not null default 'pending' check (status in ('pending','running','awaiting_approval','completed','failed','rejected','cancelled')),
  prompt text,
  final_output text,
  tools_invoked text[] not null default '{}',
  records_accessed jsonb not null default '[]'::jsonb,
  actions_proposed jsonb not null default '[]'::jsonb,
  actions_approved jsonb not null default '[]'::jsonb,
  actions_completed jsonb not null default '[]'::jsonb,
  model text,
  provider text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  estimated_cost numeric(12,6) not null default 0,
  currency text not null default 'USD',
  duration_ms int,
  error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ai_executions_user on ai_executions(user_id, created_at desc);

create table if not exists ai_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references ai_conversations(id) on delete cascade,
  execution_id uuid references ai_executions(id) on delete set null,
  role text not null check (role in ('user','assistant','system','tool')),
  content text,
  tool_calls jsonb,
  tool_call_id text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  model text,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_messages_conversation on ai_messages(conversation_id, created_at);

create table if not exists ai_tool_calls (
  id uuid primary key default gen_random_uuid(),
  execution_id uuid not null references ai_executions(id) on delete cascade,
  tool_name text not null,
  arguments jsonb not null default '{}'::jsonb,
  result jsonb,
  status text not null default 'proposed' check (status in ('proposed','approved','rejected','completed','failed')),
  requires_approval boolean not null default false,
  error text,
  duration_ms int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_approvals (
  id uuid primary key default gen_random_uuid(),
  execution_id uuid not null references ai_executions(id) on delete cascade,
  tool_call_id uuid references ai_tool_calls(id) on delete cascade,
  requested_by uuid references profiles(id) on delete set null,
  action_type text not null,
  summary text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired')),
  decided_by uuid references profiles(id) on delete set null,
  decided_at timestamptz,
  decision_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete set null,
  agent_id uuid references ai_agents(id) on delete set null,
  execution_id uuid references ai_executions(id) on delete set null,
  provider text,
  model text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  estimated_cost numeric(12,6) not null default 0,
  currency text not null default 'USD',
  usage_date date not null default current_date,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_usage_date on ai_usage(usage_date);
