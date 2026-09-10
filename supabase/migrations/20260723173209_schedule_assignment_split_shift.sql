-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS split_group_id uuid,
  ADD COLUMN IF NOT EXISTS is_pay_home boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS schedule_assignment_split_group_idx
  ON public.schedule_assignment (split_group_id) WHERE split_group_id IS NOT NULL;
COMMENT ON COLUMN public.schedule_assignment.split_group_id IS 'Links the two rows of one caregiver split day. NULL = normal single-home day.';
COMMENT ON COLUMN public.schedule_assignment.is_pay_home IS 'TRUE on the start (07:00) home. Whether pay follows this home alone or is apportioned across both is a business decision still open with ops.';
