-- Fixture for 20261012133157_close_open_payout_functions. Runs in the throwaway
-- cluster from scripts/verify-close-payout-functions-sql.sh; touches nothing
-- else. Minimal stand-ins for the live tables (only the columns the nine
-- functions read or write), the live role chain, Supabase's auth.uid(), the
-- live ACLs from before the migration, and money in every column.

\set ON_ERROR_STOP on
create extension if not exists pgcrypto;

-- ── Supabase roles and auth.uid() ──────────────────────────────────────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to public;

-- ── Live role chain (2026-10-12) ───────────────────────────────────────────
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create or replace function public.normalize_role(r text) returns text
language sql immutable as $$ select lower(btrim(r)) $$;

CREATE OR REPLACE FUNCTION public._has_functional_role(p_roles text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and (
         normalize_role(fa.assigned_role) = any(p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
            where normalize_role(ar) = any(p_roles)
         )
       )
  );
$function$;

CREATE OR REPLACE FUNCTION public.can_run_payout()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']); $function$;

-- Same ids as the live logins the PR dry run uses.
insert into user_profile (id, email, first_name, last_name) values
  ('0591e9bb-18d4-41e9-857d-5457b8c0260f','cg@test','Cara','Giver'),
  ('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0','am@test','Acc','Mgr'),
  ('56e8c703-491b-4d22-98b5-cb982d92dd1a','hd@test','Home','Dir'),
  ('9e7213a0-728c-446f-bcc6-9d6c06170b7d','rsc@test','Res','Svc'),
  ('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de','om@test','Ops','Sup'),
  ('41e48971-5109-4b7f-b81c-02177f6cf06a','app@test','App','Mgr'),
  ('1648296e-5654-48ce-b713-6ebe983aa84a','ed@test','Exec','Dir');
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('cg@test','caregiver','[]'),
  ('am@test','accounting_manager','["resident_services_coordinator"]'),
  ('hd@test','home_director','[]'),
  ('rsc@test','resident_services_coordinator','[]'),
  ('om@test','office_manager','[]'),
  ('app@test','app_manager','[]'),
  ('ed@test','executive_director','["operations"]');

-- ── Tables (columns the functions use) ─────────────────────────────────────
create table public.llc (llc_id text primary key, name text, dba_name text);
create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, llc_id text, home_number int, status text default 'active');
create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, pay_rate numeric, payout_llc_override text,
  status text default 'active', notes text, contact_email text, contact_phone text,
  pay_frequency text, assigned_facility_id uuid);
create table public.pay_period (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, pay_date date);
create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, work_date date, status text,
  is_time_off boolean default false, pay_code text, pay_days numeric default 1.0,
  disbursement_batch_id uuid, notes text, updated_at timestamptz default now());
create table public.schedule_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, service_date date);
create table public.staff_role_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, pay_rate numeric, pay_rate_type text,
  is_primary boolean default false, status text default 'active');
create table public.staff_payroll_adjustment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, period_start date, period_end date, adjustment_type text,
  amount numeric, description text, llc_id text, applied boolean default false,
  applied_at timestamptz, applied_batch_id uuid, service_date date,
  days_count numeric, taxable_1099 boolean default true,
  created_at timestamptz default now());
create table public.staff_llc_ach_enrollment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, llc_id text, status text, submitted_on date, account_last4 text);
create table public.system_alert (
  id uuid primary key default gen_random_uuid(),
  alert_type text, alert_domain text, severity text, notify_roles text[],
  context_key text unique, title text, description text, action_url text,
  triggered_at timestamptz, source_entity_type text, source_entity_id text,
  llc_id text, escalation_status text, promotable boolean,
  resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
create table public.disbursement_batch (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, llc_id text, status text,
  total_gross numeric, total_adjustments numeric, total_net numeric, entry_count int,
  approved_at timestamptz, approved_by uuid, closed_at timestamptz, closed_by uuid,
  created_at timestamptz default now());
create table public.disbursement_entry (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid, staff_id uuid, facility_id uuid, llc_id text, staff_name text,
  pay_basis text, rate numeric, days_worked numeric, gross_disbursement numeric,
  adjustments_total numeric, net_disbursement numeric, payment_method text,
  paid_date date, payment_reference text, payment_status text,
  created_at timestamptz default now());
create table public.vendor (id uuid primary key default gen_random_uuid(), name text, staff_id uuid);
create table public.contractor_payment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, llc_id text, facility_id uuid, pay_date date,
  period_start date, period_end date, method text, reference text,
  days numeric, rate numeric, gross numeric, adjustments_total numeric,
  loan_deduction numeric, net_amount numeric, payment_type text,
  taxable_1099 boolean, status text, source text, notes text,
  applied_adjustment_ids uuid[], created_at timestamptz default now());

