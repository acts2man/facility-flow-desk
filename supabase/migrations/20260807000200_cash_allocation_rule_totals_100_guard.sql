-- Write-time guard: the active, currently-effective cash_allocation_rule rows
-- must total exactly 100.00.
--
-- apply_cash_allocation() already refuses to allocate against a broken rule set,
-- but that fires at PAYMENT time — the operator who broke the rules is long gone
-- and the person who finds out is whoever posts the next cash payment. This
-- catches it at the point of the mistake, and names the total so the fix is
-- obvious. The assertion inside apply_cash_allocation is deliberately left in
-- place as the second line of defence.
--
-- DEFERRABLE INITIALLY DEFERRED is the whole reason this is a CONSTRAINT
-- TRIGGER: rebalancing a split is inherently multi-statement (Mark 50->60 AND
-- Javier 50->40), and a non-deferred check would fail on the intermediate 110.
-- Deferred, the check runs once at COMMIT against the final state.
--
-- ZERO IS ALLOWED, deliberately. A strict "always exactly 100" would make it
-- impossible to ever deactivate the last rule or delete the seed rows — you
-- could never turn the automation off. apply_cash_allocation() already treats a
-- 0 total as "no rule in force, nothing to split" rather than an error, so
-- allowing 0 here keeps the two in agreement. Anything else (1..99, 101+) is a
-- misconfiguration and is rejected.
-- search_path is pinned to match apply_cash_allocation and
-- tg_accounting_payment_cash_allocation. This function is SECURITY INVOKER and
-- already fully qualifies public.cash_allocation_rule, so it is defence in depth
-- rather than a live hole — but it clears the Supabase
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

COMMENT ON FUNCTION public.tg_cash_allocation_rule_totals_100() IS
  'Deferred constraint trigger body. Rejects a cash_allocation_rule change that leaves the active, currently-effective rules totalling anything other than 100.00 (0.00 allowed = allocation disabled).';

DROP TRIGGER IF EXISTS cash_allocation_rule_totals_100 ON public.cash_allocation_rule;
CREATE CONSTRAINT TRIGGER cash_allocation_rule_totals_100
  AFTER INSERT OR UPDATE OR DELETE
  ON public.cash_allocation_rule
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_cash_allocation_rule_totals_100();

-- Trigger functions are invoked by the trigger as the table owner and need no
-- EXECUTE grant; Postgres hands one to PUBLIC by default, so take it back
-- (matches the hardening applied to the other functions in this feature).
REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM anon;
REVOKE ALL ON FUNCTION public.tg_cash_allocation_rule_totals_100() FROM authenticated;

NOTIFY pgrst, 'reload schema';
