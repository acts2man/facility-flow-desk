-- Follow-up to 20260911194646_payee_matching_wf_direct_pay_and_scope.sql
--
-- Bug: find_payee_matches() was the only function added in that migration
-- without its own has_finance_access() check, and the only one whose
-- `REVOKE ALL ... FROM PUBLIC` was not paired with a matching
-- `GRANT EXECUTE ... TO authenticated`:
--   - clean_direct_pay_memo, classify_bank_transaction_category,
--     run_payee_auto_match, get_payee_match_suggestion all REVOKE then GRANT
--   - run_payee_auto_match and get_payee_match_suggestion (the two
--     SECURITY DEFINER entry points that call find_payee_matches
--     internally) both check has_finance_access() up front
--   - find_payee_matches itself has neither the check nor the grant
--
-- find_payee_matches is only ever invoked internally today (from those two
-- SECURITY DEFINER callers), so there is no live exposure yet. But the
-- missing grant is a conspicuous gap next to three sibling functions that
-- all have one — it invites a future change that adds
-- `GRANT EXECUTE ... TO authenticated` directly on find_payee_matches
-- without also restoring a permission check, which would let any
-- authenticated user pull bank_transaction match candidates (vendor names,
-- amounts, disbursement-entry matches) directly via RPC. Close the gap now:
-- add the same has_finance_access() guard its callers already use, and grant
-- execute so the function's permission story matches its siblings' pattern.

