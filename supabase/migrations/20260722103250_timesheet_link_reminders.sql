-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE timesheet_link
  ADD COLUMN IF NOT EXISTS reminder1_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder2_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder3_sent_at timestamptz;
COMMENT ON COLUMN timesheet_link.reminder1_sent_at IS 'Two hours before shift end';
COMMENT ON COLUMN timesheet_link.reminder2_sent_at IS 'At shift end';
COMMENT ON COLUMN timesheet_link.reminder3_sent_at IS 'Five minutes before the link expires';
