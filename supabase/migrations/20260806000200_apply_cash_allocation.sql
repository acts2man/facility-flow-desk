-- ── apply_cash_allocation(p_payment_id) ─────────────────────────────────────
-- Materialises the standing cash_allocation_rule split onto one payment.
--
-- Idempotent by construction: it deletes and rebuilds its own source='auto'
-- rows. source='manual' rows are never touched, and their mere presence makes
-- the function a no-op read — once a human edits a payment's split, the
-- automation stops fighting them for that payment.
--
-- Pennies are assigned largest-remainder: each rule gets floor(amount*pct),
-- then the leftover cents go one each to the largest fractional remainders,
-- ties broken by sort_order ascending. The total is asserted to equal the
-- payment amount to the cent before the function returns.
CREATE OR REPLACE FUNCTION public.apply_cash_allocation(p_payment_id uuid)
RETURNS SETOF public.payment_allocation
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pay       public.accounting_payment%ROWTYPE;
  v_today     date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  v_amount    numeric(12,2);
  v_cents     bigint;
  v_manual    int;
  v_pct_total numeric(8,2);
  v_check     numeric(12,2);
BEGIN
  SELECT * INTO v_pay FROM public.accounting_payment WHERE id = p_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'apply_cash_allocation: payment % not found', p_payment_id;
  END IF;

  -- A manual row means a human owns this payment's split. Skip auto-allocation
  -- entirely and hand back what is already there — deleting the auto siblings
  -- here would silently drop money the user never asked to remove.
  SELECT count(*) INTO v_manual
    FROM public.payment_allocation
   WHERE payment_id = p_payment_id AND source = 'manual';

  IF v_manual > 0 THEN
    RETURN QUERY
      SELECT * FROM public.payment_allocation
       WHERE payment_id = p_payment_id
       ORDER BY created_at, recipient_name;
    RETURN;
  END IF;

  DELETE FROM public.payment_allocation
   WHERE payment_id = p_payment_id AND source = 'auto';

  -- Not allocatable (flag off, voided via is_soft_deleted, or non-positive):
  -- the delete above IS the whole job. Returns zero rows.
  IF COALESCE(v_pay.cash_not_deposited, false) = false
     OR COALESCE(v_pay.is_soft_deleted, false) = true
     OR COALESCE(v_pay.amount, 0) <= 0 THEN
    RETURN;
  END IF;

  v_amount := round(v_pay.amount, 2);
  v_cents  := round(v_amount * 100)::bigint;

  SELECT COALESCE(sum(r.pct), 0) INTO v_pct_total
    FROM public.cash_allocation_rule r
   WHERE r.active = true
     AND v_today BETWEEN r.effective_from AND COALESCE(r.effective_to, 'infinity'::date);

  -- No rule in force today -> nothing to split. Not an error: it is how you
  -- turn the automation off (deactivate/expire every rule).
  IF v_pct_total = 0 THEN
    RETURN;
  END IF;

  -- Anything other than exactly 100 percent cannot produce a split that totals
  -- the payment. Refuse loudly rather than book a wrong owner-draw / 1099 figure.
  IF v_pct_total <> 100 THEN
    RAISE EXCEPTION
      'apply_cash_allocation: active cash_allocation_rule percentages total % (must be exactly 100) as of %',
      v_pct_total, v_today;
  END IF;

  WITH rules AS (
    SELECT r.id, r.recipient_name, r.recipient_staff_id, r.pct,
           r.payout_type, r.payout_class, r.sort_order
      FROM public.cash_allocation_rule r
     WHERE r.active = true
       AND v_today BETWEEN r.effective_from AND COALESCE(r.effective_to, 'infinity'::date)
  ),
  calc AS (
    SELECT rules.*,
           floor(v_cents * rules.pct / 100.0)::bigint AS base_cents,
           (v_cents * rules.pct / 100.0)
             - floor(v_cents * rules.pct / 100.0)      AS frac
      FROM rules
  ),
  ranked AS (
    SELECT calc.*,
           row_number() OVER (
             ORDER BY calc.frac DESC, calc.sort_order ASC, calc.recipient_name ASC
           ) AS rn,
           v_cents - sum(calc.base_cents) OVER () AS leftover_cents
      FROM calc
  )
  INSERT INTO public.payment_allocation
    (payment_id, recipient_name, recipient_staff_id, amount, pct,
     payout_type, payout_class, source, rule_id)
  SELECT p_payment_id,
         ranked.recipient_name,
         ranked.recipient_staff_id,
         (ranked.base_cents + CASE WHEN ranked.rn <= ranked.leftover_cents THEN 1 ELSE 0 END)::numeric / 100.0,
         ranked.pct,
         ranked.payout_type,
         ranked.payout_class,
         'auto',
         ranked.id
    FROM ranked;

  -- Assertion: the split must reconstruct the payment to the cent.
  SELECT COALESCE(sum(amount), 0) INTO v_check
    FROM public.payment_allocation
   WHERE payment_id = p_payment_id;

  IF v_check <> v_amount THEN
    RAISE EXCEPTION
      'apply_cash_allocation: allocation total % does not equal payment amount % for payment %',
      v_check, v_amount, p_payment_id;
  END IF;

  RETURN QUERY
    SELECT * FROM public.payment_allocation
     WHERE payment_id = p_payment_id
     ORDER BY created_at, recipient_name;
