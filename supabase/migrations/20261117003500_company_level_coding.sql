-- Company-level expense coding.
--
-- Some companies never have an expense coded to a home:
--   * an ACTIVE company with ZERO homes (e.g. Sacramento Senior Placement LLC, LLC-0014;
--     inactive companies with no homes, such as LLC-0016 to LLC-0020, are NOT included), and
--   * a company flagged llc.company_level_coding_only (Sacramento Senior Care LLC,
--     LLC-0013: it owns bed-lease / room-and-board homes, but expenses are never
--     coded to them; those homes are for resident money in and out only).
-- For those companies an expense allocation carries a BLANK facility_id (the
-- company itself), never a rule's fixed home and never a census split.
--
-- Changes (everything else is byte-for-byte the live definition, checked against
-- pg_get_functiondef on 2026-11-17):
--   1. llc.company_level_coding_only boolean not null default false; true for LLC-0013 only.
--   2. public.is_company_level_coding(text): flag OR (company status = 'active' AND has zero facility rows).
--   3. code_transaction: a null-home allocation is accepted ONLY for such a company.
--      Every other company keeps the existing "No facility selected" rejection exactly.
--   4. apply_vendor_rules: company-level rows are coded with a blank home (no rule home,
--      no census split). The hardcoded LLC-0013/0014/0015 census guard is replaced by this rule.
--
-- No already-coded row is touched: only status = 'pending_coding' rows are written, and
-- the data statement below changes one flag column on llc.

ALTER TABLE public.llc
  ADD COLUMN IF NOT EXISTS company_level_coding_only boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.llc.company_level_coding_only IS
  'true = expenses for this company are coded at company level (blank home), never to a home and never split by census. An ACTIVE company with zero facility rows is company-level automatically (see is_company_level_coding).';

UPDATE public.llc
   SET company_level_coding_only = true
 WHERE llc_id = 'LLC-0013'
   AND company_level_coding_only IS DISTINCT FROM true;

CREATE OR REPLACE FUNCTION public.is_company_level_coding(p_llc_id text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM llc l
            WHERE l.llc_id = p_llc_id
              AND (
                l.company_level_coding_only
                OR (
                  l.status = 'active'
                  AND NOT EXISTS (SELECT 1 FROM facility f WHERE f.llc_id = l.llc_id)
                )
              )
         );
$function$;

REVOKE ALL ON FUNCTION public.is_company_level_coding(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_company_level_coding(text) TO authenticated;

-- ── code_transaction ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.code_transaction(p_txn_id uuid, p_vendor_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_facility_id uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  t bank_transaction%rowtype;
  v_alloc_count int;
  v_missing_cat int;
  v_sum numeric;
  v_mismatches jsonb := '[]'::jsonb;
  v_is_deposit boolean;
  v_income_count int;
  v_ar_payments int;
  v_company_level boolean;
begin
  select * into t from bank_transaction where id = p_txn_id;
  if not found then
    return jsonb_build_object('success', false, 'error', 'transaction not found');
  end if;

  v_is_deposit := (t.direction = 'credit')
                  or (t.direction is distinct from 'debit' and t.amount > 0);

  -- ===== GUARD A: block coding a deposit already matched to invoices =====
  if v_is_deposit then
    select count(*) into v_ar_payments
      from accounting_payment where bank_transaction_id = p_txn_id;
    if v_ar_payments > 0 or coalesce(t.has_matched_payments,false) = true or t.status = 'reconciled' then
      return jsonb_build_object('success', false,
        'error', 'This deposit is already matched to invoices and cannot also be coded.');
    end if;
  end if;

  select count(*), coalesce(sum(a.amount),0),
         count(*) filter (where a.expense_category_id is null),
         count(*) filter (where coalesce(ec.account_type,
                   case left(ec.code,1) when '6' then 'income'
                                        when '9' then 'non_expense'
                                        else 'expense' end) = 'income'
                   -- allow money-out (debits) to land on flagged contra-revenue
                   -- accounts (e.g. 970 Customer Refunds & Allowances)
                   and coalesce(ec.allow_refund_coding, false) = false)
    into v_alloc_count, v_sum, v_missing_cat, v_income_count
    from transaction_allocation a
    left join expense_category ec on ec.id = a.expense_category_id
    where a.bank_transaction_id = p_txn_id;

  if v_alloc_count = 0 then
    return jsonb_build_object('success', false, 'error', 'No category breakdown found for this transaction.');
  end if;

  if v_missing_cat > 0 then
    return jsonb_build_object('success', false, 'error', 'Every line needs a category.');
  end if;

  -- ===== direction / account-type rule =====
  -- Deposits may go to income (real income) OR expense (refund/return netting).
  -- Debits (expenses) may NOT go to income categories, EXCEPT flagged
  -- contra-revenue accounts (allow_refund_coding = true), which exist to
  -- record customer refunds/allowances as a reduction of revenue.
  if not v_is_deposit then
    if v_income_count > 0 then
      return jsonb_build_object('success', false,
        'error', 'Expenses cannot be coded to income categories.');
    end if;
  end if;
  -- (deposits: any mix of income/expense categories is permitted)

  -- sum check (ABS — deposit amounts positive, expense amounts may be signed)
  if abs(v_sum - abs(t.amount)) > 0.01 then
    return jsonb_build_object('success', false,
      'error', 'The split amounts do not add up to the transaction total.',
      'details', jsonb_build_object('allocated', v_sum, 'transaction', abs(t.amount),
                                    'difference', round(abs(t.amount) - v_sum, 2)));
  end if;

  -- A blank home is allowed ONLY for a company-level company (flagged, or zero
  -- homes), and only for money out. Everyone else keeps the existing rule.
  v_company_level := (not v_is_deposit) and coalesce(public.is_company_level_coding(t.llc_id), false);

  -- same-LLC check. A line with a facility must still belong to this LLC.
  select coalesce(jsonb_agg(jsonb_build_object(
           'facility_id', a.facility_id,
           'facility_name', coalesce(f.name, '(unknown facility)'),
           'reason', case
                       when a.facility_id is null then 'No facility selected'
                       when f.id is null then 'Facility not found'
                       else 'Belongs to a different LLC than this bank account'
                     end)), '[]'::jsonb)
    into v_mismatches
    from transaction_allocation a
    left join facility f on f.id = a.facility_id
    where a.bank_transaction_id = p_txn_id
      and (
        (a.facility_id is null and not v_company_level)
        or (a.facility_id is not null and (f.id is null or f.llc_id is distinct from t.llc_id))
      );

  if jsonb_array_length(v_mismatches) > 0 then
    return jsonb_build_object('success', false,
      'error', 'Some lines are in a different LLC than this bank account.',
      'mismatches', v_mismatches);
  end if;

  if p_dry_run then
    return jsonb_build_object('success', true, 'dry_run', true,
      'would_set', jsonb_build_object('status', 'coded', 'lines', v_alloc_count, 'total', v_sum));
  end if;

  update bank_transaction set status = 'coded' where id = p_txn_id;

  return jsonb_build_object('success', true, 'dry_run', false,
    'bank_transaction_id', p_txn_id, 'status', 'coded', 'lines', v_alloc_count, 'total', v_sum);
end; $function$;

-- ── apply_vendor_rules ──────────────────────────────────────────────────────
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
