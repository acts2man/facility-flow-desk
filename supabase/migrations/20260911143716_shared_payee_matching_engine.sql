-- Follow-up to 20260911134149_run_payee_auto_match.sql (PR #818 add-on).
--
-- Extracts the per-transaction matching logic (check # -> check_register,
-- ACH tail -> vendor.ach_account_last4) that used to live inline in
-- run_payee_auto_match's scan loop into a single reusable function,
-- find_payee_matches(p_transaction_id). This is now THE one matching
-- implementation in the codebase:
--
--   * run_payee_auto_match(...)         — bulk scan / bulk-apply (Payee
--                                          Matching screen's "Run Scan"),
--                                          now calls find_payee_matches per
--                                          row instead of duplicating the
--                                          check/ACH-tail logic in its loop.
--   * get_payee_match_suggestion(...)   — NEW single-transaction lookup RPC
--                                          for Expense Coding's
--                                          suggestion-on-open (CodingModal in
--                                          src/pages/ExpenseCoding.jsx). Also
--                                          derives an expense-category and
--                                          facility suggestion from the
--                                          matched vendor's
--                                          default_expense_category_id /
--                                          default_facility_id, and the LLC
--                                          straight off the transaction row
--                                          (bank_transaction.llc_id, already
--                                          sourced from BankAccount at
--                                          import — see
--                                          ingest_bank_transactions).
--
-- Ranking (task: "Payee Matching queue shows ranked candidates for ambiguous
-- rows"): find_payee_matches now returns a numeric score per candidate and
-- orders every candidate array best-first —
--   * check mechanism: every candidate already matches on the SAME
--     (bank_account_id, check_number, amount) triple, so there is no
--     legitimate way to rank one above another from data alone. Score is
--     flat (100) and the tie-break is alphabetical by vendor name, so the
--     ordering is at least stable and predictable (not row-fetch-order
--     dependent, which the old bare array_agg was).
--   * ach_tail mechanism: score = (number of the transaction's extracted
--     4-digit tails this vendor's ach_account_last4 contains) as a
--     percentage of the tails extracted from the description. A vendor
--     matching more of the extracted tails ranks first; ties break
--     alphabetically by vendor name.
--
-- NOT changed: run_payee_auto_match's Mode 2 (single-row forced pick) and
-- its overall two-mode signature/return shape — untouched, so the existing
-- Payee Matching screen (src/pages/PayeeMatching.jsx) keeps working exactly
-- as before. Mode 1's per-row JSON shape (state/mechanism/note/
-- extracted_tail/candidate_vendor_ids/candidate_vendor_names/
-- candidate_register_ids) is preserved byte-for-byte so no frontend change
-- was required there beyond the ranking already coming from the new
-- ORDER BY.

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
  v_extracted_tail text;
  v_apply_vendor uuid;
  v_apply_register uuid;
  v_cand_vendor_ids uuid[] := ARRAY[]::uuid[];
  v_cand_vendor_names text[] := ARRAY[]::text[];
  v_cand_register_ids uuid[] := ARRAY[]::uuid[];
  v_cand_scores numeric[] := ARRAY[]::numeric[];
  v_check_count int;
  v_ach_vendor_count int;
  v_tails text[];
  v_tail_count numeric;
BEGIN
  SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.check_number,
         bt.bank_account_id, bt.facility_id, bt.llc_id, bt.payee_vendor_id, bt.status
  INTO v_txn
  FROM bank_transaction bt
  WHERE bt.id = p_transaction_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  IF btrim(COALESCE(v_txn.check_number, '')) <> '' THEN
    -- Check path.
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
      ELSE
        v_state := 'confident';
        v_mechanism := 'check';
      END IF;
    ELSE
      v_state := 'needs_review';
      v_mechanism := 'check';
      v_note := 'multiple_outstanding_register_matches';
      -- Flat score (every candidate matches the same check#+amount, so
      -- nothing in the data distinguishes them) — ordered alphabetically by
      -- vendor name for a stable, predictable ranking.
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
    -- ACH-tail path: every free-standing 4-digit run not followed by
    -- another digit.
    SELECT array_agg(DISTINCT m[1]) INTO v_tails
    FROM regexp_matches(COALESCE(v_txn.description, ''), '(\d{4})(?!\d)', 'g') AS m;

    IF v_tails IS NULL OR array_length(v_tails, 1) IS NULL THEN
      v_state := 'unmatched';
      v_note := 'no_ach_tail_in_description';
    ELSE
      v_tail_count := array_length(v_tails, 1);

      SELECT count(*) INTO v_ach_vendor_count
      FROM vendor v
      WHERE COALESCE(v.is_active, true)
        AND v.ach_account_last4 ?| v_tails;

      IF v_ach_vendor_count = 0 THEN
        v_state := 'unmatched';
        v_note := 'no_ach_tail_vendor_match';
      ELSIF v_ach_vendor_count = 1 THEN
        SELECT v.id INTO v_apply_vendor
        FROM vendor v
        WHERE COALESCE(v.is_active, true) AND v.ach_account_last4 ?| v_tails;
        v_state := 'confident';
        v_mechanism := 'ach_tail';
        SELECT (elem #>> '{}')
          INTO v_extracted_tail
        FROM vendor v, jsonb_array_elements(v.ach_account_last4) elem
        WHERE v.id = v_apply_vendor AND (elem #>> '{}') = ANY(v_tails)
        LIMIT 1;
      ELSE
        v_state := 'needs_review';
        v_mechanism := 'ach_tail';
        v_note := 'multiple_ach_tail_vendor_matches';
        -- Score = % of the transaction's extracted tails this vendor's
        -- ach_account_last4 contains — a vendor matching more of them ranks
        -- first. Ties break alphabetically by vendor name.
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
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'state', v_state,
    'mechanism', v_mechanism,
    'note', v_note,
    'extracted_tail', v_extracted_tail,
    'apply_vendor', v_apply_vendor,
    'apply_register', v_apply_register,
    'candidate_vendor_ids', to_jsonb(COALESCE(v_cand_vendor_ids, ARRAY[]::uuid[])),
    'candidate_vendor_names', to_jsonb(COALESCE(v_cand_vendor_names, ARRAY[]::text[])),
    'candidate_register_ids', to_jsonb(COALESCE(v_cand_register_ids, ARRAY[]::uuid[])),
    'candidate_scores', to_jsonb(COALESCE(v_cand_scores, ARRAY[]::numeric[]))
  );
END;
$$;

-- Not directly callable by app users — only from within the two SECURITY
-- DEFINER wrappers below (which run as the function owner and so can invoke
-- it regardless of this revoke; see Postgres SECURITY DEFINER semantics).
REVOKE ALL ON FUNCTION public.find_payee_matches(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- run_payee_auto_match: Mode 1's scan loop now calls find_payee_matches per
-- row instead of re-running the check/ACH-tail logic inline. Mode 2 (single
-- forced pick) and the overall function signature/return shape are
-- unchanged from 20260911134149_run_payee_auto_match.sql.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_payee_auto_match(
  p_bank_transaction_ids uuid[] DEFAULT NULL,
  p_dry_run boolean DEFAULT true,
  p_force_register_id uuid DEFAULT NULL,
  p_force_vendor_id uuid DEFAULT NULL,
  p_learn_alias_from_description boolean DEFAULT false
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
  v_state text;
  v_apply_vendor uuid;
  v_apply_register uuid;
BEGIN
  IF NOT has_finance_access() THEN
    RETURN jsonb_build_object('error', 'not_authorized');
  END IF;

  -- ── Mode 2: single-row forced pick from a needs_review row ──────────────
  IF p_force_register_id IS NOT NULL OR p_force_vendor_id IS NOT NULL THEN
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

    -- p_force_vendor_id path
    UPDATE bank_transaction
      SET payee_vendor_id = p_force_vendor_id
    WHERE id = v_single_id AND payee_vendor_id IS NULL
    RETURNING description INTO v_desc;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'transaction_not_eligible');
    END IF;

    IF p_learn_alias_from_description AND v_desc IS NOT NULL THEN
      v_norm := btrim(regexp_replace(lower(v_desc), '[^a-z0-9]+', ' ', 'g'));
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
    v_apply_vendor := NULLIF(v_match->>'apply_vendor', '')::uuid;
    v_apply_register := NULLIF(v_match->>'apply_register', '')::uuid;

    IF v_state = 'confident' THEN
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
      'mechanism', v_match->>'mechanism',
      'note', v_match->>'note',
      'extracted_tail', v_match->>'extracted_tail',
      'candidate_vendor_ids', COALESCE(v_match->'candidate_vendor_ids', '[]'::jsonb),
      'candidate_vendor_names', COALESCE(v_match->'candidate_vendor_names', '[]'::jsonb),
      'candidate_register_ids', COALESCE(v_match->'candidate_register_ids', '[]'::jsonb),
      'candidate_scores', COALESCE(v_match->'candidate_scores', '[]'::jsonb)
    );

    -- Bulk-apply confident matches only when explicitly not a dry run.
    -- Ambiguous (needs_review) rows are NEVER auto-applied.
    IF v_state = 'confident' AND p_dry_run = false THEN
      BEGIN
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
    'results', v_results,
    'committed', v_committed,
    'partial_failures', v_partial
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_payee_auto_match(uuid[], boolean, uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_payee_auto_match(uuid[], boolean, uuid, uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- get_payee_match_suggestion: single-transaction lookup for Expense Coding's
-- suggestion-on-open. Calls the SAME find_payee_matches used by
-- run_payee_auto_match, then layers on an expense-category and facility
-- suggestion from the matched (or top-ranked, if ambiguous) vendor's
-- defaults, plus the transaction's own LLC.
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

  -- Top candidate: the confident apply_vendor, or (for an ambiguous row)
  -- candidate_vendor_ids[1] — find_payee_matches already orders that array
  -- best-first, so index 1 (jsonb arrays are 0-based when unpacked via
  -- ->0, but we use jsonb_array_elements order — take the first element).
  v_top_vendor := NULLIF(v_match->>'apply_vendor', '')::uuid;
  IF v_top_vendor IS NULL AND jsonb_array_length(COALESCE(v_match->'candidate_vendor_ids', '[]'::jsonb)) > 0 THEN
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
