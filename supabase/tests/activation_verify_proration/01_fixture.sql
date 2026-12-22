create role anon; create role authenticated;
-- Minimal stand-ins for the live objects the migration reads/calls.
create extension if not exists pgcrypto;
create schema if not exists cron;
create table cron.job (jobid bigserial primary key, jobname text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname) values (n) returning jobid $$;
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text, status text default 'active', is_soft_deleted boolean default false);
create table public.payer_alias (id uuid primary key default gen_random_uuid(), canonical text);
create table public.billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, status text default 'active',
  is_soft_deleted boolean default false, billing_active boolean default true, start_date date, authorization_start_date date, is_primary boolean, created_at timestamptz default now());
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), billing_profile_id uuid, is_soft_deleted boolean default false, status text default 'open', period_start date, period_end date);
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, source text, source_entity_type text, source_entity_id uuid, resident_id uuid, facility_id uuid,
  client_name text, title text, description text, acceptance_criteria text, due_date date, status text, priority text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, last_activity_at timestamptz);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, to_status text, actor_id uuid, detail text);
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_to_user_id text, title text, description text,
  action_url text, context_key text, source_entity_type text, source_entity_id text, triggered_by_action text, escalation_status text, task_id uuid, resident_id uuid, facility_id uuid, promotable boolean);
create function public.weekly_insurance_resident_home(r uuid) returns uuid language sql as $$ select null::uuid $$;
create function public.weekly_insurance_platform_owner() returns uuid language sql as $$ select '00000000-0000-0000-0000-0000000000aa'::uuid $$;
create function public.coverage_lapse_accounting_assignee() returns table(user_id uuid, is_fallback boolean) language sql as $$ select '00000000-0000-0000-0000-0000000000bb'::uuid, false $$;
create function public.weekly_insurance_rsc_assignee() returns table(user_id uuid, is_fallback boolean) language sql as $$ select '00000000-0000-0000-0000-0000000000cc'::uuid, false $$;
-- the live task-raise function, verbatim in behaviour
create function public.weekly_insurance_raise_task(p_task_type text, p_resident_id uuid, p_facility_id uuid, p_client_name text, p_title text, p_description text, p_acceptance text, p_due date, p_assignee uuid, p_source_entity_type text, p_source_entity_id uuid, p_event_detail text, p_fallback boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_task uuid; begin
  if p_assignee is null then return null; end if;
  begin
    insert into public.task (task_type, source, source_entity_type, source_entity_id, resident_id, facility_id, client_name, title, description, acceptance_criteria, due_date, status, priority, assigned_to, assigned_by, reviewer_id, last_activity_at)
    values (p_task_type,'auto',p_source_entity_type,p_source_entity_id,p_resident_id,p_facility_id,p_client_name,p_title,p_description,p_acceptance,p_due,'pending','normal',p_assignee,public.weekly_insurance_platform_owner(),p_assignee,now()) returning id into v_task;
  exception when unique_violation then return null; end;
  insert into public.task_event (task_id,event,to_status,detail) values (v_task,'created','pending',p_event_detail);
  return v_task; end; $$;
