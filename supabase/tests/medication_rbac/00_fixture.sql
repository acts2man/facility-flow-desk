-- Medication RBAC proof, LOCAL ONLY (throwaway cluster, never run on live): a stand-in for the parts of production the proof reads.
-- Table shapes come from what was READ on live (2026-12-02): medication / medication_log columns, nullability and defaults, the single
-- open policy authenticated_all, RLS on and not forced, DELETE/INSERT/SELECT/UPDATE granted to authenticated and nothing to anon.
-- The other tables are stubs with only the columns the overseer migrations 2 and 3 touch. normalize_role is NOT used by this proof's SQL.
do $r$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $r$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif((nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'sub', '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text not null, role text, is_active boolean);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text not null, assigned_role text, additional_roles jsonb, created_at timestamptz default now());
create table public.facility (id uuid primary key, facility_type text, status text, home_number text);
create table public.room (id uuid primary key, facility_id uuid);
create table public.bed (id uuid primary key, room_id uuid);
create table public.resident (id uuid primary key, status text, is_soft_deleted boolean);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text, start_date date);
create table public.user_facility_access (id uuid default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid);

create table public.medication (
  id uuid primary key default gen_random_uuid(), resident_id uuid, medication_name text, dosage text, frequency text, route text,
  prescribing_physician text, start_date date, end_date date, status text default 'active', created_at timestamptz default now(), updated_at timestamptz default now());
create table public.medication_log (
  id uuid primary key default gen_random_uuid(), medication_id uuid, resident_id uuid, administered_by text, administered_at timestamptz,
  status text default 'given', notes text, created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.medication enable row level security;
alter table public.medication_log enable row level security;
create policy authenticated_all on public.medication as permissive for all to authenticated using (true) with check (true);
create policy authenticated_all on public.medication_log as permissive for all to authenticated using (true) with check (true);
-- Supabase's default privileges give authenticated EVERY table privilege (TRUNCATE, REFERENCES and TRIGGER included); the live grants for those three were not
-- read, so the fixture models the worst case and the migration's revoke has something to do.
grant all on public.medication, public.medication_log to authenticated;
grant all on public.medication, public.medication_log to service_role;

-- Stubs for the other tables the real overseer migrations 2 and 3 create policies on.
do $s$ declare t text; begin
  foreach t in array array['resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record',
      'resident_note','resident_document','resident_alert','resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy'] loop
    execute format('create table public.%I (id uuid primary key default gen_random_uuid(), resident_id uuid)', t);
  end loop;
end $s$;
create table public.accounting_invoice (id uuid primary key default gen_random_uuid());
create table public.care_home_file (id uuid primary key default gen_random_uuid(), primary_entity_type text);   -- the lock migration puts a restrictive policy on it
create table public.billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, status text, billing_active boolean, billing_type text,
  start_date date, recoup_start_date date, recoup_override boolean, is_soft_deleted boolean);

-- Helpers the real migrations call. These are stand-ins; production has the real ones.
create function public.normalize_role(r text) returns text language sql immutable as $$ select r $$;
create function public.can_open_resident_records() returns boolean language sql stable as $$ select false $$;
create function public.is_exec() returns boolean language sql stable as $$ select false $$;
create function public.effective_actor_uuid(u uuid) returns uuid language sql stable as $$ select u $$;
grant execute on function public.can_open_resident_records(), public.is_exec(), public.effective_actor_uuid(uuid) to authenticated, service_role;
