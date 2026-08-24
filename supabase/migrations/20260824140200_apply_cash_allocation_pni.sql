-- ── 3 of 5 — the PNI allocation write path, a 1:1 sibling of the payment one ─
--
-- apply_cash_allocation_pni() is apply_cash_allocation() with the SOURCE ROW
-- swapped from accounting_payment to pni_transaction and nothing else changed.
-- Same rule lookup, same 100-percent guard, same largest-remainder penny
-- arithmetic (floor per rule, leftover cents one each by largest fractional
-- remainder, ties by sort_order then recipient_name), same manual-edit guard,
-- same reconstruct-to-the-cent assertion. A $1,755.00 PNI deposit therefore
-- produces exactly what a $1,755.00 payment produces: Mark $877.50 owner_draw B
-- and Javier $877.50 1099 B.
--
-- THE ONE MAPPING THAT IS NOT A LITERAL COPY, and why it is not an invention:
-- accounting_payment marks a void with is_soft_deleted; pni_transaction has no
-- such column. Its "this row is not live" columns are voided_at / deleted_at /
-- written_off_at, plus txn_type ('purchase' is money OUT and can never be a
-- cash-not-deposited deposit). That is the exact same set the RPC guard,
-- isLivePniDeposit() in src/lib/reconcileGrouping.js and the Cash Not Deposited
-- report already use for "a live PNI deposit", so this function agrees with
-- every other consumer in the system rather than inventing a new definition.
--
-- Requires migrations 1 and 2 of this set (the pni_transaction.cash_* columns
-- and payment_allocation.pni_transaction_id) to have run first.

CREATE OR REPLACE FUNCTION public.apply_cash_allocation_pni(p_pni_transaction_id uuid)
RETURNS SETOF public.payment_allocation
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pni       public.pni_transaction%ROWTYPE;
  v_today     date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  v_amount    numeric(12,2);
  v_cents     bigint;
  v_manual    int;
  v_pct_total numeric(8,2);
  v_check     numeric(12,2);
BEGIN
  SELECT * INTO v_pni FROM public.pni_transaction WHERE id = p_pni_transaction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'apply_cash_allocation_pni: pni_transaction % not found', p_pni_transaction_id;
  END IF;

  -- A manual row means a human owns this deposit's split. Skip auto-allocation
  -- entirely and hand back what is already there — deleting the auto siblings
  -- here would silently drop money the user never asked to remove.
  SELECT count(*) INTO v_manual
    FROM public.payment_allocation
   WHERE pni_transaction_id = p_pni_transaction_id AND source = 'manual';

  IF v_manual > 0 THEN
    RETURN QUERY
      SELECT * FROM public.payment_allocation
       WHERE pni_transaction_id = p_pni_transaction_id
       ORDER BY created_at, recipient_name;
    RETURN;
  END IF;

  DELETE FROM public.payment_allocation
   WHERE pni_transaction_id = p_pni_transaction_id AND source = 'auto';

  -- Not allocatable (flag off, not a deposit, voided/deleted/written off, or
  -- non-positive): the delete above IS the whole job. Returns zero rows.
  IF COALESCE(v_pni.cash_not_deposited, false) = false
     OR v_pni.txn_type IS DISTINCT FROM 'deposit'
     OR v_pni.voided_at IS NOT NULL
     OR v_pni.deleted_at IS NOT NULL
     OR v_pni.written_off_at IS NOT NULL
     OR COALESCE(v_pni.amount, 0) <= 0 THEN
    RETURN;
  END IF;

  v_amount := round(v_pni.amount, 2);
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
  -- the deposit. Refuse loudly rather than book a wrong owner-draw / 1099 figure.
  IF v_pct_total <> 100 THEN
    RAISE EXCEPTION
      'apply_cash_allocation_pni: active cash_allocation_rule percentages total % (must be exactly 100) as of %',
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
    (pni_transaction_id, recipient_name, recipient_staff_id, amount, pct,
     payout_type, payout_class, source, rule_id)
  SELECT p_pni_transaction_id,
         ranked.recipient_name,
         ranked.recipient_staff_id,
         (ranked.base_cents + CASE WHEN ranked.rn <= ranked.leftover_cents THEN 1 ELSE 0 END)::numeric / 100.0,
         ranked.pct,
         ranked.payout_type,
         ranked.payout_class,
         'auto',
         ranked.id
    FROM ranked;

  -- Assertion: the split must reconstruct the deposit to the cent.
  SELECT COALESCE(sum(amount), 0) INTO v_check
    FROM public.payment_allocation
   WHERE pni_transaction_id = p_pni_transaction_id;

  IF v_check <> v_amount THEN
    RAISE EXCEPTION
      'apply_cash_allocation_pni: allocation total % does not equal deposit amount % for pni_transaction %',
      v_check, v_amount, p_pni_transaction_id;
  END IF;

  RETURN QUERY
    SELECT * FROM public.payment_allocation
     WHERE pni_transaction_id = p_pni_transaction_id
     ORDER BY created_at, recipient_name;
