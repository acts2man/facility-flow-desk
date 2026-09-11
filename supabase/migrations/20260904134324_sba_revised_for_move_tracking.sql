-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.resident
  ADD COLUMN IF NOT EXISTS sba_revised_for_move_in  date,
  ADD COLUMN IF NOT EXISTS sba_revised_document_id  uuid REFERENCES public.resident_document(id),
  ADD COLUMN IF NOT EXISTS sba_revised_at           timestamptz,
  ADD COLUMN IF NOT EXISTS sba_revised_by           text;

COMMENT ON COLUMN public.resident.sba_revised_for_move_in IS
  'The move_in_date of the transfer that the SBA document on file covers. A revised SBA carries the SAME authorization date as the original, so dates cannot prove a revised SBA exists -- only this link to the transfer can. A later transfer re-raises revised_sba_needed.';
COMMENT ON COLUMN public.resident.sba_revised_document_id IS
  'The resident_document (type=sba) that was uploaded to satisfy the transfer. Required to close revised_sba_needed.';

NOTIFY pgrst, 'reload schema';
