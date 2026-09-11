-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.task add column if not exists source_entity_type text;
alter table public.task add column if not exists source_entity_id   uuid;
comment on column public.task.source_entity_type is
  'Optional origin record type for a task, e.g. timecard, resident, facility. Mirrors system_alert.source_entity_type. NULL for manually created tasks.';
create index if not exists idx_task_source_entity
  on public.task (source_entity_type, source_entity_id);
