-- Private-company transportation appointments.
--
-- resident_transportation gains a type discriminator so the Transportation tab
-- can record rides arranged with a private company (Compass, Gina Walker,
-- Gabriela Enriquez, or another named company) alongside the existing
-- MotiveCare broker appointments.
--
--   transport_type         'motivecare' (default; every existing row) | 'private'
--   private_company        private rows only: 'compass' | 'gina_walker' |
--                          'gabriela_enriquez' | 'other'
--   private_company_other  private rows only: free-text company name when
--                          private_company = 'other'
--
-- Nothing else changes: no triggers, no constraints, no function edits.
-- sync_motivecare_prep_alerts and generate_transportation_payment_tasks are
-- left untouched. The UI treats a missing/NULL transport_type as 'motivecare'
-- so it keeps working until this file is deployed.
ALTER TABLE public.resident_transportation
  ADD COLUMN IF NOT EXISTS transport_type text NOT NULL DEFAULT 'motivecare',
  ADD COLUMN IF NOT EXISTS private_company text,
  ADD COLUMN IF NOT EXISTS private_company_other text;
