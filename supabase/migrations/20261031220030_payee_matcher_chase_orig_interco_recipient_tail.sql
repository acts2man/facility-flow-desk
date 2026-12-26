-- Payee matcher fixes (find_payee_matches / clean_direct_pay_memo).
--
-- DRAFT — written 2026-10-31 against the LIVE function bodies. Live
-- find_payee_matches had md5(prosrc) = d7dc1142c44b176ea17f970d15709023,
-- byte-identical to 20260911201131; live clean_direct_pay_memo had
-- d896da2c24b0113d33b77e185f6c2623, byte-identical to 20260911194646.
-- Both functions below are those bodies plus ONLY the four changes listed.
-- run_payee_auto_match is not touched (live already keeps its
-- 'intercompany_vendor_blocked' guard from 20260911203500).
--
-- 1. clean_direct_pay_memo: Chase "ORIG CO NAME:<x> ORIG ID:..." text keeps
--    only <x> (the originator). "IND NAME:" (our own account name) and
--    everything after it is dropped. This also changes what
--    run_payee_auto_match learns as an alias for these rows
--    (p_learn_alias_from_description): the originator, not the whole line.
--
-- 2. find_payee_matches: RESTORE the intercompany-vendor exclusion and the
--    own-LLC-name strip that 20260911203500 added.
--    WHY THIS IS NEEDED: 20260911201131 (finance-access guard) was written
--    from the pre-203500 body. Its version sorts first, but the live body
--    on 2026-10-31 is 201131's byte for byte, so its CREATE OR REPLACE
--    evidently ran after 203500 and silently dropped both. Live has had
--    neither since (the live scan was returning "blocked" intercompany
--    name matches, e.g. IPFS/Republic -> Abounding Peace LLC).
--    >>> ANYONE EDITING find_payee_matches: start from the LIVE body
--    >>> (select pg_get_functiondef('public.find_payee_matches(uuid)'::regprocedure))
--    >>> or this file, never from an older migration, and keep every
--    >>> "AND NOT COALESCE(v.is_intercompany, false)" line and the own-LLC
--    >>> strip. Intercompany vendors (vendor.is_intercompany) must never be
--    >>> name/alias/fuzzy candidates; they are applied only by an explicit
--    >>> user pick (p_force_vendor_id).
--
-- 3. find_payee_matches: the ACH-tail match reads the recipient tail ONLY
--    from "to ####1234"-style, "(...1234)"-style and "to <Name> 1234"
--    (end of line) text, not from any 4 digits in the description
--    (IPFS reference 248350 matched Siteri Senitirau's tail 8350; payment
--    IDs and transaction# digits matched staff tails).
--
-- 4. Kept as-is: has_finance_access() guard, check path, caregiver_payout
--    path, category classification, ACLs (CREATE OR REPLACE keeps them;
--    the REVOKE/GRANT lines below match the earlier migrations).
--
-- No data is changed by this migration. Before/after effect on every
-- pending debit row: supabase/tests/payee_matching/01_matcher_fix_rollback_report.sql
-- (read-only, always ROLLBACK); results of the 2026-10-31 run:
-- supabase/tests/payee_matching/01_matcher_fix_report_2026-10-31.md

-- ---------------------------------------------------------------------------
-- clean_direct_pay_memo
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

  -- NEW: Chase ACH text
  --   "ORIG CO NAME:<originator>  ORIG ID:<id> DESC DATE:... IND NAME:<us> ..."
  -- -> just <originator>. Everything from "ORIG ID:" on (DESC DATE, TRACE#,
  -- IND ID, and IND NAME, which is our own account-holder name) is dropped.
  -- If a row has no "ORIG ID:", cut at "IND NAME:" instead.
  IF v_memo ~* 'ORIG CO NAME:' THEN
    v_memo := regexp_replace(v_memo, '^.*?ORIG CO NAME:', '', 'i');
    v_memo := regexp_replace(v_memo, '\s*ORIG ID:.*$', '', 'i');
    v_memo := regexp_replace(v_memo, '\s*IND NAME:.*$', '', 'i');
  END IF;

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
-- find_payee_matches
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
  v_llc_name text;
  v_llc_pattern text;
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

    -- RESTORED from 20260911203500 (lost when 20260911201131 overwrote the
    -- function): strip the transaction's own LLC name out of the cleaned
    -- memo before any name/alias/fuzzy matching runs. Wells Fargo appends
    -- the account holder's LLC name to ACH debit descriptions (e.g.
    -- "... 251346 ABOUNDING PEACE LLC"), which would otherwise fuzzy-match
    -- the LLC's own intercompany vendor record.
    IF v_txn.llc_id IS NOT NULL THEN
      SELECT l.name INTO v_llc_name FROM llc l WHERE l.llc_id = v_txn.llc_id;
    END IF;

    IF v_llc_name IS NOT NULL AND btrim(v_llc_name) <> '' THEN
      -- Escape regex metacharacters in the LLC name, then let any run of
      -- whitespace in the name match any run of whitespace in the memo.
      v_llc_pattern := regexp_replace(btrim(v_llc_name), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
      v_llc_pattern := regexp_replace(v_llc_pattern, '\s+', '\s+', 'g');
      v_cleaned_memo := regexp_replace(v_cleaned_memo, v_llc_pattern, '', 'gi');
      v_cleaned_memo := btrim(regexp_replace(v_cleaned_memo, '\s+', ' ', 'g'), ' -');
    END IF;

    -- 1) Recipient account tail -> vendor.ach_account_last4.
    --    CHANGED in this migration: read the tail ONLY from the recipient
    --    patterns the bank prints, never from any 4 digits in the text:
    --      "... to ########6222" / "to #####3277" / "to  2439" /
    --      "to CHK ...0019"                         (pattern A)
    --      "... (_######7898)" / "(...1234)" / "(xxxx1234)" (pattern B)
    --      "... to Legacy Senior Care 3746" — tail ending the line right
    --      after a "to <name>" (Chase RealTime vendor payments) (pattern C)
    --    The old regex '(\d{4})(?!\d)' took the last 4 digits of EVERY
    --    digit run, so trace numbers, IPFS references and Chase TRACE#s
    --    matched staff tails (IPFS reference 248350 -> Siteri Senitirau's
    --    8350). Biller customer numbers such as "XXXXX1863" or
    --    "RECURRING xxxxxx3176" are the payer's own account at the biller,
    --    not a recipient tail, and are deliberately NOT read.
    SELECT array_agg(DISTINCT t.tail) INTO v_tails
    FROM (
      SELECT m[1] AS tail
      FROM regexp_matches(COALESCE(v_txn.description, ''),
             '\mto\s+(?:chk\s+)?(?:[#x*_]+|\.{2,})?\s*(\d{4})(?!\d)', 'gi') AS m
      UNION ALL
      SELECT m[1]
      FROM regexp_matches(COALESCE(v_txn.description, ''),
             '\(\s*(?:[#x*_]+|\.{2,})\s*(\d{4})\s*\)', 'gi') AS m
      UNION ALL
      SELECT m[1]
      FROM regexp_matches(COALESCE(v_txn.description, ''),
             '\mto\s+[a-z][a-z .&''-]*\s(\d{4})\s*$', 'gi') AS m
    ) t;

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
        -- 3) Name/alias match — cleaned memo (Direct Pay memo, Chase
        --    ORIG CO NAME originator, or the raw description for other ACH
        --    rows), with the transaction's own LLC name stripped out above.
        --    Intercompany vendors are NEVER candidates here, confident or
        --    needs_review; they can only be applied via an explicit
        --    p_force_vendor_id pick in run_payee_auto_match.
        v_norm_memo := btrim(regexp_replace(lower(COALESCE(v_cleaned_memo, '')), '[^a-z0-9]+', ' ', 'g'));

        IF v_norm_memo = '' THEN
          v_state := 'unmatched';
          v_note := 'no_payee_text_in_description';
          v_plain := 'No usable vendor name or ACH reference in this description';
        ELSE
          SELECT count(*) INTO v_name_vendor_count
          FROM vendor v
          WHERE COALESCE(v.is_active, true)
            -- RESTORED from 20260911203500 — see the header of this file.
            -- Intercompany vendors are never a name/alias/fuzzy candidate.
            AND NOT COALESCE(v.is_intercompany, false)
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
              AND NOT COALESCE(v.is_intercompany, false)  -- RESTORED, see header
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
              AND NOT COALESCE(v.is_intercompany, false)  -- RESTORED, see header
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
