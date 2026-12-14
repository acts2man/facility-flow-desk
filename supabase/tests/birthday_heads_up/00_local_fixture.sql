-- Throwaway-cluster fixture ONLY (scripts/verify-birthday-heads-up-sql.sh). Never run this against live.
-- Minimal shapes of what the weekly birthday report (20261016132344), its coverage migration (20261016225120),
-- the overseer home helper (20261203040000) and 20261204018000_birthday_heads_up_overseers.sql read or write.
-- Shapes follow the live database; the task row-level policy is the simple "assignee / reviewer / assigner" part of
-- can_see_task, which is all these tests need.
\set ON_ERROR_STOP on

create schema if not exists auth;
-- Supabase's own definition: the single-claim setting first, then the claims JSON.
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
-- Supabase default privileges: new public tables / functions reach these roles (the migration must revoke).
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

create table public.app_config (key text primary key, value text, updated_at timestamptz default now());

create or replace function public.normalize_role(r text) returns text language sql immutable as $$
  select case lower(btrim(r)) when 'care_home_director' then 'home_director' else lower(btrim(r)) end
$$;

create table public.llc (llc_id text primary key, name text, dba_name text);
create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, home_number text,
  facility_type text, llc_id text, status text default 'active');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid not null references public.facility(id), room_number text);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid not null references public.room(id), bed_label text);
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text, date_of_birth date,
  status text default 'active', is_soft_deleted boolean default false, placement_type text);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null references public.resident(id),
  bed_id uuid not null references public.bed(id), status text default 'active', start_date date);

create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, first_name text, last_name text,
  role text, is_active boolean default true, exclude_from_task_assignment boolean not null default false,
  created_at timestamptz default now());
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text,
  additional_roles jsonb default '[]'::jsonb, care_home_id text, created_at timestamptz default now());
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text,
  facility_id uuid, created_at timestamptz default now());

create table public.task (
  id uuid primary key default gen_random_uuid(),
  task_type text, due_date date not null, completed_flag boolean default false, status text default 'pending',
  completed_datetime timestamptz, created_at timestamptz default now(), updated_at timestamptz default now(),
  title text not null, description text, acceptance_criteria text not null,
  assigned_to uuid references public.user_profile(id), assigned_by uuid references public.user_profile(id),
  reviewer_id uuid references public.user_profile(id), priority text default 'normal', source text default 'manual',
  submitted_at timestamptz, reviewed_at timestamptz, review_note text, escalated_to uuid references public.user_profile(id),
  first_submitted_at timestamptz, closed_at timestamptz, last_activity_at timestamptz,
  source_entity_type text, source_entity_id uuid, requested_approver_id uuid references public.user_profile(id),
  constraint task_status_check check (status in ('pending','submitted','approved','rework','cancelled')),
  constraint task_priority_check check (priority in ('low','normal','high')),
  constraint task_source_check check (source in ('manual','auto','timecard_reject','system_alert')));
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text,
  to_status text, actor_id uuid, detail text, created_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  assigned_to_user_id text, title text, description text, action_url text, context_key text, source_entity_type text,
  source_entity_id text, task_id uuid, triggered_at timestamptz, triggered_by_action text, promotable boolean,
  resolved_at timestamptz, resolved_by text, created_at timestamptz default now());
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;
create table public.communication_thread (id uuid primary key default gen_random_uuid(), subject text);
create table public.communication_message (id uuid primary key default gen_random_uuid(), thread_id uuid, body text);

-- Live BEFORE trigger (the part that matters: Rule 1 self-close, completed_* sync).
create or replace function public.task_sync_completed_flag() returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved';
    new.submitted_at := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at := now();
    new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' then
    if new.completed_datetime is null then new.completed_datetime := now(); end if;
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    new.completed_datetime := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger trg_task_sync_completed_flag before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- Row security on task: see / change your own (assignee, reviewer, assigner).
alter table public.task enable row level security;
create policy task_select on public.task for select to authenticated
  using (auth.uid() in (assigned_to, assigned_by, reviewer_id));
create policy task_update on public.task for update to authenticated
  using (auth.uid() in (assigned_to, assigned_by, reviewer_id)) with check (true);
grant select, insert, update on public.task to authenticated;
grant select on public.user_profile, public.functional_assignment to authenticated;
