-- Throwaway-cluster fixture ONLY (supabase/tests/mar_check/run_local.sh). Never run this against live.
-- It stands in for what the MAR check migration reads. The Slice 1 helpers and the Slice 1 task guard are NOT written here:
-- the runner extracts their real text from the Slice 1 migration, so the proof runs against the real definitions.
\set ON_ERROR_STOP on
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', ''))::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, is_active boolean default true,
  role text, tab_access jsonb default '[]'::jsonb, created_at timestamptz not null default now());
create table public.functional_assignment (user_email text, assigned_role text, created_at timestamptz not null default now());
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create or replace function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, llc_id text not null, home_number text, facility_type text, status text not null default 'active' check (status in ('active','inactive')));
insert into public.facility (name, llc_id, home_number, facility_type) values ('#31 Test Home One', 'LLC-T', '31', 'main'), ('#32 Test Home Two', 'LLC-T', '32', 'main');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid not null, room_number text not null);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid not null, bed_label text not null);
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null, date_of_birth date not null, resident_match_key text not null, status text not null default 'new' check (status in ('new','placed','hospitalized','er','discharged','voluntary_left','evicted','deceased','archived','active','pending')), is_soft_deleted boolean default false);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null, bed_id uuid not null, start_date date not null, end_date date, status text not null default 'active' check (status in ('active','reserved','hold','completed')));
create table public.resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid not null, hold_start timestamptz not null, status text not null default 'active' check (status in ('active','returned','closed')),
  hold_reason text check (hold_reason in ('emergency_room','admitted_hospital','discharged_snf','awol_elopement','signed_out_self','returned','other')));
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.holidays (holiday_date date primary key);
insert into public.holidays values (date '2026-12-25'), (date '2027-01-01');
create table public.overseer_practice_access (user_id uuid primary key, added_by uuid, added_at timestamptz not null default now());
create table public.overseer_portal_settings (key text primary key, value text not null, updated_at timestamptz not null default now(), updated_by uuid);
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, title text, description text, acceptance_criteria text,
  due_date date, assigned_to uuid, assigned_by uuid, reviewer_id uuid, priority text, source text, status text, facility_id uuid,
  source_entity_id text, created_at timestamptz not null default now());
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, to_status text, actor_id uuid, detail text,
  created_at timestamptz not null default now());
-- the live alert table, reduced to the columns the MAR check writes, with the same partial unique index the walkthrough relies on
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_role text,
  notify_roles text[], assigned_to_user_id text, facility_id uuid, triggered_at timestamptz, resolved_at timestamptz, context_key text,
  title text, description text, source_entity_type text, source_entity_id text);
create unique index system_alert_context_key_open on public.system_alert (context_key) where resolved_at is null;
-- S1 owns this table (contract section 2). Only the two rules S7 reads are seeded here.
create table public.overseer_rule (key text primary key, value jsonb not null, note text, updated_at timestamptz default now(), updated_by uuid);
insert into public.overseer_rule (key, value) values
  ('rhythm.mar_check', '{"weekday":3,"window_start_weekday":2,"holiday_shift":"next","late1":1,"late2":2}'),
  ('mar_check_first_week', '"2026-12-07"');
-- eight active logins to borrow
insert into public.user_profile (email) select 'user' || g || '@test.invalid' from generate_series(1, 8) g;
