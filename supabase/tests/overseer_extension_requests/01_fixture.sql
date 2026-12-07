-- Fixture for 20261207002800_overseer_task_extension_requests (throwaway cluster only; never run against live).
--
-- The task tables, their live row-security policies, their live grants and the live v_task_metrics are modelled from a read of production
-- (2026-12-07). The functions the migration DEPENDS ON are not written here: scripts/verify-overseer-extension-requests-sql.sh cuts the
-- real ones straight out of their migration files (overseer_lock_applies, can_manage_recurring_tasks, effective_actor_uuid, can_see_task,
-- is_exec_or_home_director, weekly_insurance_platform_owner, _has_functional_role, task_reassignment_request_touch and the three guards that
-- must stay as they are: task_walkthrough_item_guard, task_mar_check_item_guard, task_recurring_task_guard) and compares each body's md5
-- with the one read from live.
--
-- Stand-ins, said plainly: normalize_role (live-only; same behaviour), the legal / permit / licensing branches of the task policies
-- (they cannot apply to an ordinary task), and the status/priority CHECKs (not needed here).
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
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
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

-- Live task, the columns the migration, the guards and the metrics view read.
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
  source_entity_type    text,
  source_entity_id      uuid,
  error_corrected       boolean not null default false,
  -- Executive Approval columns (live): an approval_request task carries a category; the migration under test widens the CHECK.
  approval_amount       numeric,
  approval_category     text,
  approval_recurrence   text,
  approved_by           uuid references public.user_profile(id));

alter table public.task add constraint task_approval_category_check
  check (approval_category is null or approval_category in (
    'payment_plan', 'write_off', 'fee_waiver', 'refund', 'ap_disbursement', 'rate_exception',
    'subscription', 'software', 'equipment', 'supplies', 'vendor_contract', 'repair', 'marketing', 'travel',
    'hiring', 'contractor_rate', 'bonus', 'policy_exception', 'other'));
alter table public.task add constraint task_status_check check (status in ('pending', 'submitted', 'approved', 'rework', 'cancelled'));
alter table public.task add constraint task_source_check check (source in ('manual', 'auto', 'timecard_reject', 'system_alert'));
alter table public.task add constraint task_priority_check check (priority in ('low', 'normal', 'high'));

-- Live system_alert (the task module's alerts; open context keys are unique).
create table public.system_alert (
  id uuid primary key default gen_random_uuid(),
  alert_type text, alert_domain text, severity text default 'warning', assigned_role text, notify_roles text[],
  assigned_to_user_id text, resident_id uuid, facility_id uuid, llc_id text, triggered_at timestamptz default now(),
  triggered_by_action text, grace_period_minutes integer default 60, last_escalated_at timestamptz,
  escalation_status text default 'none', context_key text, title text, description text, action_url text,
  source_entity_type text, source_entity_id text, resolved_at timestamptz, resolved_by text, resolved_notes text,
  created_at timestamptz default now(), updated_at timestamptz default now(), task_id uuid, notified_at timestamptz,
  promotable boolean not null default true);
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where (resolved_at is null);

create table public.task_event (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  event text not null, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());

-- A table with the same shape as the live one the new table copies (only its touch function is reused).
create table public.task_reassignment_request (
  id uuid primary key default gen_random_uuid(), task_id uuid not null references public.task(id) on delete cascade,
  updated_at timestamptz not null default now());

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

-- LIVE v_task_metrics, verbatim (read 2026-12-07), security_invoker. The migration replaces it.
create view public.v_task_metrics with (security_invoker = true) as
 SELECT id AS task_id,
    title,
    assigned_to AS assignee,
    reviewer_id AS reviewer,
    assigned_by,
    priority,
    status,
    due_date,
    created_at,
    first_submitted_at,
    closed_at,
    last_activity_at,
    COALESCE(rework_count, 0) AS rework_count,
        CASE
            WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_first_submit,
        CASE
            WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_close,
        CASE
            WHEN due_date IS NULL THEN 0
            WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
            ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
        END AS days_late,
        CASE
            WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date)
            ELSE NULL::integer
        END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type,
    error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
        CASE
            WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text)
            ELSE NULL::text
        END AS closed_month
   FROM task t;

-- ── the proof's own helpers ─────────────────────────────────────────────────────────────────────────────────────────────
create schema proof;
create table proof.results (seq serial primary key, status text not null, name text not null, detail text);
create table proof.attempts (seq serial primary key, phase text not null, label text not null, result text not null);
create table proof.ids (label text primary key, id uuid not null);
create table proof.snapshot (label text primary key, val jsonb);

create function proof.id(p_label text) returns uuid language sql stable as $$ select id from proof.ids where label = p_label $$;

create function proof.rec(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into proof.results (status, name, detail) values (case when coalesce(p_ok, false) then 'PASS' else 'FAIL' end, p_name, p_detail);
$$;

-- Run one statement AS a signed-in login (or another role), report 'ok:<rows>' or 'err:<sqlstate>:<message>'.
-- p_keep = false: the statement's effects are always rolled back (used for the "before the migration" baseline and for probes);
-- p_keep = true : they stay (until the enclosing transaction, which the checks always roll back).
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

-- Call a one-value query AS a login; returns 'ok:<value>' or 'err:<sqlstate>:<message>'. Never keeps effects unless p_keep.
create function proof.call(p_uid uuid, p_sql text, p_keep boolean default true, p_role text default 'authenticated')
returns text language plpgsql as $$
declare res text; v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  begin
    execute 'set local role ' || quote_ident(p_role);
    execute p_sql into v;
    res := 'ok:' || coalesce(v, '');
    if not p_keep then raise exception using errcode = 'P0999', message = 'proof-rollback'; end if;
  exception when others then
    if sqlstate <> 'P0999' then res := 'err:' || sqlstate || ':' || sqlerrm; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return res;
end $$;

-- jsonb prints keys shortest-first, so the order of keys in a returned object is not the order they were built in: test them one by one.
create function proof.jlike(p_res text, p_a text, p_b text default null) returns boolean language sql immutable as $$
  select p_res like 'ok:%' and position(p_a in p_res) > 0 and (p_b is null or position(p_b in p_res) > 0) $$;
