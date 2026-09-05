-- ============================================================================
-- Payout runs: who pays whom, and how to throw a bad draft away.
--
-- ── §1. THE MONEY BUG ───────────────────────────────────────────────────────
-- staff.payout_llc_override says "this worker is paid by THIS company,
-- whichever home they stood in." Four people carry one today — Sera Nakalevu,
-- Timoci Nakalevu, Adi Lina Tuiloma and Joy Angel Waqalala, all overridden to
-- LLC-0004 (Golden Legacy). Sera and Timoci work at Vita Bella III.
--
-- get_period_payout_preview resolves the paying company as
--
--     coalesce(st.payout_llc_override, f.llc_id)
--
-- and so does get_outstanding_payouts. generate_disbursement_batch — which is
-- the function payout_run_open delegates the actual line-building to — does
-- NOT. It reads facility.llc_id alone, in both passes, for the grouping AND for
-- the p_llc_id filter. So the Vita Bella draft run for 2026-08-22 → 2026-09-04
-- carried $4,290 of Golden Legacy's payroll on Vita Bella's books, while the
-- preview sitting one screen away showed it correctly. The run and the preview
-- disagreed about who pays whom, and the run is the one that writes.
--
-- ── ⚠️ HOW THIS MIGRATION APPLIES THE FIX, AND WHY ──────────────────────────
-- BY TARGETED TEXT SURGERY ON pg_get_functiondef(), NOT BY RE-EMITTING THE
-- FUNCTIONS. Section 2 reads each function's own live definition, asserts the
-- exact old expression appears exactly the expected number of times, replaces
-- those occurrences and nothing else, and EXECUTEs the result. If the match
-- count is wrong it raises and the whole migration rolls back.
--
-- This is not stylistic. The first draft of this migration re-emitted all three
-- functions in full, reconstructed from the migration files in this repo — and
-- THE REPO TEXT IS NOT WHAT IS RUNNING. Live prosrc did not match any committed
-- version of any of the three. Re-emitting them would have:
--
--   * DELETED "PASS 3: ADJUSTMENT-ONLY LINES" from generate_disbursement_batch
--     — an entire feature, live but never committed here, that creates a
--     zero-work payout line so money owed to a worker at an LLC where they
--     logged no approved days is not silently dropped. It would also have
--     dropped adjustment_only_entries and unpayable_deductions from the return.
--   * BROKEN mark_disbursement_entry_paid outright: the re-emitted INSERT named
--     contractor_payment.gross_amount, which does not exist (the column is
--     `gross`). plpgsql does not resolve column names at CREATE time, so it
--     would have applied cleanly and failed on the first payout-run payment,
--     mid-payroll. And even with that fixed it would have dropped the pay_period
--     pay_date fallback, the NOREF placeholder reference, the duplicate
--     check-number guard, the check_register allocations array, the
--     check_type / disbursement_entry_id / created_by_user_id columns, and the
--     contractor_payment bank_account_id / days / rate / status / source
--     columns — and changed check_register.status from 'outstanding' to
--     'issued'.
--
-- Re-emitting an 11 KB money-writing function to change two lines is how that
-- happens. This migration changes two lines. It is also the pattern this repo
-- already uses for live-function deltas (see BILLING_GUARDRAIL.md: "every delta
-- was applied to the LIVE pg_get_functiondef text with an assert on the match").
--
-- The expression is stated ONCE, in payout_paying_llc(staff, facility), and
-- every payout-run path that resolves a paying company from a facility is
-- patched to call it. Two functions cannot drift apart if there is only one of
-- them.
--
-- WHICH FUNCTIONS ARE WRONG, exactly:
--   generate_disbursement_batch     WRONG — facility.llc_id in PASS 1 and
--                                   PASS 2, for grouping and for the filter.
--                                   This is the live money bug. (Its PASS 3
--                                   adjustment-only lines take their LLC from
--                                   the adjustment's own llc_id, never from a
--                                   facility, so they are already correct and
--                                   are not touched.)
--   mark_disbursement_entry_paid    WRONG — its last-resort LLC fallback
--                                   (entry → batch → facility) reads
--                                   facility.llc_id bare. Only reachable when
--                                   the entry AND the batch both have no LLC,
--                                   but it is the same omission and it decides
--                                   which company's check register a payment
--                                   lands in.
--   get_payout_run_entries          WRONG — same bare fallback, twice, when it
--                                   resolves the paying company's bank
--                                   accounts. It would have offered the wrong
--                                   company's accounts on such a row.
--   payout_run_open                 CORRECT in itself — it only passes p_llc_id
--                                   through. The defect is entirely in the
--                                   builder it delegates to.
--   payout_run_mark_paid            CORRECT in itself — it resolves no LLC at
--                                   all; it delegates to
--                                   mark_disbursement_entry_paid. NOT TOUCHED
--                                   BY THIS MIGRATION in any way.
--   payout_run_close                CORRECT — it works from the batch's own
--                                   llc_id and from get_period_loan_attachment,
--                                   which reads the preview and is therefore
--                                   already override-aware.
--   get_payout_runs                 CORRECT — its numbers come from the preview
--                                   and its pending-timecard CTE already writes
--                                   coalesce(st.payout_llc_override, f.llc_id).
--
-- ── §2. THE BROKEN VITA BELLA DRAFT ─────────────────────────────────────────
-- The existing draft for that period was built under the old grouping. It is
-- discarded rather than edited: an entry's llc_id is what the check register
-- and the 1099 ledger will read, and patching rows in place would leave a run
-- whose totals nobody can re-derive. Only DRAFT runs are touched, and only ones
-- on which nobody has been paid — see the guards in sections 3 and 4.
--
-- ── §3. payout_run_discard ──────────────────────────────────────────────────
-- Building a draft had no undo. The Vita Bella one was deleted by hand-written
-- SQL, which is the exact class of operation this whole body of work exists to
-- end.
--
-- ⚠️ ONE DELIBERATE DIVERGENCE, stated plainly. The brief for the discard says
-- it must touch no timecard, no adjustment, no loan and no ledger row. Three of
-- those four are absolute here and are ASSERTED, not assumed. The adjustment is
-- the exception, and not by choice: generate_disbursement_batch marks a
-- staff_payroll_adjustment applied = true with applied_batch_id = <batch> at
-- BUILD time, not at close, and the FK is ON DELETE SET NULL. Deleting the
-- batch would erase the only link back while leaving applied = true — the
-- adjustment would never be payable to anyone again, silently. So the discard
-- hands back exactly the adjustments THIS batch applied, keyed on
-- applied_batch_id, BEFORE the delete removes that key, and reports the count
-- in the dry run and in the result. This is verbatim the rollback
-- 20260803000000_payroll_adjustments_in_payout.sql documents at its own foot
-- for exactly this case; all this does is stop it being a comment somebody has
-- to find and paste.
--
-- ── WHAT THIS MIGRATION DOES NOT TOUCH ──────────────────────────────────────
-- No billing function. record_contractor_payment and void_contractor_payment
-- are untouched — they were correct. void_disbursement_payment and
-- reissue_disbursement_payment are untouched: an approved, paid or closed run
-- unwinds through those, never through the discard. payout_run_mark_paid is
-- untouched. Day COUNTING is unchanged everywhere.
--
-- ── VERIFIED AGAINST THE LIVE DATABASE BEFORE COMMIT (read-only) ────────────
-- Project ntkmjjfjlipdqxkykrtw. payout_paying_llc and payout_run_discard do not
-- exist; the three patch targets exist with the pre-#733 bodies; the three
-- anchor strings below occur exactly 2 / 1 / 2 times in their live
-- pg_get_functiondef output and 'payout_paying_llc' appears in none of them;
-- every column named in sections 1, 3 and 4 exists in the live schema. No write
-- was issued.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The paying-company expression, stated once
-- ---------------------------------------------------------------------------
-- Literally the expression get_period_payout_preview and get_outstanding_payouts
-- already inline. Nothing here is new logic; it is the removal of a second,
-- wrong copy of it.
--
-- Returns NULL when the facility is unknown, which every caller already handles
-- (mark_disbursement_entry_paid raises rather than inventing an 'UNASSIGNED').
-- A staff row with no override falls straight through to the home's own LLC, so
-- the 155 workers without one are resolved exactly as before.
CREATE OR REPLACE FUNCTION public.payout_paying_llc(
  p_staff_id    uuid,
  p_facility_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(st.payout_llc_override, f.llc_id)
    FROM facility f
    LEFT JOIN staff st ON st.id = p_staff_id
   WHERE f.id = p_facility_id;
$$;

COMMENT ON FUNCTION public.payout_paying_llc(uuid, uuid) IS
  'The company that pays this worker for work done at this home: '
  'coalesce(staff.payout_llc_override, facility.llc_id). The same expression '
  'get_period_payout_preview and get_outstanding_payouts inline. Every '
  'payout-run path that derives a paying company from a facility calls this, so '
  'the run and the preview cannot disagree about who pays whom.';

GRANT EXECUTE ON FUNCTION public.payout_paying_llc(uuid, uuid) TO authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 2. Point the three wrong functions at it — BY PATCHING, NOT BY REPLACING
-- ---------------------------------------------------------------------------
-- Each row of the VALUES list below is one surgical edit:
--
--   proname / identity args   which function, matched unambiguously so an
--                             overload can never be patched by accident
--   needle                    the exact text being replaced, as it stands in
--                             the LIVE definition today
--   replacement               what it becomes
--   expected                  how many times the needle must occur
--
-- The loop refuses to guess. If the needle count is not exactly `expected`, it
-- RAISES and the whole migration rolls back — which is the correct outcome:
-- it means the live function is not what this migration was written against,
-- and a human should look before anything is rewritten.
--
-- RE-RUNNABLE. If a function already contains the replacement the expected
-- number of times and the needle none, it is left alone with a NOTICE.
--
-- ⚠️ EVERY OTHER BYTE OF EACH FUNCTION IS PRESERVED, because the text being
-- executed IS that function's own pg_get_functiondef output. That is the whole
-- point — see the warning in the file header about what re-emitting them from
-- this repo's migration files would have destroyed.
DO $patch$
DECLARE
  r          record;
  v_oid      oid;
  v_def      text;
  v_new      text;
  v_n_old    int;
  v_n_new    int;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      -- PASS 1 and PASS 2 of the builder resolve the paying company from the
      -- home alone. Identical text in both passes, hence expected = 2. PASS 3
      -- (adjustment-only lines) reads `select f.id, f.name into v_fac,
      -- v_facname` and takes its LLC from the adjustment, so it does not match
      -- this needle and is correctly left alone.
      ('generate_disbursement_batch',
       'p_period_start date, p_period_end date, p_llc_id text, p_mark_paid boolean, p_dry_run boolean',
       'select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;',
       'select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;',
       2),

      -- The last-resort LLC fallback in the payment writer. This is the ONLY
      -- line of this function that changes: no amount, no register column, no
      -- ledger column, no timecard, no status rule, no return field.
      ('mark_disbursement_entry_paid',
       'p_entry_id uuid, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text, p_payment_status text',
       'SELECT f.llc_id INTO v_facility_llc FROM facility f WHERE f.id = v_entry.facility_id;',
       'v_facility_llc := public.payout_paying_llc(v_entry.staff_id, v_entry.facility_id);',
       1),

      -- Twice: once for the list of accounts the run may offer, once for the
      -- default account it preselects.
      ('get_payout_run_entries',
       'p_batch_id uuid',
       'COALESCE(de.llc_id, db.llc_id, f.llc_id)',
       'COALESCE(de.llc_id, db.llc_id, public.payout_paying_llc(de.staff_id, de.facility_id))',
       2)
    ) AS t(proname, args, needle, replacement, expected)
  LOOP
    SELECT p.oid INTO v_oid
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = r.proname
       AND pg_get_function_identity_arguments(p.oid) = r.args;

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'public.%(%) does not exist — refusing to patch a function that is not there',
        r.proname, r.args;
    END IF;

    v_def := pg_get_functiondef(v_oid);

    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    v_n_new := (length(v_def) - length(replace(v_def, r.replacement, ''))) / length(r.replacement);

    IF v_n_old = 0 AND v_n_new = r.expected THEN
      RAISE NOTICE '% is already patched (% call(s) to payout_paying_llc) — left alone',
        r.proname, v_n_new;
      CONTINUE;
    END IF;

    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.%: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against — look before rewriting it.',
        r.proname, r.expected, v_n_old;
    END IF;

    v_new := replace(v_def, r.needle, r.replacement);

    -- Belt and braces: the edit did what it said, and only that.
    IF (length(v_new) - length(replace(v_new, r.needle, ''))) / length(r.needle) <> 0 THEN
      RAISE EXCEPTION 'Patch of public.% left the old expression behind', r.proname;
    END IF;
    IF (length(v_new) - length(replace(v_new, r.replacement, ''))) / length(r.replacement) <> r.expected THEN
      RAISE EXCEPTION 'Patch of public.% did not produce % replacement(s)', r.proname, r.expected;
    END IF;
    -- Length must move by exactly the arithmetic of the substitution. Anything
    -- else means replace() touched something unintended.
    IF length(v_new) <> length(v_def)
                        + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch of public.% changed the definition length unexpectedly', r.proname;
    END IF;

    EXECUTE v_new;
    RAISE NOTICE 'Patched public.% — % occurrence(s) now resolve the paying company through payout_paying_llc',
      r.proname, r.expected;
  END LOOP;
END
$patch$;


-- The three patched functions keep their own COMMENTs, ACLs, ownership,
-- volatility, SECURITY DEFINER setting and search_path: CREATE OR REPLACE of a
-- function's own pg_get_functiondef output preserves all of it. Nothing is
-- re-granted here because nothing was dropped.

-- ---------------------------------------------------------------------------
-- 3. payout_run_discard — the undo a draft never had
-- ---------------------------------------------------------------------------
-- DRAFT ONLY. An approved, paid or closed run is unwound through
-- void_disbursement_payment / void_contractor_payment, which already handle the
-- ledger, the register, the timecards, the adjustments and the loan
-- installments. This function does none of that and must never be reachable for
-- a run where any of it applies — hence two independent guards: the batch
-- status, AND a per-entry check that nobody has been paid even if the status
-- still says draft.
--
-- p_dry_run DEFAULTS TRUE. A bare call reports what it would delete and writes
-- nothing.
--
-- WHAT IT TOUCHES: disbursement_entry, disbursement_batch, and the
-- staff_payroll_adjustment rows THIS batch marked applied (see the divergence
-- note in the file header — the build applied them, so the discard must hand
-- them back or they are lost). Nothing else.
--
-- WHAT IT PROVES IT DID NOT TOUCH: the approved-timecard count for this
-- company and period, and the loan-installment count for this period, are both
-- counted before and after and asserted identical. A mismatch RAISES, which
-- rolls the whole thing back.
CREATE OR REPLACE FUNCTION public.payout_run_discard(
  p_batch_id uuid,
  p_reason   text,
  p_dry_run  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  b                record;
  v_reason         text;
  v_entries        int;
  v_total          numeric;
  v_workers        jsonb;
  v_paid_workers   text;
  v_adj_ids        uuid[];
  v_adj_returned   int := 0;
  v_tc_before      int;
  v_tc_after       int;
  v_inst_before    int;
  v_inst_after     int;
  v_tc_on_batch    int;
BEGIN
  PERFORM public.assert_payout_run_access();

  -- A discard is a decision somebody has to own. No blank reasons.
  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Discarding a draft needs a reason';
  END IF;

  SELECT * INTO b FROM disbursement_batch WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payout run not found';
  END IF;

  -- GUARD 1: status. 'exported' is the legacy status on 703 historical batches
  -- and is named explicitly so the refusal is not mysterious.
  IF b.status IS DISTINCT FROM 'draft' THEN
    IF b.status = 'exported' THEN
      RAISE EXCEPTION 'This is a legacy exported batch, not a draft payout run — it is not discarded here';
    END IF;
    RAISE EXCEPTION
      'This payout run is %, so it cannot be discarded — only a draft can. Unwind a % run through the void path on each payment instead.',
      b.status, b.status;
  END IF;

  -- GUARD 2: nobody has been paid. Independent of the status, because a status
  -- is a field and a payment is money. Names the workers, so the refusal tells
  -- the operator what to go and look at.
  SELECT string_agg(DISTINCT COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'), ', '
                    ORDER BY COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'))
    INTO v_paid_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id
     AND (COALESCE(e.payment_status, 'pending') <> 'pending'
          OR e.paid_at IS NOT NULL
          OR e.check_register_id IS NOT NULL
          OR e.contractor_payment_id IS NOT NULL);
  IF v_paid_workers IS NOT NULL THEN
    RAISE EXCEPTION
      'This draft already has recorded payments (%) — void those first. A draft with money against it is not discarded.',
      v_paid_workers;
  END IF;

  -- GUARD 3: no check_register row points AT one of these entries. The reverse
  -- link (entry.check_register_id) is what GUARD 2 reads; this is the forward
  -- one, check_register.disbursement_entry_id, and its FK is ON DELETE SET NULL
  -- — so without this the delete would quietly orphan a register row instead of
  -- refusing.
  SELECT string_agg(DISTINCT COALESCE(cr.check_number, '(no number)'), ', ')
    INTO v_paid_workers
    FROM check_register cr
    JOIN disbursement_entry e ON e.id = cr.disbursement_entry_id
   WHERE e.batch_id = p_batch_id;
  IF v_paid_workers IS NOT NULL THEN
    RAISE EXCEPTION
      'The check register still points at lines on this draft (%) — void those first.',
      v_paid_workers;
  END IF;

  -- GUARD 4: no timecard has been settled to this batch. A draft never settles
  -- one (payout_run_open passes p_mark_paid = false), so a non-zero count here
  -- means this batch is not what it says it is. timecard.disbursement_batch_id
  -- has NO foreign key, so nothing but this guard would stop the delete
  -- orphaning those rows.
  SELECT count(*) INTO v_tc_on_batch
    FROM timecard t WHERE t.disbursement_batch_id = p_batch_id;
  IF v_tc_on_batch > 0 THEN
    RAISE EXCEPTION
      'This draft has % time report day(s) settled to it — that is not a draft, and discarding it would strand them.',
      v_tc_on_batch;
  END IF;

  -- ── What is about to go ──────────────────────────────────────────────────
  SELECT count(*)::int,
         COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
         COALESCE(jsonb_agg(jsonb_build_object(
           'entry_id', e.id,
           'staff_id', e.staff_id,
           'worker',   COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
           'llc_id',   e.llc_id,
           'net',      e.net_disbursement)
           ORDER BY e.staff_name), '[]'::jsonb)
    INTO v_entries, v_total, v_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id;

  -- The adjustments THIS batch consumed, keyed on applied_batch_id so the
  -- hand-back is exact and can never reach another run's rows.
  SELECT COALESCE(array_agg(a.id), '{}'::uuid[])
    INTO v_adj_ids
    FROM staff_payroll_adjustment a
   WHERE a.applied_batch_id = p_batch_id AND a.applied;

  -- The two counts this function promises not to move.
  SELECT count(*) INTO v_tc_before
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_before
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'ok', true, 'dry_run', true, 'batch_id', p_batch_id,
      'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
      'period_start', b.period_start, 'period_end', b.period_end,
      'entry_count', v_entries,
      'total_net', round(v_total, 2),
      'workers', v_workers,
      'adjustments_to_hand_back', COALESCE(array_length(v_adj_ids, 1), 0),
      'timecards_touched', 0,
      'loan_installments_touched', 0,
      'reason', v_reason);
  END IF;

  -- ── The delete ───────────────────────────────────────────────────────────
  -- ORDER IS LOAD-BEARING. staff_payroll_adjustment.applied_batch_id is
  -- ON DELETE SET NULL, so deleting the batch first would erase the key and
  -- leave the adjustments applied against nothing, permanently unpayable.
  IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL, applied_batch_id = NULL
     WHERE id = ANY(v_adj_ids);
    GET DIAGNOSTICS v_adj_returned = ROW_COUNT;
  END IF;

  DELETE FROM disbursement_entry WHERE batch_id = p_batch_id;
  DELETE FROM disbursement_batch WHERE id = p_batch_id;

  -- ── The proof ────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_tc_after
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_after
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF v_tc_after <> v_tc_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the approved time report count for % (% -> %). Rolled back.',
      public.payout_llc_label(b.llc_id), v_tc_before, v_tc_after;
  END IF;
  IF v_inst_after <> v_inst_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the loan installment count for this period (% -> %). Rolled back.',
      v_inst_before, v_inst_after;
  END IF;

  -- ── The record ───────────────────────────────────────────────────────────
  -- The batch row carried approved_by/closed_by for its other state changes,
  -- and it is gone now, so the reason goes to audit_log — this repo's
  -- append-only trail, and the only place a discard can still be read from
  -- after the row it describes no longer exists.
  INSERT INTO public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, field_changes, notes
  )
  SELECT now(), auth.uid(), up.email,
         NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
         'user', 'mutation', 'payout_run_discard', 'disbursement_batch', p_batch_id::text,
         jsonb_build_object(
           'llc_id', b.llc_id,
           'llc_name', public.payout_llc_label(b.llc_id),
           'period_start', b.period_start,
           'period_end', b.period_end,
           'status', b.status,
           'entry_count', v_entries,
           'total_net', round(v_total, 2),
           'workers', v_workers,
           'adjustments_handed_back', v_adj_returned),
         v_reason
    FROM (SELECT auth.uid() AS id) k
    LEFT JOIN user_profile up ON up.id = k.id;

  RETURN jsonb_build_object(
    'ok', true, 'dry_run', false, 'batch_id', p_batch_id,
    'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
    'period_start', b.period_start, 'period_end', b.period_end,
    'entries_deleted', v_entries,
    'total_net', round(v_total, 2),
    'workers', v_workers,
    'adjustments_handed_back', v_adj_returned,
    'timecards_touched', 0,
    'loan_installments_touched', 0,
    'approved_timecards_unchanged', v_tc_before,
    'reason', v_reason);
END;
$function$;

COMMENT ON FUNCTION public.payout_run_discard(uuid, text, boolean) IS
  'Throws away a DRAFT payout run: its disbursement_entry rows and its '
  'disbursement_batch row, plus a hand-back of the staff_payroll_adjustment '
  'rows that build marked applied (generate_disbursement_batch applies them at '
  'BUILD time, so leaving them applied against a deleted batch would strand '
  'them). Touches no timecard, no loan and no ledger row, and PROVES it by '
  'asserting the approved-timecard and loan-installment counts are identical '
  'before and after. Refuses anything but ''draft'', refuses a draft with any '
  'recorded payment on it, and requires a typed reason, which is written to '
  'audit_log. An approved, paid or closed run unwinds through '
  'void_disbursement_payment / void_contractor_payment instead.';

REVOKE EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) TO authenticated, service_role;




