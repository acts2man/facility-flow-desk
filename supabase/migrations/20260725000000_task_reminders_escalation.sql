-- Task Module — scheduled reminders, escalation, and cycle-time tracking.
--
-- IMPORTANT: Apply this migration to the Supabase project BEFORE this PR is
-- merged/published. The Tasks page reads the new columns + v_task_metrics view,
-- and the task-reminder-sweep edge function reads/writes the new columns and the
-- task_event table. Publishing the frontend or scheduling the sweep before this
-- runs will error.
--
-- Additive + idempotent: new nullable columns, a new table, and a new view. No
-- existing column is altered or dropped. Safe to re-run.

begin;

-- ── 1. New task columns ──────────────────────────────────────────────────────
-- reminder_stage / last_reminder_at: the daily sweep's "already fired" guard —
--   never send twice for the same stage on the same (Pacific) day.
-- escalated_to: the person the task was escalated to (reviewer, or assigned_by
--   when reviewer_id is null). Paired with the existing escalated_at column;
--   both are set once, when escalation fires.
-- first_submitted_at: stamped on the FIRST submit only, never overwritten on
--   resubmit-after-rework (submitted_at holds the LATEST submit).
-- closed_at: stamped when status becomes 'approved' or 'cancelled'.
alter table public.task add column if not exists reminder_stage     text;   -- t_minus_3|t_minus_2|t_minus_1|due|overdue
alter table public.task add column if not exists last_reminder_at   timestamptz;
alter table public.task add column if not exists escalated_to       uuid references public.user_profile(id);
alter table public.task add column if not exists first_submitted_at timestamptz;
alter table public.task add column if not exists closed_at          timestamptz;

-- Backfill from the columns the v1 module already maintained, so metrics aren't
-- blank on day one. submitted_at is the latest submit but is the best available
-- proxy for the first; reviewed_at (or updated_at) is the best proxy for close.
update public.task set first_submitted_at = submitted_at
  where submitted_at is not null and first_submitted_at is null;
update public.task set closed_at = coalesce(reviewed_at, updated_at)
  where status in ('approved','cancelled') and closed_at is null;

-- ── 2. task_event — full lifecycle audit + basis for cycle time ──────────────
create table if not exists public.task_event (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.task(id) on delete cascade,
  event       text not null,                                   -- created|submitted|approved|sent_back|reminded|escalated|cancelled
  from_status text,
  to_status   text,
  actor_id    uuid references public.user_profile(id),         -- null = system (sweep)
  detail      text,
  created_at  timestamptz default now()
);

create index if not exists idx_task_event_task_created
  on public.task_event (task_id, created_at);

-- Same authenticated-all RLS pattern as public.task (task_authenticated_all:
-- ALL to the authenticated role, qual/with_check = true). The service role used
-- by the sweep bypasses RLS regardless.
alter table public.task_event enable row level security;
drop policy if exists task_event_authenticated_all on public.task_event;
create policy task_event_authenticated_all on public.task_event
  for all to authenticated using (true) with check (true);

-- ── 3. v_task_metrics — read-only per-task cycle-time view ───────────────────
-- One row per task. Day figures are whole-day differences; days_late is 0 when
-- the task closed on or before its due date (and 0 for on-time open tasks).
-- security_invoker so the view runs under the querying user's RLS on public.task
-- (which is authenticated-all — tasks are already fully visible to app users,
-- matching the existing All Tasks table).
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
  -- convenience flag for the "currently overdue" rollups
  (t.status in ('pending','rework')
     and t.due_date is not null
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;

commit;
