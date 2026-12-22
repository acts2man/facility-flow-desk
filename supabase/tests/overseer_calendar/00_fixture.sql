-- Throwaway fixture for scripts/verify-overseer-calendar-sql.sh. Minimal copies of the live tables the calendar reads
-- (columns read live 2026-12-22). The overseer helpers that the migration CHANGES are the real ones, extracted by the script.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create function public.normalize_role(p text) returns text language sql immutable as $$ select lower(btrim(p)) $$;
create function public.effective_actor_uuid(p_uid uuid) returns uuid language sql stable as $$ select p_uid $$;

create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text,
  is_active boolean default true, exclude_from_task_assignment boolean default false);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text,
  additional_roles text[], created_at timestamptz default now());
create table public.facility (id uuid primary key, name text, home_number text, status text default 'active', facility_type text default 'main');
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid, created_at timestamptz default now());
create table public.user_facility_access_removal (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid, removed_at timestamptz default now());
create table public.overseer_cover (id uuid primary key default gen_random_uuid(), covered_user_id uuid, covering_user_id uuid,
  starts_on date, ends_on date, cancelled_at timestamptz);
create table public.room (id uuid primary key, facility_id uuid);
create table public.bed (id uuid primary key, room_id uuid);
create table public.resident (id uuid primary key, first_name text, last_name text, status text default 'active', is_soft_deleted boolean default false);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text default 'active');
create table public.resident_note (id uuid primary key default gen_random_uuid(), resident_id uuid, author_user_id uuid, body text,
  deleted_at timestamptz, created_at timestamptz default now());
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text, source_entity_type text,
  source_entity_id uuid, facility_id uuid, resident_id uuid, last_activity_at timestamptz, review_note text, closed_at timestamptz,
  constraint task_status_check check (status in ('pending','submitted','approved','rework','cancelled')),
  constraint task_source_check check (source in ('manual','auto','timecard_reject','system_alert')),
  constraint task_priority_check check (priority in ('low','normal','high')));
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text, to_status text,
  actor_id uuid, detail text, created_at timestamptz default now());
create table public.walkthrough (id uuid primary key default gen_random_uuid(), facility_id uuid, is_practice boolean default false, overseer_id uuid,
  week_start date, status text, arrival_at timestamptz, departure_at timestamptz, submitted_at timestamptz, arrival_photo_path text, departure_photo_path text);
create table public.walkthrough_visit (id uuid primary key default gen_random_uuid(), walkthrough_id uuid, overseer_id uuid, facility_id uuid,
  arrival_at timestamptz, departure_at timestamptz, arrival_photo_path text, departure_photo_path text, actual_minutes numeric, allowed_minutes numeric,
  over boolean, reason_code text, arrival_location_result text, departure_location_result text, excused_pause_microseconds bigint);
create table public.overseer_rule (key text primary key, value jsonb not null, note text, updated_at timestamptz default now(), updated_by uuid);
create table public.holidays (holiday_date date primary key, name text);
create table public.staff (id uuid primary key default gen_random_uuid(), contact_email text);
create table public.time_off (id uuid primary key default gen_random_uuid(), staff_id uuid, starts_on date, ends_on date, status text);
create table public.facility_licensing_visit (id uuid primary key default gen_random_uuid(), facility_id uuid, visit_date date, visit_type text,
  visit_agency text, time_began time, time_completed time, cited boolean);
create table public.resident_transportation (id uuid primary key default gen_random_uuid(), resident_id uuid, appointment_date date, appointment_time text,
  destination text, purpose text, appointment_category text, transport_type text, status text);
create table public.duty_done (duty text, facility_id uuid, week_start date);   -- stand-in for the three duty tables
alter table public.user_profile enable row level security;

-- stand-ins for live helpers the calendar READS (their own proofs live with their own migrations)
create function public.overseer__duty_due(p_duty text, p_week_start date) returns date language sql stable as
  $$ select p_week_start + case p_duty when 'walkthrough' then 0 when 'mar_check' then 1 else 4 end $$;
create function public.overseer__duty_submitted(p_duty text, p_facility uuid, p_week date) returns boolean language sql stable as
  $$ select exists (select 1 from public.duty_done d where d.duty = p_duty and d.facility_id = p_facility and d.week_start = p_week) $$;
create function public.overseer__duty_rule(p_key text) returns jsonb language sql stable as
  $$ select value from public.overseer_rule where key = p_key $$;
create function public.appointment_task_home(p_resident uuid) returns uuid language sql stable as $$
  select rm.facility_id from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where a.resident_id = p_resident and a.status = 'active' limit 1 $$;
create function public.weekly_birthday_rows(p_week_start date) returns table (llc_id text, llc_name text, llc_dba_name text, home_number text,
  resident_name text, birthday date, turning integer) language sql stable as $$
  select 'LLC-1', 'LLC', null, '12', 'Sally Brown', p_week_start + 2, 90 $$;
