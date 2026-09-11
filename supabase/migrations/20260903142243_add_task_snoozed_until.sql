-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.task
  ADD COLUMN IF NOT EXISTS snoozed_until date;

COMMENT ON COLUMN public.task.snoozed_until IS
  'Hides the task from queues until this date. Does not change status, due date, or assignee. Cleared by any edit.';

CREATE INDEX IF NOT EXISTS idx_task_snoozed_until
  ON public.task (snoozed_until)
  WHERE snoozed_until IS NOT NULL;

NOTIFY pgrst, 'reload schema';