-- Stand-in for v_unbacked_paid_timecard (live view; only its columns matter).
create table public.unbacked_src (
  staff_id uuid, worker text, llc_id text, llc_name text, period_start date,
  period_end date, pay_days numeric, rate numeric, updated_at timestamptz);
create view public.v_unbacked_paid_timecard as select * from public.unbacked_src;

-- Dependencies (not under test).
create or replace function public.payout_rate_type_at_home()
returns table (staff_id uuid, facility_id uuid, pay_rate_type text)
language sql stable as $$
  select st.id, f.id, coalesce(max(sra.pay_rate_type), 'daily')
    from public.staff st cross join public.facility f
    left join public.staff_role_assignment sra
      on sra.staff_id = st.id and sra.facility_id = f.id and sra.status = 'active'
   group by st.id, f.id $$;
create or replace function public.payout_paying_llc(p_staff uuid, p_fac uuid)
returns text language sql stable as $$
  select coalesce((select payout_llc_override from public.staff where id = p_staff),
                  (select llc_id from public.facility where id = p_fac)) $$;
-- get_period_payout_preview as it is live after #909: tier-only. get_payout_runs
-- reads five of its columns; its run totals come off disbursement_batch.
create table public.preview_src (paying_llc text, net_payout numeric, llc_unassigned boolean,
  unconfirmed_days integer, unapproved_days integer);
create or replace function public.get_period_payout_preview(p_start date, p_end date)
returns table (paying_llc text, net_payout numeric, llc_unassigned boolean,
               unconfirmed_days integer, unapproved_days integer)
language plpgsql stable set search_path to 'public' as $$
begin
  if not (select public.can_run_payout()) then return; end if;
  return query select * from preview_src;
end $$;

-- ── The functions under test, verbatim from production ─────────────────────
\ir 00_live_payout_adjustment_lines.sql
\ir 00_live_payout_rate_at_home.sql
\ir 00_live_get_staff_payout_entries.sql
\ir 00_live_get_staff_payment_history.sql
\ir 00_live_get_payout_runs.sql
\ir 00_live_check_ach_enrollment_gaps.sql
\ir 00_live_check_unbacked_paid_timecards.sql
\ir 00_live_generate_disbursement_batch.sql

-- Stand-ins for the six cron-only definers (bodies are not under test, only
-- their grants; the migration does not replace them).
create function public.check_mismatched_timesheet_links(p_dry_run boolean default true)
  returns int language sql security definer as $$ select 0 $$;
create function public.check_missing_timesheet_links() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
create function public.check_orphaned_timesheet_links() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
create function public.check_pay_period_coverage() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
create function public.ensure_pay_periods(p_months_ahead integer default 12) returns int language sql security definer as $$ select 0 $$;
create function public.drain_timesheet_link_dispatch() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;

-- ── Live grants (2026-10-12) ───────────────────────────────────────────────
-- Functions: the ACLs read from production before the migration. PostgreSQL's
-- default already gives PUBLIC execute; add the explicit role grants.
grant execute on all functions in schema public to anon, authenticated, service_role;
revoke execute on function public.payout_rate_at_home() from public;
revoke execute on function public.check_unbacked_paid_timecards(boolean, boolean) from public, anon;
-- Tables: live, disbursement_batch / disbursement_entry / staff / facility /
-- timecard / staff_role_assignment are RLS authenticated_all, and
-- staff_payroll_adjustment / staff_llc_ach_enrollment have RLS off with an
-- authenticated grant. That is what an invoker function reads with.
grant select, insert, update on all tables in schema public to authenticated;

-- ── Money in every column ─────────────────────────────────────────────────
insert into llc values ('LLC-0001','Alpha Care LLC',null), ('LLC-0002','Beta Homes LLC','Beta');
insert into facility (id, name, llc_id, home_number) values
  ('f0000000-0000-4000-8000-000000000001','#1 Oak','LLC-0001',1),
  ('f0000000-0000-4000-8000-000000000002','#2 Elm','LLC-0002',2);
