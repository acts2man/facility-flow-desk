-- Minimum real schema for the TKT-01067 proof, on a throwaway cluster. The base tables predate the migration ledger (83
-- of 245 live tables have no CREATE TABLE in any committed file), so they are built here with the columns the three real
-- migrations under test actually read. The REAL reactivate_resident and the REAL find_possible_duplicate_people are then
-- applied from their committed migrations - this proof does not stub either of them.
-- Supabase's client roles, which the committed migrations grant to.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create extension if not exists pg_trgm;
create extension if not exists fuzzystrmatch;
create extension if not exists unaccent;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
-- The signed-in user, switched per test.
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.user_profile (
  id uuid primary key, email text, display_name text, full_name text, first_name text, last_name text, is_active boolean default true, is_admin boolean default false,
  role text, department text, departments text[]);

create table public.facility (
  id uuid primary key default gen_random_uuid(), name text, llc_id text, home_number int,
  facility_type text default 'main', is_active boolean default true);

create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid, room_number text, room_type text);
create table public.bed  (id uuid primary key default gen_random_uuid(), room_id uuid, bed_label text, status text default 'vacant');

create table public.resident (
  id uuid primary key default gen_random_uuid(), first_name text, last_name text, date_of_birth date, gender text,
  status text, move_in_date date, discharge_date date, placement_type text,
  assigned_facility_id uuid, assigned_room_id uuid, assigned_bed_id uuid, llc_id text,
  source_lead_id uuid, resident_match_key text, is_soft_deleted boolean default false,
  do_not_readmit boolean default false, do_not_readmit_reason text,
  duplicate_override_reason text, duplicate_override_matches jsonb, duplicate_override_by uuid, duplicate_override_at timestamptz,
  created_at timestamptz default now());

create table public.resident_stay (
  id uuid primary key default gen_random_uuid(), resident_id uuid, stay_number int, move_in_date date,
  move_in_time time, discharge_date date, facility_id uuid, llc_id text, placement_type text,
  is_current boolean default true, created_by uuid, notes text);

create table public.assignment (
  id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid,
  start_date date, end_date date, status text, created_at timestamptz default now());

create table public.billing_profile (
  id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, payer_name text,
  rate_type text, rate_amount numeric, status text, billing_active boolean, recurring_enabled boolean,
  recurring_frequency text, start_date date, end_date date, next_invoice_date date, is_primary boolean,
  billing_setup_complete boolean, hold_services boolean, is_soft_deleted boolean default false);

create table public.accounting_invoice (
  id uuid primary key default gen_random_uuid(), resident_id uuid, billing_profile_id uuid,
  period_start date, period_end date, status text, balance numeric, total numeric);

create table public.lead (
  id uuid primary key default gen_random_uuid(), first_name text, last_name text, date_of_birth date,
  status text default 'lead', notes text, converted_resident_id uuid,
  stage_entered_at timestamptz, last_activity_at timestamptz, snooze_until date,
  duplicate_override_reason text, duplicate_override_matches jsonb, duplicate_override_by uuid, duplicate_override_at timestamptz,
  created_at timestamptz default now());

create table public.lead_event (
  id uuid primary key default gen_random_uuid(), lead_id uuid not null, event_type text not null,
  from_stage text, to_stage text, reason_code text, detail text,
  severity text check (severity = any (array['info','watch','high'])),
  actor_user_id text, actor_role text, occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now());

create table public.resident_note (
  id uuid primary key default gen_random_uuid(), resident_id uuid, note_type text, content text,
  created_by uuid, created_at timestamptz default now());

-- Live helper (migration 20261110013500): maps the owner's id to the Executive Director seat, passes everything else
-- through. Its own migration self-checks against functions absent here, so the identity behaviour is provided directly.
create or replace function public.effective_actor_uuid(p_uid uuid default null) returns uuid
language sql stable as $$ select coalesce(p_uid, auth.uid()) $$;

create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(), entity_type text, entity_id uuid, action text,
  old_values jsonb, new_values jsonb, actor_id uuid, actor_email text, created_at timestamptz default now());
