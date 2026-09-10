-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.kb_category ADD COLUMN IF NOT EXISTS visible_roles text[] NOT NULL DEFAULT '{}';
NOTIFY pgrst, 'reload schema';
