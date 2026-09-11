-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE facility ADD COLUMN IF NOT EXISTS display_name text;
COMMENT ON COLUMN facility.display_name IS 'Caregiver-facing name. Never contains home numbers. All external surfaces must read this, never facility.name.';
