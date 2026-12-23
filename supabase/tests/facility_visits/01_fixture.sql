-- Throwaway fixture: just enough of live's shapes to run 20261222093100_facility_visits_tab.sql. Nothing here is live data.
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create extension if not exists pgcrypto;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;

create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text,
  is_active boolean default true, exclude_from_task_assignment boolean default false);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
create table public.facility (id uuid primary key default gen_random_uuid(), name text);
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid);
create table public.task (
  id uuid primary key default gen_random_uuid(), title text not null, description text, task_type text, source text,
  source_entity_type text, source_entity_id uuid, facility_id uuid, status text default 'pending', priority text,
  due_date date not null, assigned_to uuid, assigned_by uuid, acceptance_criteria text not null, last_activity_at timestamptz,
  reminder_stage text, last_reminder_at timestamptz, escalated_at timestamptz, closed_at timestamptz, snoozed_until date);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid references public.task(id) on delete cascade,
  event text, from_status text, to_status text, actor_id uuid, detail text);
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  assigned_to_user_id text, facility_id uuid, title text, description text, action_url text, context_key text,
  source_entity_type text, source_entity_id text, triggered_by_action text, escalation_status text, promotable boolean not null default true);

create function public.effective_actor_uuid(p uuid default null) returns uuid language sql immutable as $$ select p $$;
-- stand-ins for the overseer helpers (live bodies read overseer__work_homes(); the shape is what matters here)
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and fa.assigned_role = 'home_overseer') $$;
create function public.overseer_home_facility_ok(p uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.overseer_lock_applies() and exists (select 1 from public.user_facility_access u where u.user_id = auth.uid() and u.facility_id = p) $$;
create function public.is_facility_licensing_access() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active and fa.assigned_role in ('executive_director','app_manager','home_director','compliance_manager','office_manager')) $$;

create table public.facility_licensing_visit (
  id uuid primary key default gen_random_uuid(), facility_id uuid not null references public.facility(id),
  visit_date date not null, visit_type text, outcome text, notes text, lpa_name text, internal_status text,
  created_at timestamptz default now(), updated_at timestamptz default now());
create table public.facility_licensing_deficiency (
  id uuid primary key default gen_random_uuid(), visit_id uuid not null references public.facility_licensing_visit(id) on delete cascade,
  deficiency_type text, section_cited text, regulation_title text, deficiency_text text, poc_text text, poc_due_date date,
  is_repeat_violation boolean, prior_citation_date date, status text not null default 'open', date_poc_submitted date, date_cleared date,
  cleared_by_visit_id uuid, notes text, created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.facility_licensing_visit enable row level security;
alter table public.facility_licensing_deficiency enable row level security;
create policy fl_visit_seats on public.facility_licensing_visit for all to authenticated
  using (public.is_facility_licensing_access()) with check (public.is_facility_licensing_access());
create policy fl_def_seats on public.facility_licensing_deficiency for all to authenticated
  using (public.is_facility_licensing_access()) with check (public.is_facility_licensing_access());
create policy facility_licensing_visit_overseer_lock on public.facility_licensing_visit as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies())) with check (not (select public.overseer_lock_applies()));
grant select, insert, update, delete on all tables in schema public to authenticated;