insert into staff (id, first_name, last_name, pay_rate, contact_email, contact_phone, pay_frequency) values
  ('5aaaaaaa-0000-4000-8000-000000000001','Ana','One',180,'ana@x','555-1',null),
  ('5aaaaaaa-0000-4000-8000-000000000002','Ben','Two',200,'ben@x','555-2',null),
  ('5aaaaaaa-0000-4000-8000-000000000003','Cy','Three',3000,'cy@x','555-3','semimonthly');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, is_primary) values
  ('5aaaaaaa-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001',190,'daily',true),
  ('5aaaaaaa-0000-4000-8000-000000000003','f0000000-0000-4000-8000-000000000002',3000,'monthly',true);
-- Pay periods around TODAY (Pacific), so check_ach_enrollment_gaps' 21-day
-- horizon finds work whatever day this runs.
insert into pay_period (period_start, period_end, pay_date)
  select t - 7, t + 6, t + 11 from (select (now() at time zone 'America/Los_Angeles')::date t) x
  union all
  select t + 7, t + 20, t + 25 from (select (now() at time zone 'America/Los_Angeles')::date t) x;
insert into timecard (staff_id, facility_id, work_date, status, pay_code)
  select '5aaaaaaa-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001', d, 'approved', 'regular'
    from generate_series(date '2026-10-04', date '2026-10-08', '1 day') d;
insert into timecard (staff_id, facility_id, work_date, status, pay_code)
  select '5aaaaaaa-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000002', d, 'approved', 'regular'
    from generate_series(date '2026-10-05', date '2026-10-07', '1 day') d;
insert into schedule_assignment (staff_id, facility_id, service_date)
  select '5aaaaaaa-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000002', d
    from generate_series((now() at time zone 'America/Los_Angeles')::date,
                         (now() at time zone 'America/Los_Angeles')::date + 6, '1 day') d;
insert into staff_llc_ach_enrollment (staff_id, llc_id, status, submitted_on, account_last4) values
  ('5aaaaaaa-0000-4000-8000-000000000002','LLC-0001','active',null,'4321');
insert into staff_payroll_adjustment (id, staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied, applied_batch_id) values
  ('ad000000-0000-4000-8000-000000000001','5aaaaaaa-0000-4000-8000-000000000001','2026-09-19','2026-10-02','bonus',40,'holiday','LLC-0001',true,'ba000000-0000-4000-8000-000000000001'),
  ('ad000000-0000-4000-8000-000000000002','5aaaaaaa-0000-4000-8000-000000000001','2026-10-03','2026-10-16','bonus',25,'extra','LLC-0001',false,null);
insert into disbursement_batch (id, period_start, period_end, llc_id, status, total_gross, total_adjustments, total_net, entry_count, approved_by) values
  ('ba000000-0000-4000-8000-000000000001','2026-09-19','2026-10-02','LLC-0001','paid',1900,40,1940,1,'41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('ba000000-0000-4000-8000-000000000002','2026-10-03','2026-10-16','LLC-0002','draft',600,0,600,1,null);
insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement, payment_method, paid_date, payment_reference, payment_status) values
  ('ba000000-0000-4000-8000-000000000001','5aaaaaaa-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001','LLC-0001','Ana One','daily',190,10,1900,40,1940,'ach','2026-10-07','ACH-77','paid'),
  ('ba000000-0000-4000-8000-000000000002','5aaaaaaa-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000002','LLC-0002','Ben Two','daily',200,3,600,0,600,null,null,null,null);
insert into vendor (name, staff_id) values ('Ana One (vendor)','5aaaaaaa-0000-4000-8000-000000000001');
insert into contractor_payment (staff_id, llc_id, facility_id, pay_date, period_start, period_end, method, reference, days, rate, gross, adjustments_total, loan_deduction, net_amount, payment_type, taxable_1099, status, source, notes, applied_adjustment_ids) values
  ('5aaaaaaa-0000-4000-8000-000000000001','LLC-0001','f0000000-0000-4000-8000-000000000001','2026-10-07','2026-09-19','2026-10-02','ach','ACH-77',10,190,1900,40,0,1940,'payout',true,'paid','payout_run','wk1','{ad000000-0000-4000-8000-000000000001}');
insert into unbacked_src values
  ('5aaaaaaa-0000-4000-8000-000000000002','Ben Two','LLC-0002','Beta Homes LLC','2026-09-19','2026-10-02',4,200,now());
insert into preview_src values ('LLC-0001', 1900, false, 0, 0), ('LLC-0002', 600, false, 1, 0);
