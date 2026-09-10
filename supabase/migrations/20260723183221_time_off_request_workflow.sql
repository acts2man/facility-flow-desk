-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.time_off
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS requested_via text,
  ADD COLUMN IF NOT EXISTS decided_by uuid,
  ADD COLUMN IF NOT EXISTS decided_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision_note text;

ALTER TABLE public.time_off DROP CONSTRAINT IF EXISTS time_off_status_chk;
ALTER TABLE public.time_off ADD CONSTRAINT time_off_status_chk
  CHECK (status IN ('requested','approved','denied','cancelled'));

COMMENT ON COLUMN public.time_off.status IS 'requested = caregiver asked and it awaits a decision. Existing office-entered rows default to approved so nothing changes retroactively.';
COMMENT ON COLUMN public.time_off.requested_via IS 'timesheet_link | office | phone — how the request reached us.';

CREATE INDEX IF NOT EXISTS time_off_pending_idx ON public.time_off (status) WHERE status = 'requested';
