-- Throwaway-cluster fixture ONLY (scripts/verify-overseer-duty-engine-sql.sh). Never run this against live.
-- Minimal live-shaped tables that 20261207051500_overseer_duty_engine.sql reads or writes. The REAL date helpers, the REAL
-- overseer__my_homes() / overseer__today() / overseer__week_start() and the REAL overseer_rule migration (with its live seed values)
-- are loaded on top of this by the script; none of them is re-typed here.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase default privileges: new public tables / functions reach these roles (the migration must revoke them).
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

-- pg_cron stand-in (jobname, schedule, command, active).
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean not null default true);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid
$$;
create function cron.unschedule(p_name text) returns boolean language sql as $$
  with d as (delete from cron.job where jobname = p_name returning 1) select exists (select 1 from d)
$$;
create function cron.alter_job(job_id bigint, schedule text default null, command text default null,
                               database text default null, username text default null, active boolean default null)
returns void language sql as $$
  update cron.job set active = coalesce(alter_job.active, cron.job.active) where jobid = job_id
$$;

-- byte-for-byte the live body (read 2026-12-07)
create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$$;

-- live shapes (read 2026-12-07)
create table public.holidays (holiday_date date primary key, name text, created_at timestamptz default now(), created_by uuid);
insert into public.holidays (holiday_date, name) values ('2026-12-25', 'Christmas Day'), ('2027-01-01', 'New Year''s Day');

create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, is_active boolean default true,
  exclude_from_task_assignment boolean not null default false, created_at timestamptz default now());
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text,
  additional_roles jsonb default '[]'::jsonb, created_at timestamptz default now());
create table public.facility (id uuid primary key, name text not null, home_number text, facility_type text, status text default 'active');
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid);

create table public.walkthrough (id uuid primary key default gen_random_uuid(), facility_id uuid, is_practice boolean not null default false,
  overseer_id uuid, week_start date not null, walkthrough_date date, status text not null default 'draft', submitted_at timestamptz,
  constraint walkthrough_status_ck check (status in ('draft', 'submitted', 'cancelled')));
create table public.walkthrough_answer (id uuid primary key default gen_random_uuid(), walkthrough_id uuid, status text, note text);
create table public.mar_check (id uuid primary key default gen_random_uuid(), facility_id uuid, is_practice boolean not null default false,
  overseer_id uuid, week_start date not null, status text not null default 'draft', submitted_at timestamptz,
  constraint mar_check_status_ck check (status in ('draft', 'submitted', 'cancelled')));
create table public.scorecard (id uuid primary key default gen_random_uuid(), facility_id uuid, is_practice boolean not null default false,
  overseer_id uuid, kind text not null, week_start date not null, status text not null default 'draft', submitted_at timestamptz,
  constraint scorecard_kind_ck check (kind in ('resident', 'facility', 'staff')),
  constraint scorecard_status_ck check (status in ('draft', 'submitted', 'cancelled')));

create table public.system_alert (
  id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text default 'warning',
  assigned_role text, notify_roles text[], assigned_to_user_id text, resident_id uuid, facility_id uuid, llc_id text,
  triggered_at timestamptz, triggered_by_action text, grace_period_minutes integer, last_escalated_at timestamptz,
  escalation_status text, context_key text, title text, description text, action_url text, source_entity_type text,
  source_entity_id text, resolved_at timestamptz, resolved_by text, resolved_notes text,
  created_at timestamptz default now(), updated_at timestamptz default now(), task_id uuid, notified_at timestamptz,
  promotable boolean not null default true);
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;

-- stand-ins for the money tables the engine must never touch (real names, a few rows each)
do $$
declare t text;
begin
  foreach t in array array['accounting_invoice', 'accounting_payment', 'billing_profile', 'payer_alias', 'invoice_line_item',
                           'collection_case', 'collection_effort', 'intercompany_transfer', 'check_register',
                           'contractor_payment', 'billing_audit_log', 'payment_allocation'] loop
    execute format('create table public.%I (id serial primary key, amount numeric, note text)', t);
    execute format('insert into public.%I (amount, note) select g * 10.5, %L || g from generate_series(1, 4) g', t, t || '-row-');
  end loop;
end $$;

-- other tables the live proof batch counts and the one function whose default allow-list it reads
do $$
declare t text;
begin
  foreach t in array array['task', 'task_event', 'communication_thread', 'communication_message'] loop
    execute format('create table public.%I (id serial primary key, note text)', t);
    execute format('insert into public.%I (note) select %L || g from generate_series(1, 3) g', t, t || '-row-');
  end loop;
end $$;
create function public.promote_alerts_to_tasks(p_dry_run boolean default true,
  p_alert_types text[] default array['lost_timesheet_submission', 'pay_period_gap', 'cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7', 'cpr_renewal_expired'])
returns void language sql as $$ select 1 $$;
