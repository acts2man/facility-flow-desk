-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE TABLE IF NOT EXISTS public.schedule_import_raw (
  id           bigint generated always as identity primary key,
  tab          text,
  home_number  text,
  service_date date,
  source_name  text,
  loaded_at    timestamptz NOT NULL DEFAULT now()
);
-- temporary: allow the browser (anon) to load rows into this throwaway staging table
GRANT INSERT, SELECT ON public.schedule_import_raw TO anon;
