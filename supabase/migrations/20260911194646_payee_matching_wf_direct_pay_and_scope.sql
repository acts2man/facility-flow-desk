-- Fix the Payee Matching queue (Troy, #824-ish).
--
-- Problem (verified live, ~915 "Unmatched" rows across LLC-0001/0002/0003,
-- ~99% no_ach_tail_in_description / no_ach_tail_vendor_match):
-- find_payee_matches() (20260911073933_shared_payee_matching_engine.sql)
-- only knows two mechanisms — check_number -> check_register, and a bare
-- 4-digit ACH tail -> vendor.ach_account_last4. Wells Fargo
-- "WF Direct Pay-Payment-<memo>-Tran ID <id>" rows carry neither: the
-- description's only 4-digit-ish runs are inside the Tran ID / a street
-- address, which the tail-regex was never meant to parse. Card purchases,
-- ATM withdrawals and bank fees can never match by definition and were
-- swamping the queue as "unmatched" alongside real payee misses.
--
-- There's also a real alias-learning bug: run_payee_auto_match's
-- p_learn_alias_from_description path normalizes and stores the WHOLE raw
-- description (Tran ID included), so a learned alias for a Direct Pay
-- vendor never matches the NEXT payment to that vendor — every Tran ID is
-- unique, so the stored alias is one-shot by construction.
--
-- This migration:
--   1. clean_direct_pay_memo(description) — extracts the <memo> out of a
--      "WF Direct Pay-Payment-<memo>-Tran ID <id>" description, and strips
--      Tran IDs / long trace numbers / date tokens from whatever memo text
--      is used for matching or alias learning. Used both by
--      find_payee_matches (matching) and run_payee_auto_match's learn-alias
--      step (fixes the bug above — same cleaned text goes in both places).
--   2. classify_bank_transaction_category(description, check_number) —
--      buckets a pending_coding debit into 'check' / 'ach_direct_pay' /
--      'card_or_other' / 'returned_item' so the UI can collapse
--      card/ATM/fee rows into one summary line instead of listing each as
--      a false "unmatched" payee-match failure, and can label returned
--      items distinctly (they are bounced RESIDENT checks, not vendor
--      payments, so they must never appear as expense-coding suggestions).
--   3. find_payee_matches rewritten to:
--        - keep the existing check-number and bare-ACH-tail paths exactly
--          as before (byte-identical logic) for descriptions that still
--          carry a real 4-digit tail outside a Direct Pay memo,
--        - add a name/alias path for the cleaned Direct Pay memo (or, for
--          non-Direct-Pay ACH-type debits with no tail match, the raw
--          description) against vendor.name / display_name / legal_name /
--          dba_name / payment_aliases,
--        - add a caregiver-payout path for memos that look like a pay
--          period / payroll reference, matched against unpaid-by-bank
--          disbursement_entry rows paid by ACH with the same amount within
--          +/-5 days (mechanism 'caregiver_payout' — confident ONLY when
--          exactly one candidate),
--        - classify card/ATM/fee rows as 'card_or_other' and returned
--          items as 'returned_item' up front, with a plain-English note,
--          instead of running them through the (inapplicable) check/ACH
--          logic and calling them "unmatched".
--   4. run_payee_auto_match's learn-alias step now stores the CLEANED memo
--      (clean_direct_pay_memo + the existing normalization), not the raw
--      description — fixes the one-shot-alias bug. Mode 1's scan loop also
--      gains a p_force_bank_transaction_id-free 'link caregiver payout'
--      path (p_force_disbursement_entry_id) so confirming a
--      caregiver_payout match links the EXISTING disbursement_entry row
--      instead of creating a duplicate payout record.
--   5. get_payee_match_suggestion untouched in signature/shape — it already
--      forwards find_payee_matches's full result, so ExpenseCoding's
--      suggestion-on-open picks up all of the above for free. It now also
--      passes through 'category' and 'plain_reason' for the same reason.
--
-- Plain-English reasons: every note/reason code find_payee_matches can
-- return now has a matching human-readable 'plain_reason' string in the
-- returned JSON, so the UI never has to show a raw code like
-- no_ach_tail_in_description. The old machine-readable 'note' field is
-- kept for anything that reads it programmatically.

-- ---------------------------------------------------------------------------
-- clean_direct_pay_memo: memo extraction + cleanup, shared by matching and
-- alias-learning so they always agree on what "the vendor's payment text"
-- is for a given transaction.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clean_direct_pay_memo(p_description text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_memo text;
BEGIN
  v_memo := COALESCE(p_description, '');

  -- "WF Direct Pay-Payment-<memo>-Tran ID <id>" -> just <memo>.
  IF v_memo ~* '^\s*WF Direct Pay-Payment-' THEN
    v_memo := regexp_replace(v_memo, '^\s*WF Direct Pay-Payment-\s*', '', 'i');
    v_memo := regexp_replace(v_memo, '\s*-?\s*Tran ID\s+\S+\s*$', '', 'i');
  END IF;

  -- Strip any remaining Tran ID mention (defensive — some rows carry it
  -- mid-string rather than as a clean trailing segment).
  v_memo := regexp_replace(v_memo, '-?\s*Tran ID\s+\S+', '', 'gi');

  -- Strip long numeric trace/reference numbers (6+ digits) — these are
  -- bank-assigned and unique per transaction, never part of a vendor name.
  -- 4-digit runs (street numbers, unit numbers) are deliberately left in
  -- place — see "5490 ENRICO BLVD" / "10339 Sagres Way" in the real
  -- examples this was written against.
  v_memo := regexp_replace(v_memo, '\y\d{6,}\y', '', 'g');

  -- Strip date tokens (mm/dd/yy or mm/dd/yyyy) — irrelevant to vendor-name
  -- matching and to alias learning; caregiver pay-period detection reads
  -- the ORIGINAL description for its date range, not this cleaned memo.
  v_memo := regexp_replace(v_memo, '\y\d{1,2}/\d{1,2}/\d{2,4}\y', '', 'g');

  v_memo := btrim(regexp_replace(v_memo, '\s+', ' ', 'g'), ' -');
  RETURN v_memo;
END;
$$;

REVOKE ALL ON FUNCTION public.clean_direct_pay_memo(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.clean_direct_pay_memo(text) TO authenticated;

-- ---------------------------------------------------------------------------
-- classify_bank_transaction_category: queue-scope bucket for a pending_coding
-- debit. Does NOT touch Expense Coding's own listing — ExpenseCoding.jsx
-- still lists every pending_coding row; this is read by Payee Matching
-- only, to decide what gets its own row vs. the "N card/other transactions"
-- summary line.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.classify_bank_transaction_category(
  p_description text,
  p_check_number text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_check_number, '')) <> '' THEN 'check'
    WHEN COALESCE(p_description, '') ~* '(DEPOSITED ITEM.*RETN|RETURNED ITEM|RETURN.*UNPAID|\yNSF\y)'
      THEN 'returned_item'
    WHEN COALESCE(p_description, '') ~* '^\s*(PURCHASE\s+AUTHORIZED\s+ON|RECURRING\s+PAYMENT\s+AUTHORIZED\s+ON|ATM\s+WITHDRAWAL)'
      THEN 'card_or_other'
    WHEN COALESCE(p_description, '') ~* '(OVERDRAFT|MAINTENANCE\s+FEE|SERVICE\s+FEE|NSF\s+FEE|WIRE\s+FEE)'
      THEN 'card_or_other'
    ELSE 'ach_direct_pay'
  END;
$$;

REVOKE ALL ON FUNCTION public.classify_bank_transaction_category(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classify_bank_transaction_category(text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- find_payee_matches — rewritten. Same jsonb return shape as before PLUS:
--   'category'      — 'check' | 'ach_direct_pay' | 'card_or_other' | 'returned_item'
--   'plain_reason'  — human-readable version of 'note'
--   'cleaned_memo'  — the memo actually matched against (Direct Pay parsing)
--   'candidate_kind' — 'vendor' | 'check_register' | 'disbursement_entry',
--                       tells the caller what candidate ids in
--                       candidate_vendor_ids/candidate_register_ids mean for
--                       the caregiver_payout mechanism (candidate_register_ids
--                       carries disbursement_entry ids in that case).
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- run_payee_auto_match — Mode 1 scan classifies 'excluded' rows into a
-- summary count instead of the results array, so the UI-facing scan output
-- stays small even at ~2500 card-purchase rows. Mode 2 gains
-- p_force_disbursement_entry_id (links an existing caregiver payout to the
-- bank transaction — never creates a new payout row). The learn-alias step
-- now stores clean_direct_pay_memo(description), not the raw description.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_payee_auto_match(
  p_bank_transaction_ids uuid[] DEFAULT NULL,
  p_dry_run boolean DEFAULT true,
  p_force_register_id uuid DEFAULT NULL,
  p_force_vendor_id uuid DEFAULT NULL,
  p_learn_alias_from_description boolean DEFAULT false,
  p_force_disbursement_entry_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_single_id uuid;
  v_vendor_id uuid;
  v_desc text;
  v_norm text;
  v_aliases jsonb;
  v_txn record;
  v_match jsonb;
  v_results jsonb := '[]'::jsonb;
  v_committed jsonb := '[]'::jsonb;
  v_partial jsonb := '[]'::jsonb;
  v_scanned int := 0;
  v_confident int := 0;
  v_needs_review int := 0;
  v_unmatched int := 0;
  v_excluded int := 0;
  v_excluded_card_or_other int := 0;
  v_excluded_returned_item int := 0;
  v_state text;
  v_category text;
  v_apply_vendor uuid;
  v_apply_register uuid;
  v_apply_disbursement uuid;
BEGIN
  IF NOT has_finance_access() THEN
    RETURN jsonb_build_object('error', 'not_authorized');
  END IF;

  -- ── Mode 2: single-row forced pick from a needs_review row ──────────────
  IF p_force_register_id IS NOT NULL OR p_force_vendor_id IS NOT NULL OR p_force_disbursement_entry_id IS NOT NULL THEN
    IF p_bank_transaction_ids IS NULL OR array_length(p_bank_transaction_ids, 1) <> 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'expected_exactly_one_transaction_id');
    END IF;
    v_single_id := p_bank_transaction_ids[1];

    IF p_force_register_id IS NOT NULL THEN
      SELECT vendor_id INTO v_vendor_id
      FROM check_register
      WHERE id = p_force_register_id AND status = 'outstanding' AND matched_bank_transaction_id IS NULL
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'register_entry_not_available');
      END IF;
      IF v_vendor_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'register_entry_has_no_vendor');
      END IF;

      UPDATE bank_transaction
        SET payee_vendor_id = v_vendor_id
      WHERE id = v_single_id AND payee_vendor_id IS NULL;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'transaction_not_eligible');
      END IF;

      UPDATE check_register
        SET status = 'cleared',
            matched_bank_transaction_id = v_single_id,
            matched_at = now(),
            matched_by = 'payee_auto_match_manual'
      WHERE id = p_force_register_id AND status = 'outstanding' AND matched_bank_transaction_id IS NULL;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'register_entry_raced');
      END IF;

      RETURN jsonb_build_object('success', true, 'vendor_id', v_vendor_id, 'register_id', p_force_register_id);
    END IF;

    IF p_force_disbursement_entry_id IS NOT NULL THEN
      -- Links the EXISTING disbursement_entry row to this bank transaction.
      -- Never inserts into disbursement_entry — that would create a second
      -- payout record for the same worker/period, which is exactly what
      -- CLAUDE.md's payment architecture forbids.
      PERFORM 1 FROM disbursement_entry
      WHERE id = p_force_disbursement_entry_id AND matched_bank_transaction_id IS NULL
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'disbursement_entry_not_available');
      END IF;

      UPDATE bank_transaction
        SET payee_vendor_id = NULL
      WHERE id = v_single_id AND payee_vendor_id IS NULL AND status = 'pending_coding';
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'transaction_not_eligible');
      END IF;

      UPDATE disbursement_entry
        SET matched_bank_transaction_id = v_single_id
      WHERE id = p_force_disbursement_entry_id AND matched_bank_transaction_id IS NULL;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'disbursement_entry_raced');
      END IF;

      RETURN jsonb_build_object('success', true, 'disbursement_entry_id', p_force_disbursement_entry_id);
    END IF;

    -- p_force_vendor_id path
    UPDATE bank_transaction
      SET payee_vendor_id = p_force_vendor_id
    WHERE id = v_single_id AND payee_vendor_id IS NULL
    RETURNING description INTO v_desc;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'transaction_not_eligible');
    END IF;

    IF p_learn_alias_from_description AND v_desc IS NOT NULL THEN
      -- FIX (FU-verified live, ~915-row unmatched queue): learn the CLEANED
      -- memo (Tran ID / trace number / date stripped), not the raw
      -- description — otherwise the stored alias is unique-per-payment and
      -- never matches again.
      v_norm := btrim(regexp_replace(lower(public.clean_direct_pay_memo(v_desc)), '[^a-z0-9]+', ' ', 'g'));
      IF v_norm <> '' THEN
        SELECT payment_aliases INTO v_aliases FROM vendor WHERE id = p_force_vendor_id FOR UPDATE;
        v_aliases := COALESCE(v_aliases, '[]'::jsonb);
        IF NOT (v_aliases ? v_norm) THEN
          UPDATE vendor SET payment_aliases = v_aliases || to_jsonb(v_norm) WHERE id = p_force_vendor_id;
        END IF;
      END IF;
    END IF;

    RETURN jsonb_build_object('success', true, 'vendor_id', p_force_vendor_id, 'learned_alias', p_learn_alias_from_description);
  END IF;

  -- ── Mode 1: scan (preview or bulk-apply of confident matches) ───────────
  FOR v_txn IN
    SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.check_number
    FROM bank_transaction bt
    WHERE bt.status = 'pending_coding'
      AND (bt.direction = 'debit' OR (bt.direction IS NULL AND bt.amount < 0))
      AND bt.payee_vendor_id IS NULL
      AND (p_bank_transaction_ids IS NULL OR bt.id = ANY(p_bank_transaction_ids))
    ORDER BY bt.transaction_date DESC
    LIMIT 5000
  LOOP
    v_scanned := v_scanned + 1;

    v_match := public.find_payee_matches(v_txn.id);
    v_state := v_match->>'state';
    v_category := v_match->>'category';
    v_apply_vendor := NULLIF(v_match->>'apply_vendor', '')::uuid;
    v_apply_register := NULLIF(v_match->>'apply_register', '')::uuid;
    v_apply_disbursement := NULLIF(v_match->>'apply_disbursement_entry', '')::uuid;

    IF v_state = 'excluded' THEN
      v_excluded := v_excluded + 1;
      IF v_category = 'card_or_other' THEN
        v_excluded_card_or_other := v_excluded_card_or_other + 1;
      ELSIF v_category = 'returned_item' THEN
        v_excluded_returned_item := v_excluded_returned_item + 1;
      END IF;
      -- Excluded rows do NOT go into v_results — the UI shows them as a
      -- single summary line built from the counters below, not one row
      -- each. (Requirement: queue only lists rows it can act on.)
      CONTINUE;
    ELSIF v_state = 'confident' THEN
      v_confident := v_confident + 1;
    ELSIF v_state = 'needs_review' THEN
      v_needs_review := v_needs_review + 1;
    ELSE
      v_unmatched := v_unmatched + 1;
    END IF;

    v_results := v_results || jsonb_build_object(
      'transaction_id', v_txn.id,
      'transaction_date', v_txn.transaction_date,
      'description', v_txn.description,
      'amount', v_txn.amount,
      'check_number', v_txn.check_number,
      'state', v_state,
      'category', v_category,
      'mechanism', v_match->>'mechanism',
      'note', v_match->>'note',
      'plain_reason', v_match->>'plain_reason',
      'extracted_tail', v_match->>'extracted_tail',
      'extracted_name', v_match->>'extracted_name',
      'cleaned_memo', v_match->>'cleaned_memo',
      'candidate_kind', COALESCE(v_match->>'candidate_kind', 'vendor'),
      'candidate_vendor_ids', COALESCE(v_match->'candidate_vendor_ids', '[]'::jsonb),
      'candidate_vendor_names', COALESCE(v_match->'candidate_vendor_names', '[]'::jsonb),
      'candidate_register_ids', COALESCE(v_match->'candidate_register_ids', '[]'::jsonb),
      'candidate_scores', COALESCE(v_match->'candidate_scores', '[]'::jsonb)
    );

    -- Bulk-apply confident matches only when explicitly not a dry run.
    -- Ambiguous (needs_review) rows are NEVER auto-applied.
    IF v_state = 'confident' AND p_dry_run = false THEN
      BEGIN
        IF v_match->>'mechanism' = 'caregiver_payout' THEN
          UPDATE bank_transaction
            SET payee_vendor_id = NULL
          WHERE id = v_txn.id AND payee_vendor_id IS NULL AND status = 'pending_coding';
          IF NOT FOUND THEN
            RAISE EXCEPTION 'transaction_already_matched_or_missing';
          END IF;

          UPDATE disbursement_entry
            SET matched_bank_transaction_id = v_txn.id
          WHERE id = v_apply_disbursement AND matched_bank_transaction_id IS NULL;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'disbursement_entry_raced';
          END IF;

          v_committed := v_committed || jsonb_build_object(
            'transaction_id', v_txn.id,
            'disbursement_entry_id', v_apply_disbursement,
            'mechanism', 'caregiver_payout'
          );
        ELSE
          UPDATE bank_transaction
            SET payee_vendor_id = v_apply_vendor
          WHERE id = v_txn.id AND payee_vendor_id IS NULL;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'transaction_already_matched_or_missing';
          END IF;

          IF v_match->>'mechanism' = 'check' AND v_apply_register IS NOT NULL THEN
            UPDATE check_register
              SET status = 'cleared',
                  matched_bank_transaction_id = v_txn.id,
                  matched_at = now(),
                  matched_by = 'payee_auto_match'
            WHERE id = v_apply_register AND status = 'outstanding' AND matched_bank_transaction_id IS NULL;
            IF NOT FOUND THEN
              RAISE EXCEPTION 'register_entry_raced';
            END IF;
          END IF;

          v_committed := v_committed || jsonb_build_object(
            'transaction_id', v_txn.id,
            'vendor_id', v_apply_vendor,
            'mechanism', v_match->>'mechanism'
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_partial := v_partial || jsonb_build_object(
          'stage', v_match->>'mechanism',
          'transaction_id', v_txn.id,
          'error', SQLERRM
        );
      END;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'scanned', v_scanned,
    'dry_run', p_dry_run,
    'by_state', jsonb_build_object(
      'confident', v_confident,
      'needs_review', v_needs_review,
      'unmatched', v_unmatched
    ),
    'excluded', jsonb_build_object(
      'total', v_excluded,
      'card_or_other', v_excluded_card_or_other,
      'returned_item', v_excluded_returned_item
    ),
    'results', v_results,
    'committed', v_committed,
    'partial_failures', v_partial
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_payee_auto_match(uuid[], boolean, uuid, uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_payee_auto_match(uuid[], boolean, uuid, uuid, boolean, uuid) TO authenticated;

-- Old 5-arg signature is superseded by the 6-arg one above (new arg has a
-- default, so every existing caller keeps working unchanged). Drop the old
-- overload so PostgREST doesn't have two run_payee_auto_match candidates.
DROP FUNCTION IF EXISTS public.run_payee_auto_match(uuid[], boolean, uuid, uuid, boolean);

-- ---------------------------------------------------------------------------
-- get_payee_match_suggestion — unchanged signature/shape; find_payee_matches
-- now returns extra keys (category, plain_reason, cleaned_memo,
-- candidate_kind, apply_disbursement_entry) which pass through automatically
-- via `v_match || jsonb_build_object(...)` below, same as before.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_payee_match_suggestion(p_transaction_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_txn record;
  v_match jsonb;
  v_top_vendor uuid;
  v_cat uuid;
  v_fac uuid;
BEGIN
  IF NOT has_finance_access() THEN
    RETURN jsonb_build_object('error', 'not_authorized');
  END IF;

  SELECT bt.id, bt.facility_id, bt.llc_id, bt.payee_vendor_id, bt.status
  INTO v_txn
  FROM bank_transaction bt
  WHERE bt.id = p_transaction_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  IF v_txn.payee_vendor_id IS NOT NULL OR v_txn.status <> 'pending_coding' THEN
    RETURN jsonb_build_object('state', 'already_coded');
  END IF;

  v_match := public.find_payee_matches(p_transaction_id);

  v_top_vendor := NULLIF(v_match->>'apply_vendor', '')::uuid;
  IF v_top_vendor IS NULL
     AND COALESCE(v_match->>'candidate_kind', 'vendor') = 'vendor'
     AND jsonb_array_length(COALESCE(v_match->'candidate_vendor_ids', '[]'::jsonb)) > 0 THEN
    v_top_vendor := NULLIF(v_match->'candidate_vendor_ids'->>0, '')::uuid;
  END IF;

  IF v_top_vendor IS NOT NULL THEN
    SELECT default_expense_category_id, default_facility_id
      INTO v_cat, v_fac
    FROM vendor WHERE id = v_top_vendor;
  END IF;

  RETURN v_match
    || jsonb_build_object(
      'transaction_id', p_transaction_id,
      'top_vendor_id', v_top_vendor,
      'suggested_category_id', v_cat,
      'suggested_facility_id', COALESCE(v_fac, v_txn.facility_id),
      'suggested_llc_id', v_txn.llc_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_payee_match_suggestion(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_payee_match_suggestion(uuid) TO authenticated;
