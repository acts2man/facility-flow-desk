-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.get_staff_payment_history(p_staff_id uuid)
RETURNS TABLE (
  id uuid, pay_date date, period_start date, period_end date,
  llc_name text, facility_name text, method text, reference text,
  days numeric, rate numeric, gross numeric, adjustments_total numeric,
  loan_deduction numeric, net_amount numeric, payment_type text,
  taxable_1099 boolean, status text, source text, notes text
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT cp.id, cp.pay_date, cp.period_start, cp.period_end,
         COALESCE(l.name, cp.llc_id), f.name, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source, cp.notes
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  LEFT JOIN facility f ON f.id = cp.facility_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided'
  ORDER BY cp.pay_date DESC, cp.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.get_staff_1099_totals(p_staff_id uuid)
RETURNS TABLE (tax_year int, llc_id text, llc_name text, total numeric, payment_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT date_part('year', cp.pay_date)::int, cp.llc_id, COALESCE(l.name, cp.llc_id),
         SUM(cp.net_amount), COUNT(*)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$$;

GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