-- ---------------------------------------------------------------------------
-- 4. ONE-OFF: discard the drafts built under the broken grouping
-- ---------------------------------------------------------------------------
-- The Vita Bella draft for 2026-08-22 → 2026-09-04 carries Sera and Timoci
-- Nakalevu's $4,290 on the wrong company. It is deleted rather than edited, and
-- rebuilt from the screen once this migration is applied.
--
-- ⚠️ WHY THIS DOES NOT CALL payout_run_discard. That function is gated on
-- can_run_payout(), which reads auth.uid(). A migration has no auth.uid(), so
-- the call would refuse and the migration would fail. The guards are therefore
-- restated here inline, and they are the SAME guards — anything that would make
-- payout_run_discard refuse also excludes the row from this loop.
--
-- SCOPE, deliberately narrow and stated four times over:
--   * that one period only;
--   * status = 'draft' ONLY — an approved, paid, closed or legacy 'exported'
--     run is never in range;
--   * approved_at / approved_by / closed_at / closed_by all NULL, so a run that
--     was ever approved cannot qualify even if something later reset its status;
--   * not one entry with a payment, a paid_at, a register row or a ledger row
--     against it, and not one timecard settled to it.
--
-- Adjustments this batch consumed at build time are handed back (see the
-- divergence note in the file header) so they are payable again on the rebuilt
-- run. The approved-timecard count for the company and period is asserted
-- identical before and after; a mismatch raises and rolls the whole migration
-- back.
DO $discard$
DECLARE
  r             record;
  v_entries     int;
  v_total       numeric;
  v_workers     jsonb;
  v_adj_ids     uuid[];
  v_adj_back    int;
  v_tc_before   int;
  v_tc_after    int;
  v_n           int := 0;
