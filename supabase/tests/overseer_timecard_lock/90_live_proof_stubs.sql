-- OFFLINE syntax-and-logic check of the LIVE proof (01_proof.sql.in). A small stand-in database with the same table / function NAMES and
-- SIGNATURES the live proof calls, and the same login ids, so the assembled proof can be run end to end on a throwaway cluster before it is
-- ever sent to live. It proves the proof's own plumbing (no typos, every probe runs, the comparison logic says PASS when it should and
-- FAIL when it should); it says nothing about live data. The stand-in functions run AS THE CALLER and read timecard, like the live ones, and
-- the payroll-tier ones give an empty answer to everyone else, like the live ones.
\set ON_ERROR_STOP 1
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
$$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
grant usage on schema public to anon, authenticated, service_role;
create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, created_at timestamptz default now());
grant select on public.user_profile, public.functional_assignment to authenticated, service_role;
create or replace function public.normalize_role(p text) returns text language sql immutable as
$$ select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end $$;
\i :lockmig

create table public.facility (id uuid primary key default gen_random_uuid(), home_number text, name text, display_name text, capacity int, llc_id text, status text, facility_type text, break_count int);
insert into public.facility (id, home_number, name, display_name, capacity, llc_id, status, facility_type, break_count)
values ('f0000000-0000-0000-0000-00000000000a', '1', 'Home A', 'Home A', 6, 'LLC-0001', 'active', 'main', 2), ('f0000000-0000-0000-0000-00000000000b', '2', 'Home B', 'Home B', 6, 'LLC-0002', 'active', 'main', 2);
create table public.staff (id uuid primary key, first_name text, last_name text, aka_names text[], role text, status text);
create view public.staff_directory as select id, first_name, last_name, aka_names, role, status from public.staff;
create table public.pay_cycle_setting (id int primary key, anchor_period_start date, submission_cutoff_time time);
insert into public.pay_cycle_setting values (1, date '2026-06-27', time '23:59');
create function public.get_pay_period(p_date date default current_date) returns table (period_start date, period_end date)
language plpgsql stable as $$ declare a date; n int; begin select anchor_period_start into a from public.pay_cycle_setting where id = 1; n := floor((p_date - a)::numeric / 14); period_start := a + (n * 14); period_end := period_start + 13; return next; end $$;
create table public.pay_period (id uuid primary key default gen_random_uuid(), period_start date, period_end date, status text);
insert into public.pay_period (period_start, period_end, status)
select s, s + 13, 'open' from (select (select period_start from public.get_pay_period((now() at time zone 'America/Los_Angeles')::date)) + 14 * g as s from generate_series(-3, 1) g) x;
create table public.disbursement_batch (id uuid primary key default gen_random_uuid(), created_at timestamptz default now(), status text);
insert into public.disbursement_batch (status) values ('exported'), ('exported');
create table public.schedule_assignment (id uuid primary key default gen_random_uuid(), facility_id uuid, staff_id uuid, service_date date, status text, shift_end timestamptz);
create table public.timecard (
  id uuid primary key default gen_random_uuid(), staff_id uuid not null, facility_id uuid references public.facility(id), work_date date not null, hours numeric,
  status text not null default 'pending' check (status in ('pending','approved','rejected','paid')), pay_code text, pay_days numeric, notes text,
  entry_source text, created_at timestamptz default now(), updated_at timestamptz default now(), unique (staff_id, facility_id, work_date));
alter table public.timecard enable row level security;
create policy authenticated_all on public.timecard as permissive for all to authenticated using (true) with check (true);
grant insert, select, update, delete on public.timecard to authenticated;
grant all on public.timecard to service_role;
grant select on public.facility, public.staff, public.staff_directory, public.pay_cycle_setting, public.pay_period, public.disbursement_batch, public.schedule_assignment to authenticated, service_role;
-- five triggers, like live (names only matter for the fingerprint)
create function public.stub_noop() returns trigger language plpgsql as $$ begin return coalesce(new, old); end $$;
create trigger trg_audit_timecard after insert or update or delete on public.timecard for each row execute function public.stub_noop();
create trigger trg_timecard_approval_requires_board before update on public.timecard for each row when (new.status = 'approved') execute function public.stub_noop();
create trigger trg_timecard_insert_approval_requires_board before insert on public.timecard for each row when (new.status = 'approved') execute function public.stub_noop();
create trigger trg_timecard_paid_requires_payment before insert or update on public.timecard for each row execute function public.stub_noop();
create trigger trg_timecard_updated before update on public.timecard for each row execute function public.stub_noop();

