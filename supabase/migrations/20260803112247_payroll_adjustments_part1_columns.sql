-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.disbursement_entry ADD COLUMN IF NOT EXISTS adjustments_total numeric NOT NULL DEFAULT 0;
ALTER TABLE public.disbursement_entry ADD COLUMN IF NOT EXISTS net_disbursement numeric NOT NULL DEFAULT 0;
UPDATE public.disbursement_entry SET net_disbursement = gross_disbursement
 WHERE net_disbursement = 0 AND gross_disbursement <> 0;

ALTER TABLE public.disbursement_batch ADD COLUMN IF NOT EXISTS total_adjustments numeric NOT NULL DEFAULT 0;
ALTER TABLE public.disbursement_batch ADD COLUMN IF NOT EXISTS total_net numeric NOT NULL DEFAULT 0;
UPDATE public.disbursement_batch SET total_net = total_gross
 WHERE total_net = 0 AND total_gross <> 0;

ALTER TABLE public.staff_payroll_adjustment ADD COLUMN IF NOT EXISTS applied_batch_id uuid;
ALTER TABLE public.staff_payroll_adjustment ADD COLUMN IF NOT EXISTS applied_at timestamptz;

DO $fix$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
     WHERE conname='staff_payroll_adjustment_applied_batch_id_fkey'
       AND conrelid='public.staff_payroll_adjustment'::regclass) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_applied_batch_id_fkey
      FOREIGN KEY (applied_batch_id) REFERENCES public.disbursement_batch(id) ON DELETE SET NULL;
  END IF;
END $fix$;

CREATE OR REPLACE FUNCTION public.spa_derive_taxable_1099()
RETURNS trigger LANGUAGE plpgsql AS $fix$
begin
  new.taxable_1099 := (new.adjustment_type = 'addition');
  return new;
end $fix$;

DROP TRIGGER IF EXISTS trg_spa_derive_taxable_1099 ON public.staff_payroll_adjustment;
CREATE TRIGGER trg_spa_derive_taxable_1099
  BEFORE INSERT OR UPDATE ON public.staff_payroll_adjustment
  FOR EACH ROW EXECUTE FUNCTION public.spa_derive_taxable_1099();

ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN taxable_1099 SET DEFAULT false;

DO $fix$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
     WHERE conname='staff_payroll_adjustment_taxable_1099_derived'
       AND conrelid='public.staff_payroll_adjustment'::regclass) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_taxable_1099_derived
      CHECK (taxable_1099 = (adjustment_type = 'addition'));
  END IF;
END $fix$;

CREATE INDEX IF NOT EXISTS idx_spa_unapplied_lookup
  ON public.staff_payroll_adjustment (staff_id, llc_id, period_start)
  WHERE applied = false;

DO $fix$
DECLARE v_nulls integer;
BEGIN
  SELECT count(*) INTO v_nulls FROM public.staff_payroll_adjustment WHERE llc_id IS NULL;
  IF v_nulls > 0 THEN
    RAISE WARNING '[SKIPPED] llc_id NOT NULL not applied: % NULL row(s).', v_nulls;
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='staff_payroll_adjustment'
       AND column_name='llc_id' AND is_nullable='NO') THEN
    RAISE NOTICE 'already NOT NULL';
  ELSE
    ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id SET NOT NULL;
  END IF;
END $fix$;
