-- ===========================================================================
-- DEVELOPMENT SEED DATA (never applied in production)
-- Loaded automatically by the local PGlite database when DEV_SEED != '0'.
-- Fixed UUIDs let tests and the sign-in screen reference these accounts.
-- ===========================================================================

-- --- Local auth identities (PGlite only; Supabase provides auth.users) ------
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'owner@reel.local'),
  ('22222222-2222-4222-8222-222222222222', 'sales@reel.local'),
  ('33333333-3333-4333-8333-333333333333', 'finance@reel.local'),
  ('44444444-4444-4444-8444-444444444444', 'pm@reel.local'),
  ('55555555-5555-4555-8555-555555555555', 'client@reel.local')
on conflict (id) do nothing;

-- --- Staff profiles --------------------------------------------------------
insert into profiles (id, email, full_name, display_name, job_title, department, employment_type, status) values
  ('11111111-1111-4111-8111-111111111111', 'owner@reel.local', 'Re-EL Owner', 'Owner', 'Managing Director', 'Executive', 'owner', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'sales@reel.local', 'Thandi Sales', 'Thandi', 'Sales Manager', 'Sales', 'employee', 'active'),
  ('33333333-3333-4333-8333-333333333333', 'finance@reel.local', 'Pieter Finance', 'Pieter', 'Finance Manager', 'Finance', 'employee', 'active'),
  ('44444444-4444-4444-8444-444444444444', 'pm@reel.local', 'Lerato Projects', 'Lerato', 'Project Manager', 'Projects', 'employee', 'active'),
  ('55555555-5555-4555-8555-555555555555', 'client@reel.local', 'Nomsa Client', 'Nomsa', 'Marketing Lead', 'Client', 'client', 'active')
on conflict (id) do nothing;

-- User preferences for every seeded account (the UI reads these).
insert into user_preferences (user_id) select id from profiles where email like '%@reel.local' on conflict (user_id) do nothing;

-- --- Roles -----------------------------------------------------------------
insert into user_roles (user_id, role_id) select '11111111-1111-4111-8111-111111111111', id from roles where name in ('Super Administrator','Business Owner') on conflict do nothing;
insert into user_roles (user_id, role_id) select '22222222-2222-4222-8222-222222222222', id from roles where name = 'Sales Manager' on conflict do nothing;
insert into user_roles (user_id, role_id) select '33333333-3333-4333-8333-333333333333', id from roles where name = 'Finance Manager' on conflict do nothing;
insert into user_roles (user_id, role_id) select '44444444-4444-4444-8444-444444444444', id from roles where name = 'Project Manager' on conflict do nothing;
insert into user_roles (user_id, role_id) select '55555555-5555-4555-8555-555555555555', id from roles where name = 'Client' on conflict do nothing;

-- --- Organisation ----------------------------------------------------------
insert into organisations (id, name, legal_name, email, phone, city, province, country, currency, timezone, vat_registered, address_line1, postal_code, created_by) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Re-EL Branding & Technologies', 'Re-EL Branding & Technologies (Pty) Ltd', 'hello@reel.example', '+27 10 000 0000', 'Johannesburg', 'Gauteng', 'South Africa', 'ZAR', 'Africa/Johannesburg', true, '1 Sandton Drive', '2196', '11111111-1111-4111-8111-111111111111')
on conflict (id) do nothing;

insert into organisation_members (organisation_id, user_id, is_owner) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', false),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333', false),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '44444444-4444-4444-8444-444444444444', false)
on conflict do nothing;

-- --- Demo client company, contact and client record ------------------------
insert into companies (id, name, industry, email, phone, city, province, relationship_status, relationship_owner_id, source, created_by) values
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Acme Demo Manufacturing', 'Manufacturing', 'hello@acme.example', '+27 11 555 0100', 'Johannesburg', 'Gauteng', 'client', '22222222-2222-4222-8222-222222222222', 'Referral', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1', 'Summit Demo Logistics', 'Logistics', 'info@summit.example', '+27 21 555 0200', 'Cape Town', 'Western Cape', 'prospect', '22222222-2222-4222-8222-222222222222', 'Website', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

insert into contacts (id, first_name, last_name, display_name, email, phone, job_title, organisation_id, contact_type, consent_status, relationship_status, owner_id, created_by) values
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Nomsa', 'Client', 'Nomsa Client', 'nomsa@acme.example', '+27 11 555 0101', 'Marketing Lead', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'client', 'granted', 'active', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111')
on conflict (id) do nothing;

insert into clients (id, client_number, company_id, primary_contact_id, account_manager_id, status, relationship_start, billing_email, payment_terms_days, health_score, created_by)
select 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', app.next_document_number('CLIENT'), 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', '22222222-2222-4222-8222-222222222222', 'active', current_date - 90, 'accounts@acme.example', 30, 80, '11111111-1111-4111-8111-111111111111'
on conflict (id) do nothing;

