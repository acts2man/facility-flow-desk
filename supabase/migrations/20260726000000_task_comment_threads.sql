-- Task Module — comment threads + last-activity tracking.
--
-- IMPORTANT: Apply this migration to the Supabase project BEFORE this PR is
-- merged/published. The Tasks page reads/writes the new public.task_comment
-- table, reads task.last_activity_at, and reads days_since_activity from the
-- rebuilt v_task_metrics view. Publishing the frontend before this runs will
-- error.
--
-- Additive + idempotent: one new table, one new nullable column, and a
-- CREATE OR REPLACE of the read-only metrics view. No existing column is
-- altered or dropped. Safe to re-run.
--
-- TIMEZONE: every calendar-date figure below is derived in Postgres as
-- (now() at time zone 'America/Los_Angeles')::date — never current_date,
-- never now()::date — so day counts are Pacific and DST-safe (CLAUDE.md §6).

begin;

-- ── 1. public.task_comment ───────────────────────────────────────────────────
-- The back-and-forth thread between assignee and reviewer. Comments are an
-- accountability record: authors may edit their OWN comment within 15 minutes
-- (recording edited_at); there are NO hard deletes. The 15-minute window and
-- author-only edit rule are enforced in the app (this table is reachable only
-- through the app's Supabase client under the authenticated-all policy below —
-- same trust model as public.task itself).
create table if not exists public.task_comment (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.task(id) on delete cascade,
  author_id   uuid not null references public.user_profile(id),
  body        text not null,
  attachments jsonb default '[]'::jsonb,
  created_at  timestamptz default now(),
  edited_at   timestamptz
);

create index if not exists idx_task_comment_task_created
  on public.task_comment (task_id, created_at);

-- Same authenticated-all RLS pattern as public.task (task_authenticated_all:
-- ALL to the authenticated role, qual/with_check = true). Anyone signed into the
-- CRM can read the timeline; author-only edit + no-delete are app-enforced.
alter table public.task_comment enable row level security;
drop policy if exists task_comment_authenticated_all on public.task_comment;
create policy task_comment_authenticated_all on public.task_comment
  for all to authenticated using (true) with check (true);

-- ── 2. task.last_activity_at ─────────────────────────────────────────────────
-- Stamped by the app on every meaningful touch: post-update (comment), submit,
-- approve, and send-back. Drives the "no update in N days" silence marker via
-- the days_since_activity column added to v_task_metrics below.
alter table public.task add column if not exists last_activity_at timestamptz;

-- Backfill so day-one metrics aren't blank: best available proxy is the most
-- recent lifecycle timestamp the task already carries.
update public.task
   set last_activity_at = greatest(
         coalesce(updated_at,        created_at),
         coalesce(submitted_at,      created_at),
         coalesce(reviewed_at,       created_at),
         coalesce(last_reminder_at,  created_at),
         coalesce(created_at,        now())
       )
 where last_activity_at is null;

-- ── 3. Rebuild v_task_metrics with days_since_activity ───────────────────────
-- Whole days from the last activity to today, in Pacific time. NULL when the
-- task has never recorded activity (shouldn't happen post-backfill). Everything
-- else in the view is unchanged from 20260725000000_task_reminders_escalation.
drop view if exists public.v_task_metrics;
create view public.v_task_metrics
  with (security_invoker = true) as
select
  t.id                                              as task_id,
  t.title,
  t.assigned_to                                     as assignee,
  t.reviewer_id                                     as reviewer,
  t.assigned_by,
  t.priority,
  t.status,
  t.due_date,
  t.created_at,
  t.first_submitted_at,
  t.closed_at,
  t.last_activity_at,
  coalesce(t.rework_count, 0)                       as rework_count,
  -- whole days from creation to first submit / to close
  case when t.first_submitted_at is not null
       then round(extract(epoch from (t.first_submitted_at - t.created_at)) / 86400.0)::int end
                                                    as days_to_first_submit,
  case when t.closed_at is not null
       then round(extract(epoch from (t.closed_at - t.created_at)) / 86400.0)::int end
                                                    as days_to_close,
  -- days_late: past-due days at close (or, for still-open tasks, as of today).
  -- 0 when closed on time.
  case
    when t.due_date is null then 0
    when t.closed_at is not null then greatest(0, (t.closed_at at time zone 'America/Los_Angeles')::date - t.due_date)
    else greatest(0, (now() at time zone 'America/Los_Angeles')::date - t.due_date)
  end                                               as days_late,
  -- days_since_activity: whole Pacific days since the last meaningful touch.
  -- Basis for the "no update in N days" silence marker on the Tasks page.
  case when t.last_activity_at is not null
       then greatest(0,
              (now() at time zone 'America/Los_Angeles')::date
            - (t.last_activity_at at time zone 'America/Los_Angeles')::date)
       end                                          as days_since_activity,
  -- convenience flag for the "currently overdue" rollups
  (t.status in ('pending','rework')
     and t.due_date is not null
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;

commit;