END;
$$;

COMMENT ON FUNCTION public.apply_cash_allocation_pni(uuid) IS
  'Idempotently rebuilds the source=auto payment_allocation rows for a cash-not-deposited pni_transaction deposit from the active cash_allocation_rule set. Byte-for-byte the same rounding and guards as apply_cash_allocation(uuid); no-op read when any manual row exists. Raises if the active rules do not total 100 percent, or if the resulting split does not equal the deposit amount.';

-- ── Trigger ─────────────────────────────────────────────────────────────────
-- Mirrors tg_accounting_payment_cash_allocation() / the
-- accounting_payment_cash_allocation_aiu trigger exactly. "Voided" for a PNI row
-- means voided_at / deleted_at / written_off_at set (there is no is_soft_deleted
-- on this table), and a purchase is money OUT so it is never eligible.
CREATE OR REPLACE FUNCTION public.tg_pni_transaction_cash_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_eligible boolean;
BEGIN
  v_eligible := COALESCE(NEW.cash_not_deposited, false)
            AND NEW.txn_type = 'deposit'
            AND NEW.voided_at IS NULL
            AND NEW.deleted_at IS NULL
            AND NEW.written_off_at IS NULL
            AND COALESCE(NEW.amount, 0) > 0;

  IF v_eligible THEN
    PERFORM public.apply_cash_allocation_pni(NEW.id);
  ELSIF TG_OP = 'UPDATE' THEN
    -- Flag turned off, deposit voided/deleted/written off, flipped to a
    -- purchase, or amount zeroed: drop the automation's rows. Manual rows
    -- survive — they are the user's record, not ours.
    DELETE FROM public.payment_allocation
     WHERE pni_transaction_id = NEW.id AND source = 'auto';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS pni_transaction_cash_allocation_aiu ON public.pni_transaction;
CREATE TRIGGER pni_transaction_cash_allocation_aiu
  AFTER INSERT OR UPDATE OF cash_not_deposited, txn_type, voided_at, deleted_at, written_off_at, amount
  ON public.pni_transaction
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_pni_transaction_cash_allocation();

-- ── Function grant hardening ────────────────────────────────────────────────
-- Same treatment 20260806000200 gave the payment pair: Postgres grants EXECUTE
-- to PUBLIC on every new function, which for a SECURITY DEFINER function in the
-- exposed `public` schema lets `anon` call it over /rest/v1/rpc without signing
-- in (flagged by the Supabase security advisor). apply_cash_allocation_pni stays
-- callable by signed-in users; the trigger function is only ever invoked by the
-- trigger, which runs as the table owner and needs no grant at all.
REVOKE ALL ON FUNCTION public.apply_cash_allocation_pni(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_cash_allocation_pni(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_cash_allocation_pni(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tg_pni_transaction_cash_allocation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tg_pni_transaction_cash_allocation() FROM anon;
REVOKE ALL ON FUNCTION public.tg_pni_transaction_cash_allocation() FROM authenticated;

NOTIFY pgrst, 'reload schema';
