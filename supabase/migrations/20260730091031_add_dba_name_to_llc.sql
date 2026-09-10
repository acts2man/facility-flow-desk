-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.llc ADD COLUMN IF NOT EXISTS dba_name text;

COMMENT ON COLUMN public.llc.dba_name IS 'Doing-business-as / operating name shown in internal UI. Legal name in llc.name stays authoritative for invoices, licensing and tax documents.';

UPDATE public.llc SET dba_name = 'Abundant Peace' WHERE llc_id = 'LLC-0002';
UPDATE public.llc SET dba_name = 'Golden Legacy Elderly Care' WHERE llc_id = 'LLC-0004';
