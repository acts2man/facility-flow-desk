-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;

ALTER TABLE public.schedule_assignment
  ALTER COLUMN staff_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source_name        text,
  ADD COLUMN IF NOT EXISTS source_home_number text,
  ADD COLUMN IF NOT EXISTS match_confidence   text DEFAULT 'exact';

CREATE TABLE IF NOT EXISTS public.schedule_name_map (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_name  text NOT NULL UNIQUE,
  staff_id     uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  confidence   text NOT NULL DEFAULT 'unmatched',
  status       text NOT NULL DEFAULT 'pending',
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_map_conf   CHECK (confidence IN ('exact','high','fuzzy','unmatched')),
  CONSTRAINT chk_map_status CHECK (status IN ('pending','confirmed','rejected'))
);
