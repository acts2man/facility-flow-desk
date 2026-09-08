-- Error Found task type + self-approval collapse.
--
-- Two changes to the task module, both additive:
--
--   1. A third manual task type, 'error_found' — an internal error report that
--      is raised BY the reporter and routed to Operations, who are the only ones
--      who may close it. Three optional columns describe the error; a fourth,
--      error_closed_by, is the permanent record of WHO closed it and doubles as
--      the database-side guard that nobody else can (see the trigger).
--
--   2. Self-approval collapse. A task whose reviewer IS its assignee has no
--      second pair of eyes to wait for, so 'submitted' on such a row becomes
--      'approved' in the same write — no 'In review' state, no review-inbox
--      round trip. Enforced in the BEFORE trigger, not the UI, so it holds for
--      every write path. reviewer <> assignee is untouched.
--
-- task_type stays a free text column ON PURPOSE. The alert-to-task bridge
-- (promote_alerts_to_tasks) and the ACH rollup maintainer write each detector's
-- alert_type into it so the Tasks screen can name the detector on its "Auto"
-- chip; a CHECK restricting it to the three manual values would break both.
-- The manual vocabulary lives in src/lib/taskTypes.js.
--
-- IMPORTANT: apply this to Supabase BEFORE the frontend is published — the
-- Error Found form writes columns that do not exist until this runs.
--
-- Nothing here writes task.completed_by. It is a legacy text column from the
-- old compliance_task table (0 non-null rows on 2026-09-08) and is left for a
-- separate decision. WHO closed a self-approved task is recorded on the
-- task_event row the client writes; WHEN is completed_datetime, which the
-- trigger below stamps exactly as it always has.

begin;

-- ── 1. Backfill task_type on the rows written before the column was populated ─
-- Every manual and timecard-reject task was created with task_type = null. The
-- Type filter on the All Tasks tab buckets null as an ordinary task anyway
-- (taskTypeBucket), but a stored value is what the SQL-side reporting reads.
--
-- Deliberately NOT touching source = 'auto' / 'system_alert': on those rows a
-- null or detector-name task_type is what the "Auto" chip reads to name the
-- detector, and 'task' would relabel it.
update public.task
   set task_type = 'task'
 where task_type is null
   and source in ('manual', 'timecard_reject');

-- ── 2. Error Found columns ───────────────────────────────────────────────────
-- All nullable / defaulted; nothing is backfilled. Existing rows are untouched.
alter table public.task add column if not exists error_what_wrong    text;
alter table public.task add column if not exists error_what_affected text;
alter table public.task add column if not exists error_corrected     boolean not null default false;
-- The Operations user who closed the report. Written ONLY by the compare-and-set
-- close in src/lib/taskErrorFound.js (claimErrorFoundClose), never cleared
-- except by an explicit reopen. Its presence is what lets an error_found row
-- reach status 'approved' at all — see the trigger.
alter table public.task add column if not exists error_closed_by     uuid references public.user_profile(id);

-- The Error Found fields only ever carry a value on an error_found row.
alter table public.task drop constraint if exists task_error_fields_check;
alter table public.task add  constraint task_error_fields_check
  check (
    task_type = 'error_found'
    or (
      error_what_wrong    is null
      and error_what_affected is null
      and error_corrected = false
      and error_closed_by is null
    )
  );

-- The Operations queue reads open error reports; the reporting counts by type.
create index if not exists idx_task_type_status on public.task (task_type, status);

-- ── 3. Trigger: self-approval collapse + Error Found close guard ─────────────
-- Replaces the 20260724000000_task_module_v1 version. Everything that function
-- did (completed_flag / completed_datetime / updated_at sync) is preserved
-- verbatim at the bottom; the two rules are prepended.
create or replace function public.task_sync_completed_flag()
returns trigger
language plpgsql
as $$
begin
  -- ── Rule 1: self-approval collapse ──────────────────────────────────────
  -- A row that would be left 'submitted' with reviewer_id = assigned_to is
  -- approved in the same write. The condition is on the ROW, not on the
  -- transition, so an edit that makes the reviewer the assignee while the task
  -- sits in review resolves it too — there is never a 'submitted' row whose
  -- only possible reviewer is the person who submitted it.
  --
  -- reviewer_id IS NOT NULL is load-bearing: a null reviewer never matches, so
  -- an Error Found report (reviewer_id is always null) can never take this
  -- path — see Rule 2.
  if new.status = 'submitted'
     and new.reviewer_id is not null
     and new.reviewer_id = new.assigned_to then
    new.status             := 'approved';
    new.submitted_at       := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at        := now();
    new.closed_at          := coalesce(new.closed_at, now());
  end if;

  -- ── Rule 2: an Error Found report closes ONLY through Operations ─────────
  -- 'approved' on an error_found row requires error_closed_by on the same
  -- write. The client's compare-and-set close is the only path that sets it;
  -- the assignee-seat submit (which self-closes a reviewer-less task straight
  -- to 'approved') is refused here even if some future UI wires a button to it.
  if new.task_type = 'error_found'
     and new.status = 'approved'
     and new.error_closed_by is null then
    raise exception
      'An Error Found task is closed by Operations, not from the queue (error_closed_by is required to approve it).'
      using errcode = 'check_violation';
  end if;

  -- ── Legacy completed_* sync (unchanged from task_module_v1) ──────────────
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' then
    if new.completed_datetime is null then
      new.completed_datetime := now();
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    -- Reopened: the completion no longer stands. Without this a later
    -- re-approval would keep the ORIGINAL timestamp. The task_event trail
    -- still carries the first close.
    new.completed_datetime := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- The trigger itself is unchanged (BEFORE INSERT OR UPDATE, FOR EACH ROW);
-- recreated defensively so a database that somehow lost it gets it back.
drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- ── 4. v_task_metrics: expose task_type + Pacific month buckets ──────────────
-- Everything below is unchanged from 20260726000000_task_comment_threads except
-- the four columns at the end: task_type / error_corrected (so the Error Found
-- report needs no second read) and created_month / closed_month, derived in
-- Pacific time per CLAUDE.md §3.10 — a UTC month would file a late-evening
-- report under next month.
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
  case when t.first_submitted_at is not null
       then round(extract(epoch from (t.first_submitted_at - t.created_at)) / 86400.0)::int end
                                                    as days_to_first_submit,
  case when t.closed_at is not null
       then round(extract(epoch from (t.closed_at - t.created_at)) / 86400.0)::int end
                                                    as days_to_close,
  case
    when t.due_date is null then 0
    when t.closed_at is not null then greatest(0, (t.closed_at at time zone 'America/Los_Angeles')::date - t.due_date)
    else greatest(0, (now() at time zone 'America/Los_Angeles')::date - t.due_date)
  end                                               as days_late,
  case when t.last_activity_at is not null
       then greatest(0,
              (now() at time zone 'America/Los_Angeles')::date
            - (t.last_activity_at at time zone 'America/Los_Angeles')::date)
       end                                          as days_since_activity,
  (t.status in ('pending','rework')
     and t.due_date is not null
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue,
  -- new
  t.task_type,
  t.error_corrected,
  to_char(t.created_at at time zone 'America/Los_Angeles', 'YYYY-MM')   as created_month,
  case when t.closed_at is not null
       then to_char(t.closed_at at time zone 'America/Los_Angeles', 'YYYY-MM') end
                                                    as closed_month
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;

commit;

-- PostgREST caches the schema; without this the new columns 404 until the API
-- restarts on its own.
notify pgrst, 'reload schema';
