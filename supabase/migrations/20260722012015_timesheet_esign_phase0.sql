-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE timecard
  ADD COLUMN IF NOT EXISTS signature_name text,
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS certification_version text,
  ADD COLUMN IF NOT EXISTS break1_out time, ADD COLUMN IF NOT EXISTS break1_in time,
  ADD COLUMN IF NOT EXISTS break2_out time, ADD COLUMN IF NOT EXISTS break2_in time,
  ADD COLUMN IF NOT EXISTS break3_out time, ADD COLUMN IF NOT EXISTS break3_in time,
  ADD COLUMN IF NOT EXISTS extra_breaks jsonb,
  ADD COLUMN IF NOT EXISTS sleep_disclosure_ok boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS sleep_disclosure_reason text,
  ADD COLUMN IF NOT EXISTS sleep_reported_to text,
  ADD COLUMN IF NOT EXISTS sleep_incident_url text,
  ADD COLUMN IF NOT EXISTS self_report_type text,
  ADD COLUMN IF NOT EXISTS expected_arrival time,
  ADD COLUMN IF NOT EXISTS self_report_reason text,
  ADD COLUMN IF NOT EXISTS caregiver_note text,
  ADD COLUMN IF NOT EXISTS entry_source text DEFAULT 'caregiver_self',
  ADD COLUMN IF NOT EXISTS admin_entry_reason text,
  ADD COLUMN IF NOT EXISTS entered_by uuid,
  ADD COLUMN IF NOT EXISTS entered_by_llc_name text,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispute_note text,
  ADD COLUMN IF NOT EXISTS submit_ip text,
  ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS copy_sent_at timestamptz;

ALTER TABLE timecard DROP CONSTRAINT IF EXISTS timecard_entry_source_chk;
ALTER TABLE timecard ADD CONSTRAINT timecard_entry_source_chk
  CHECK (entry_source IN ('caregiver_self','admin_manual'));

ALTER TABLE facility ADD COLUMN IF NOT EXISTS break_count smallint NOT NULL DEFAULT 2;
ALTER TABLE facility DROP CONSTRAINT IF EXISTS facility_break_count_chk;
ALTER TABLE facility ADD CONSTRAINT facility_break_count_chk CHECK (break_count BETWEEN 0 AND 4);

ALTER TABLE staff ADD COLUMN IF NOT EXISTS esign_consent_at timestamptz;

CREATE TABLE IF NOT EXISTS pay_period (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start date NOT NULL,
  period_end date NOT NULL,
  lock_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open',
  locked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pay_period_status_chk CHECK (status IN ('open','locked','finalized')),
  CONSTRAINT pay_period_range_chk CHECK (period_end > period_start),
  CONSTRAINT pay_period_unique UNIQUE (period_start, period_end)
);

CREATE TABLE IF NOT EXISTS llc_sender (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  llc_id text NOT NULL UNIQUE,
  from_address text NOT NULL,
  display_name text NOT NULL,
  reply_to text,
  domain_verified boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS timesheet_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  schedule_assignment_id uuid NOT NULL REFERENCES schedule_assignment(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  llc_id text NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  sent_at timestamptz,
  used_at timestamptz,
  reissue_of uuid,
  status text NOT NULL DEFAULT 'issued',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_link_status_chk CHECK (status IN ('issued','used','expired','revoked'))
);

CREATE INDEX IF NOT EXISTS idx_timesheet_link_assignment ON timesheet_link(schedule_assignment_id);
CREATE INDEX IF NOT EXISTS idx_timesheet_link_valid ON timesheet_link(valid_until) WHERE status='issued';
CREATE INDEX IF NOT EXISTS idx_timecard_workdate ON timecard(work_date, facility_id);
