-- A throwaway model of just enough of the CRM to run the THREE real function bodies (local PostgreSQL cluster only; nothing here touches the
-- live database). The three functions are loaded from the ROLLBACK file, i.e. the original live bodies with no guard. The real
-- public.overseer_lock_applies() is loaded from its committed migration (psql variable lockmig). Login ids are the LIVE ones, so the exact
-- text of the live proof runs here unchanged. Tables carry only the columns the three bodies read or write.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;
grant usage on schema public to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, created_at timestamptz default now());
grant select on public.user_profile, public.functional_assignment to authenticated;
create or replace function public.normalize_role(p text) returns text language sql immutable as
$$ select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end $$;
\i :lockmig

create schema cron;
create table cron.job (jobid bigint primary key, jobname text, schedule text, command text, active boolean, username text);
insert into cron.job values (11, 'check-pay-period-coverage-daily', '20 15 * * *', 'select public.check_pay_period_coverage()', true, 'postgres'),
  (25, 'check-missing-timesheet-links', '40 15 * * *', 'select public.check_missing_timesheet_links()', true, 'postgres'),
  (48, 'check-mismatched-timesheet-links', '32 15 * * *', 'select public.check_mismatched_timesheet_links(false)', true, 'postgres');

create table public.facility (id uuid primary key default gen_random_uuid(), name text, display_name text, status text, facility_type text, llc_id text);
create table public.staff (id uuid primary key default gen_random_uuid(), first_name text, last_name text, contact_email text, email_bounced_at timestamptz);
create table public.pay_period (id uuid primary key default gen_random_uuid(), period_start date, period_end date, pay_date date, lock_at timestamptz, status text, locked_at timestamptz, unique (period_start, period_end));
create table public.schedule_assignment (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, service_date date, shift_start timestamptz, status text);
create table public.timesheet_link (id uuid primary key default gen_random_uuid(), schedule_assignment_id uuid, staff_id uuid, facility_id uuid, llc_id text, status text, used_at timestamptz);
create table public.timecard (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, work_date date, status text, contractor_payment_id uuid);
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, notify_roles text[], context_key text,
  title text, description text, action_url text, facility_id uuid, llc_id text, source_entity_type text, source_entity_id text, triggered_at timestamptz,
  triggered_by_action text, escalation_status text, resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
create unique index system_alert_open_ctx on public.system_alert (context_key) where resolved_at is null;
create table public.timesheet_link_dispatch (id uuid primary key default gen_random_uuid(), schedule_assignment_id uuid, reason text, status text default 'queued');
create unique index tld_one_queued on public.timesheet_link_dispatch (schedule_assignment_id) where status = 'queued';
create or replace function public.current_open_pay_period() returns table (period_start date, period_end date) language sql stable as
$$ select p.period_start, p.period_end from public.pay_period p where p.status = 'open' and (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end limit 1 $$;
-- live ACL on the three: no PUBLIC, no anon; authenticated and service_role may run them (read on live 2026-12-04)
\i :rollback
revoke all on function public.check_mismatched_timesheet_links(boolean), public.check_missing_timesheet_links(), public.check_pay_period_coverage() from public, anon;
grant execute on function public.check_mismatched_timesheet_links(boolean), public.check_missing_timesheet_links(), public.check_pay_period_coverage() to authenticated, service_role;
grant execute on function public.current_open_pay_period() to authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to service_role;

-- logins (the LIVE ids) and their role rows
create function pg_temp.mk(p_id uuid, p_email text, p_role text) returns void language plpgsql as $$
begin
  insert into auth.users(id) values (p_id); insert into public.user_profile(id, email, is_active, role) values (p_id, p_email, true, 'user');
  insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role);
