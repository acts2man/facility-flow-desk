-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.resident
  ADD COLUMN IF NOT EXISTS allergies text,
  ADD COLUMN IF NOT EXISTS code_status text;

ALTER TABLE public.resident
  DROP CONSTRAINT IF EXISTS resident_code_status_check;

ALTER TABLE public.resident
  ADD CONSTRAINT resident_code_status_check
  CHECK (code_status IS NULL OR code_status IN ('full_code','dnr','polst_on_file','unknown'));

COMMENT ON COLUMN public.resident.allergies IS 'Known allergies - medication, food, environmental. Free text list. Empty means not documented, not "no allergies".';
COMMENT ON COLUMN public.resident.code_status IS 'Advance directive status: full_code, dnr, polst_on_file, unknown';

NOTIFY pgrst, 'reload schema';
