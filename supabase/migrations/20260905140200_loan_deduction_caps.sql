-- The payout side of loans: never take more than is owed, never start before
-- the agreed pay period, link the deduction to the run that took it, and let a
-- voided payment put the debt back where it can still be collected.
--
-- ── WHAT WAS ALREADY RIGHT, AND IS NOT CHANGED HERE ────────────────────────
-- Read out of the LIVE database on 2026-09-05, not out of this repo:
--
--   * get_period_payout_preview ALREADY attaches a loan installment to the
--     LENDING company's row, falling back to the most-days row only when the
--     loan has no llc_id or the worker has no row at that company this period,
--     and flagging the fallback as llc_unassigned. Landed 2026-09-02.
--   * get_period_loan_attachment ALREADY re-derives that attachment per loan so
--     the close cannot drift from the preview.
--   * payout_run_close ALREADY records the period's installment, scoped to the
--     run's own LLC and guarded by the same NOT EXISTS the preview uses.
--   * A PAUSED loan is ALREADY skipped: every one of these filters on
--     status = 'active'.
--
-- None of that is rebuilt.
--
-- ⚠️ WHY THIS MIGRATION IS TEXT SURGERY AND NOT A RE-EMIT ───────────────────
-- get_period_payout_preview was DROPPED AND RECREATED on 2026-09-05 by
-- 20260905120100_payout_preview_supplemental_lines.sql. It now returns three
-- more columns (supplemental, supplemental_note, adjustment_lines), its body
-- carries a whole second UNION ALL branch emitting one supplemental row per
-- (worker, LLC) for unapplied adjustments the day-driven join cannot carry —
-- 6 rows totalling $671.19 on 2026-09-05–2026-09-18 as this is written — and it
-- ends `order by 2, 4, 18`.
--
-- An earlier draft of this work re-emitted that function from a copy taken
-- before all of that existed. Executing it would have silently deleted a live
-- feature. So this migration does what
-- 20260904130000_payout_run_llc_override_and_discard.sql established: it reads
-- each function's OWN pg_get_functiondef, asserts the exact old text occurs
-- exactly N times, replaces only those bytes, checks the length moved by
-- exactly the substitution arithmetic, and EXECUTEs the result. A wrong match
-- count RAISEs and the whole migration rolls back — which is the right outcome,
-- because it means the live function is not what this was written against.
--
-- Every other byte of every function is preserved, INCLUDING the three new
-- columns, the supplemental branch, the ORDER BY and the ACL: CREATE OR REPLACE
-- keeps the grants, and the text being executed is the function's own
-- definition.
--
-- ── THE FOUR CORRECTIONS ───────────────────────────────────────────────────
--
-- 1. NEVER TAKE MORE THAN IS OWED. Both loan CTEs offered `installment_amount`
--    flat. On the last period of a loan whose balance is smaller than one
--    installment — reachable the moment anyone records an outside cash
--    repayment (20260905140100) — that deducts MORE from the contractor's pay
--    than they still owe. payout_run_close hid the consequence rather than
--    preventing it: `greatest(balance - amount, 0)` clamped the STORED balance
--    at zero while the worker's payout had already been cut by the full amount.
--    The cap is `least(installment_amount, balance_remaining)` at the source,
--    plus a `balance_remaining > 0` guard so a repaid loan is not offered.
--
--    ON TODAY'S DATA THIS CHANGES NOTHING, and that is checked rather than
--    hoped: of the 4 active loans, 0 have installment_amount > balance_remaining
--    and 0 have a zero balance, so least() is the identity on every one of them
--    and the preview's 40 non-supplemental rows are unchanged byte for byte.
--
-- 2. HONOUR THE FIRST PAY PERIOD. staff_loan.first_period_start arrives in
--    20260905140000. Until now the start of deductions lived only as English in
--    the notes ("first deduction on the 09/11/26 pay date"), which no query can
--    read, so the preview would take an installment a period early from a worker
--    who had been told otherwise. A NULL keeps today's behaviour exactly — and
--    it is NULL on all four existing loans, so this also changes nothing today.
--
-- 3. THE ATTACHMENT MUST READ ONLY ROWS THE PREVIEW ACTUALLY CHARGES.
--    ⚠️ A LIVE DEFECT, introduced by the supplemental branch and reproducible
--    right now: get_period_loan_attachment reads the preview into `pv` and joins
--    a loan to it on (staff_id, llc_id). The supplemental rows are in `pv` too,
--    and they carry days = 0 and loan_deduction = 0 — the preview charges no
--    loan against them. Isikeli Tuikenatabua has both a real Legacy Lane row and
--    a supplemental Legacy Lane row this period, so the attachment returns his
--    loan TWICE, $200 and $200. The close survives it only by luck: its
--    NOT EXISTS guard makes the second insert a no-op, so FOUND is false and the
--    balance is not decremented twice. The worse shape is a worker whose ONLY
--    row this period is supplemental — `primary_row` would then hand the
--    installment to a company the preview charged nothing on, and the close
--    would record a deduction that never came off anybody's pay.
--    `where not v.supplemental` makes `pv` mean what the join assumes it means.
--
-- 4. A VOIDED PAYMENT MUST LEAVE THE DEBT COLLECTABLE. void_contractor_payment
--    reopens a cleared loan with
--        status = CASE WHEN status = 'paid_off' THEN 'active' ELSE status END
--    and NOTHING in this database ever writes 'paid_off'. The value written when
--    a loan is cleared is 'paid' — by payout_run_close ("then 'paid' else
--    l.status end") and by record_contractor_payment. The branch has never
--    fired. So voiding the payment that cleared a loan restores the balance and
--    leaves the loan 'paid', and only an 'active' loan is ever offered: the debt
--    comes back and quietly stops being collected, permanently. Corrected to the
--    value actually used, and widened so it reopens only when the restored
--    balance is above zero. A loan somebody deliberately wrote off stays written
--    off — forgiving a debt is a decision, and a void of an unrelated payment
--    does not reverse it. The void still adds the reversed installment back to
--    that loan's balance, because a void must undo what the payment did and
--    swallowing the amount would be worse; the loan then reads as written off
--    WITH a balance, which the reconciliation on the loan screen states plainly
--    rather than hiding.
--
-- 5. LINK THE INSTALLMENT TO ITS RUN. payout_run_close now writes
--    staff_loan_installment.batch_id (column added in 20260905140000), so the
--    repayment schedule can link a deducted row to the payout it came out of
--    instead of parsing it out of a note.

DO $patch$
DECLARE
  r        record;
  v_oid    oid;
  v_def    text;
  v_new    text;
  v_n_old  int;
  v_n_new  int;
BEGIN
  -- Needles are built with an explicit || rather than by writing two string
  -- literals next to each other: implicit concatenation depends on a newline
  -- surviving between them, and a needle that silently loses a newline would
  -- fail the match count and roll the whole migration back for no reason. Every
  -- literal carrying a \n escape is E-prefixed — only the E form interprets it.
  FOR r IN
    SELECT * FROM (VALUES

      -- ── 1 + 2: the preview's loan CTE ────────────────────────────────────
      -- The ONLY bytes of this 8 KB function that move. The supplemental
      -- branch, the three new columns and `order by 2, 4, 18` are nowhere near
      -- this needle and are carried through untouched.
      ('get_period_payout_preview',
       'p_start date, p_end date',
       E'    select l.id lid, l.staff_id lsid, l.llc_id lllc, l.installment_amount amt\n' ||
       E'    from staff_loan l\n' ||
       E'    where l.status=''active''\n' ||
       '      and not exists (select 1 from staff_loan_installment i',
       E'    select l.id lid, l.staff_id lsid, l.llc_id lllc,\n' ||
       E'           least(l.installment_amount, l.balance_remaining) amt\n' ||
       E'    from staff_loan l\n' ||
       E'    where l.status=''active''\n' ||
       E'      and l.balance_remaining > 0\n' ||
       E'      and (l.first_period_start is null or l.first_period_start <= s)\n' ||
       '      and not exists (select 1 from staff_loan_installment i',
       1),

      -- ── 3: the attachment must not read supplemental rows ────────────────
      ('get_period_loan_attachment',
       'p_start date, p_end date',
       'from get_period_payout_preview(p_start, p_end) v)',
       'from get_period_payout_preview(p_start, p_end) v where not v.supplemental)',
       1),

      -- ── 1 + 2 again, in the attachment, so the close charges what the
      -- preview charged. `as installment_amount` keeps the alias the outer
      -- select reads as x.installment_amount.
      ('get_period_loan_attachment',
       'p_start date, p_end date',
       E'    select l.id, l.staff_id, l.llc_id, l.installment_amount from staff_loan l\n' ||
       E'    where l.status = ''active''\n' ||
       '      and not exists',
       E'    select l.id, l.staff_id, l.llc_id,\n' ||
       E'           least(l.installment_amount, l.balance_remaining) as installment_amount\n' ||
       E'      from staff_loan l\n' ||
       E'    where l.status = ''active''\n' ||
       E'      and l.balance_remaining > 0\n' ||
       E'      and (l.first_period_start is null or l.first_period_start <= p_start)\n' ||
       '      and not exists',
       1),

      -- ── 5: record which run took the installment ─────────────────────────
      ('payout_run_close',
       'p_batch_id uuid',
       E'    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, notes)\n' ||
       '    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount,',
       E'    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, batch_id, notes)\n' ||
       '    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount, p_batch_id,',
       1),

      -- ── 1: the clamp is no longer needed, and no longer hides anything ───
      -- get_period_loan_attachment can no longer hand back more than is owed,
      -- so the stored balance can be reduced by exactly what was deducted.
      ('payout_run_close',
       'p_batch_id uuid',
       'balance_remaining = greatest(l.balance_remaining - rec.amount, 0),',
       'balance_remaining = l.balance_remaining - rec.amount,',
       1),

      -- ── 4: reopen on the status that is actually written ─────────────────
      ('void_contractor_payment',
       'p_payment_id uuid, p_reason text, p_dry_run boolean',
       'status = CASE WHEN status = ''paid_off'' THEN ''active'' ELSE status END,',
       'status = CASE WHEN status = ''paid'' AND balance_remaining + v_inst_amount > 0 THEN ''active'' ELSE status END,',
       1)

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

    -- RE-RUNNABLE. Already patched the expected number of times, and the old
    -- text gone: leave it alone.
    IF v_n_old = 0 AND v_n_new = r.expected THEN
      RAISE NOTICE '% is already patched — left alone', r.proname;
      CONTINUE;
    END IF;

    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.%: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against — look before rewriting it.',
        r.proname, r.expected, v_n_old;
    END IF;

    v_new := replace(v_def, r.needle, r.replacement);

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
    RAISE NOTICE 'Patched public.% — % occurrence(s) replaced', r.proname, r.expected;
  END LOOP;
END
$patch$;

-- ---------------------------------------------------------------------------
-- Belt and braces: prove the preview kept everything it had
-- ---------------------------------------------------------------------------
-- The patch loop already guarantees this arithmetically, but a loud assertion
-- costs nothing and names exactly what a careless future re-emit would destroy.
DO $verify$
DECLARE d text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO d
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_period_payout_preview'
     AND pg_get_function_identity_arguments(p.oid) = 'p_start date, p_end date';

  IF d NOT LIKE '%supplemental boolean, supplemental_note text, adjustment_lines jsonb%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its supplemental columns';
  END IF;
  IF d NOT LIKE '%supp_src as (%' OR d NOT LIKE '%union all%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its supplemental branch';
  END IF;
  IF d NOT LIKE '%order by 2, 4, 18;%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its ORDER BY';
  END IF;
  IF d NOT LIKE '%least(l.installment_amount, l.balance_remaining)%' THEN
    RAISE EXCEPTION 'get_period_payout_preview did not take the loan cap';
  END IF;
  RAISE NOTICE 'get_period_payout_preview: supplemental columns, branch and ORDER BY all intact';
END
$verify$;

COMMENT ON FUNCTION public.get_period_loan_attachment(date, date) IS
  'Per-loan view of what get_period_payout_preview.loan_deduction aggregates: '
  'which LLC each active loan''s installment is charged to for this period, the '
  'amount capped at the balance still owed, and whether it got there by '
  'fallback. Reads ONLY the preview''s day-driven rows — a supplemental row '
  'carries no loan deduction, and counting one made this function return the '
  'same loan twice. Read by the payout-run close so the installment it records '
  'matches what the preview charged.';

NOTIFY pgrst, 'reload schema';
