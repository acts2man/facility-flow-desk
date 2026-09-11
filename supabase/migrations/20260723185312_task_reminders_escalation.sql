-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.task add column if not exists reminder_stage     text;
alter table public.task add column if not exists last_reminder_at   timestamptz;
alter table public.task add column if not exists escalated_to       uuid references public.user_profile(id);
alter table public.task add column if not exists first_submitted_at timestamptz;
alter table public.task add column if not exists closed_at          timestamptz;

update public.task set first_submitted_at = submitted_at
  where submitted_at is not null and first_submitted_at is null;
update public.task set closed_at = coalesce(reviewed_at, updated_at)
  where status in ('approved','cancelled') and closed_at is null;

create table if not exists public.task_event (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.task(id) on delete cascade,
  event       text not null,
  from_status text,
  to_status   text,
  actor_id    uuid references public.user_profile(id),
  detail      text,
  created_at  timestamptz default now()
);
create index if not exists idx_task_event_task_created
  on public.task_event (task_id, created_at);

alter table public.task_event enable row level security;
drop policy if exists task_event_authenticated_all on public.task_event;
create policy task_event_authenticated_all on public.task_event
  for all to authenticated using (true) with check (true);

drop view if exists public.v_task_metrics;
create view public.v_task_metrics
  with (security_invoker = true) as
select
  t.id as task_id, t.title, t.assigned_to as assignee, t.reviewer_id as reviewer,
  t.assigned_by, t.priority, t.status, t.due_date, t.created_at,
  t.first_submitted_at, t.closed_at,
  coalesce(t.rework_count, 0) as rework_count,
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
  (t.status in ('pending','rework')
     and t.due_date is not null
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;
