-- Throwaway-cluster fixture ONLY (scripts/verify-walkthrough-visit-sql.sh). Never run this against live.
-- Minimal stand-ins for the objects Slice 1 core and the S1 rules file read: the Supabase roles and auth.uid(), storage,
-- and the public tables / helpers they depend on. The real Slice 1 core migration and the real S1 rules file are loaded
-- on top of this unchanged.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase default privileges: new public tables and functions reach these roles.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)]
$$;

create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, home_number text,
  facility_type text, status text default 'active', llc_id text);
create table public.user_profile (id uuid primary key, email text, display_name text, role text default 'user',
  is_active boolean default true, created_at timestamptz not null default now());
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb,
  created_at timestamptz not null default now());
create table public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table public.holidays (holiday_date date primary key);
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, title text, description text,
  acceptance_criteria text, due_date date, assigned_to uuid, assigned_by uuid, priority text, source text, status text,
  facility_id uuid, review_note text, reviewed_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text,
  to_status text, actor_id uuid, detail text, created_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  assigned_role text, notify_roles text[], assigned_to_user_id text, facility_id uuid, triggered_at timestamptz, context_key text,
  title text, description text, source_entity_type text, source_entity_id text, resolved_at timestamptz, task_id uuid);
create unique index system_alert_context_open on public.system_alert (context_key) where resolved_at is null;

create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
-- platform admin or primary functional role app_manager (the contract's is_role_admin())
create or replace function public.is_role_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false)
    and (up.role = 'admin' or exists (select 1 from public.functional_assignment fa
          where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'app_manager')))
$$;
-- the REAL mapping (the effective_actor identity-mapping migration): Troy's login attributes to the Executive Director seat
create or replace function public.effective_actor_uuid(p_uid uuid default null)
returns uuid language sql stable set search_path = public as $fn$
  select case coalesce(p_uid, auth.uid())
           when '41e48971-5109-4b7f-b81c-02177f6cf06a'::uuid then '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid
           else coalesce(p_uid, auth.uid()) end;
$fn$;
