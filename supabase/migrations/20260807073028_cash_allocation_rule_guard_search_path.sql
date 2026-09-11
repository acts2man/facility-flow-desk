-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Pin search_path on the guard, matching apply_cash_allocation and
-- tg_accounting_payment_cash_allocation. The function is SECURITY INVOKER and
-- already fully qualifies public.cash_allocation_rule, so this is defence in
-- depth rather than a live hole — but it clears the Supabase
-- function_search_path_mutable lint and keeps the feature's functions uniform.
CREATE OR REPLACE FUNCTION public.tg_cash_allocation_rule_totals_100()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  v_total numeric(8,2);
BEGIN
  SELECT COALESCE(sum(r.pct), 0) INTO v_total
    FROM public.cash_allocation_rule r
   WHERE r.active = true
     AND v_today BETWEEN r.effective_from AND COALESCE(r.effective_to, 'infinity'::date);

  IF v_total <> 0 AND v_total <> 100 THEN
    RAISE EXCEPTION
      'cash_allocation_rule: active rules effective on % total %, but must total exactly 100.00 (or 0.00 to disable cash allocation entirely)',
      v_today, v_total
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM anon;
REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM authenticated;

NOTIFY pgrst, 'reload schema';
