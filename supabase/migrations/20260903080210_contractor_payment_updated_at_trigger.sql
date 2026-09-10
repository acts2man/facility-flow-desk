-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
DROP TRIGGER IF EXISTS set_contractor_payment_updated_at ON public.contractor_payment;
CREATE TRIGGER set_contractor_payment_updated_at
  BEFORE UPDATE ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_contractor_payment_year
  ON public.contractor_payment(staff_id, (date_part('year', pay_date)));

NOTIFY pgrst, 'reload schema';
