-- apply_vendor_rules: two narrow fixes. Everything else is byte-for-byte the
-- live definition (checked against pg_get_functiondef on 2026-11-11).
--
--  1. Debits only. A $2,457.99 deposit in LLC-0001 (reference containing
--     7044668) would match a SMUD account rule and be coded as an expense.
--     The loop now reads only bank_transaction rows with direction = 'debit'
--     (this also stops vendor identification on credits, by design).
--  2. split_by_census: LLC-0013, LLC-0014, LLC-0015 are business accounts,
--     not home accounts. A census-split match there is counted as
--     needs_facility and left uncoded (no split, no allocation).
--
-- CREATE OR REPLACE with the same signature: grants/ownership are preserved.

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
      AND bt.direction = 'debit'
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
      -- LLC-0013 / 0014 / 0015 are business accounts, not home accounts:
      -- never split by census, leave for a person to pick a home.
      IF r.llc_id IN ('LLC-0013', 'LLC-0014', 'LLC-0015') THEN
        v_partial := v_partial + 1;
        CONTINUE;
      END IF;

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
