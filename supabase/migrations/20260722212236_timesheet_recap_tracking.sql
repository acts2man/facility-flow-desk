-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE TABLE IF NOT EXISTS timesheet_recap (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL,
  llc_id text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  days_count integer NOT NULL DEFAULT 0,
  estimated_total numeric(12,2),
  sent_at timestamptz,
  resend_id text,
  sent_by uuid,
  status text NOT NULL DEFAULT 'queued',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recap_status_chk CHECK (status IN ('queued','sent','failed','skipped')),
  CONSTRAINT recap_unique UNIQUE (staff_id, llc_id, period_start, period_end)
);
CREATE INDEX IF NOT EXISTS idx_recap_queued ON timesheet_recap(status) WHERE status='queued';
COMMENT ON TABLE timesheet_recap IS 'One row per caregiver per LLC per pay period. Unique key prevents double-sending a recap.';
