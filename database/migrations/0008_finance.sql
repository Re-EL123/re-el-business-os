-- 0008 Finance & Accounting

create table if not exists financial_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  account_type text not null default 'bank' check (account_type in ('bank','cash','savings','credit','other')),
  institution text,
  account_reference text,
  opening_balance numeric(14,2) not null default 0,
  currency text not null default 'ZAR',
  is_active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists tax_configurations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  rate numeric(5,2) not null check (rate >= 0),
  effective_from date not null,
  effective_to date,
  is_default boolean not null default false,
  is_active boolean not null default true,
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists financial_periods (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  start_date date not null,
  end_date date not null,
  status text not null default 'open' check (status in ('open','closed','locked')),
  closed_at timestamptz,
  closed_by uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text unique not null default app.next_document_number('INVOICE'),
  client_id uuid references clients(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  quotation_id uuid references quotations(id) on delete set null,
  opportunity_id uuid references opportunities(id) on delete set null,
  issue_date date not null default current_date,
  due_date date not null,
  currency text not null default 'ZAR',
  exchange_rate numeric(14,6) not null default 1,
  exchange_rate_date date,
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  discount_total numeric(14,2) not null default 0 check (discount_total >= 0),
  tax_total numeric(14,2) not null default 0 check (tax_total >= 0),
  grand_total numeric(14,2) not null default 0 check (grand_total >= 0),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  balance_due numeric(14,2) not null default 0 check (balance_due >= 0),
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  status text not null default 'Draft' check (status in ('Draft','Issued','Sent','Partially paid','Paid','Overdue','Cancelled')),
  notes text,
  terms text,
  sent_at timestamptz,
  paid_at timestamptz,
  cancelled_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_invoices_client on invoices(client_id);
create index if not exists idx_invoices_project on invoices(project_id);
create index if not exists idx_invoices_status on invoices(status);
create index if not exists idx_invoices_due on invoices(due_date);

alter table activities drop constraint if exists activities_invoice_fk;
alter table activities add constraint activities_invoice_fk
  foreign key (invoice_id) references invoices(id) on delete set null;

create table if not exists invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  service_id uuid references services(id) on delete set null,
  description text not null,
  quantity numeric(12,2) not null default 1 check (quantity > 0),
  unit_price numeric(14,2) not null default 0 check (unit_price >= 0),
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  line_total numeric(14,2) not null default 0 check (line_total >= 0),
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_invoice_items_invoice on invoice_items(invoice_id);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  payment_reference text unique,
  invoice_id uuid references invoices(id) on delete set null,
  client_id uuid references clients(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'ZAR',
  exchange_rate numeric(14,6) not null default 1,
  exchange_rate_date date,
  reporting_amount numeric(14,2),
  payment_date date not null default current_date,
  payment_method text not null default 'eft' check (payment_method in ('eft','card','cash','debit_order','payfast','yoco','other')),
  provider text,
  transaction_id text,
  verification_status text not null default 'pending' check (verification_status in ('pending','verified','failed','reversed')),
  verified_at timestamptz,
  verified_by uuid references profiles(id) on delete set null,
  recorded_by uuid references profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_payments_invoice on payments(invoice_id);
create index if not exists idx_payments_client on payments(client_id);
create unique index if not exists uq_payments_provider_txn on payments(provider, transaction_id) where transaction_id is not null;

create table if not exists invoice_payments (
  invoice_id uuid not null references invoices(id) on delete cascade,
  payment_id uuid not null references payments(id) on delete cascade,
  amount_applied numeric(14,2) not null check (amount_applied > 0),
  created_at timestamptz not null default now(),
  primary key (invoice_id, payment_id)
);

create table if not exists receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_number text unique not null default app.next_document_number('RECEIPT'),
  payment_id uuid not null references payments(id) on delete restrict,
  invoice_id uuid references invoices(id) on delete set null,
  client_id uuid references clients(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'ZAR',
  issued_at timestamptz not null default now(),
  issued_by uuid references profiles(id) on delete set null,
  pdf_url text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists credit_notes (
  id uuid primary key default gen_random_uuid(),
  credit_note_number text unique not null default app.next_document_number('CREDIT_NOTE'),
  invoice_id uuid not null references invoices(id) on delete restrict,
  client_id uuid references clients(id) on delete set null,
  issue_date date not null default current_date,
  reason text not null,
  subtotal numeric(14,2) not null default 0 check (subtotal >= 0),
  tax_total numeric(14,2) not null default 0 check (tax_total >= 0),
  grand_total numeric(14,2) not null default 0 check (grand_total >= 0),
  currency text not null default 'ZAR',
  status text not null default 'draft' check (status in ('draft','issued','applied','cancelled')),
  applied_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists credit_note_items (
  id uuid primary key default gen_random_uuid(),
  credit_note_id uuid not null references credit_notes(id) on delete cascade,
  description text not null,
  quantity numeric(12,2) not null default 1 check (quantity > 0),
  unit_price numeric(14,2) not null default 0 check (unit_price >= 0),
  tax_rate numeric(5,2) not null default 0,
  line_total numeric(14,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  trading_name text,
  registration_number text,
  vat_number text,
  email text,
  phone text,
  website text,
  address text,
  category text,
  contact_person text,
  payment_terms text,
  status text not null default 'active' check (status in ('active','inactive','blocked')),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  expense_number text unique not null default app.next_document_number('EXPENSE'),
  supplier_id uuid references suppliers(id) on delete set null,
  supplier_name text,
  description text not null,
  category_id uuid references expense_categories(id) on delete set null,
  amount numeric(14,2) not null check (amount >= 0),
  tax_amount numeric(14,2) not null default 0 check (tax_amount >= 0),
  currency text not null default 'ZAR',
  exchange_rate numeric(14,6) not null default 1,
  exchange_rate_date date,
  reporting_amount numeric(14,2),
  expense_date date not null default current_date,
  payment_method text,
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','paid','reimbursed')),
  receipt_document_id uuid,
  receipt_url text,
  project_id uuid references projects(id) on delete set null,
  client_id uuid references clients(id) on delete set null,
  recurring boolean not null default false,
  recurring_frequency text,
  next_due_date date,
  notes text,
  status text not null default 'recorded' check (status in ('draft','submitted','approved','rejected','recorded')),
  approved_by uuid references profiles(id) on delete set null,
  approved_at timestamptz,
  recorded_by uuid references profiles(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists idx_expenses_date on expenses(expense_date);
create index if not exists idx_expenses_project on expenses(project_id);

create table if not exists budgets (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  period_start date not null,
  period_end date not null,
  category_id uuid references expense_categories(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  department text,
  budgeted_amount numeric(14,2) not null default 0 check (budgeted_amount >= 0),
  actual_amount numeric(14,2) not null default 0,
  currency text not null default 'ZAR',
  status text not null default 'draft' check (status in ('draft','active','closed')),
  notes text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start)
);

create table if not exists budget_items (
  id uuid primary key default gen_random_uuid(),
  budget_id uuid not null references budgets(id) on delete cascade,
  category_id uuid references expense_categories(id) on delete set null,
  description text not null,
  amount numeric(14,2) not null default 0 check (amount >= 0),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists recurring_billing (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references clients(id) on delete set null,
  service_id uuid references services(id) on delete set null,
  subscription_id uuid references service_subscriptions(id) on delete set null,
  description text not null,
  amount numeric(14,2) not null check (amount >= 0),
  currency text not null default 'ZAR',
  billing_frequency text not null default 'monthly' check (billing_frequency in ('weekly','monthly','quarterly','annual')),
  next_billing_date date,
  renewal_date date,
  status text not null default 'active' check (status in ('active','paused','cancelled','completed')),
  last_billed_at timestamptz,
  invoices_generated int not null default 0,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists financial_transactions (
  id uuid primary key default gen_random_uuid(),
  transaction_type text not null check (transaction_type in ('invoice','payment','credit_note','expense','refund','adjustment','opening_balance')),
  reference_type text,
  reference_id uuid,
  client_id uuid references clients(id) on delete set null,
  project_id uuid references projects(id) on delete set null,
  direction text not null check (direction in ('inflow','outflow')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'ZAR',
  exchange_rate numeric(14,6) not null default 1,
  reporting_amount numeric(14,2) not null,
  transaction_date date not null default current_date,
  description text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_fin_txn_date on financial_transactions(transaction_date);
create index if not exists idx_fin_txn_type on financial_transactions(transaction_type);
create unique index if not exists uq_fin_txn_reference on financial_transactions(transaction_type, reference_type, reference_id);