end $$;
select pg_temp.mk('41e48971-5109-4b7f-b81c-02177f6cf06a', 'app@x.test', 'app_manager');
select pg_temp.mk('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'ed@x.test', 'executive_director');
select pg_temp.mk('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'om@x.test', 'office_manager');
select pg_temp.mk('00e331ef-95d2-4d7a-bed9-96900b569ccf', 'cm@x.test', 'compliance_manager');
select pg_temp.mk('56e8c703-491b-4d22-98b5-cb982d92dd1a', 'hd@x.test', 'home_director');
select pg_temp.mk('06e47972-6378-461c-8706-4d1204a95267', 'ha@x.test', 'home_admin');
select pg_temp.mk('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', 'acct@x.test', 'accounting_manager');
select pg_temp.mk('cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b', 'pa@x.test', 'placement_agent');
select pg_temp.mk('fb7c36ca-93b7-4be0-b627-b5499df59b7f', 'ov1@x.test', 'home_overseer');
select pg_temp.mk('bfbe687a-fc4e-4089-a85c-ed788e33f0f2', 'ov2@x.test', 'home_overseer');
select pg_temp.mk('ee98cddc-9d87-403a-8aca-85ce4a9064f1', 'ov3@x.test', 'home_overseer');
select pg_temp.mk('afda7cd9-f4ac-4a54-9bdd-754637a61da6', 'ov4@x.test', 'home_overseer');
select pg_temp.mk('9951dc70-566d-4dca-af54-24f110540de3', 'ov5@x.test', 'home_overseer');

-- data: a home, two caregivers, an open pay period around today, and one of each thing the three checks look for
insert into public.facility (id, name, display_name, status, facility_type, llc_id) values
  ('f0000000-0000-0000-0000-00000000000a', 'Home A', 'Home A', 'active', 'main', 'LLC-A'), ('f0000000-0000-0000-0000-00000000000b', 'Home B', 'Home B', 'active', 'main', 'LLC-A');
insert into public.staff (id, first_name, last_name, contact_email) values
  ('10000000-0000-0000-0000-000000000001', 'Ann', 'One', 'ann@x.test'), ('10000000-0000-0000-0000-000000000002', 'Bea', 'Two', 'bea@x.test'),
  ('10000000-0000-0000-0000-000000000003', 'Cy', 'Three', 'cy@x.test');
insert into public.pay_period (period_start, period_end, pay_date, lock_at, status)
  values ((now() at time zone 'America/Los_Angeles')::date - 5, (now() at time zone 'America/Los_Angeles')::date + 8, (now() at time zone 'America/Los_Angeles')::date + 15, now() + interval '10 days', 'open');
insert into public.schedule_assignment (id, staff_id, facility_id, service_date, shift_start, status) values
  ('a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', (now() at time zone 'America/Los_Angeles')::date - 1, now() - interval '30 hours', 'scheduled'),  -- no link, no card: MISSING
  ('a0000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'f0000000-0000-0000-0000-00000000000a', (now() at time zone 'America/Los_Angeles')::date - 2, now() - interval '50 hours', 'scheduled'),  -- link belongs to Cy: MISMATCH, used, paid
  ('a0000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-00000000000b', (now() at time zone 'America/Los_Angeles')::date - 3, now() - interval '70 hours', 'scheduled'),  -- link issued for the other home: MISMATCH
  ('a0000000-0000-0000-0000-000000000009', '10000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', date '2020-01-15', timestamptz '2020-01-15 09:00+00', 'scheduled');  -- no pay period: COVERAGE hole
insert into public.timesheet_link (schedule_assignment_id, staff_id, facility_id, llc_id, status, used_at) values
  ('a0000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-00000000000a', 'LLC-A', 'used', now() - interval '40 hours'),
  ('a0000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-00000000000a', 'LLC-A', 'issued', null);
insert into public.timecard (staff_id, facility_id, work_date, status, contractor_payment_id) values
  ('10000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-00000000000a', (now() at time zone 'America/Los_Angeles')::date - 2, 'approved', gen_random_uuid()),
  ('10000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', date '2020-01-15', 'approved', null);