CREATE OR REPLACE FUNCTION public.find_payee_matches(p_transaction_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_txn record;
  v_state text;
  v_mechanism text;
  v_note text;
  v_plain text;
  v_category text;
  v_extracted_tail text;
  v_extracted_name text;
  v_cleaned_memo text;
  v_apply_vendor uuid;
  v_apply_register uuid;
  v_apply_disbursement uuid;
  v_cand_vendor_ids uuid[] := ARRAY[]::uuid[];
  v_cand_vendor_names text[] := ARRAY[]::text[];
  v_cand_register_ids uuid[] := ARRAY[]::uuid[];
  v_cand_scores numeric[] := ARRAY[]::numeric[];
  v_cand_kind text := 'vendor';
  v_check_count int;
  v_ach_vendor_count int;
  v_tails text[];
  v_tail_count numeric;
  v_norm_memo text;
  v_name_vendor_count int;
  v_is_payroll_memo boolean;
  v_payout_count int;
BEGIN
  IF NOT has_finance_access() THEN
    RETURN jsonb_build_object('error', 'not_authorized');
  END IF;

  SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.check_number,
         bt.bank_account_id, bt.facility_id, bt.llc_id, bt.payee_vendor_id, bt.status
  INTO v_txn
  FROM bank_transaction bt
  WHERE bt.id = p_transaction_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  v_category := public.classify_bank_transaction_category(v_txn.description, v_txn.check_number);

  -- ── Categories that are never a payee-match candidate ───────────────────
  IF v_category = 'card_or_other' THEN
    RETURN jsonb_build_object(
      'state', 'excluded', 'category', v_category, 'mechanism', NULL,
      'note', 'card_or_other_excluded',
      'plain_reason', 'Card purchase, ATM withdrawal, or bank fee — code in Expense Coding'
    );
  ELSIF v_category = 'returned_item' THEN
    RETURN jsonb_build_object(
      'state', 'excluded', 'category', v_category, 'mechanism', NULL,
      'note', 'returned_item_not_a_vendor_payment',
      'plain_reason', 'Returned check — reverse the resident payment'
    );
  END IF;

  IF v_category = 'check' THEN
    -- ── Check path (unchanged from the prior implementation) ─────────────
    SELECT count(*) INTO v_check_count
    FROM check_register cr
    WHERE cr.status = 'outstanding'
      AND cr.matched_bank_transaction_id IS NULL
      AND cr.bank_account_id = v_txn.bank_account_id
      AND btrim(cr.check_number) = btrim(v_txn.check_number)
      AND round(abs(cr.amount), 2) = round(abs(v_txn.amount), 2);

    IF v_check_count = 0 THEN
      v_state := 'unmatched';
      v_note := 'no_outstanding_register_match';
      v_plain := CASE
        WHEN btrim(COALESCE(v_txn.check_number, '')) <> ''
          THEN format('Check #%s is not in the Check Register', btrim(v_txn.check_number))
        ELSE 'No check number on the statement'
      END;
    ELSIF v_check_count = 1 THEN
      SELECT cr.vendor_id, cr.id INTO v_apply_vendor, v_apply_register
      FROM check_register cr
      WHERE cr.status = 'outstanding'
        AND cr.matched_bank_transaction_id IS NULL
        AND cr.bank_account_id = v_txn.bank_account_id
        AND btrim(cr.check_number) = btrim(v_txn.check_number)
        AND round(abs(cr.amount), 2) = round(abs(v_txn.amount), 2);
      IF v_apply_vendor IS NULL THEN
        v_state := 'unmatched';
        v_note := 'check_register_entry_has_no_vendor';
        v_plain := format('Check #%s is in the Check Register but has no vendor on it', btrim(v_txn.check_number));
      ELSE
        v_state := 'confident';
        v_mechanism := 'check';
        v_plain := 'Matched by check number';
      END IF;
    ELSE
      v_state := 'needs_review';
      v_mechanism := 'check';
      v_note := 'multiple_outstanding_register_matches';
      v_plain := 'Multiple outstanding checks match this number and amount — pick one';
      SELECT array_agg(cr.vendor_id ORDER BY COALESCE(v.name, cr.vendor_id::text)),
             array_agg(COALESCE(v.name, cr.vendor_id::text) ORDER BY COALESCE(v.name, cr.vendor_id::text)),
             array_agg(cr.id ORDER BY COALESCE(v.name, cr.vendor_id::text)),
             array_agg(100::numeric ORDER BY COALESCE(v.name, cr.vendor_id::text))
        INTO v_cand_vendor_ids, v_cand_vendor_names, v_cand_register_ids, v_cand_scores
      FROM check_register cr
      LEFT JOIN vendor v ON v.id = cr.vendor_id
      WHERE cr.status = 'outstanding'
        AND cr.matched_bank_transaction_id IS NULL
        AND cr.bank_account_id = v_txn.bank_account_id
        AND btrim(cr.check_number) = btrim(v_txn.check_number)
        AND round(abs(cr.amount), 2) = round(abs(v_txn.amount), 2);
    END IF;

  ELSE
    -- ── ach_direct_pay category ──────────────────────────────────────────
    v_cleaned_memo := public.clean_direct_pay_memo(v_txn.description);

    -- 1) Bare ACH tail (unchanged mechanism) — still tried first for any
    --    non-Direct-Pay ACH description that carries one (utility autopay
    --    references, business-to-business ACH, etc.).
    SELECT array_agg(DISTINCT m[1]) INTO v_tails
    FROM regexp_matches(COALESCE(v_txn.description, ''), '(\d{4})(?!\d)', 'g') AS m;

    IF v_tails IS NOT NULL AND array_length(v_tails, 1) IS NOT NULL THEN
      SELECT count(*) INTO v_ach_vendor_count
      FROM vendor v
      WHERE COALESCE(v.is_active, true) AND v.ach_account_last4 ?| v_tails;
    ELSE
      v_ach_vendor_count := 0;
    END IF;

    IF v_ach_vendor_count = 1 THEN
      SELECT v.id INTO v_apply_vendor
      FROM vendor v
      WHERE COALESCE(v.is_active, true) AND v.ach_account_last4 ?| v_tails;
      v_state := 'confident';
      v_mechanism := 'ach_tail';
      v_plain := 'Matched by ACH account number';
      SELECT (elem #>> '{}')
        INTO v_extracted_tail
      FROM vendor v, jsonb_array_elements(v.ach_account_last4) elem
      WHERE v.id = v_apply_vendor AND (elem #>> '{}') = ANY(v_tails)
      LIMIT 1;

    ELSIF v_ach_vendor_count > 1 THEN
      v_state := 'needs_review';
      v_mechanism := 'ach_tail';
      v_note := 'multiple_ach_tail_vendor_matches';
      v_plain := 'More than one vendor shares this ACH account number — pick one';
      v_tail_count := array_length(v_tails, 1);
      SELECT array_agg(v.id ORDER BY score DESC, v.name),
             array_agg(v.name ORDER BY score DESC, v.name),
             array_agg(NULL::uuid ORDER BY score DESC, v.name),
             array_agg(score ORDER BY score DESC, v.name)
        INTO v_cand_vendor_ids, v_cand_vendor_names, v_cand_register_ids, v_cand_scores
      FROM (
        SELECT v.id, v.name,
               round(100.0 * (
                 SELECT count(*) FROM jsonb_array_elements_text(v.ach_account_last4) t
                 WHERE t = ANY(v_tails)
               ) / v_tail_count, 1) AS score
        FROM vendor v
        WHERE COALESCE(v.is_active, true) AND v.ach_account_last4 ?| v_tails
      ) v;

    ELSE
      -- 2) No ACH-tail match. Is this a caregiver payout memo?
      v_is_payroll_memo := COALESCE(v_txn.description, '') ~* '(pay\s*period|payroll|payout\s+for)';

      IF v_is_payroll_memo THEN
        SELECT count(*) INTO v_payout_count
        FROM disbursement_entry de
        WHERE de.matched_bank_transaction_id IS NULL
          AND de.llc_id = v_txn.llc_id
          AND lower(COALESCE(de.payment_method, '')) IN ('ach', 'direct_deposit', 'wire')
          AND round(abs(COALESCE(de.net_disbursement, 0)), 2) = round(abs(v_txn.amount), 2)
          AND de.paid_date IS NOT NULL
          AND de.paid_date BETWEEN v_txn.transaction_date - 5 AND v_txn.transaction_date + 5;

        IF v_payout_count = 1 THEN
          SELECT de.id INTO v_apply_disbursement
          FROM disbursement_entry de
          WHERE de.matched_bank_transaction_id IS NULL
            AND de.llc_id = v_txn.llc_id
            AND lower(COALESCE(de.payment_method, '')) IN ('ach', 'direct_deposit', 'wire')
            AND round(abs(COALESCE(de.net_disbursement, 0)), 2) = round(abs(v_txn.amount), 2)
            AND de.paid_date IS NOT NULL
            AND de.paid_date BETWEEN v_txn.transaction_date - 5 AND v_txn.transaction_date + 5;
          v_state := 'confident';
          v_mechanism := 'caregiver_payout';
          v_cand_kind := 'disbursement_entry';
          v_plain := 'Matched to a recorded caregiver payout (same amount, paid within 5 days)';
        ELSIF v_payout_count > 1 THEN
          v_state := 'needs_review';
          v_mechanism := 'caregiver_payout';
          v_cand_kind := 'disbursement_entry';
          v_note := 'multiple_caregiver_payout_candidates';
          v_plain := 'More than one caregiver payout matches this amount and date — pick one';
          SELECT array_agg(de.id ORDER BY de.paid_date, de.staff_name),
                 array_agg(de.staff_name ORDER BY de.paid_date, de.staff_name),
                 array_agg(de.id ORDER BY de.paid_date, de.staff_name),
                 array_agg(100::numeric ORDER BY de.paid_date, de.staff_name)
            INTO v_cand_vendor_ids, v_cand_vendor_names, v_cand_register_ids, v_cand_scores
          FROM disbursement_entry de
          WHERE de.matched_bank_transaction_id IS NULL
            AND de.llc_id = v_txn.llc_id
            AND lower(COALESCE(de.payment_method, '')) IN ('ach', 'direct_deposit', 'wire')
            AND round(abs(COALESCE(de.net_disbursement, 0)), 2) = round(abs(v_txn.amount), 2)
            AND de.paid_date IS NOT NULL
            AND de.paid_date BETWEEN v_txn.transaction_date - 5 AND v_txn.transaction_date + 5;
        ELSE
          v_state := 'unmatched';
          v_mechanism := 'caregiver_payout';
          v_note := 'no_matching_caregiver_payout';
          v_plain := 'Looks like a caregiver payout, but no recorded payout matches this amount/date';
        END IF;

      ELSE
        -- 3) Name/alias match — cleaned Direct Pay memo, or the raw
        --    description for non-Direct-Pay ACH rows (utility autopay,
        --    business-to-business ACH, etc.).
        v_norm_memo := btrim(regexp_replace(lower(COALESCE(v_cleaned_memo, '')), '[^a-z0-9]+', ' ', 'g'));

        IF v_norm_memo = '' THEN
          v_state := 'unmatched';
          v_note := 'no_payee_text_in_description';
          v_plain := 'No usable vendor name or ACH reference in this description';
        ELSE
          SELECT count(*) INTO v_name_vendor_count
          FROM vendor v
          WHERE COALESCE(v.is_active, true)
            AND (
              v.payment_aliases ? v_norm_memo
              OR lower(COALESCE(v.name, '')) = v_norm_memo
              OR lower(COALESCE(v.display_name, '')) = v_norm_memo
              OR lower(COALESCE(v.legal_name, '')) = v_norm_memo
              OR lower(COALESCE(v.dba_name, '')) = v_norm_memo
              OR (length(v_norm_memo) >= 4 AND v_norm_memo ILIKE '%' || v.name || '%')
              OR (v.name IS NOT NULL AND length(v.name) >= 4 AND v_norm_memo ILIKE '%' || lower(v.name) || '%')
            );

          IF v_name_vendor_count = 0 THEN
            v_state := 'unmatched';
            v_note := 'no_vendor_name_match';
            v_plain := 'No vendor name or alias matches this payment memo';
          ELSIF v_name_vendor_count = 1 THEN
            SELECT v.id, v.name INTO v_apply_vendor, v_extracted_name
            FROM vendor v
            WHERE COALESCE(v.is_active, true)
              AND (
                v.payment_aliases ? v_norm_memo
                OR lower(COALESCE(v.name, '')) = v_norm_memo
                OR lower(COALESCE(v.display_name, '')) = v_norm_memo
                OR lower(COALESCE(v.legal_name, '')) = v_norm_memo
                OR lower(COALESCE(v.dba_name, '')) = v_norm_memo
                OR (length(v_norm_memo) >= 4 AND v_norm_memo ILIKE '%' || v.name || '%')
                OR (v.name IS NOT NULL AND length(v.name) >= 4 AND v_norm_memo ILIKE '%' || lower(v.name) || '%')
              );
            v_state := 'confident';
            v_mechanism := CASE WHEN v_txn.description ~* '^\s*WF Direct Pay-Payment-' THEN 'name_alias' ELSE 'name_fuzzy' END;
            v_plain := 'Matched by vendor name / learned alias';
          ELSE
            v_state := 'needs_review';
            v_mechanism := 'name_fuzzy';
            v_note := 'multiple_name_matches';
            v_plain := 'More than one vendor name matches this payment memo — pick one';
            SELECT array_agg(v.id ORDER BY v.name),
                   array_agg(v.name ORDER BY v.name),
                   array_agg(NULL::uuid ORDER BY v.name),
                   array_agg(80::numeric ORDER BY v.name)
              INTO v_cand_vendor_ids, v_cand_vendor_names, v_cand_register_ids, v_cand_scores
            FROM vendor v
            WHERE COALESCE(v.is_active, true)
              AND (
                v.payment_aliases ? v_norm_memo
                OR lower(COALESCE(v.name, '')) = v_norm_memo
                OR lower(COALESCE(v.display_name, '')) = v_norm_memo
                OR lower(COALESCE(v.legal_name, '')) = v_norm_memo
                OR lower(COALESCE(v.dba_name, '')) = v_norm_memo
                OR (length(v_norm_memo) >= 4 AND v_norm_memo ILIKE '%' || v.name || '%')
                OR (v.name IS NOT NULL AND length(v.name) >= 4 AND v_norm_memo ILIKE '%' || lower(v.name) || '%')
              );
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'state', v_state,
    'category', v_category,
    'mechanism', v_mechanism,
    'note', v_note,
    'plain_reason', v_plain,
    'extracted_tail', v_extracted_tail,
    'extracted_name', v_extracted_name,
    'cleaned_memo', v_cleaned_memo,
    'apply_vendor', v_apply_vendor,
    'apply_register', v_apply_register,
    'apply_disbursement_entry', v_apply_disbursement,
    'candidate_kind', v_cand_kind,
    'candidate_vendor_ids', to_jsonb(COALESCE(v_cand_vendor_ids, ARRAY[]::uuid[])),
    'candidate_vendor_names', to_jsonb(COALESCE(v_cand_vendor_names, ARRAY[]::text[])),
    'candidate_register_ids', to_jsonb(COALESCE(v_cand_register_ids, ARRAY[]::uuid[])),
    'candidate_scores', to_jsonb(COALESCE(v_cand_scores, ARRAY[]::numeric[]))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.find_payee_matches(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_payee_matches(uuid) TO authenticated;