create function public.can_run_payout() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.id = auth.uid() and fa.assigned_role in ('app_manager','executive_director','office_manager')) $$;
-- the ten functions, same names and signatures as live, invoker, payroll-tier answer only
create function public.get_timecard_overlaps(p_from date, p_to date) returns table (staff_id uuid, days bigint) language plpgsql stable as
$$ begin if not public.can_run_payout() then return; end if; return query select t.staff_id, count(*) from public.timecard t where t.work_date between p_from and p_to group by 1; end $$;
create function public.get_missing_pay_rates(p_from date, p_to date) returns table (staff_id uuid, days bigint) language plpgsql stable as
$$ begin if not public.can_run_payout() then return; end if; return query select t.staff_id, count(*) from public.timecard t where t.work_date between p_from and p_to and t.status = 'pending' group by 1; end $$;
create function public.get_payout_runs(p_period_start date, p_period_end date) returns table (llc_id text, hours numeric) language plpgsql stable as
$$ begin if not public.can_run_payout() then return; end if; return query select f.llc_id, sum(t.hours) from public.timecard t join public.facility f on f.id = t.facility_id where t.work_date between p_period_start and p_period_end group by 1; end $$;
create function public.get_period_payout_preview(p_start date, p_end date) returns table (out_staff_id uuid, hours numeric) language plpgsql stable as
$$ begin if not public.can_run_payout() then return; end if; return query select t.staff_id, sum(t.hours) from public.timecard t where t.work_date between p_start and p_end group by 1; end $$;
create function public.pay_period_outstanding_shifts(p_period_id uuid, p_at timestamptz) returns table (schedule_assignment_id uuid, staff_id uuid)
language sql stable as $$ select sa.id, sa.staff_id from public.schedule_assignment sa where sa.shift_end < p_at and not exists (select 1 from public.timecard t where t.staff_id = sa.staff_id and t.work_date = sa.service_date) $$;
revoke all on function public.pay_period_outstanding_shifts(uuid, timestamptz) from public, anon, authenticated;   -- live: not executable by signed-in users
create function public.payout_run_mark_paid(p_batch_id uuid, p_entry_ids uuid[], p_method text, p_paid_date date, p_reference text, p_payment_status text, p_note text, p_bank_account_id uuid, p_category_id uuid)
returns jsonb language plpgsql as $$ begin if not public.can_run_payout() then raise exception 'Not authorized to change payout runs' using errcode = '42501'; end if; return jsonb_build_object('timecards', (select count(*) from public.timecard)); end $$;
create function public.payout_unsettled_days(p_start date, p_end date) returns table (staff_id uuid, service_date date) language sql stable as
$$ select t.staff_id, t.work_date from public.timecard t where t.work_date between p_start and p_end and t.status <> 'paid' $$;
create function public.record_paper_timecards(p_staff_id uuid, p_facility_id uuid, p_work_dates date[], p_approved_by text, p_dry_run boolean) returns jsonb language plpgsql as
$$ begin return jsonb_build_object('would_insert', (select count(*) from unnest(p_work_dates) d where not exists (select 1 from public.timecard t where t.staff_id = p_staff_id and t.facility_id = p_facility_id and t.work_date = d))); end $$;
create function public.recompute_staggered_breaks(p_facility_id uuid, p_service_date date) returns void language plpgsql as $$ begin update public.schedule_assignment set status = status where facility_id = p_facility_id and service_date = p_service_date; end $$;
create function public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text, p_mark_paid boolean, p_dry_run boolean) returns jsonb language plpgsql as
$$ begin if not public.can_run_payout() then raise exception 'Payroll tier only' using errcode = '42501'; end if; return jsonb_build_object('hours', (select sum(t.hours) from public.timecard t join public.facility f on f.id = t.facility_id where f.llc_id = p_llc_id and t.work_date between p_period_start and p_period_end)); end $$;
grant execute on function public.get_timecard_overlaps(date,date), public.get_missing_pay_rates(date,date), public.get_payout_runs(date,date), public.get_period_payout_preview(date,date),
  public.payout_run_mark_paid(uuid,uuid[],text,date,text,text,text,uuid,uuid), public.payout_unsettled_days(date,date), public.record_paper_timecards(uuid,uuid,date[],text,boolean),
  public.recompute_staggered_breaks(uuid,date), public.generate_disbursement_batch(date,date,text,boolean,boolean), public.get_pay_period(date), public.can_run_payout() to authenticated, service_role;

