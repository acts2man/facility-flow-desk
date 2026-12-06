-- Fixture for 20261204017000_past_due_timesheet_tasks (throwaway cluster only; never run against live).
--
-- Shapes follow the live columns the migration reads (db-baseline.json + the migrations that define them). The functions the generator
-- REUSES are NOT written here: scripts/verify-past-due-timesheet-tasks-sql.sh extracts the real ones (overseer__my_homes,
-- pay_period_outstanding_shifts, recurring_task_platform_owner, overseer_lock_applies) straight out of their migration files, so a
-- change to any of them is tested, not assumed. The one stand-in is normalize_role (not defined in any committed migration; it is a
-- live-only function): lower/trim, with the legacy care_home_director spelling folded to home_director.
--
-- Times are relative to now() so the suite passes on any day. Nothing here is real data: names are made up, emails are example.com.
create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
-- Supabase's auth.uid() reads either claim setting; both are honoured here so the test matches what the generator sets.
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case when lower(btrim(p)) = 'care_home_director' then 'home_director' else lower(btrim(p)) end
$$;

create table public.user_profile (
  id uuid primary key default gen_random_uuid(),
  email text not null, first_name text, last_name text, role text,
  is_active boolean default true, created_at timestamptz default now(),
  exclude_from_task_assignment boolean not null default false);

create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text not null, assigned_role text, additional_roles jsonb,
  care_home_id text, created_at timestamptz default now());

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, display_name text, home_number text, facility_type text, status text);

create table public.user_facility_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, user_email text, facility_id uuid, created_at timestamptz default now());

create table public.staff (id uuid primary key default gen_random_uuid(), first_name text, last_name text);

create table public.pay_period (
  id uuid primary key default gen_random_uuid(),
  period_start date not null, period_end date not null, status text not null default 'open', lock_at timestamptz);

create table public.schedule_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, service_date date not null,
  shift_start timestamptz not null, shift_end timestamptz not null, status text default 'scheduled');

create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null, facility_id uuid, work_date date not null,
  schedule_assignment_id uuid, created_at timestamptz not null default now());

create table public.task (
  id                    uuid primary key default gen_random_uuid(),
  task_type             text,
  due_date              date not null,
  completed_flag        boolean default false,
  status                text default 'pending',
  completed_datetime    timestamptz,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now(),
  title                 text not null,
  description           text,
  acceptance_criteria   text not null,
  assigned_to           uuid references public.user_profile(id),
  assigned_by           uuid references public.user_profile(id),
  reviewer_id           uuid references public.user_profile(id),
  priority              text default 'normal',
  source                text default 'manual',
  submitted_at          timestamptz,
  reviewed_at           timestamptz,
  review_note           text,
  escalated_to          uuid references public.user_profile(id),
  first_submitted_at    timestamptz,
  closed_at             timestamptz,
  last_activity_at      timestamptz,
  source_entity_type    text,
  source_entity_id      uuid,
  constraint task_status_check   check (status in ('pending','submitted','approved','rework','cancelled')),
  constraint task_priority_check check (priority in ('low','normal','high')),
  constraint task_source_check   check (source in ('manual','auto','timecard_reject','system_alert')));

create table public.task_event (
  id uuid primary key default gen_random_uuid(),
  task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());

create table public.system_alert (
  id uuid primary key default gen_random_uuid(),
  alert_type text, alert_domain text, severity text, assigned_to_user_id text,
  title text, description text, action_url text, context_key text,
  source_entity_type text, source_entity_id text, task_id uuid,
  triggered_by_action text, escalation_status text,
  resolved_at timestamptz, resolved_by text, created_at timestamptz default now());

-- Stand-in for the outbound mail log (communication_message). The generator must never write it.
create table public.communication_message (id uuid primary key default gen_random_uuid(), body text, created_at timestamptz default now());

-- Tripwire: ANY insert into system_alert or communication_message during the suite is a failure. The suite turns this on around the real runs.
create table public.tripwire (name text primary key, hits int not null default 0);
create or replace function public.tripwire_hit() returns trigger language plpgsql as $$
begin
  update public.tripwire set hits = hits + 1 where name = tg_table_name;
  return new;
end $$;
create trigger tw_system_alert after insert on public.system_alert for each row execute function public.tripwire_hit();
create trigger tw_communication_message after insert on public.communication_message for each row execute function public.tripwire_hit();
insert into public.tripwire (name) values ('system_alert'), ('communication_message');

-- The live BEFORE trigger on task (Rule 1 collapse + completed_* sync), as in the other task fixtures.
create or replace function public.task_sync_completed_flag() returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved'; new.submitted_at := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now()); new.reviewed_at := now(); new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' and new.completed_datetime is null then new.completed_datetime := now(); end if;
  new.updated_at := now();
  return new;
