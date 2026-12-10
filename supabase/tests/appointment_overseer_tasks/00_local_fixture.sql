-- Throwaway-cluster fixture for the appointment-task proof (scripts/verify-appointment-overseer-tasks-sql.sh).
-- It mimics ONLY the live shapes the migration and the proof touch, with Supabase's three roles and its default
-- "grant everything on new objects" privileges. The functions the engine depends on are NOT retyped here: the verify
-- script cuts the REAL committed definitions out of their own migrations (extract_fn.py), so a change to any of them
-- is tested rather than assumed. Two live-only functions (no committed migration defines them) are in
-- 01c_live_only_functions.sql.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

-- ── people ──────────────────────────────────────────────────────────────────
create table public.user_profile (
  id uuid primary key default gen_random_uuid(), email text, role text default 'user',
  is_admin boolean default false, is_active boolean not null default true,
  exclude_from_task_assignment boolean not null default false, created_at timestamptz default now());
create table public.functional_assignment (
  user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb, care_home_id uuid);
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.user_coverage (covering_user_id uuid, covered_user_id uuid, starts_on date, ends_on date);

-- ── homes and placement ─────────────────────────────────────────────────────
create table public.facility (
  id uuid primary key default gen_random_uuid(), name text, display_name text, home_number text,
  facility_type text default 'main', status text default 'active', llc_id text);
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid, room_type text);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid, status text default 'vacant');
create table public.resident (
  id uuid primary key default gen_random_uuid(), first_name text, last_name text,
  status text default 'active', is_soft_deleted boolean default false, assigned_facility_id uuid, llc_id text);
create table public.assignment (
  id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid,
  start_date date, end_date date, status text default 'active');

-- ── the appointment (only the columns the engine reads; the live table has 59) ──
create table public.resident_transportation (
  id uuid primary key default gen_random_uuid(), resident_id uuid,
  appointment_date date, appointment_time text, destination text, purpose text, notes text,
  pcp_appointment_note text, status text default 'scheduled',
  transport_type text not null default 'motivecare', appointment_category text,
  created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.resident_transportation enable row level security;
create policy authenticated_all on public.resident_transportation for all to authenticated using (true) with check (true);

-- ── tasks ───────────────────────────────────────────────────────────────────
create table public.task (
  id uuid primary key default gen_random_uuid(),
  task_type text, title text, description text, acceptance_criteria text,
  due_date date, original_due_date date, priority text default 'normal',
  status text default 'pending', source text default 'manual',
  assigned_to uuid, assigned_by uuid, reviewer_id uuid, requested_approver_id uuid, escalated_to uuid,
  resident_id uuid, facility_id uuid, care_home_id uuid,
  source_entity_type text, source_entity_id uuid,
  submitted_at timestamptz, first_submitted_at timestamptz, reviewed_at timestamptz, closed_at timestamptz,
  review_note text, rework_count int default 0, reminder_stage text, last_reminder_at timestamptz,
  escalated_at timestamptz, last_activity_at timestamptz, completed_flag boolean default false,
  completed_datetime timestamptz, completed_by text, approval_category text, approval_amount numeric,
  created_by_user_id uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
  -- read by the live trigger task_sync_completed_flag (rules 2 and 3); never set by this engine
  error_closed_by uuid, verification_outcome text,
  constraint task_status_check check (status = any (array['pending','submitted','approved','rework','cancelled'])),
  constraint task_priority_check check (priority = any (array['low','normal','high'])),
  constraint task_source_check check (source = any (array['manual','auto','timecard_reject','system_alert'])));
create table public.task_event (
  id uuid primary key default gen_random_uuid(), task_id uuid, event text,
  from_status text, to_status text, actor_id uuid, detail text, created_at timestamptz default now());

-- Live's task policies, narrowed to the branches this proof exercises (the legal / permit / licensing branches and the
-- overseer-delete branch are not part of this change and are left out of the fixture).
alter table public.task enable row level security;
-- the three task policies are in 03_task_policies.sql: they call can_see_task, which 01c loads.
alter table public.task_event enable row level security;
create policy task_event_insert on public.task_event for insert to authenticated with check (true);
create policy task_event_select on public.task_event for select to authenticated using (true);

-- ── the overseer rule table: RLS on, no policy, no client grant (as live) ───
create table public.overseer_rule (
  key text primary key, value jsonb not null, note text,
  updated_at timestamptz default now(), updated_by uuid);
alter table public.overseer_rule enable row level security;
revoke all on public.overseer_rule from anon, authenticated;

-- ── things the proof counts to show they are NOT written ────────────────────
create table public.system_alert (
  id uuid primary key default gen_random_uuid(), alert_domain text, alert_type text, severity text,
  title text, description text, context_key text, task_id uuid, resolved_at timestamptz,
  triggered_at timestamptz default now(), promotable boolean default true);
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), total numeric);
create table public.accounting_payment (id uuid primary key default gen_random_uuid(), amount numeric);
create table public.contractor_payment (id uuid primary key default gen_random_uuid(), amount numeric);
create table public.check_register (id uuid primary key default gen_random_uuid(), amount numeric);

