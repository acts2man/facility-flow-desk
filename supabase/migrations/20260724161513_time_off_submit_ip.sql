-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.time_off ADD COLUMN IF NOT EXISTS submit_ip text;