end $$;
create trigger trg_task_sync_completed_flag before insert or update on public.task for each row execute function public.task_sync_completed_flag();

-- ── people ──────────────────────────────────────────────────────────────────
-- Overseers: Kristine (2 past due: one in the open period, one in an earlier open period), Diana (1), Jackee (1), Lyenna (0),
-- Edgar (edge cases the screen and the database read differently), Tess (the test login: flagged out of task assignment),
-- Ivy (inactive login), Nora (no homes).
insert into public.user_profile (id, email, first_name, last_name, role, is_active, created_at, exclude_from_task_assignment) values
  ('a0000000-0000-0000-0000-000000000001', 'mgr@example.com',     'Pat',     'Owner',    'admin', true,  '2020-01-01', false),
  ('a0000000-0000-0000-0000-000000000011', 'kristine@example.com','Kristine','Overseer', 'user',  true,  '2021-01-01', false),
  ('a0000000-0000-0000-0000-000000000012', 'diana@example.com',   'Diana',   'Overseer', 'user',  true,  '2021-01-02', false),
  ('a0000000-0000-0000-0000-000000000013', 'jackee@example.com',  'Jackee',  'Overseer', 'user',  true,  '2021-01-03', false),
  ('a0000000-0000-0000-0000-000000000014', 'lyenna@example.com',  'Lyenna',  'Overseer', 'user',  true,  '2021-01-04', false),
  ('a0000000-0000-0000-0000-000000000015', 'edgar@example.com',   'Edgar',   'Overseer', 'user',  true,  '2021-01-05', false),
  ('a0000000-0000-0000-0000-000000000016', 'tess@example.com',    'Tess',    'Tester',   'user',  true,  '2021-01-06', true),
  ('a0000000-0000-0000-0000-000000000017', 'ivy@example.com',     'Ivy',     'Inactive', 'user',  false, '2021-01-07', false),
  ('a0000000-0000-0000-0000-000000000018', 'nora@example.com',    'Nora',    'Nohomes',  'user',  true,  '2021-01-08', false),
  ('a0000000-0000-0000-0000-000000000021', 'hank@example.com',    'Hank',    'Director', 'user',  true,  '2021-02-01', false),
  ('a0000000-0000-0000-0000-000000000022', 'eve@example.com',     'Eve',     'Exec',     'user',  true,  '2021-02-02', false),
  ('a0000000-0000-0000-0000-000000000023', 'cara@example.com',    'Cara',    'Caregiver','user',  true,  '2021-02-03', false);

insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('mgr@example.com',      'app_manager',        '[]'),
  ('kristine@example.com', 'home_overseer',      '[]'),
  ('diana@example.com',    'home_overseer',      '[]'),
  ('jackee@example.com',   'home_overseer',      '[]'),
  ('lyenna@example.com',   'home_overseer',      '[]'),
  ('edgar@example.com',    'home_overseer',      '[]'),
  ('tess@example.com',     'home_overseer',      '[]'),
  ('ivy@example.com',      'home_overseer',      '[]'),
  ('nora@example.com',     'home_overseer',      '[]'),
  ('hank@example.com',     'home_director',      '[]'),
  ('eve@example.com',      'executive_director', '[]'),
  ('cara@example.com',     'caregiver',          '[]');

-- ── homes ───────────────────────────────────────────────────────────────────
insert into public.facility (id, name, display_name, home_number, facility_type, status) values
  ('f0000000-0000-0000-0000-00000000000a', '#11 Alder House',   'Alder House',   '11', 'main',      'active'),
  ('f0000000-0000-0000-0000-00000000000b', '#12 Birch House',   'Birch House',   '12', 'main',      'active'),
  ('f0000000-0000-0000-0000-00000000000c', '#21 Cedar House',   'Cedar House',   '21', 'main',      'active'),
  ('f0000000-0000-0000-0000-00000000000d', '#31 Dogwood House', 'Dogwood House', '31', 'main',      'active'),
  ('f0000000-0000-0000-0000-00000000000e', '#41 Elm House',     'Elm House',     '41', 'main',      'active'),
  ('f0000000-0000-0000-0000-00000000000f', '#51 Fir House',     'Fir House',     '51', 'main',      'active'),
  ('f0000000-0000-0000-0000-000000000010', '#52 Gum House',     'Gum House',     '52', 'main',      'active'),
  ('f0000000-0000-0000-0000-000000000011', '#61 Holly House',   'Holly House',   '61', 'main',      'active'),
  ('f0000000-0000-0000-0000-000000000012', '#71 Ivy Lease',     'Ivy Lease',     '71', 'bed_lease', 'active'),
  ('f0000000-0000-0000-0000-000000000013', '#72 Juniper House', 'Juniper House', '72', 'main',      'inactive'),
  ('f0000000-0000-0000-0000-000000000014', '#81 Kauri House',   'Kauri House',   '81', 'main',      'active');

insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('a0000000-0000-0000-0000-000000000011', 'kristine@example.com', 'f0000000-0000-0000-0000-00000000000a'),
  ('a0000000-0000-0000-0000-000000000011', 'kristine@example.com', 'f0000000-0000-0000-0000-00000000000b'),
  ('a0000000-0000-0000-0000-000000000012', 'diana@example.com',    'f0000000-0000-0000-0000-00000000000c'),
  ('a0000000-0000-0000-0000-000000000013', 'jackee@example.com',   'f0000000-0000-0000-0000-00000000000d'),
  ('a0000000-0000-0000-0000-000000000014', 'lyenna@example.com',   'f0000000-0000-0000-0000-00000000000e'),
  ('a0000000-0000-0000-0000-000000000015', 'edgar@example.com',    'f0000000-0000-0000-0000-00000000000f'),
  -- the test login's home, a lease home and an inactive home (the last two are not "her homes": overseer__my_homes() needs main + active)
  ('a0000000-0000-0000-0000-000000000016', 'tess@example.com',     'f0000000-0000-0000-0000-000000000010'),
  ('a0000000-0000-0000-0000-000000000011', 'kristine@example.com', 'f0000000-0000-0000-0000-000000000012'),
  ('a0000000-0000-0000-0000-000000000011', 'kristine@example.com', 'f0000000-0000-0000-0000-000000000013'),
  ('a0000000-0000-0000-0000-000000000017', 'ivy@example.com',      'f0000000-0000-0000-0000-000000000014'),
  -- a home director with access to Kristine's home: still not an overseer, gets nothing
  ('a0000000-0000-0000-0000-000000000021', 'hank@example.com',     'f0000000-0000-0000-0000-00000000000a');

-- ── pay periods ─────────────────────────────────────────────────────────────
-- today in Pacific, the way the generator derives it.
create or replace function public.t_today() returns date language sql stable as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

insert into public.pay_period (id, period_start, period_end, status, lock_at) values
  ('b0000000-0000-0000-0000-000000000001', public.t_today() - 6,  public.t_today() + 7,  'open',   now() + interval '10 days'),
  ('b0000000-0000-0000-0000-000000000002', public.t_today() - 20, public.t_today() - 7,  'open',   now() + interval '2 days'),
  ('b0000000-0000-0000-0000-000000000003', public.t_today() - 34, public.t_today() - 21, 'locked', now() - interval '10 days');

-- ── caregivers ──────────────────────────────────────────────────────────────
insert into public.staff (id, first_name, last_name) values
  ('c0000000-0000-0000-0000-000000000001', 'Amara',  'Okafor'),
  ('c0000000-0000-0000-0000-000000000002', 'Benito', 'Silva'),
  ('c0000000-0000-0000-0000-000000000003', 'Chen',   'Wei'),
  ('c0000000-0000-0000-0000-000000000004', 'Dalia',  'Haddad'),
  ('c0000000-0000-0000-0000-000000000005', 'Esi',    'Mensah'),
  ('c0000000-0000-0000-0000-000000000006', 'Farid',  'Karimi'),
  ('c0000000-0000-0000-0000-000000000007', 'Gita',   'Rao'),
  ('c0000000-0000-0000-0000-000000000008', 'Hiro',   'Tanaka'),
  ('c0000000-0000-0000-0000-000000000009', 'Ines',   'Duarte'),
  ('c0000000-0000-0000-0000-00000000000a', 'Jomo',   'Kamau'),
  ('c0000000-0000-0000-0000-00000000000b', 'Kaya',   'Yilmaz'),
  ('c0000000-0000-0000-0000-00000000000c', 'Lena',   'Novak');

-- ── shifts ──────────────────────────────────────────────────────────────────
-- A shift that ended `end_ago` ago: service_date is its start day in Pacific, 24h shift (live-in style: 07:00 -> 06:59 next day).
create or replace function public.t_shift(p_id uuid, p_staff uuid, p_fac uuid, p_end_ago interval, p_status text default 'scheduled')
returns void language plpgsql as $$
declare v_end timestamptz := now() - p_end_ago;
begin
  insert into public.schedule_assignment (id, staff_id, facility_id, service_date, shift_start, shift_end, status)
  values (p_id, p_staff, p_fac, ((v_end - interval '24 hours') at time zone 'America/Los_Angeles')::date, v_end - interval '24 hours', v_end, p_status);
end $$;

