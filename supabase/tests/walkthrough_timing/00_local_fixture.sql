-- Throwaway-Postgres fixture for the walkthrough timing report: the SHAPE of live (column names and types as read from
-- information_schema on 2026-12-30; no rows copied) plus the live bodies of the helpers the report calls. Used only by
-- scripts/verify-walkthrough-timing-sql.sh. Nothing here touches live.

do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(coalesce(current_setting('request.jwt.claims', true), '{}')::json ->> 'sub', '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase hands every new function in public to anon, authenticated and service_role by default; so does the fixture,
-- which is what makes the migration's own revoke lines testable.
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;

create table public.facility (
  id uuid not null default gen_random_uuid() primary key, name text not null, address text, phone text, capacity integer,
  care_home_license_number text, administrator_name text, administrator_contact text, llc_id text not null, billing_entity_id uuid,
  home_number text, status text not null default 'active', created_at timestamptz default now(), updated_at timestamptz default now(),
  legacy_base44_id text, image_url text, facility_type text not null default 'main', break_count smallint not null default 2,
  display_name text, licensee_staff_id uuid, licensee_admin_id uuid, licensee_name text);

create table public.functional_assignment (
  id uuid not null default gen_random_uuid() primary key, user_email text not null, assigned_role text,
  additional_roles jsonb default '[]'::jsonb, care_home_id text default '', created_at timestamptz default now(), updated_at timestamptz default now());

create table public.overseer_rule (key text not null primary key, value jsonb not null, note text,
  updated_at timestamptz not null default now(), updated_by uuid);

create table public.user_profile (
  id uuid not null primary key, email text not null, first_name text, last_name text, role text default 'staff', profile_photo_url text,
  is_active boolean default true, created_at timestamptz default now(), updated_at timestamptz default now(), is_admin boolean default false,
  display_name text, departments jsonb default '[]'::jsonb, department text, inbox_email text, tab_access jsonb default '[]'::jsonb,
  approval_status text default 'approved', approved_by text, approved_at timestamptz, denial_reason text, ssn_pin_hash text,
  ssn_pin_attempts integer default 0, ssn_pin_locked_until timestamptz, email_signature text, mfa_required boolean not null default true,
  theme text, exclude_from_task_assignment boolean not null default false);

create table public.task (id uuid not null default gen_random_uuid() primary key, title text);

create table public.walkthrough (
  id uuid not null default gen_random_uuid() primary key, facility_id uuid references public.facility(id), is_practice boolean not null default false,
  overseer_id uuid not null references public.user_profile(id), client_key uuid not null, walkthrough_date date not null, week_start date not null,
  status text not null default 'draft' check (status in ('draft','submitted','cancelled')), arrival_at timestamptz, arrival_photo_path text,
  departure_at timestamptz, departure_photo_path text, submitted_at timestamptz, created_at timestamptz not null default now(),
  caregiver_extras jsonb,
  constraint walkthrough_practice_ck check ((is_practice and facility_id is null) or (not is_practice and facility_id is not null)));

-- live: practice visits have facility_id null in walkthrough, but walkthrough_visit.facility_id is NOT NULL; the report
-- joins facility with LEFT JOIN anyway, so a missing home can never drop or duplicate a row.
create table public.walkthrough_visit (
  id uuid not null default gen_random_uuid() primary key, walkthrough_id uuid not null unique references public.walkthrough(id) on delete cascade,
  overseer_id uuid not null, facility_id uuid not null references public.facility(id), arrival_at timestamptz not null, arrival_photo_path text,
  departure_at timestamptz, departure_photo_path text, home_count integer not null check (home_count >= 1), allowed_minutes numeric not null,
  grace_minutes numeric not null check (grace_minutes >= 0), enforce boolean not null, elapsed_microseconds bigint, actual_minutes numeric,
  over boolean, reason_code text, reason_text text, late_checkout boolean not null default false, minutes_reliable boolean not null default true,
  arrival_skipped boolean not null default false, arrival_skip_reason text, departure_skipped boolean not null default false,
  departure_skip_reason text, arrival_location_result text, arrival_lat numeric, arrival_lng numeric, arrival_accuracy_m numeric,
  arrival_location_at timestamptz, departure_location_result text, departure_lat numeric, departure_lng numeric, departure_accuracy_m numeric,
  departure_location_at timestamptz, created_at timestamptz not null default now(),
  wall_microseconds bigint, excused_pause_microseconds bigint, stopped_microseconds bigint);

create table public.overseer_visit_step (
  step_no integer primary key check (step_no between 1 and 5), key text not null unique, title text not null, hint_text text not null, sort integer not null);

create table public.walkthrough_visit_step (
  visit_id uuid not null references public.walkthrough_visit(id) on delete cascade, step_no integer not null check (step_no between 1 and 5),
  started_at timestamptz, ended_at timestamptz, client_started_at timestamptz, client_ended_at timestamptz,
  started_synced_late boolean not null default false, ended_synced_late boolean not null default false, primary key (visit_id, step_no));

create table public.walkthrough_visit_interruption (
  id uuid primary key default gen_random_uuid(), visit_id uuid not null references public.walkthrough_visit(id) on delete cascade,
  walkthrough_id uuid not null references public.walkthrough(id) on delete cascade, kind text not null check (kind in ('pause','stop')),
  reason_code text not null, reason_text text not null, started_at timestamptz not null default now(), ended_at timestamptz,
  start_photo_path text, start_skip_reason text, end_photo_path text, end_skip_reason text, created_by uuid not null, ended_by uuid,
  makeup_task_id uuid references public.task(id) on delete set null, created_at timestamptz not null default now());

-- as on live: these tables grant nothing to clients, so only definer functions can read them
alter table public.walkthrough enable row level security;
alter table public.walkthrough_visit enable row level security;
alter table public.walkthrough_visit_step enable row level security;
alter table public.walkthrough_visit_interruption enable row level security;
alter table public.overseer_visit_step enable row level security;
alter table public.overseer_rule enable row level security;
revoke all on public.walkthrough, public.walkthrough_visit, public.walkthrough_visit_step, public.walkthrough_visit_interruption,
  public.overseer_visit_step, public.overseer_rule from public, anon, authenticated;

-- live helper bodies, verbatim
CREATE OR REPLACE FUNCTION public.normalize_role(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $function$
  select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end;
$function$;
CREATE OR REPLACE FUNCTION public.overseer__week_start(d date) RETURNS date LANGUAGE sql IMMUTABLE AS $function$ select d - (extract(isodow from d)::int - 1) $function$;
CREATE OR REPLACE FUNCTION public.walkthrough_visit__enforce() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  select coalesce((select r.value #>> '{}' from public.overseer_rule r where r.key = 'page_open.visit_guide') = 'true', false)
$function$;
create or replace function public.overseer_accountability__overseers()
returns table (id uuid, name text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select up.id,
         coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email)
  from public.user_profile up
  where up.is_active
    and up.id <> '9951dc70-566d-4dca-af54-24f110540de3'::uuid          -- the pilot test login: never listed
    and exists (select 1 from public.functional_assignment fa
                where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;
revoke all on function public.overseer_accountability__overseers() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__enforce() from public, anon, authenticated;

insert into public.overseer_rule (key, value, note, updated_at) values
  ('page_open.visit_guide', '"true"', 'Page switch: the guided visit.', now() - interval '20 days');
insert into public.overseer_visit_step (step_no, key, title, hint_text, sort) values
  (1, 'greeting', 'Greeting', 'h', 1), (2, 'walkthrough', 'Walkthrough', 'h', 2), (3, 'caregiver_huddle', 'Caregiver huddle', 'h', 3),
  (4, 'encourage_and_train', 'Encourage and train', 'h', 4), (5, 'write_and_send', 'Write it down and send it', 'h', 5);
