-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.resident
  ADD COLUMN IF NOT EXISTS sba_transfer_waived_at   timestamptz,
  ADD COLUMN IF NOT EXISTS sba_transfer_waived_by   text,
  ADD COLUMN IF NOT EXISTS sba_transfer_waived_note text;

COMMENT ON COLUMN public.resident.sba_transfer_waived_at IS
  'Set when MasterCare confirmed no revised SBA is needed after a transfer. Suppresses revised_sba_needed only while dated after the last move-in; a later transfer re-raises the alert.';

NOTIFY pgrst, 'reload schema';
