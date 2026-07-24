-- Task ↔ source-record linkage — let a task point at any origin record.
--
-- Purpose: so an origin lane (e.g. the timesheet lane) can raise a task that
-- references the record it came from — a timecard-correction task pointing at
-- its timecard — instead of building its own approval queue. This migration
-- ONLY adds the linkage columns + index; it does NOT create source-linked
-- tasks (that flow lives in the origin lane, a separate PR).
--
-- IMPORTANT: This migration MUST be applied to the Supabase project BEFORE the
-- accompanying Tasks page change is merged/published. The page reads
-- task.source_entity_type to decide whether to show a "From timecard" chip; the
-- read is null-safe, but the columns should exist so the chip can ever appear.
--
-- Columns are nullable with no default, so every existing task row (all
-- manually created) simply keeps source_entity_type = NULL and shows no chip.

alter table public.task add column if not exists source_entity_type text;
alter table public.task add column if not exists source_entity_id   uuid;

comment on column public.task.source_entity_type is
  'Optional origin record type for a task, e.g. timecard, resident, facility.
   Mirrors system_alert.source_entity_type. NULL for manually created tasks.';

create index if not exists idx_task_source_entity
  on public.task (source_entity_type, source_entity_id);
