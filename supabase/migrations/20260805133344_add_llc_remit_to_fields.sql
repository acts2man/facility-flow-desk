-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.llc
  ADD COLUMN IF NOT EXISTS remit_to_name text,
  ADD COLUMN IF NOT EXISTS remit_to_address text,
  ADD COLUMN IF NOT EXISTS remit_instructions text;

COMMENT ON COLUMN public.llc.remit_to_name IS 'Payee name for checks. Falls back to invoice remit name when null.';
COMMENT ON COLUMN public.llc.remit_to_address IS 'Mailing address for check payments. Printed on invoice PDF REMIT TO block. NOT the same as principal_address (licensee/legal address).';
COMMENT ON COLUMN public.llc.remit_instructions IS 'Optional extra line under remit address, e.g. "Include invoice # on check memo".';

NOTIFY pgrst, 'reload schema';
