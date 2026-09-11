-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.llc
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS website text,
  ADD COLUMN IF NOT EXISTS logo_url text;

COMMENT ON COLUMN public.llc.phone IS 'LLC main contact phone - used on letterhead';
COMMENT ON COLUMN public.llc.email IS 'LLC main contact email - used on letterhead';
COMMENT ON COLUMN public.llc.website IS 'LLC website - optional, used on letterhead';
COMMENT ON COLUMN public.llc.logo_url IS 'Public URL to LLC logo image - used on letterhead';

NOTIFY pgrst, 'reload schema';