-- Kristine (homes A, B)
select public.t_shift('d0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', interval '2 days');  -- K1 past due, current period
select public.t_shift('d0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002', 'f0000000-0000-0000-0000-00000000000b', interval '10 days'); -- K2 past due, earlier OPEN period
select public.t_shift('d0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-00000000000a', interval '3 days');  -- K3 has a timecard
select public.t_shift('d0000000-0000-0000-0000-000000000004', 'c0000000-0000-0000-0000-000000000004', 'f0000000-0000-0000-0000-00000000000a', interval '-5 hours'); -- K4 still in progress
-- Diana (home C), Jackee (home D)
select public.t_shift('d0000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-000000000005', 'f0000000-0000-0000-0000-00000000000c', interval '1 day');   -- D1
select public.t_shift('d0000000-0000-0000-0000-000000000006', 'c0000000-0000-0000-0000-000000000006', 'f0000000-0000-0000-0000-00000000000d', interval '4 days');  -- J1
-- Lyenna (home E): nothing past due (one covered, one running)
select public.t_shift('d0000000-0000-0000-0000-000000000007', 'c0000000-0000-0000-0000-000000000007', 'f0000000-0000-0000-0000-00000000000e', interval '2 days');  -- L1 has a timecard
select public.t_shift('d0000000-0000-0000-0000-000000000008', 'c0000000-0000-0000-0000-000000000008', 'f0000000-0000-0000-0000-00000000000e', interval '-3 hours'); -- L2 running
-- Edgar (home F): the cases the screen and the database read differently
select public.t_shift('d0000000-0000-0000-0000-000000000011', 'c0000000-0000-0000-0000-000000000009', 'f0000000-0000-0000-0000-00000000000f', interval '2 days', 'canceled');   -- E1 other spelling of cancelled
select public.t_shift('d0000000-0000-0000-0000-000000000012', 'c0000000-0000-0000-0000-00000000000a', 'f0000000-0000-0000-0000-00000000000f', interval '2 days', 'cancelled');  -- E2 cancelled
select public.t_shift('d0000000-0000-0000-0000-000000000013', 'c0000000-0000-0000-0000-00000000000b', 'f0000000-0000-0000-0000-00000000000f', interval '3 days');             -- E3 timecard exists but at ANOTHER home
select public.t_shift('d0000000-0000-0000-0000-000000000014', null,                                   'f0000000-0000-0000-0000-00000000000f', interval '3 days');             -- E4 no caregiver on the shift
select public.t_shift('d0000000-0000-0000-0000-000000000015', 'c0000000-0000-0000-0000-00000000000c', 'f0000000-0000-0000-0000-00000000000f', interval '4 days');             -- E5 timecard names this shift but is dated another day
select public.t_shift('d0000000-0000-0000-0000-000000000016', 'c0000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000f', interval '5 days');             -- E6 plain past due, both agree
-- Edgar's shift in a LOCKED period: out of scope for the generator (locked periods cannot take a timesheet any more)
insert into public.schedule_assignment (id, staff_id, facility_id, service_date, shift_start, shift_end, status) values
  ('d0000000-0000-0000-0000-000000000017', 'c0000000-0000-0000-0000-000000000002', 'f0000000-0000-0000-0000-00000000000f',
   public.t_today() - 25, now() - interval '25 days', now() - interval '24 days', 'scheduled');
-- The test login's home, a lease home, an inactive home and Ivy's home: each has a past-due shift that must reach nobody
select public.t_shift('d0000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-000000000010', interval '2 days'); -- T1 test login's home
select public.t_shift('d0000000-0000-0000-0000-000000000022', 'c0000000-0000-0000-0000-000000000004', 'f0000000-0000-0000-0000-000000000012', interval '2 days'); -- lease home
select public.t_shift('d0000000-0000-0000-0000-000000000023', 'c0000000-0000-0000-0000-000000000005', 'f0000000-0000-0000-0000-000000000013', interval '2 days'); -- inactive home
select public.t_shift('d0000000-0000-0000-0000-000000000024', 'c0000000-0000-0000-0000-000000000006', 'f0000000-0000-0000-0000-000000000014', interval '2 days'); -- Ivy's home

-- Timecards. K3, L1: ordinary cover. E3: same caregiver and date, a different home. E5: linked to the shift by id, dated another day.
insert into public.timecard (staff_id, facility_id, work_date, schedule_assignment_id)
select sa.staff_id, sa.facility_id, sa.service_date, sa.id from public.schedule_assignment sa
 where sa.id in ('d0000000-0000-0000-0000-000000000003', 'd0000000-0000-0000-0000-000000000007');
insert into public.timecard (staff_id, facility_id, work_date, schedule_assignment_id)
select sa.staff_id, 'f0000000-0000-0000-0000-000000000010', sa.service_date, null from public.schedule_assignment sa
 where sa.id = 'd0000000-0000-0000-0000-000000000013';
insert into public.timecard (staff_id, facility_id, work_date, schedule_assignment_id)
select sa.staff_id, sa.facility_id, sa.service_date - 1, sa.id from public.schedule_assignment sa
 where sa.id = 'd0000000-0000-0000-0000-000000000015';

grant usage on schema public to authenticated;
