-- Collections system efforts + closed_reason — fixture.
-- Table shapes are cut down to the columns the functions under test read or
-- write (names and types as on live, 2026-11-02). The functions themselves are
-- NOT written here: verify-collections-system-efforts-sql.sh installs their
-- pre-change text from the migrations that last defined them and checks each
-- one's md5(pg_get_functiondef) against the live value (03_live_md5.sql).

do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;

create table public.app_config (key text primary key, value text);
create table public.user_profile (id uuid primary key, display_name text, first_name text, last_name text, email text);
create table public.resident (id uuid primary key, first_name text, last_name text);

create table public.payer_alias (
  id uuid primary key, alias text, canonical text, collections_track text,
  payment_terms_days int, grace_period_days int,
  requires_manual_portal_upload boolean, portal_url text, portal_label text, invoice_email text);

create table public.collections_cadence (
  id uuid primary key default gen_random_uuid(), track text, label text, sort_order integer,
  pre_due_days integer[], post_due_days integer[], repeat_interval_days integer,
  contact_floor_days integer, weekly_report_dow integer, age_by_due_date boolean,
  enabled boolean, notes text, created_at timestamptz default now(), updated_at timestamptz default now(),
  pre_due_days_manual integer[], pre_due_auto_send boolean, pre_due_auto_send_from date,
  pre_due_days_reliable integer[]);

create table public.billing_profile (
  id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid,
  grace_period_days int, billing_contact_email text, payer_email text,
  billing_active boolean, status text, created_at timestamptz default now());
create table public.billing_org (domain text, name text, org_type text, group_together boolean);

create table public.collection_case (
  id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text, facility_id uuid,
  payer_alias_id uuid, status text, priority text, balance_due numeric, oldest_due_date date,
  aging_bucket text, collector text, next_follow_up_date date, last_attempt_date date,
  last_attempt_method text, attempt_count integer default 0, last_activity_at timestamptz,
  opened_at timestamptz, closed_at timestamptz, notes text, legacy_base44_id text,
  created_at timestamptz default now(), updated_at timestamptz default now(), payer_name text);

create table public.accounting_invoice (
  id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid,
  billing_profile_id uuid, llc_id text, date date, due_date date, terms text, status text,
  invoice_type text, balance numeric, is_soft_deleted boolean default false, voided_at timestamptz,
  delivery_status text, delivery_email text, collections_hold_until date);

create table public.accounting_payment (
  id uuid primary key default gen_random_uuid(), invoice_id uuid, payment_date date, amount numeric,
  is_soft_deleted boolean default false, cascaded_from_payment_id uuid);

create table public.invoice_delivery_log (
  id uuid primary key default gen_random_uuid(), invoice_id uuid, invoice_number text, resend_id text,
  recipients text[], sandbox boolean, forced_real boolean, sent_at timestamptz default now(),
  error text, sent_by_email text, sent_by_id uuid, caller_source text);

create table public.collection_effort (
  id uuid primary key default gen_random_uuid(),
  collection_case_id uuid references public.collection_case(id) on delete cascade,
  resident_id uuid, llc_id text, payer_alias_id uuid, invoice_id uuid,
  contact_date date default ((now() at time zone 'America/Los_Angeles'))::date,
  contact_method text, outcome text, amount_collected numeric default 0, promised_amount numeric,
  follow_up_date date, contact_name text, performed_by text, notes text, legacy_base44_id text,
  created_at timestamptz default now(), attachment_urls jsonb, escalated_to_role text,
  escalation_reason text, escalated_to_user text,
  constraint collection_effort_contact_method_check check (contact_method is null or contact_method = any
    (array['phone','text','email','in_person','mail','other','system'])),
  constraint collection_effort_outcome_check check (outcome = any (array['no_answer','left_voicemail',
    'spoke_to_rp','payment_promised','payment_received','refused','bad_contact','disputed','escalated',
    'statement_sent','other'])));