-- the SAME login ids the live proof lists
create function pg_temp.mk(p_id uuid, p_email text, p_role text) returns void language plpgsql as $$
begin insert into auth.users(id) values (p_id); insert into public.user_profile(id, email, is_active, role) values (p_id, p_email, true, 'user');
      insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end $$;
select pg_temp.mk('41e48971-5109-4b7f-b81c-02177f6cf06a', 'l1@x.test', 'app_manager');
select pg_temp.mk('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'l2@x.test', 'executive_director');
select pg_temp.mk('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'l3@x.test', 'office_manager');
select pg_temp.mk('00e331ef-95d2-4d7a-bed9-96900b569ccf', 'l4@x.test', 'compliance_manager');
select pg_temp.mk('56e8c703-491b-4d22-98b5-cb982d92dd1a', 'l5@x.test', 'home_director');
select pg_temp.mk('06e47972-6378-461c-8706-4d1204a95267', 'l6@x.test', 'home_admin');
select pg_temp.mk('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', 'l7@x.test', 'accounting_manager');
select pg_temp.mk('cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b', 'l8@x.test', 'placement_agent');
select pg_temp.mk('fb7c36ca-93b7-4be0-b627-b5499df59b7f', 'o1@x.test', 'home_overseer');
select pg_temp.mk('bfbe687a-fc4e-4089-a85c-ed788e33f0f2', 'o2@x.test', 'home_overseer');
select pg_temp.mk('ee98cddc-9d87-403a-8aca-85ce4a9064f1', 'o3@x.test', 'home_overseer');
select pg_temp.mk('afda7cd9-f4ac-4a54-9bdd-754637a61da6', 'o4@x.test', 'home_overseer');
select pg_temp.mk('9951dc70-566d-4dca-af54-24f110540de3', 'o5@x.test', 'home_overseer');

-- data: staff, shifts, and time cards in the PREVIOUS pay period (the one the proof's payroll probes read)
insert into public.staff select ('10000000-0000-0000-0000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'First' || g, 'Last' || g, array['a' || g], 'caregiver', 'active' from generate_series(1, 8) g;
insert into public.timecard (staff_id, facility_id, work_date, hours, status, pay_code, notes, entry_source)
select ('10000000-0000-0000-0000-0000000000' || lpad(g::text, 2, '0'))::uuid, (array['f0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000b'])[1 + g % 2]::uuid,
       (select period_start from public.get_pay_period((now() at time zone 'America/Los_Angeles')::date)) - 14 + (g % 10), 8, (array['pending','approved','paid'])[1 + g % 3], 'regular', 'n' || g, 'caregiver_self'
from generate_series(1, 8) g;
insert into public.schedule_assignment (facility_id, staff_id, service_date, status, shift_end)
select (array['f0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000b'])[1 + g % 2]::uuid, ('10000000-0000-0000-0000-0000000000' || lpad(g::text, 2, '0'))::uuid,
       (now() at time zone 'America/Los_Angeles')::date - (g % 3), 'scheduled', now() - interval '2 hours' from generate_series(1, 8) g;
-- the placement agent's mapping row is the one the proof changes to emulate the two seats with no live login