END;
$$;

COMMENT ON FUNCTION public.apply_cash_allocation(uuid) IS
  'Idempotently rebuilds the source=auto payment_allocation rows for a cash-not-deposited payment from the active cash_allocation_rule set. No-op read when any manual row exists. Raises if the active rules do not total 100 percent, or if the resulting split does not equal the payment amount.';

GRANT EXECUTE ON FUNCTION public.apply_cash_allocation(uuid) TO authenticated, service_role;

-- ── Trigger ─────────────────────────────────────────────────────────────────
-- Keeps auto allocations in lockstep with the payment. Note there is no 'void'
-- payment status in this schema: voiding sets is_soft_deleted = true (that is
-- what edit_payment_amount does), so that is what "voided" means here.
CREATE OR REPLACE FUNCTION public.tg_accounting_payment_cash_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_eligible boolean;
BEGIN
  v_eligible := COALESCE(NEW.cash_not_deposited, false)
            AND COALESCE(NEW.is_soft_deleted, false) = false
            AND COALESCE(NEW.amount, 0) > 0;

  IF v_eligible THEN
    PERFORM public.apply_cash_allocation(NEW.id);
  ELSIF TG_OP = 'UPDATE' THEN
    -- Flag turned off, payment voided, or amount zeroed: drop the automation's
    -- rows. Manual rows survive — they are the user's record, not ours.
    DELETE FROM public.payment_allocation
     WHERE payment_id = NEW.id AND source = 'auto';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS accounting_payment_cash_allocation_aiu ON public.accounting_payment;
CREATE TRIGGER accounting_payment_cash_allocation_aiu
  AFTER INSERT OR UPDATE OF cash_not_deposited, is_soft_deleted, amount
  ON public.accounting_payment
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_accounting_payment_cash_allocation();

-- ── v_payout_summary ────────────────────────────────────────────────────────
-- One row per recipient x payout_type x payout_class x calendar year, unioning
-- the two places money leaves the business:
--   class A — disbursement_entry (the existing staff payout ledger)
--   class B — payment_allocation (cash-not-deposited splits)
-- so Mark and Javier appear in the same report as everyone else.
--
-- Year basis: payment_date for cash, disbursement_batch.period_end for payouts
-- (the entry ledger carries no pay date of its own). Draft batches are excluded
-- — that money has not gone out yet. Disbursement entries are contractor
-- payouts, hence payout_type '1099'.
CREATE OR REPLACE VIEW public.v_payout_summary
WITH (security_invoker = on) AS
WITH cash AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM p.payment_date)::int AS calendar_year,
         pa.amount
    FROM public.payment_allocation pa
    JOIN public.accounting_payment p ON p.id = pa.payment_id
   WHERE COALESCE(p.is_soft_deleted, false) = false
     AND COALESCE(p.cash_not_deposited, false) = true
     AND p.payment_date IS NOT NULL
),
disb AS (
  SELECT COALESCE(
           NULLIF(btrim(de.staff_name), ''),
           NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
         ) AS recipient_name,
         '1099'::text AS payout_type,
         COALESCE(de.payout_class, 'A') AS payout_class,
         EXTRACT(YEAR FROM db.period_end)::int AS calendar_year,
         de.net_disbursement AS amount
    FROM public.disbursement_entry de
    JOIN public.disbursement_batch db ON db.id = de.batch_id
    LEFT JOIN public.staff s ON s.id = de.staff_id
   WHERE COALESCE(db.status, '') <> 'draft'
     AND db.period_end IS NOT NULL
)
SELECT u.recipient_name,
       u.payout_type,
       u.payout_class,
       u.calendar_year,
       count(*)::bigint          AS payout_count,
       round(sum(u.amount), 2)   AS total_amount
  FROM (SELECT * FROM cash UNION ALL SELECT * FROM disb) u
 WHERE u.recipient_name IS NOT NULL
 GROUP BY u.recipient_name, u.payout_type, u.payout_class, u.calendar_year;

COMMENT ON VIEW public.v_payout_summary IS
  'Year-end payout rollup by recipient. Class A = disbursement_entry (staff payout ledger, year from batch period_end, draft batches excluded). Class B = payment_allocation cash splits (year from payment_date).';

GRANT SELECT ON public.v_payout_summary TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- ── Function grant hardening ────────────────────────────────────────────────
-- Postgres grants EXECUTE to PUBLIC on every new function, which for a
-- SECURITY DEFINER function in the exposed `public` schema means the `anon`
-- role can call it over /rest/v1/rpc without signing in (flagged by the
-- Supabase security advisor). Neither of these is meant to be reachable that
-- way. apply_cash_allocation stays callable by signed-in users; the trigger
-- function is only ever invoked by the trigger, which runs as the table owner
-- and needs no grant at all.
REVOKE ALL ON FUNCTION public.apply_cash_allocation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_cash_allocation(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_cash_allocation(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM anon;
REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM authenticated;

NOTIFY pgrst, 'reload schema';