-- The client portal user is linked to the demo company.
insert into client_users (profile_id, company_id, client_id, portal_role, invited_by) values
  ('55555555-5555-4555-8555-555555555555', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'admin', '11111111-1111-4111-8111-111111111111')
on conflict (profile_id, company_id) do nothing;

-- --- CRM: a lead and a prospect ------------------------------------------
insert into leads (id, title, contact_name, email, phone, company_id, contact_id, source, status, service_interest, estimated_value, currency, owner_id, notes, created_by) values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'Glow Demo Retail rebrand', 'Sipho Ndlovu', 'sipho@glow.example', '+27 82 555 0111', null, null, 'Referral', 'Qualified', 'Branding', 45000, 'ZAR', '22222222-2222-4222-8222-222222222222', 'Interested in a full rebrand before their retail launch.', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

-- --- Sales: pipeline, stage, opportunity --------------------------------
insert into opportunities (id, organisation_id, primary_contact_id, pipeline_id, pipeline_stage_id, owner_id, title, description, service_category, estimated_value, currency, probability, pipeline_stage, status, expected_close_date, source, next_action, created_by) values
  ('abababab-abab-4bab-8bab-abababababab', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1', null, (select pipeline_id from pipeline_stages where name = 'Qualified' order by created_at limit 1), (select id from pipeline_stages where name = 'Qualified' order by created_at limit 1), '22222222-2222-4222-8222-222222222222', 'Summit Logistics brand refresh', 'Refresh of logo, stationery and website header.', 'Branding', 60000, 'ZAR', 30, 'Qualified', 'open', current_date + 21, 'Website', 'Send quotation', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

-- --- Projects and tasks ---------------------------------------------------
insert into projects (id, name, description, client_id, company_id, project_manager_id, project_status, priority, start_date, due_date, budget, currency, progress, health, created_by) values
  ('acacacac-acac-4cac-8cac-acacacacacac', 'Acme brand rollout', 'Brand rollout across print and digital for Acme.', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '44444444-4444-4444-8444-444444444444', 'In progress', 'high', current_date - 14, current_date + 30, 35000, 'ZAR', 25, 'on_track', '44444444-4444-4444-8444-444444444444')
on conflict (id) do nothing;

insert into tasks (id, project_id, title, description, assigned_to, priority, status, due_date, estimated_hours, completion_percent, position, created_by, client_visible) values
  ('adadadad-adad-4dad-8dad-adadadadadad', 'acacacac-acac-4cac-8cac-acacacacacac', 'Brand guidelines document', 'Compile the final brand guidelines PDF.', '44444444-4444-4444-8444-444444444444', 'high', 'In progress', current_date + 7, 8, 40, 1, '44444444-4444-4444-8444-444444444444', true),
  ('adadadad-adad-4dad-8dad-adadadadadae', 'acacacac-acac-4cac-8cac-acacacacacac', 'Business card artwork', 'Print-ready business card files.', '44444444-4444-4444-8444-444444444444', 'normal', 'To do', current_date + 12, 4, 0, 2, '44444444-4444-4444-8444-444444444444', true)
on conflict (id) do nothing;

-- --- Finance: issued invoice, pending payment, draft expense -------------
insert into invoices (id, invoice_number, client_id, company_id, project_id, issue_date, due_date, currency, exchange_rate, subtotal, discount_total, tax_total, grand_total, amount_paid, balance_due, tax_rate, status, notes, terms, credit_total, created_by) values
  ('aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae', app.next_document_number('INVOICE'), 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'acacacac-acac-4cac-8cac-acacacacacac', current_date - 14, current_date + 16, 'ZAR', 1, 30434.78, 0, 4565.22, 35000, 0, 35000, 15, 'Issued', 'Brand rollout deposit (50%).', 'Payment due within 30 days. EFT or card via the payment link.', 0, '33333333-3333-4333-8333-333333333333')
on conflict (id) do nothing;

insert into invoice_items (invoice_id, description, quantity, unit_price, discount_percent, tax_rate, line_total, position) values
  ('aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae', 'Brand rollout (50% deposit)', 1, 30434.78, 0, 15, 35000, 1)
on conflict do nothing;

insert into payments (id, payment_reference, invoice_id, client_id, amount, currency, exchange_rate, reporting_amount, payment_date, payment_method, provider, transaction_id, verification_status, recorded_by, notes) values
  ('afafafaf-afaf-4faf-8faf-afafafafafaf', app.next_document_number('PAYMENT'), 'aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 10000, 'ZAR', 1, 10000, current_date - 2, 'eft', null, 'DEMO-EFT-0001', 'pending', '33333333-3333-4333-8333-333333333333', 'Demo payment awaiting verification (does not affect the invoice until verified).')
on conflict (id) do nothing;

insert into expenses (id, supplier_name, description, amount, tax_amount, currency, exchange_rate, reporting_amount, expense_date, payment_method, payment_status, status, created_by) values
  ('ba0ba0ba-ba0b-4a0b-8a0b-ba0ba0ba0ba0', 'Demo Print House', 'Brand guideline print proofs', 1200, 156.52, 'ZAR', 1, 1200, current_date - 5, 'eft', 'unpaid', 'submitted', '33333333-3333-4333-8333-333333333333')
on conflict (id) do nothing;

-- --- Marketing: campaign, content, calendar entry -------------------------
insert into marketing_campaigns (id, name, objective, channel, status, start_date, end_date, budget, spend, currency, owner_id, created_by) values
  ('ca0ca0ca-ca0c-4a0c-8a0c-ca0ca0ca0ca0', 'Acme launch campaign', 'Generate awareness for the Acme rebrand', 'multi', 'active', current_date - 7, current_date + 30, 10000, 1500, 'ZAR', '22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

insert into content_items (id, title, content_type, channel, status, excerpt, campaign_id, author_id, owner_id, created_by) values
  ('cb0cb0cb-cb0c-4b0c-8b0c-cb0cb0cb0cb0', 'Acme rebrand announcement', 'social_post', 'linkedin', 'Draft', 'Introducing the new Acme identity.', 'ca0ca0ca-ca0c-4a0c-8a0c-ca0ca0ca0ca0', '22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

insert into content_calendar (content_item_id, channel, scheduled_date, status, created_by) values
  ('cb0cb0cb-cb0c-4b0c-8b0c-cb0cb0cb0cb0', 'linkedin', current_date + 5, 'planned', '22222222-2222-4222-8222-222222222222')
on conflict do nothing;

-- --- Operations: ticket, domain, renewal --------------------------------
insert into support_tickets (id, client_id, company_id, contact_id, subject, description, category, priority, status, assigned_to, client_visible, created_by) values
  ('da0da0da-da0d-4a0d-8a0d-da0da0da0da0', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Update logo on website', 'Please replace the old logo with the new one on the Acme website.', 'Website', 'normal', 'Open', '44444444-4444-4444-8444-444444444444', true, '55555555-5555-4555-8555-555555555555')
on conflict (id) do nothing;

insert into domain_records (id, client_id, domain_name, registrar, registration_date, expiration_date, renewal_cost, selling_price, currency, auto_renew, renewal_status, created_by) values
  ('ea0ea0ea-ea0e-4a0e-8a0e-ea0ea0ea0ea0', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'acme-demo.example', 'Demo Registrar', current_date - 300, current_date + 60, 180, 350, 'ZAR', false, 'due_soon', '44444444-4444-4444-8444-444444444444')
on conflict (id) do nothing;

insert into renewal_records (id, renewal_type, domain_record_id, client_id, title, due_date, amount, selling_price, currency, status, created_by) values
  ('eb0eb0eb-eb0e-4b0e-8b0e-eb0eb0eb0eb0', 'domain', 'ea0ea0ea-ea0e-4a0e-8a0e-ea0ea0ea0ea0', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'acme-demo.example renewal', current_date + 30, 180, 350, 'ZAR', 'upcoming', '44444444-4444-4444-8444-444444444444')
on conflict (id) do nothing;

-- --- Communications: meeting + notification ------------------------------
insert into meetings (id, title, description, client_id, company_id, project_id, starts_at, ends_at, location, status, created_by) values
  ('fa0fa0fa-fa0f-4a0f-8a0f-fa0fa0fa0fa0', 'Acme monthly check-in', 'Progress review for the brand rollout.', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'acacacac-acac-4cac-8cac-acacacacacac', now() + interval '3 days', now() + interval '3 days 1 hour', 'Google Meet', 'scheduled', '44444444-4444-4444-8444-444444444444')
on conflict (id) do nothing;

insert into notifications (user_id, category, title, body, priority, related_type, related_id, action_url, created_by) values
  ('11111111-1111-4111-8111-111111111111', 'finance', 'Payment awaiting verification', 'A demo payment of R10,000.00 needs verification before it changes the invoice balance.', 'high', 'payment', 'afafafaf-afaf-4faf-8faf-afafafafafaf', '/app/finance/payments', '33333333-3333-4333-8333-333333333333'),
  ('22222222-2222-4222-8222-222222222222', 'crm', 'Follow up with Glow Demo Retail', 'The qualified lead has no follow-up date set.', 'normal', 'lead', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '/app/crm/leads', '11111111-1111-4111-8111-111111111111'),
  ('33333333-3333-4333-8333-333333333333', 'finance', 'Invoice issued', 'A demo invoice was issued to Acme Demo Manufacturing.', 'normal', 'invoice', 'aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae', '/app/finance/invoices', '11111111-1111-4111-8111-111111111111'),
  ('55555555-5555-4555-8555-555555555555', 'communications', 'Ticket update', 'Your ticket "Update logo on website" is now Open.', 'normal', 'ticket', 'da0da0da-da0d-4a0d-8a0d-da0da0da0da0', '/portal/tickets', '44444444-4444-4444-8444-444444444444')
on conflict do nothing;
