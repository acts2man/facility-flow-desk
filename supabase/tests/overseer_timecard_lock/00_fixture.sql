-- A throwaway model of just enough of the CRM to exercise row security on public.timecard (local PostgreSQL cluster only; nothing here
-- touches the live database). The table is in its CURRENT live shape: ONE policy `authenticated_all` (permissive, FOR ALL, true / true),
-- authenticated holds INSERT/SELECT/UPDATE/DELETE, anon nothing, RLS on and not forced (read from live 2026-12-04). The real
-- public.overseer_lock_applies() is loaded from the committed migration, not re-typed. Triggers are modelled: an updated_at trigger and a
-- SECURITY DEFINER audit trigger (live: trg_audit_timecard -> log_schedule_timecard_change, definer).
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;   -- live: service_role and postgres carry BYPASSRLS; anon and authenticated do not
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, created_at timestamptz default now());
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment to authenticated;

-- live body, verbatim (read 2026-12-04)
create or replace function public.normalize_role(p text) returns text language sql immutable as
$$ select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end $$;

-- the REAL lock function, from the committed migration (psql variable lockmig = path)
\i :lockmig

create table public.facility (id uuid primary key default gen_random_uuid(), name text);
insert into public.facility (id, name) values
  ('f0000000-0000-0000-0000-00000000000a', 'Home A'), ('f0000000-0000-0000-0000-00000000000b', 'Home B'), ('f0000000-0000-0000-0000-00000000000c', 'Home C');

create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null,
  facility_id uuid references public.facility(id),
  work_date date not null,
  hours numeric,
  status text not null default 'pending' check (status in ('pending','approved','rejected','paid')),
  pay_code text check (pay_code is null or pay_code in ('regular','pto','unpaid','other')),
  pay_days numeric,
  notes text,
  caregiver_note text,
  dispute_note text,
  submit_ip text,
  entry_source text check (entry_source is null or entry_source in ('caregiver_self','admin_manual')),
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (staff_id, facility_id, work_date));
alter table public.timecard enable row level security;
create policy authenticated_all on public.timecard as permissive for all to authenticated using (true) with check (true);
grant insert, select, update, delete on public.timecard to authenticated;
grant all on public.timecard to service_role;
-- anon: nothing

create table public.timecard_audit (id bigserial primary key, op text, timecard_id uuid, at timestamptz default now());
create function public.log_timecard_change() returns trigger language plpgsql security definer set search_path = public as
$$ begin insert into public.timecard_audit(op, timecard_id) values (tg_op, coalesce(new.id, old.id)); return coalesce(new, old); end $$;
create trigger trg_audit_timecard after insert or update or delete on public.timecard for each row execute function public.log_timecard_change();
create function public.set_updated_at_model() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create trigger trg_timecard_updated before update on public.timecard for each row execute function public.set_updated_at_model();

-- a function that runs AS THE CALLER and reads timecard, like the payout / scheduling functions on live (SECURITY INVOKER)
create function public.proof_period_hours(p_from date, p_to date) returns table (staff_id uuid, facility_id uuid, total numeric)
language sql stable as $$ select t.staff_id, t.facility_id, sum(t.hours) from public.timecard t where t.work_date between p_from and p_to group by 1, 2 $$;
grant execute on function public.proof_period_hours(date, date) to authenticated, service_role;

-- the proof's scoreboard: plain table, writable by the roles under test so a measurement can be stored while running AS that role
create table public.proof_snap (pass int, seat text, k text, v text);
grant insert, select on public.proof_snap to authenticated, service_role, anon;

-- logins. n = suffix of the uuid; email; the functional_assignment rows (assigned order = created order); active; platform role
create function pg_temp.mk(p_n int, p_email text, p_roles text[], p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid; r text; i int := 0;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  foreach r in array coalesce(p_roles, '{}') loop
    i := i + 1;
    insert into public.functional_assignment(user_email, assigned_role, created_at) values (p_email, r, now() + (i || ' seconds')::interval);
  end loop;
end $$;
-- the ten seats the owner named (01..10)
select pg_temp.mk(1,  'app@x.test',        array['app_manager']);
select pg_temp.mk(2,  'ed@x.test',         array['executive_director']);
select pg_temp.mk(3,  'om@x.test',         array['office_manager']);
select pg_temp.mk(4,  'cm@x.test',         array['compliance_manager']);
select pg_temp.mk(5,  'hd@x.test',         array['home_director']);
select pg_temp.mk(6,  'ha@x.test',         array['home_admin']);
select pg_temp.mk(7,  'acct@x.test',       array['accounting_manager']);
select pg_temp.mk(8,  'rsc@x.test',        array['resident_services_coordinator']);
select pg_temp.mk(9,  'pa@x.test',         array['placement_agent']);
select pg_temp.mk(10, 'cg@x.test',         array['caregiver']);
-- a platform admin with no functional role (canAccess fallback seat) and a login with no role at all
select pg_temp.mk(11, 'padmin@x.test',     null, true, 'admin');
select pg_temp.mk(12, 'norole@x.test',     null);
-- overseers (all locked): a normal one; an INACTIVE one; one whose home_overseer row is NOT her first role; one who also holds an executive row
select pg_temp.mk(21, 'ov1@x.test',        array['home_overseer']);
select pg_temp.mk(22, 'ov2@x.test',        array['home_overseer']);
select pg_temp.mk(23, 'ovoff@x.test',      array['home_overseer'], false);
select pg_temp.mk(24, 'ovsecond@x.test',   array['caregiver','home_overseer']);
select pg_temp.mk(25, 'ovmixed@x.test',    array['home_overseer','executive_director']);

-- timecards: 12 rows across three homes, with money-ish and free-text columns filled so a masked column would be visible
insert into public.timecard (staff_id, facility_id, work_date, hours, status, pay_code, pay_days, notes, caregiver_note, dispute_note, submit_ip, entry_source)
select ('10000000-0000-0000-0000-0000000000' || lpad(g::text, 2, '0'))::uuid,
       (array['f0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-00000000000c'])[1 + g % 3]::uuid,
       date '2026-12-01' + (g % 5), 8 + (g % 3), (array['pending','approved','paid','rejected'])[1 + g % 4], 'regular', 1, 'note ' || g, 'cg note ' || g, 'dispute ' || g, '10.0.0.' || g, 'caregiver_self'
from generate_series(1, 12) g;
