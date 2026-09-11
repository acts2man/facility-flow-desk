-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.compliance_task rename to task;

alter policy compliance_task_authenticated_all on public.task
  rename to task_authenticated_all;

alter table public.task alter column care_home_id drop not null;
alter table public.task alter column task_type    drop not null;

alter table public.task add column if not exists title               text;
alter table public.task add column if not exists description         text;
alter table public.task add column if not exists acceptance_criteria text;
alter table public.task add column if not exists assigned_to         uuid references public.user_profile(id);
alter table public.task add column if not exists assigned_by         uuid references public.user_profile(id);
alter table public.task add column if not exists reviewer_id         uuid references public.user_profile(id);
alter table public.task add column if not exists priority            text default 'normal';
alter table public.task add column if not exists source              text default 'manual';
alter table public.task add column if not exists rework_count        integer default 0;
alter table public.task add column if not exists submitted_at        timestamptz;
alter table public.task add column if not exists reviewed_at         timestamptz;
alter table public.task add column if not exists review_note         text;
alter table public.task add column if not exists escalated_at        timestamptz;
alter table public.task add column if not exists resident_id         uuid;
alter table public.task add column if not exists facility_id         uuid;

alter table public.task alter column title               set not null;
alter table public.task alter column acceptance_criteria set not null;

alter table public.task alter column status set default 'pending';
alter table public.task drop constraint if exists task_status_check;
alter table public.task add  constraint task_status_check
  check (status in ('pending','submitted','approved','rework','cancelled'));

alter table public.task drop constraint if exists task_priority_check;
alter table public.task add  constraint task_priority_check
  check (priority in ('low','normal','high'));

alter table public.task drop constraint if exists task_source_check;
alter table public.task add  constraint task_source_check
  check (source in ('manual','auto'));

create or replace function public.task_sync_completed_flag()
returns trigger
language plpgsql
as $fix$
begin
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' and new.completed_datetime is null then
    new.completed_datetime := now();
  end if;
  new.updated_at := now();
  return new;
end;
$fix$;

drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

create index if not exists idx_task_assigned_to_status on public.task (assigned_to, status);
create index if not exists idx_task_reviewer_status     on public.task (reviewer_id, status);
create index if not exists idx_task_due_date            on public.task (due_date);
