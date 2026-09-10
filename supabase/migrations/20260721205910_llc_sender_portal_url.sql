-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE llc_sender ADD COLUMN IF NOT EXISTS portal_base_url text;
COMMENT ON COLUMN llc_sender.portal_base_url IS 'Base URL for this LLC timesheet page, e.g. https://timesheets.abundantpeace.org. Falls back to TIMESHEET_PORTAL_URL env when null.';
