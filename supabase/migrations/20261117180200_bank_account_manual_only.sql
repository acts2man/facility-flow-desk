-- Manual-only bank accounts.
--
-- Chase 1053 (Sacramento Senior Care LLC - Bed Lease, LLC-0013) is coded by hand
-- for now. bank_account.exclude_from_auto_coding marks an account whose rows must
-- never be auto-coded: not by a vendor rule, not by "Apply rules to existing", and
-- (on the Expense Coding screen) not by either "ready to code" group's Accept all.
-- Manual coding of those rows is unchanged: code_transaction is NOT touched.
--
-- Changes (everything else is byte-for-byte the live definition, checked against
-- pg_get_functiondef on 2026-11-17):
--   1. bank_account.exclude_from_auto_coding boolean not null default false.
--   2. Set true for Chase 1053 of LLC-0013 ONLY.
--   3. apply_vendor_rules: rows of a flagged account are skipped (no vendor fill,
--      no coding) and a pending one is counted in needs_facility.
--
-- No coded row is touched. No other company or account changes.

ALTER TABLE public.bank_account
  ADD COLUMN IF NOT EXISTS exclude_from_auto_coding boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.bank_account.exclude_from_auto_coding IS
  'true = rows of this account are coded by hand only: never auto-coded by a vendor rule, "Apply rules to existing", or Accept all. Manual coding is unchanged.';

UPDATE public.bank_account
   SET exclude_from_auto_coding = true
 WHERE llc_id = 'LLC-0013'
   AND bank_name = 'Chase'
   AND last_four = '1053'
   AND exclude_from_auto_coding IS DISTINCT FROM true;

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
           vr.facility_id AS rule_facility, vr.match_pattern, vr.split_by_census,
           COALESCE(ba.exclude_from_auto_coding, false) AS manual_only
    FROM bank_transaction bt
    LEFT JOIN bank_account ba ON ba.id = bt.bank_account_id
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

    -- Manual-only bank account (bank_account.exclude_from_auto_coding): never
    -- touched here. No vendor fill, no coding, no allocation. A row that is
    -- still waiting to be coded counts as needing attention.
    IF r.manual_only THEN
      IF r.status = 'pending_coding' THEN
        v_partial := v_partial + 1;
      END IF;
      CONTINUE;
    END IF;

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

    -- ── Company-level companies (flagged, or zero homes) ─────────────────
    -- Coded to the company with a BLANK home. The rule's fixed home and
    -- split_by_census are deliberately ignored: nothing is ever coded to a
    -- home or split across homes for these companies.
    IF public.is_company_level_coding(r.llc_id) THEN
      IF r.category_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM transaction_allocation ta WHERE ta.bank_transaction_id = r.id)
      THEN
        IF NOT p_dry_run THEN
          INSERT INTO transaction_allocation
            (bank_transaction_id, facility_id, expense_category_id, amount, notes)
          VALUES
            (r.id, NULL, r.category_id, r.amount,
             'Auto-coded by vendor rule (company level): ' || r.match_pattern);
          UPDATE bank_transaction
             SET status = 'coded', updated_at = now()
           WHERE id = r.id;
        END IF;
        v_full_coded := v_full_coded + 1;
      ELSE
        v_partial := v_partial + 1;
      END IF;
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

NOTIFY pgrst, 'reload schema';
