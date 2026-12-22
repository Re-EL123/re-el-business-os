-- 0019 Schema refinements for finance numbering, marketing attribution and communications providers

-- Payment reference sequence (used by finance when recording payments)
insert into document_sequences (key, prefix, padding, reset_policy, description) values
  ('PAYMENT', 'RE-PAY-', 5, 'never', 'Payment references')
on conflict (key) do nothing;

-- Lead score system adjustments + marketing attribution on leads and opportunities
alter table lead_scores drop constraint if exists lead_scores_score_type_check;
alter table lead_scores add constraint lead_scores_score_type_check
  check (score_type in ('service_interest','business_fit','budget','engagement','response','urgency','purchase_readiness','manual','system'));

alter table leads add column if not exists campaign_id uuid references marketing_campaigns(id) on delete set null;
alter table opportunities add column if not exists campaign_id uuid references marketing_campaigns(id) on delete set null;
create index if not exists idx_leads_campaign on leads(campaign_id);
create index if not exists idx_opportunities_campaign on opportunities(campaign_id);

-- Invoices: numbers are assigned atomically at issue time; support credit notes and recurring billing
alter table invoices alter column invoice_number drop not null;
alter table invoices alter column invoice_number drop default;
alter table invoices add column if not exists credit_total numeric(14,2) not null default 0 check (credit_total >= 0);
alter table invoices add column if not exists recurring_billing_id uuid references recurring_billing(id) on delete set null;
alter table invoices add column if not exists billing_period text;
create unique index if not exists uq_invoices_recurring_period on invoices(recurring_billing_id, billing_period) where recurring_billing_id is not null and billing_period is not null;
create unique index if not exists uq_invoices_quotation on invoices(quotation_id) where quotation_id is not null and deleted_at is null;

alter table credit_notes alter column credit_note_number drop not null;
alter table credit_notes alter column credit_note_number drop default;
create index if not exists idx_credit_notes_invoice on credit_notes(invoice_id);

-- Communication logs: delivery status is only set from real provider responses
alter table communication_logs add column if not exists status text not null default 'logged';
alter table communication_logs add column if not exists provider text;
alter table communication_logs add column if not exists provider_message_id text;
alter table communication_logs add column if not exists direction_source text not null default 'manual';

-- Export jobs store inline result metadata/payload
alter table export_jobs add column if not exists result jsonb;

-- Projects: allow deliverable approval tracking from portal
alter table deliverables add column if not exists approved_by uuid references profiles(id) on delete set null;
alter table deliverables add column if not exists approved_at timestamptz;
alter table deliverables add column if not exists approval_note text;

-- Quotations: portal acceptance metadata
alter table quotations add column if not exists accepted_by_name text;
alter table quotations add column if not exists accepted_by_email text;
alter table quotations add column if not exists acceptance_note text;

-- Portal task visibility flags and deliverable approval requirements are stored on projects/deliverables
alter table tasks add column if not exists client_visible boolean not null default false;
alter table milestones add column if not exists client_visible boolean not null default false;