create table public.collections_worklist_item (
  id uuid primary key default gen_random_uuid(),
  work_date date default ((now() at time zone 'America/Los_Angeles'))::date,
  collection_case_id uuid references public.collection_case(id) on delete cascade,
  invoice_id uuid, track text, reason text, reason_detail text, days_offset integer,
  amount numeric(12,2), section text, status text default 'open', completed_at timestamptz,
  completed_by uuid, created_at timestamptz default now(),
  constraint cwi_section_check check (section = any (array['broken_promise','overdue','due_now','due_soon','mastercare','remittance'])),
  constraint cwi_status_check check (status = any (array['open','done','deferred'])));
create unique index cwi_unique_batch_day on public.collections_worklist_item (work_date, reason) where collection_case_id is null and invoice_id is null;
create unique index cwi_unique_case_day on public.collections_worklist_item (work_date, collection_case_id, reason) where collection_case_id is not null;
create unique index cwi_unique_invoice_day on public.collections_worklist_item (work_date, invoice_id, reason) where collection_case_id is null and invoice_id is not null;

create table public.collections_followup_rule (
  id uuid primary key default gen_random_uuid(), outcome text, contact_method text, payer_kind text,
  days_until_next integer, also_day_after_promise boolean, closes_case boolean, escalates boolean,
  label text, notes text, sort_order integer);
-- The 16 live rules (2026-11-02).
insert into public.collections_followup_rule (outcome, contact_method, payer_kind, days_until_next, also_day_after_promise, closes_case, escalates, label, sort_order) values
 ('bad_contact',null,'any',1,false,false,true,'Bad contact information',97),
 ('disputed',null,'any',1,false,false,true,'Disputed',90),
 ('escalated',null,'any',null,false,false,true,'Escalated',98),
 ('left_voicemail',null,'any',3,false,false,false,'Left a message',10),
 ('no_answer',null,'any',3,false,false,false,'No answer',20),
 ('no_answer','email','family',2,false,false,false,'Emailed a family contact, no reply',45),
 ('no_answer','email','organization',5,false,false,false,'Emailed an organisation, no reply',55),
 ('other','mail','any',7,false,false,false,'Sent a written notice',60),
 ('other',null,'any',3,false,false,false,'Other',99),
 ('other','email','family',2,false,false,false,'Emailed a family contact',40),
 ('other','email','organization',5,false,false,false,'Emailed an organisation',50),
 ('payment_promised',null,'any',null,true,false,false,'Promise to pay',70),
 ('payment_received',null,'any',null,false,true,false,'Payment received',80),
 ('refused',null,'any',1,false,false,true,'Refused to pay',95),
 ('spoke_to_rp',null,'any',3,false,false,false,'Spoke to them, no commitment',30),
 ('statement_sent','email','any',7,false,false,false,'Weekly statement sent',75);

create table public.promise_to_pay (
  id uuid primary key default gen_random_uuid(), collection_case_id uuid, invoice_id uuid,
  amount numeric, promise_date date, status text, created_by text, llc_id text);
create table public.collection_payment_plan (
  id uuid primary key default gen_random_uuid(), collection_case_id uuid, status text,
  expected_amount numeric, updated_at timestamptz);
create table public.mastercare_remittance (id uuid primary key default gen_random_uuid(), amount numeric, match_status text);
create table public.mastercare_report_dispatch (
  id uuid primary key default gen_random_uuid(), week_of date, status text, target_roles text[],
  total_owing numeric, total_past_due numeric, ytd_billed numeric, ytd_collected numeric,
  collected_this_week numeric, sent_at timestamptz, sent_by_email text, sent_by_name text,
  recipient_email text, is_test_send boolean, notes text, created_at timestamptz default now(),
  updated_at timestamptz default now());

create table public.system_alert (
  id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  notify_roles text[], context_key text, title text, description text, action_url text,
  triggered_at timestamptz, source_entity_type text, escalation_status text,
  resolved_at timestamptz, task_id uuid);
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;

-- Stubs for functions outside this change (live bodies are not under test).
-- No active plans are seeded, so the plan status is never read.
create or replace function public.payment_plan_period_status(p_plan uuid, p_as_of date)
returns jsonb language sql stable as $$ select '{"met":true,"overdue_in_period":false}'::jsonb $$;
create or replace function public.cascade_payment_to_oldest(p_payment uuid, p_dry boolean)
returns jsonb language sql as $$ select '{}'::jsonb $$;
