-- Minimal stand-in for the live schema, ONLY the objects
-- 20260908120000_task_error_found_and_self_close touches. Column names and
-- types copied from the live database (ntkmjjfjlipdqxkykrtw) on 2026-09-08.
--
-- The PRE-migration trigger function and view are recreated here exactly as
-- 20260724000000_task_module_v1 / 20260726000000_task_comment_threads left
-- them, so the migration's `create or replace` / `drop view` paths are the ones
-- production will take.
create extension if not exists pgcrypto;

create table public.user_profile (
  id uuid primary key default gen_random_uuid(),
  email text, first_name text, last_name text, role text,
  is_active boolean default true,
  created_at timestamptz default now());

create table public.task (
  id                    uuid primary key default gen_random_uuid(),
  legacy_base44_id      text,
  care_home_id          text,
  task_type             text,
  client_name           text,
  due_date              date not null,
  completed_flag        boolean default false,
  status                text default 'pending',
  completed_datetime    timestamptz,
  completed_by          text,
  attachments           jsonb default '[]'::jsonb,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now(),
  title                 text not null,
  description           text,
  acceptance_criteria   text not null,
  assigned_to           uuid references public.user_profile(id),
  assigned_by           uuid references public.user_profile(id),
  reviewer_id           uuid references public.user_profile(id),
  priority              text default 'normal',
  source                text default 'manual',
  rework_count          integer default 0,
  submitted_at          timestamptz,
  reviewed_at           timestamptz,
  review_note           text,
  escalated_at          timestamptz,
  resident_id           uuid,
  facility_id           uuid,
  reminder_stage        text,
  last_reminder_at      timestamptz,
  escalated_to          uuid,
  first_submitted_at    timestamptz,
  closed_at             timestamptz,
  last_activity_at      timestamptz,
  source_entity_type    text,
  source_entity_id      uuid,
  timecard_id           uuid,
  approval_amount       numeric,
  approval_category     text,
  approved_by           uuid references public.user_profile(id),
  approval_recurrence   text,
  requested_approver_id uuid,
  snoozed_until         date,
  constraint task_status_check   check (status in ('pending','submitted','approved','rework','cancelled')),
  constraint task_priority_check check (priority in ('low','normal','high')),
  constraint task_source_check   check (source in ('manual','auto','timecard_reject','system_alert')));

-- functional_assignment: the routing-token seed (20260908120100) targets it.
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text, assigned_role text, additional_roles jsonb, care_home_id text,
  created_at timestamptz default now(), updated_at timestamptz default now());

-- Roles the migration grants the view to.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role')  then create role service_role;  end if;
end $$;

-- PRE-migration trigger, verbatim from task_module_v1.
create or replace function public.task_sync_completed_flag()
returns trigger language plpgsql as $$
begin
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' and new.completed_datetime is null then
    new.completed_datetime := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- PRE-migration view, verbatim from task_comment_threads.
create view public.v_task_metrics with (security_invoker = true) as
select t.id as task_id, t.title, t.assigned_to as assignee, t.reviewer_id as reviewer,
       t.assigned_by, t.priority, t.status, t.due_date, t.created_at, t.first_submitted_at,
       t.closed_at, t.last_activity_at, coalesce(t.rework_count, 0) as rework_count,
       case when t.first_submitted_at is not null
            then round(extract(epoch from (t.first_submitted_at - t.created_at)) / 86400.0)::int end as days_to_first_submit,
       case when t.closed_at is not null
            then round(extract(epoch from (t.closed_at - t.created_at)) / 86400.0)::int end as days_to_close,
       case when t.due_date is null then 0
            when t.closed_at is not null then greatest(0, (t.closed_at at time zone 'America/Los_Angeles')::date - t.due_date)
            else greatest(0, (now() at time zone 'America/Los_Angeles')::date - t.due_date) end as days_late,
       case when t.last_activity_at is not null
            then greatest(0, (now() at time zone 'America/Los_Angeles')::date
                            - (t.last_activity_at at time zone 'America/Los_Angeles')::date) end as days_since_activity,
       (t.status in ('pending','rework') and t.due_date is not null
          and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue
from public.task t;

-- ── Seed: the live task_type population, in miniature ──────────────────────
insert into public.user_profile (id, email, first_name, last_name, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'assignee@example.com', 'Ava', 'Assignee', 'user'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'reviewer@example.com', 'Rey', 'Reviewer', 'user'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'NinaJ1984@gmail.com',  'Nina', 'Johnson', 'admin');

-- Live shape: Nina is executive_director with NO additional roles yet; a
-- second exec holds the same primary role and must NOT pick up the token.
insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('ninaj1984@gmail.com', 'executive_director', '[]'::jsonb),
  ('reviewer@example.com', 'executive_director', '[]'::jsonb);

-- Due dates are relative to today (Pacific, matching v_task_metrics) so these
-- open tasks are never overdue whenever the suite runs. A fixed date expires:
-- '2026-09-30' made step 8 of 02_behaviour.sql fail from 2026-10-01 onward.
insert into public.task (id, title, acceptance_criteria, due_date, source, task_type, assigned_to, assigned_by, reviewer_id) values
  ('11111111-0000-0000-0000-000000000001', 'manual, no type',       'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'manual',          null,                     'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002'),
  ('11111111-0000-0000-0000-000000000002', 'timecard reject, no type','done',(now() at time zone 'America/Los_Angeles')::date + 30, 'timecard_reject', null,                     'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002'),
  ('11111111-0000-0000-0000-000000000003', 'ach rollup, no type',   'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'auto',            null,                     null,                                   null,                                   null),
  ('11111111-0000-0000-0000-000000000004', 'detector task',         'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'system_alert',    'billing_delivery',       'aaaaaaaa-0000-0000-0000-000000000001', null,                                   null),
  ('11111111-0000-0000-0000-000000000005', 'approval request',      'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'manual',          'approval_request',       'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', null);
