-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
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

alter table public.task_comment enable row level security;
drop policy if exists task_comment_authenticated_all on public.task_comment;
create policy task_comment_authenticated_all on public.task_comment
  for all to authenticated using (true) with check (true);

alter table public.task add column if not exists last_activity_at timestamptz;

update public.task
   set last_activity_at = greatest(
         coalesce(updated_at,        created_at),
         coalesce(submitted_at,      created_at),
         coalesce(reviewed_at,       created_at),
         coalesce(last_reminder_at,  created_at),
         coalesce(created_at,        now())
       )
 where last_activity_at is null;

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
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date) as is_overdue
from public.task t;

grant select on public.v_task_metrics to authenticated, service_role;
