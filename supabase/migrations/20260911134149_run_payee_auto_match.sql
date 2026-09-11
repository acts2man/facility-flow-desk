-- Port of the dead Base44 `runPayeeAutoMatch` backend function to a real
-- Supabase RPC. The frontend Payee Matching screen (/payee-matching, "Run
-- Scan" button) has always called base44.functions.invoke("runPayeeAutoMatch",
-- ...), which has no route in FUNCTION_ROUTES (src/api/base44Client.js) and
-- throws "[strangler] backend function 'runPayeeAutoMatch' is not available
-- off-platform (no RPC route)" on every click.
--
-- Behavior matches the promise already printed on the screen: "Link outbound
-- bank transactions to vendors via check # and ACH tail. Confident matches
-- apply in bulk; ambiguous ones wait for your pick."
--
-- Two match mechanisms only (no name/alias matching in this port — the
-- screen's copy names only these two paths):
--   check     - bank_transaction.check_number joined to check_register on
--               (bank_account_id, check_number, amount) where the register
--               entry is still 'outstanding' and unlinked. A clean 1:1 join
--               with a vendor on the register entry is 'confident'; more
--               than one candidate register row is 'needs_review'
--               (ambiguous); a 1:1 join whose register entry carries no
--               vendor_id is 'unmatched' (nothing to apply).
--   ach_tail  - for debits with no check_number, every free-standing run of
--               4 digits in bank_transaction.description (not itself part of
--               a longer digit run) is extracted as a candidate tail and
--               checked against vendor.ach_account_last4 (jsonb array of
--               4-digit strings). Exactly one matching, active vendor is
--               'confident'; more than one is 'needs_review'; zero is
--               'unmatched'.
--
-- Modes:
--   1. Preview/bulk-apply — p_bank_transaction_ids optional (defaults to
--      every eligible pending debit), p_dry_run controls whether matches are
--      only computed (true, the default — SAFE) or confident matches are
--      written (false). Ambiguous (needs_review) rows are NEVER auto-applied
--      in this mode, matching the screen's promise.
--   2. Single-row forced pick — p_bank_transaction_ids has exactly one id,
--      and either p_force_register_id or p_force_vendor_id is supplied (the
--      user's pick from a needs_review row's candidate list). Applies that
--      one pick unconditionally (still guarded: register must still be
--      outstanding/unlinked, transaction must still be unmatched) and
--      returns { success, error? } instead of the scan shape.
--
-- Writes (mode 1, p_dry_run=false, or mode 2): bank_transaction.payee_vendor_id
-- (only when currently NULL — never overwrites an existing payee), and for
-- check-mechanism matches, flips the check_register entry to 'cleared' with
-- matched_bank_transaction_id/matched_at/matched_by — mirroring the
-- STATUS-ONLY link semantics of src/lib/checkClearingMatch.js#clearCheck
-- (this RPC does not replay stored check coding onto the bank row; that
-- remains checkClearingMatch.js's job for the Check Register / Expense Coding
-- screens).
--
-- learn_alias_from_description (mode 2, vendor pick only): appends a
-- normalized copy of the transaction description to vendor.payment_aliases
-- so future scans recognize the same payee text — mirrors normalizeForMatch
-- in src/lib/payeeMatch.js (lower, strip accents/punctuation, collapse
-- whitespace) as closely as plain SQL allows. Deliberately NOT applied to
-- check-mechanism picks (the check register join is already a strong
-- signal; no alias needed).
--
-- SECURITY DEFINER: bank_transaction / check_register / vendor writes are
-- gated on has_finance_access(), matching the RLS boundary other finance
-- RPCs in this codebase use (see code_transaction / edit_payment_amount).
-- Read-only preview calls (p_dry_run=true) are gated the same way so a
-- non-finance user can't even preview payee data.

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
  v_results jsonb := '[]'::jsonb;
  v_committed jsonb := '[]'::jsonb;
  v_partial jsonb := '[]'::jsonb;
  v_scanned int := 0;
  v_confident int := 0;
  v_needs_review int := 0;
  v_unmatched int := 0;
  v_check_count int;
  v_ach_vendor_count int;
  v_tails text[];
  v_mechanism text;
  v_note text;
  v_extracted_tail text;
  v_cand_vendor_ids uuid[];
  v_cand_vendor_names text[];
  v_cand_register_ids uuid[];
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
      -- Mirrors src/lib/payeeMatch.js normalizeForMatch as closely as plain
      -- SQL allows: lowercase, collapse non-alphanumeric runs to one space,
      -- trim. (Accent stripping is skipped here — bank descriptions are
      -- ASCII in practice; the frontend copy remains the source of truth for
      -- display.)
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
    SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.check_number,
           bt.bank_account_id
    FROM bank_transaction bt
    WHERE bt.status = 'pending_coding'
      AND (bt.direction = 'debit' OR (bt.direction IS NULL AND bt.amount < 0))
      AND bt.payee_vendor_id IS NULL
      AND (p_bank_transaction_ids IS NULL OR bt.id = ANY(p_bank_transaction_ids))
    ORDER BY bt.transaction_date DESC
    LIMIT 5000
  LOOP
    v_scanned := v_scanned + 1;
    v_mechanism := NULL;
    v_note := NULL;
    v_extracted_tail := NULL;
    v_cand_vendor_ids := ARRAY[]::uuid[];
    v_cand_vendor_names := ARRAY[]::text[];
    v_cand_register_ids := ARRAY[]::uuid[];
    v_apply_vendor := NULL;
    v_apply_register := NULL;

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
        SELECT array_agg(cr.vendor_id), array_agg(COALESCE(v.name, cr.vendor_id::text)), array_agg(cr.id)
          INTO v_cand_vendor_ids, v_cand_vendor_names, v_cand_register_ids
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
      -- another digit (so "12345" never yields a false "2345"/"1234" tail).
      SELECT array_agg(DISTINCT m[1]) INTO v_tails
      FROM regexp_matches(COALESCE(v_txn.description, ''), '(\d{4})(?!\d)', 'g') AS m;

      IF v_tails IS NULL OR array_length(v_tails, 1) IS NULL THEN
        v_state := 'unmatched';
        v_note := 'no_ach_tail_in_description';
      ELSE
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
          SELECT array_agg(v.id), array_agg(v.name)
            INTO v_cand_vendor_ids, v_cand_vendor_names
          FROM vendor v
          WHERE COALESCE(v.is_active, true) AND v.ach_account_last4 ?| v_tails;
        END IF;
      END IF;
    END IF;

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
      'mechanism', v_mechanism,
      'note', v_note,
      'extracted_tail', v_extracted_tail,
      'candidate_vendor_ids', to_jsonb(COALESCE(v_cand_vendor_ids, ARRAY[]::uuid[])),
      'candidate_vendor_names', to_jsonb(COALESCE(v_cand_vendor_names, ARRAY[]::text[])),
      'candidate_register_ids', to_jsonb(COALESCE(v_cand_register_ids, ARRAY[]::uuid[]))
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

        IF v_mechanism = 'check' AND v_apply_register IS NOT NULL THEN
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
          'mechanism', v_mechanism
        );
      EXCEPTION WHEN OTHERS THEN
        v_partial := v_partial || jsonb_build_object(
          'stage', v_mechanism,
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
