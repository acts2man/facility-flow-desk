-- Fixture for 20261207011500_overseer_task_delete_rule (throwaway cluster only; never run against live).
--
-- Modelled on a read of production (2026-12-07): the task / task_comment / task_event tables, their live row-security policies (task_delete
-- is the live CASE with the legal / permit / licensing branches), their live grants, the live BEFORE triggers that matter here. The functions
-- the migration DEPENDS ON are not written here: scripts/verify-overseer-task-delete-sql.sh cuts the real ones out of their migration files
-- (overseer_lock_applies, _has_functional_role, effective_actor_uuid, the walkthrough / MAR / recurring guards) and 01c carries the two
-- live-only helpers (can_see_task, is_exec_or_home_director, copied from live).
--
-- Stand-ins, said plainly: normalize_role (live-only; same behaviour), is_legal_exec / is_exec_projects_access / is_licensing_access
-- (the real ones are not loaded; these keep the same seat lists so the three special CASE branches answer like live), the legal / permit /
-- licensing BEFORE-DELETE guards (not modelled: this proof checks the row-security predicate for those types is unchanged, not their guards).
-- Nothing here is real data: names are made up, emails are example.com.
create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant usage on schema auth to authenticated, anon, service_role;
grant execute on function auth.uid() to authenticated, anon, service_role;
grant usage on schema public to authenticated, anon, service_role;

create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$$;

create table public.user_profile (
  id uuid primary key default gen_random_uuid(),
  email text not null, first_name text, last_name text, role text,
  is_active boolean default true, is_admin boolean not null default false, created_at timestamptz default now(),
  exclude_from_task_assignment boolean not null default false);

create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text not null, assigned_role text, additional_roles jsonb default '[]'::jsonb,
  care_home_id text default '', created_at timestamptz default now());

create table public.facility (id uuid primary key default gen_random_uuid(), name text);

create table public.user_coverage (
  id uuid primary key default gen_random_uuid(),
  covering_user_id uuid, covered_user_id uuid, starts_on date, ends_on date);

-- Live task: the columns the policies, the guards and the new rule read. (created_by_user_id is added by the migration, not here.)
create table public.task (
  id                    uuid primary key default gen_random_uuid(),
  task_type             text,
  due_date              date not null,
  completed_flag        boolean default false,
  status                text default 'pending',
  completed_datetime    timestamptz,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now(),
  title                 text not null,
  description           text,
  acceptance_criteria   text not null default 'done',
  assigned_to           uuid references public.user_profile(id),
  assigned_by           uuid references public.user_profile(id),
  reviewer_id           uuid references public.user_profile(id),
  requested_approver_id uuid references public.user_profile(id),
  escalated_to          uuid references public.user_profile(id),
  priority              text default 'normal',
  source                text default 'manual',
  rework_count          integer default 0,
  submitted_at          timestamptz,
  reviewed_at           timestamptz,
  review_note           text,
  first_submitted_at    timestamptz,
  closed_at             timestamptz,
  last_activity_at      timestamptz,
  facility_id           uuid references public.facility(id),
  reminder_stage        text,
  last_reminder_at      timestamptz,
  snoozed_until         date,
  acknowledged_at       timestamptz,
  acknowledged_by       uuid,
  source_entity_type    text,
  source_entity_id      uuid,
  error_corrected       boolean not null default false);

create table public.task_event (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  event text not null, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());

create table public.task_comment (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  author_id uuid, body text, attachments jsonb, kind text default 'comment',
  created_at timestamptz default now(), edited_at timestamptz);

-- The live task BEFORE trigger (Rule 1 collapse + completed_* sync).
create or replace function public.task_sync_completed_flag() returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved'; new.submitted_at := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now()); new.reviewed_at := now(); new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' and new.completed_datetime is null then new.completed_datetime := now(); end if;
  new.updated_at := now();
  return new;
end $$;
create trigger trg_task_sync_completed_flag before insert or update on public.task for each row execute function public.task_sync_completed_flag();

-- Stand-ins for the three special CASE branches (same seat lists as the live descriptions in CLAUDE.md).
create or replace function public.is_legal_exec() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active and public.normalize_role(fa.assigned_role) in ('executive_director','app_manager')) $$;
create or replace function public.is_exec_projects_access() returns boolean language sql stable security definer set search_path = public as $$
  select public.is_legal_exec() $$;
create or replace function public.is_licensing_access() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active and public.normalize_role(fa.assigned_role) in ('executive_director','app_manager','home_director')) $$;
grant execute on function public.is_legal_exec(), public.is_exec_projects_access(), public.is_licensing_access() to authenticated;

-- ── the proof's own helpers ─────────────────────────────────────────────────────────────────────────────────────────────
create schema proof;
create table proof.results (seq serial primary key, status text not null, name text not null, detail text);
create table proof.attempts (seq serial primary key, phase text not null, label text not null, result text not null);
create table proof.ids (label text primary key, id uuid not null);

create function proof.id(p_label text) returns uuid language sql stable as $$ select id from proof.ids where label = p_label $$;
create function proof.rec(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into proof.results (status, name, detail) values (case when coalesce(p_ok, false) then 'PASS' else 'FAIL' end, p_name, p_detail);
$$;

-- Run one statement AS a signed-in login (or another role), report 'ok:<rows>' or 'err:<sqlstate>:<message>'.
-- p_keep = false: the statement's effects are always rolled back; p_keep = true: they stay (until the enclosing transaction).
-- NOTE: this runs inside a plpgsql function, so an INSERT made through it is NOT a "direct" insert (it has an outer frame). The
-- direct-insert checks therefore live in 05_direct_checks.sql as top-level psql statements.
create function proof.attempt(p_phase text, p_label text, p_uid uuid, p_sql text, p_keep boolean default true, p_role text default 'authenticated')
returns text language plpgsql as $$
declare res text; n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  begin
    execute 'set local role ' || quote_ident(p_role);
    execute p_sql;
    get diagnostics n = row_count;
    res := 'ok:' || n;
    if not p_keep then raise exception using errcode = 'P0999', message = 'proof-rollback'; end if;
  exception when others then
    if sqlstate <> 'P0999' then res := 'err:' || sqlstate || ':' || sqlerrm; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  insert into proof.attempts (phase, label, result) values (p_phase, p_label, res);
  return res;
end $$;

create function proof.baseline(p_label text) returns text language sql stable as $$
  select result from proof.attempts where phase = 'before' and label = p_label order by seq desc limit 1 $$;
