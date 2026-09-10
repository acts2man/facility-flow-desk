-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.timecard add column if not exists rejection_note text;
alter table public.timecard add column if not exists rejected_by    uuid;
alter table public.timecard add column if not exists rejected_at    timestamptz;

alter table public.task add column if not exists timecard_id uuid;
create index if not exists idx_task_timecard_id on public.task (timecard_id);

alter table public.task drop constraint if exists task_source_check;
alter table public.task add  constraint task_source_check
  check (source in ('manual','auto','timecard_reject'));
