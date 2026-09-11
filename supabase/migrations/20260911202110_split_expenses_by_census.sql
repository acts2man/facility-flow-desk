-- Split un-attributable expenses across a company's homes by resident census.
--
-- Owner decision: when an expense (Walmart, card purchases, consulting fees,
-- supplies, etc.) can't be tied to one home, split it across that LLC's
-- homes in proportion to resident census that month. A company with a single
-- home just assigns directly — no split needed — but this RPC still produces
-- a correct (100%, one-row) result for that case (see the single-home test).
--
-- Two objects:
--   1. census_by_facility(p_llc_id, p_month) — read-only census lookup with
--      prior-month fallback.
--   2. split_transaction_by_census(p_bank_transaction_id, p_expense_category_id,
--      p_month) — writes transaction_allocation rows for a bank_transaction,
--      one per home, proportional to census, with the rounding remainder
--      assigned to the largest home so the split always sums EXACTLY to the
--      transaction's amount.
--
-- Guarded by has_finance_access(), same pattern as every other finance RPC in
-- this codebase (see e.g. paid_requires_payment.sql).

-- ── 1. census_by_facility ────────────────────────────────────────────────
--
-- resident_count = COUNT(DISTINCT resident_id) from accounting_invoice (any
-- payer, legacy or CRM import — no payer_alias_id filter) that is:
--   - not void (status <> 'void')
--   - not soft-deleted (is_soft_deleted is not true)
--   - has a service period (period_start..period_end) overlapping the given
--     month
-- grouped by invoice.facility_id, scoped to facilities belonging to p_llc_id.
--
-- Fallback: if the target month has zero qualifying invoices, fall back to
-- the most recent PRIOR month (by invoice period_start) that does have some.
-- If there is no qualifying data at all (not this month, not any earlier
-- one), the function returns an EMPTY result set — callers (in particular
-- split_transaction_by_census) must detect that and refuse to fabricate a
-- split.
CREATE OR REPLACE FUNCTION public.census_by_facility(p_llc_id text, p_month date)
RETURNS TABLE (
  facility_id     uuid,
  facility_name   text,
  resident_count  bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_target_month date := date_trunc('month', p_month)::date;
  v_use_month    date;
  v_month_start  date;
  v_month_end    date;
BEGIN
  IF NOT public.has_finance_access() THEN
    RAISE EXCEPTION 'Not authorized to read census data';
  END IF;

  v_month_start := v_target_month;
  v_month_end   := (v_target_month + INTERVAL '1 month - 1 day')::date;

  IF EXISTS (
    SELECT 1
    FROM accounting_invoice ai
    JOIN facility f ON f.id = ai.facility_id
    WHERE f.llc_id = p_llc_id
      AND COALESCE(ai.status, '') <> 'void'
      AND COALESCE(ai.is_soft_deleted, false) = false
      AND ai.period_start <= v_month_end
      AND ai.period_end   >= v_month_start
  ) THEN
    v_use_month := v_target_month;
  ELSE
    -- Fall back to the most recent PRIOR month (by invoice period_start)
    -- that has any qualifying invoice for this LLC. NULL if none exists —
    -- the RETURN below then yields an empty result set.
    SELECT date_trunc('month', ai.period_start)::date
      INTO v_use_month
      FROM accounting_invoice ai
      JOIN facility f ON f.id = ai.facility_id
     WHERE f.llc_id = p_llc_id
       AND COALESCE(ai.status, '') <> 'void'
       AND COALESCE(ai.is_soft_deleted, false) = false
       AND date_trunc('month', ai.period_start)::date < v_target_month
     ORDER BY date_trunc('month', ai.period_start)::date DESC
     LIMIT 1;
  END IF;

  IF v_use_month IS NULL THEN
    RETURN; -- no qualifying data at all — empty result set, caller must handle
  END IF;

  v_month_start := v_use_month;
  v_month_end   := (v_use_month + INTERVAL '1 month - 1 day')::date;

  RETURN QUERY
  SELECT
    f.id,
    f.name,
    COUNT(DISTINCT ai.resident_id)::bigint AS resident_count
  FROM accounting_invoice ai
  JOIN facility f ON f.id = ai.facility_id
  WHERE f.llc_id = p_llc_id
    AND COALESCE(ai.status, '') <> 'void'
    AND COALESCE(ai.is_soft_deleted, false) = false
    AND ai.period_start <= v_month_end
    AND ai.period_end   >= v_month_start
  GROUP BY f.id, f.name
  ORDER BY COUNT(DISTINCT ai.resident_id) DESC, f.name ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.census_by_facility(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.census_by_facility(text, date) TO authenticated;


-- ── 2. split_transaction_by_census ──────────────────────────────────────
--
-- p_month defaults to the transaction's own month, derived from
-- bank_transaction.transaction_date. That column is already a plain `date`
-- (a Pacific-Time business date recorded at import — never a UTC
-- timestamptz), so there is no UTC slice to avoid here per CLAUDE.md
-- section 3 rule 10 / src/lib/dateLA.js — the rule targets deriving a
-- calendar date from a timestamp; transaction_date already IS the calendar
-- date. It is simply truncated to its month.
--
-- LLC derivation: bank_transaction.llc_id is the bank account's own LLC
-- (set from BankAccount at import) — not a resident-chain denormalized
-- field, so CLAUDE.md's "never trust Resident.llc_id" rule does not apply
-- here. It is the SAME field apply_vendor_rules already treats as the
-- source of truth for a transaction's LLC (see bt.llc_id in that function).
--
-- Rounding invariant: each home's raw share is ROUND(total * count / total_count, 2).
-- Summing those roundings can miss the exact total by a few cents (e.g.
-- $1000 / 24 residents does not divide evenly in cents). The ENTIRE leftover
-- (never spread across several homes) is assigned to the single LARGEST home
-- by resident_count (ties broken by facility_name ASC, deterministic), so
-- SUM(transaction_allocation.amount) for this transaction always equals the
-- transaction's amount EXACTLY — see tests in
-- src/lib/__tests__/censusSplit.test.js for the JS mirror of this math and
-- the SQL itself for the source of truth.
CREATE OR REPLACE FUNCTION public.split_transaction_by_census(
  p_bank_transaction_id uuid,
  p_expense_category_id uuid,
  p_month date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_txn        bank_transaction%ROWTYPE;
  v_llc_id     text;
  v_month      date;
  v_total_cnt  numeric;
  v_rows       jsonb;
BEGIN
  IF NOT public.has_finance_access() THEN
    RAISE EXCEPTION 'Not authorized to split transactions by census';
  END IF;

  SELECT * INTO v_txn FROM bank_transaction WHERE id = p_bank_transaction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank transaction % not found', p_bank_transaction_id;
  END IF;

  v_llc_id := v_txn.llc_id;
  IF v_llc_id IS NULL THEN
    RAISE EXCEPTION 'Bank transaction % has no llc_id — cannot derive a census split', p_bank_transaction_id;
  END IF;

  IF p_expense_category_id IS NULL THEN
    RAISE EXCEPTION 'p_expense_category_id is required';
  END IF;

  v_month := date_trunc('month', COALESCE(p_month, v_txn.transaction_date))::date;

  SELECT COALESCE(SUM(resident_count), 0)
    INTO v_total_cnt
    FROM public.census_by_facility(v_llc_id, v_month);

  IF v_total_cnt IS NULL OR v_total_cnt = 0 THEN
    RAISE EXCEPTION 'No census data found for this company in % or any earlier month — cannot split by census. Code this transaction to a home manually.',
      to_char(v_month, 'Mon YYYY');
  END IF;

  DELETE FROM transaction_allocation WHERE bank_transaction_id = p_bank_transaction_id;

  WITH census AS (
    SELECT * FROM public.census_by_facility(v_llc_id, v_month)
  ),
  computed AS (
    SELECT
      c.facility_id,
      c.facility_name,
      c.resident_count,
      ROUND(v_txn.amount * c.resident_count / v_total_cnt, 2) AS raw_amount,
      ROW_NUMBER() OVER (ORDER BY c.resident_count DESC, c.facility_name ASC) AS rn
    FROM census c
  ),
  totals AS (
    SELECT SUM(raw_amount) AS rounded_sum FROM computed
  )
  INSERT INTO transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
  SELECT
    p_bank_transaction_id,
    c.facility_id,
    p_expense_category_id,
    -- The entire rounding remainder (can be positive or negative, usually a
    -- few cents) lands on rn = 1 — the single largest home — never spread.
    c.raw_amount + CASE WHEN c.rn = 1 THEN (v_txn.amount - t.rounded_sum) ELSE 0 END,
    format('Census split — %s: %s of %s residents (%s)',
           c.facility_name, c.resident_count, v_total_cnt::int, to_char(v_month, 'Mon YYYY'))
  FROM computed c CROSS JOIN totals t;

  UPDATE bank_transaction
     SET status = 'coded', updated_at = now()
   WHERE id = p_bank_transaction_id;

  SELECT jsonb_agg(
           jsonb_build_object(
             'facility_id', ta.facility_id,
             'amount', ta.amount,
             'notes', ta.notes
           ) ORDER BY ta.amount DESC
         )
    INTO v_rows
    FROM transaction_allocation ta
   WHERE ta.bank_transaction_id = p_bank_transaction_id;

  RETURN jsonb_build_object(
    'bank_transaction_id', p_bank_transaction_id,
    'llc_id', v_llc_id,
    'month', to_char(v_month, 'YYYY-MM'),
    'total_amount', v_txn.amount,
    'total_residents', v_total_cnt,
    'allocations', v_rows
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.split_transaction_by_census(uuid, uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.split_transaction_by_census(uuid, uuid, date) TO authenticated;


-- ── 3. vendor_rule: "split by census" as a rule action ──────────────────
--
-- Recurring vendors (e.g. Walmart) can be marked to auto-split by census
-- going forward instead of resolving to one facility.
ALTER TABLE public.vendor_rule
  ADD COLUMN IF NOT EXISTS split_by_census boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.vendor_rule.split_by_census IS
  'When true, apply_vendor_rules codes a match by calling split_transaction_by_census (one allocation row per home, proportional to that LLC''s resident census) instead of resolving a single facility_id.';


-- ── 4. apply_vendor_rules: honor split_by_census ─────────────────────────
--
-- Same matching loop as before (see vendorRules.js header comment — do not
-- change match semantics). The only change: when the matched rule has
-- split_by_census = true, a fully-coded row is produced by calling
-- split_transaction_by_census() instead of writing one facility_id-bound
-- allocation. Vendor identification (payee_vendor_id) still applies
-- regardless of split mode, exactly as before.
CREATE OR REPLACE FUNCTION public.apply_vendor_rules(p_transaction_ids uuid[] DEFAULT NULL::uuid[], p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_examined    integer := 0;
  v_vendor_set  integer := 0;
  v_full_coded  integer := 0;
  v_partial     integer := 0;
  v_facility    uuid;
  r             record;
BEGIN
  FOR r IN
    SELECT bt.id, bt.llc_id, bt.amount, bt.payee_vendor_id, bt.status, bt.transaction_date,
           vr.id AS rule_id, vr.vendor_id, vr.category_id,
           vr.facility_id AS rule_facility, vr.match_pattern, vr.split_by_census
    FROM bank_transaction bt
    JOIN LATERAL (
      SELECT x.* FROM vendor_rule x
      WHERE x.active
        AND COALESCE(NULLIF(btrim(bt.vendor_name),''), bt.description)
            ILIKE '%' || x.match_pattern || '%'
      ORDER BY x.priority ASC, length(x.match_pattern) DESC
      LIMIT 1
    ) vr ON true
    WHERE (p_transaction_ids IS NULL OR bt.id = ANY(p_transaction_ids))
      AND (bt.status = 'pending_coding' OR bt.payee_vendor_id IS NULL)
  LOOP
    v_examined := v_examined + 1;

    -- Vendor identification applies regardless of coding status or split mode.
    IF r.vendor_id IS NOT NULL AND r.payee_vendor_id IS DISTINCT FROM r.vendor_id THEN
      IF NOT p_dry_run THEN
        UPDATE bank_transaction
           SET payee_vendor_id = r.vendor_id, updated_at = now()
         WHERE id = r.id;
      END IF;
      v_vendor_set := v_vendor_set + 1;
    END IF;

    -- Full coding only for uncoded transactions.
    IF r.status <> 'pending_coding' THEN
      CONTINUE;
    END IF;

    -- ── Census-split rules ──────────────────────────────────────────────
    IF r.split_by_census THEN
      IF r.category_id IS NULL
         OR EXISTS (SELECT 1 FROM transaction_allocation ta WHERE ta.bank_transaction_id = r.id)
      THEN
        v_partial := v_partial + 1;
        CONTINUE;
      END IF;

      -- Verify census data actually exists BEFORE counting this row as
      -- codeable, in both dry-run and real-run mode, so a dry-run preview
      -- never claims a row would be fully coded when it would actually fail
      -- for lack of census data.
      IF (SELECT COALESCE(SUM(resident_count), 0)
            FROM public.census_by_facility(
                   r.llc_id,
                   date_trunc('month', r.transaction_date)::date
                 )) = 0
      THEN
        v_partial := v_partial + 1;
        CONTINUE;
      END IF;

      IF NOT p_dry_run THEN
        -- One failing row must never abort the whole sweep — catch and skip
        -- it as "needs a home" rather than aborting every remaining row.
        BEGIN
          PERFORM public.split_transaction_by_census(r.id, r.category_id, NULL);
        EXCEPTION WHEN OTHERS THEN
          v_partial := v_partial + 1;
          CONTINUE;
        END;
      END IF;
      v_full_coded := v_full_coded + 1;
      CONTINUE;
    END IF;

    -- ── Single-facility rules (unchanged behavior) ───────────────────────
    v_facility := r.rule_facility;
    IF v_facility IS NULL THEN
      SELECT CASE WHEN count(*) = 1 THEN (array_agg(f.id))[1] END
        INTO v_facility
        FROM facility f
       WHERE f.llc_id = r.llc_id AND f.status = 'active';
    END IF;

    IF v_facility IS NOT NULL AND r.category_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM transaction_allocation ta WHERE ta.bank_transaction_id = r.id)
    THEN
      IF NOT p_dry_run THEN
        INSERT INTO transaction_allocation
          (bank_transaction_id, facility_id, expense_category_id, amount, notes)
        VALUES
          (r.id, v_facility, r.category_id, r.amount,
           'Auto-coded by vendor rule: ' || r.match_pattern);
        UPDATE bank_transaction
           SET status = 'coded', updated_at = now()
         WHERE id = r.id;
      END IF;
      v_full_coded := v_full_coded + 1;
    ELSE
      v_partial := v_partial + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'dry_run',        p_dry_run,
    'examined',       v_examined,
    'vendor_filled',  v_vendor_set,
    'fully_coded',    v_full_coded,
    'needs_facility', v_partial,
    'ran_at',         now()
  );
END $function$;
