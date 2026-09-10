-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE schedule_assignment
  ADD COLUMN IF NOT EXISTS ack_status text,
  ADD COLUMN IF NOT EXISTS ack_at timestamptz,
  ADD COLUMN IF NOT EXISTS expected_arrival time,
  ADD COLUMN IF NOT EXISTS absence_reason text;
COMMENT ON COLUMN schedule_assignment.ack_status IS 'Caregiver pre-shift response: confirmed | late | absent. Null = no response yet.';
ALTER TABLE schedule_assignment DROP CONSTRAINT IF EXISTS sched_ack_status_chk;
ALTER TABLE schedule_assignment ADD CONSTRAINT sched_ack_status_chk
  CHECK (ack_status IS NULL OR ack_status IN ('confirmed','late','absent'));
