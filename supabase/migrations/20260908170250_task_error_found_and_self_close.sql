-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Error Found task type + self-approval collapse.
-- (repo: supabase/migrations/20260908120000_task_error_found_and_self_close.sql)

begin;

-- ── 1. Backfill task_type on the rows written before the column was populated ─
update public.task
   set task_type = 'task'
 where task_type is null
   and source in ('manual', 'timecard_reject');

-- ── 2. Error Found columns ───────────────────────────────────────────────────
alter table public.task add column if not exists error_what_wrong    text;
alter table public.task add column if not exists error_what_affected text;
alter table public.task add column if not exists error_corrected     boolean not null default false;
alter table public.task add column if not exists error_closed_by     uuid references public.user_profile(id);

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

create index if not exists idx_task_type_status on public.task (task_type, status);

-- ── 3. Trigger: self-approval collapse + Error Found close guard ─────────────
create or replace function public.task_sync_completed_flag()
returns trigger
language plpgsql
as $$
begin
  -- Rule 1: self-approval collapse. reviewer_id IS NOT NULL is load-bearing:
  -- a null reviewer (every Error Found report) never matches.
  if new.status = 'submitted'
     and new.reviewer_id is not null
     and new.reviewer_id = new.assigned_to then
    new.status             := 'approved';
    new.submitted_at       := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at        := now();
    new.closed_at          := coalesce(new.closed_at, now());
  end if;

  -- Rule 2: an Error Found report closes ONLY through Operations.
  if new.task_type = 'error_found'
     and new.status = 'approved'
     and new.error_closed_by is null then
    raise exception
      'An Error Found task is closed by Operations, not from the queue (error_closed_by is required to approve it).'
      using errcode = 'check_violation';
  end if;

  -- Legacy completed_* sync (unchanged from task_module_v1, plus clear on reopen).
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' then
    if new.completed_datetime is null then
      new.completed_datetime := now();
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    new.completed_datetime := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- ── 4. v_task_metrics: expose task_type + Pacific month buckets ──────────────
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
  t.task_type,
  t.error_corrected,
  to_char(t.created_at at time zone 'America/Los_Angeles', 'YYYY-MM')   as created_month,
  case when t.closed_at is not null
       then to_char(t.closed_at at time zone 'America/Los_Angeles', 'YYYY-MM') end
                                                    as closed_month
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
