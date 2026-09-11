-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Alternate-name / AKA support on staff profiles, so name aliases (e.g. a caregiver
-- who signs sheets under a different surname) resolve automatically next time.
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS aka_names text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_staff_aka_names ON public.staff USING gin (aka_names);
