-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
drop function if exists public.refresh_collection_cases(integer, date, boolean);
notify pgrst, 'reload schema';