BEGIN
  FOR r IN
    SELECT b.id, b.llc_id, b.period_start, b.period_end, b.status
      FROM public.disbursement_batch b
     WHERE b.period_start = DATE '2026-08-22'
       AND b.period_end   = DATE '2026-09-04'
       AND b.status = 'draft'
       AND b.approved_at IS NULL
       AND b.approved_by IS NULL
       AND b.closed_at   IS NULL
       AND b.closed_by   IS NULL
       AND NOT EXISTS (
             SELECT 1 FROM public.disbursement_entry e
              WHERE e.batch_id = b.id
                AND (COALESCE(e.payment_status, 'pending') <> 'pending'
                     OR e.paid_at IS NOT NULL
                     OR e.check_register_id IS NOT NULL
                     OR e.contractor_payment_id IS NOT NULL))
       AND NOT EXISTS (
             SELECT 1 FROM public.timecard t WHERE t.disbursement_batch_id = b.id)
       -- The forward link too: check_register.disbursement_entry_id is
       -- ON DELETE SET NULL, so a register row pointing at one of these lines
       -- would be silently orphaned rather than blocking.
       AND NOT EXISTS (
             SELECT 1 FROM public.check_register cr
              JOIN public.disbursement_entry e ON e.id = cr.disbursement_entry_id
             WHERE e.batch_id = b.id)
  LOOP
    SELECT count(*)::int,
           COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
           COALESCE(jsonb_agg(jsonb_build_object(
             'worker', COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
             'llc_id', e.llc_id,
             'net',    e.net_disbursement) ORDER BY e.staff_name), '[]'::jsonb)
      INTO v_entries, v_total, v_workers
      FROM public.disbursement_entry e
     WHERE e.batch_id = r.id;

    -- Read BEFORE the delete: the FK is ON DELETE SET NULL and the key goes
    -- with the batch row.
    SELECT COALESCE(array_agg(a.id), '{}'::uuid[]) INTO v_adj_ids
      FROM public.staff_payroll_adjustment a
     WHERE a.applied_batch_id = r.id AND a.applied;

    SELECT count(*) INTO v_tc_before
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    v_adj_back := 0;
    IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
      UPDATE public.staff_payroll_adjustment
         SET applied = false, applied_at = NULL, applied_batch_id = NULL
       WHERE id = ANY(v_adj_ids);
      GET DIAGNOSTICS v_adj_back = ROW_COUNT;
    END IF;

    DELETE FROM public.disbursement_entry WHERE batch_id = r.id;
    DELETE FROM public.disbursement_batch WHERE id = r.id;

    SELECT count(*) INTO v_tc_after
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    IF v_tc_after <> v_tc_before THEN
      RAISE EXCEPTION
        'Discarding draft % changed the approved time report count for % (% to %). Rolled back.',
        r.id, r.llc_id, v_tc_before, v_tc_after;
    END IF;

    INSERT INTO public.audit_log (
      occurred_at, actor_id, actor_name, source,
      event_category, action, entity_type, entity_id, field_changes, notes
    ) VALUES (
      now(), NULL, 'Migration 20260904130000', 'automation',
      'mutation', 'payout_run_discard', 'disbursement_batch', r.id::text,
      jsonb_build_object(
        'llc_id', r.llc_id,
        'period_start', r.period_start,
        'period_end', r.period_end,
        'status', r.status,
        'entry_count', v_entries,
        'total_net', round(v_total, 2),
        'workers', v_workers,
        'adjustments_handed_back', v_adj_back),
      'Rebuilt: drafted before payout_llc_override was honoured, so workers with an override sat on the wrong company''s run (migration 20260904130000).'
    );

    v_n := v_n + 1;
    RAISE NOTICE 'Discarded draft payout run % for % — % entries, % net, % adjustment(s) handed back, % approved time reports untouched',
      r.id, r.llc_id, v_entries, round(v_total, 2), v_adj_back, v_tc_before;
  END LOOP;

  IF v_n = 0 THEN
    RAISE NOTICE 'No discardable draft payout run for 2026-08-22 to 2026-09-04 — nothing to do.';
  END IF;
END
$discard$;


NOTIFY pgrst, 'reload schema';