-- ── live-only trivia the engine's dependencies need ─────────────────────────
-- public.normalize_role exists in NO committed migration (read from live 2026-12-10; one of the 83 live tables/objects
-- with no CREATE in the repo). Its body is reproduced here exactly.
create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$$;
create or replace function public.overseer__role() returns text language sql stable security definer as $$
  select public.normalize_role(fa.assigned_role)
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = auth.uid()
   order by fa.assigned_role
   limit 1
$$;
create or replace function public.overseer__is_overseer() returns boolean language sql stable security definer as $$
  select coalesce(public.overseer__role() = 'home_overseer', false)
$$;

-- ── seats and homes ─────────────────────────────────────────────────────────
-- h1: one overseer (Ada).  h2: one overseer (Bea).  h3: NO overseer.  h4: TWO overseers (Ada and Bea).
-- h5: home number '5', the pilot test home, one overseer.  h6: a 'bed_lease' home, one overseer.
insert into public.user_profile (id, email, role, is_active, exclude_from_task_assignment, created_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'ada@x.test',      'user',  true,  false, now() - interval '5 day'),
  ('00000000-0000-0000-0000-0000000000b1', 'bea@x.test',      'user',  true,  false, now() - interval '4 day'),
  ('00000000-0000-0000-0000-0000000000c1', 'cleo@x.test',     'user',  false, false, now() - interval '3 day'),
  ('00000000-0000-0000-0000-0000000000d1', 'dot@x.test',      'user',  true,  true,  now() - interval '2 day'),
  ('00000000-0000-0000-0000-0000000000e1', 'owner@x.test',    'admin', true,  false, now() - interval '9 day'),
  ('00000000-0000-0000-0000-0000000000f1', 'caregiver@x.test','user',  true,  false, now() - interval '1 day');
insert into public.functional_assignment (user_email, assigned_role) values
  ('ada@x.test',       'home_overseer'),
  ('bea@x.test',       'home_overseer'),
  ('cleo@x.test',      'home_overseer'),   -- inactive login
  ('dot@x.test',       'home_overseer'),   -- excluded from task assignment
  ('owner@x.test',     'app_manager'),
  ('caregiver@x.test', 'caregiver');

insert into public.facility (id, name, home_number, facility_type, status) values
  ('10000000-0000-0000-0000-000000000001', '#11 One Home',       '11', 'main',      'active'),
  ('10000000-0000-0000-0000-000000000002', '#12 Two Home',       '12', 'main',      'active'),
  ('10000000-0000-0000-0000-000000000003', '#13 No Overseer',    '13', 'main',      'active'),
  ('10000000-0000-0000-0000-000000000004', '#14 Two Overseers',  '14', 'main',      'active'),
  ('10000000-0000-0000-0000-000000000005', '#5 Tester',          '5',  'main',      'active'),
  ('10000000-0000-0000-0000-000000000006', '#16 Bed Lease',      '16', 'bed_lease', 'active');

insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'ada@x.test', '10000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-0000000000b1', 'bea@x.test', '10000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-0000000000a1', 'ada@x.test', '10000000-0000-0000-0000-000000000004'),
  ('00000000-0000-0000-0000-0000000000b1', 'bea@x.test', '10000000-0000-0000-0000-000000000004'),
  ('00000000-0000-0000-0000-0000000000a1', 'ada@x.test', '10000000-0000-0000-0000-000000000005'),
  ('00000000-0000-0000-0000-0000000000a1', 'ada@x.test', '10000000-0000-0000-0000-000000000006'),
  ('00000000-0000-0000-0000-0000000000c1', 'cleo@x.test','10000000-0000-0000-0000-000000000003'),  -- inactive: h3 still has nobody
  ('00000000-0000-0000-0000-0000000000d1', 'dot@x.test', '10000000-0000-0000-0000-000000000003');  -- excluded: h3 still has nobody

-- one room + one bed per home, and one resident placed in each
insert into public.room (id, facility_id) select
  ('20000000-0000-0000-0000-00000000000' || right(f.home_number, 1))::uuid, f.id from public.facility f;
insert into public.bed (id, room_id) select
  ('30000000-0000-0000-0000-00000000000' || right(r.id::text, 1))::uuid, r.id from public.room r;

insert into public.resident (id, first_name, last_name) values
  ('40000000-0000-0000-0000-000000000001', 'Rosa',  'Alvarez'),
  ('40000000-0000-0000-0000-000000000002', 'Ben',   'Carter'),
  ('40000000-0000-0000-0000-000000000003', 'Cora',  'Diaz'),
  ('40000000-0000-0000-0000-000000000004', 'Dan',   'Evans'),
  ('40000000-0000-0000-0000-000000000005', 'Elsa',  'Fox'),
  ('40000000-0000-0000-0000-000000000006', 'Fred',  'Gray'),
  ('40000000-0000-0000-0000-000000000007', 'Gina',  'Hall');   -- not placed anywhere

insert into public.assignment (resident_id, bed_id, start_date, status)
select ('40000000-0000-0000-0000-00000000000' || right(f.home_number, 1))::uuid, b.id, current_date - 100, 'active'
  from public.facility f
  join public.room r on r.facility_id = f.id
  join public.bed b on b.room_id = r.id
 where f.home_number in ('11', '12', '13', '14', '5', '16');
