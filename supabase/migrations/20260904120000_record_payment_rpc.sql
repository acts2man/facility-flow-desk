-- ============================================================================
-- Recording a contractor payment FROM THE UI.
--
-- ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
-- PR #704 built the ledger (contractor_payment) and backfilled it — 264 rows
-- from check_register, 3,743 from disbursement_entry — and the staff file reads
-- it through get_staff_payment_history(). What it did NOT build is any way to
-- ADD a row. Every payment logged since has been hand-written SQL: the ledger
-- row, the check_register row, the timecard status flips, the adjustment
-- applied flags and the loan installment, each typed separately, each able to
-- fail on its own.
--
-- That is the failure this migration exists to eliminate. record_contractor_
-- payment() does all five in ONE transaction. Either the whole payment is
-- recorded or none of it is. A ledger row that exists while its timecards are
-- still 'approved' is precisely how the same period gets paid twice.
--
-- ── THE THREE FUNCTIONS ─────────────────────────────────────────────────────
--   record_contractor_payment()  writes a payment (dry-run by default)
--   void_contractor_payment()    unwinds one, exactly, with no SQL
--   get_outstanding_payouts()    what is still owed, ALL-TIME, per staff+LLC
--
-- ── WHAT THIS MIGRATION DOES NOT TOUCH ──────────────────────────────────────
-- No billing function, no detector, no promote_alerts_to_tasks /
-- resolve_alert_tasks, no recurringBillingRun. It REUSES the helpers PR #718
-- already landed (payout_llc_label, payout_check_memo,
-- payout_default_bank_account, can_run_payout) rather than restating them, so
-- a payment recorded from the Payments screen and one recorded from a payout
-- run land in the register looking identical.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The link columns that make a void EXACT
-- ---------------------------------------------------------------------------
-- Without these, unwinding a payment means re-deriving "which timecards did
-- this cover?" from (staff, llc, period) — and that set is WRONG the moment a
-- period is split across two checks, which is normal here (John Conteh's
-- 08/08–08/21 Vita Bella payout went out as two). Re-deriving would revert the
-- other check's timecards too. So the payment records exactly what it touched.
ALTER TABLE public.contractor_payment
  ADD COLUMN IF NOT EXISTS covered_timecard_ids   uuid[],
  ADD COLUMN IF NOT EXISTS applied_adjustment_ids uuid[],
  ADD COLUMN IF NOT EXISTS loan_id                uuid REFERENCES public.staff_loan(id),
  ADD COLUMN IF NOT EXISTS loan_installment_id    uuid REFERENCES public.staff_loan_installment(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.contractor_payment.covered_timecard_ids IS
  'The exact timecards this payment settled. Read by void_contractor_payment so '
  'a void reverts THIS payment''s timecards and not a split sibling payment''s.';
COMMENT ON COLUMN public.contractor_payment.applied_adjustment_ids IS
  'The exact staff_payroll_adjustment rows this payment applied, so a void can '
  'un-apply precisely those and make them payable again.';
COMMENT ON COLUMN public.contractor_payment.loan_installment_id IS
  'The staff_loan_installment this payment wrote, if any. A void reverses it and '
  'restores the loan balance.';

-- ---------------------------------------------------------------------------
-- 2. Small pure helpers
-- ---------------------------------------------------------------------------

-- Ledger vocabulary -> check_register vocabulary. The register's convention is
-- 'live_check' (482 of its 527 rows); the ledger's CHECK constraint says
-- 'check'. PR #718 maps payout-vocabulary forward; this maps ledger-vocabulary
-- BACK, which is the direction the Payments UI needs.
CREATE OR REPLACE FUNCTION public.payments_ui_register_method(p_method text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_method
           WHEN 'check' THEN 'live_check'
           WHEN 'ach'   THEN 'ach'
           WHEN 'zelle' THEN 'zelle'
           WHEN 'cash'  THEN 'cash'
           ELSE 'other'
         END;
$$;

-- Expense coding, resolved BY NAME. A repayable advance is not contract labour
-- and must not be coded as it — that coding is what keeps it off the 1099.
CREATE OR REPLACE FUNCTION public.payments_ui_category_id(p_payment_type text)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT ec.id
    FROM expense_category ec
   WHERE ec.name = CASE p_payment_type
                     WHEN 'loan_advance'   THEN 'Worker Advances (Repayable)'
                     WHEN 'transportation' THEN 'Transportation'
                     ELSE 'Contract Labor'
                   END
     AND COALESCE(ec.active, true)
   ORDER BY ec.created_at
   LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.payments_ui_register_method(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.payments_ui_category_id(text)     TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. record_contractor_payment — the whole payment, or none of it
-- ---------------------------------------------------------------------------
-- p_dry_run DEFAULTS TO TRUE, the same shape promote_alerts_to_tasks uses: the
-- work is done inside a sub-block, and a dry run raises a private SQLSTATE that
-- the handler swallows, rolling back every write while the PL/pgSQL result
-- variable survives to be returned. A bare call therefore shows exactly what
-- WOULD happen and writes nothing.
--
-- Validation failures return {ok:false, error} rather than raising: the dialog
-- renders the message inline, and a caught exception cannot say which of eight
-- checks failed. Authorization is the one exception — that is a security
-- boundary and it RAISES, exactly as mark_disbursement_entry_paid does.
-- CREATE OR REPLACE cannot change a function's return type, and a changed
-- argument list makes an OVERLOAD rather than a replacement. All three
-- functions are dropped by their exact signature first so this migration is
-- re-runnable — the same reason 20260902130200 drops before it creates.
-- Dropping also drops the ACL, which is why section 6 issues the grants.
DROP FUNCTION IF EXISTS public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean);
-- Both signatures: the two-argument form existed in an earlier build of this
-- migration, and leaving it behind would make void_contractor_payment(uuid, text)
-- an ambiguous OVERLOAD rather than a replacement.
DROP FUNCTION IF EXISTS public.void_contractor_payment(uuid, text);
DROP FUNCTION IF EXISTS public.void_contractor_payment(uuid, text, boolean);
DROP FUNCTION IF EXISTS public.get_outstanding_payouts(text, uuid);

CREATE FUNCTION public.record_contractor_payment(
  p_staff_id            uuid,
  p_llc_id              text,
  p_period_start        date,
  p_period_end          date,
  p_pay_date            date,
  p_method              text,
  p_reference           text,
  p_bank_account_id     uuid,
  p_gross               numeric,
  p_adjustment_ids      uuid[]  DEFAULT '{}',
  p_loan_id             uuid    DEFAULT NULL,
  p_loan_amount         numeric DEFAULT 0,
  p_payment_type        text    DEFAULT 'contractor_payout',
  p_notes               text    DEFAULT NULL,
  p_entered_by          text    DEFAULT NULL,
  p_mark_timecards_paid boolean DEFAULT true,
  p_dry_run             boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_worker        text;
  v_vendor_id     uuid;
  v_bank_id       uuid;
  v_category_id   uuid;
  v_reference     text;
  v_memo          text;
  v_pay_date      date;
  v_gross         numeric;
  v_loan_amount   numeric;
  v_adj_total     numeric := 0;
  v_net           numeric;
  v_taxable       boolean;
  v_facility_id   uuid;
  v_days          numeric;
  v_rate          numeric;
  v_tc_ids        uuid[] := '{}';
  v_tc_marked     int := 0;
  v_adj_ids       uuid[] := '{}';
  v_adj_applied   int := 0;
  v_loan          staff_loan%ROWTYPE;
  v_loan_inst_id  uuid;
  v_payment_id    uuid;
  v_check_id      uuid;
  v_alloc         jsonb;
  v_actor         text;
  v_bad           text;
  v_warnings      jsonb := '[]'::jsonb;
  v_result        jsonb;
BEGIN
  -- ── Authorization ─────────────────────────────────────────────────────────
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to record contractor payments';
  END IF;

  -- ── Validation. Every failure is a returned message, never a raise ────────
  SELECT NULLIF(btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')), '')
    INTO v_worker FROM staff s WHERE s.id = p_staff_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That worker no longer exists.');
  END IF;

  IF p_method IS NULL OR p_method NOT IN ('ach','check','zelle','cash','other') THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('Unknown payment method %s. Use ACH, check, Zelle, cash or other.',
                      COALESCE(p_method, '(blank)')));
  END IF;

  IF p_llc_id IS NULL OR NOT EXISTS (SELECT 1 FROM llc l WHERE l.llc_id = p_llc_id) THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('No such paying company: %s.', COALESCE(p_llc_id, '(blank)')));
  END IF;

  v_gross := COALESCE(p_gross, 0);
  IF v_gross < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Gross cannot be negative.');
  END IF;

  IF p_payment_type IS NULL OR p_payment_type NOT IN
     ('contractor_payout','rate_correction','bonus','extra_days','transportation',
      'loan_advance','loan_repayment','reimbursement','other') THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('Unknown payment type %s.', COALESCE(p_payment_type, '(blank)')));
  END IF;

  -- A period is both bounds or neither. An adjustment-only payment legitimately
  -- has no period; a half-specified one is a typo, and it would silently mark
  -- the wrong timecards.
  IF (p_period_start IS NULL) <> (p_period_end IS NULL) THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'Give both period dates or neither. A payment with no period is fine — a half-open one is not.');
  END IF;
  IF p_period_start IS NOT NULL AND p_period_start > p_period_end THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The period ends before it starts.');
  END IF;

  v_pay_date := COALESCE(p_pay_date, (now() AT TIME ZONE 'America/Los_Angeles')::date);

  -- The reference is free text and is NEVER validated as numeric — an ACH trace
  -- and a Zelle confirmation are both legitimate. A check must have its number
  -- and an ACH must have its trace: those two are how the payment is found in
  -- the bank later. Cash and "other" often genuinely have none, and
  -- check_register.check_number is NOT NULL, so those get an obviously-synthetic
  -- placeholder rather than a fabricated check number.
  v_reference := NULLIF(btrim(COALESCE(p_reference, '')), '');
  IF v_reference IS NULL AND p_method = 'check' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  END IF;
  IF v_reference IS NULL AND p_method = 'ach' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'An ACH payment needs its reference or trace number.');
  END IF;

  -- Bank account: explicit wins, and it must belong to the paying company.
  IF p_bank_account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bank_account ba
                      WHERE ba.id = p_bank_account_id AND ba.llc_id = p_llc_id) THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('That bank account does not belong to %s.', public.payout_llc_label(p_llc_id)));
  END IF;
  v_bank_id := COALESCE(p_bank_account_id, public.payout_default_bank_account(p_llc_id));
  IF v_bank_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      ('No bank account resolved for ' || public.payout_llc_label(p_llc_id)
       || ' — this payment will not reconcile against a statement.')::text);
  END IF;

  -- ── Adjustments. THE DOUBLE-PAY GUARD ────────────────────────────────────
  -- An adjustment already marked applied has already been paid to this person.
  -- Silently skipping it would let the SAME bonus ride on a second check with
  -- nothing on screen saying so, which is how money goes out twice. Abort and
  -- name it.
  p_adjustment_ids := COALESCE(p_adjustment_ids, '{}');
  IF array_length(p_adjustment_ids, 1) > 0 THEN
    SELECT string_agg(msg, '; ' ORDER BY msg) INTO v_bad
      FROM (
        SELECT CASE
                 WHEN a.id IS NULL THEN format('adjustment %s no longer exists', x.aid)
                 WHEN a.staff_id <> p_staff_id THEN
                   format('adjustment "%s" belongs to a different worker', a.description)
                 WHEN a.applied THEN
                   format('"%s" ($%s) was already applied%s — it has been paid once already',
                          a.description, to_char(a.amount, 'FM999999990.00'),
                          COALESCE(' on ' || to_char(a.applied_at, 'MM/DD/YYYY'), ''))
               END AS msg
          FROM unnest(p_adjustment_ids) AS x(aid)
          LEFT JOIN staff_payroll_adjustment a ON a.id = x.aid
         WHERE a.id IS NULL OR a.staff_id <> p_staff_id OR a.applied
      ) bad;
    IF v_bad IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false,
        'error', 'Cannot record this payment: ' || v_bad || '.');
    END IF;

    -- Deductions are stored negative in practice, but the SIGN is derived from
    -- adjustment_type rather than trusted from the amount: a deduction typed in
    -- as positive would otherwise be ADDED to the payout.
    SELECT COALESCE(SUM(CASE WHEN a.adjustment_type = 'deduction'
                             THEN -abs(a.amount) ELSE abs(a.amount) END), 0),
           array_agg(a.id)
      INTO v_adj_total, v_adj_ids
      FROM staff_payroll_adjustment a
     WHERE a.id = ANY(p_adjustment_ids);
  END IF;

  -- ── Loan ─────────────────────────────────────────────────────────────────
  v_loan_amount := COALESCE(p_loan_amount, 0);
  IF v_loan_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A loan deduction cannot be negative.');
  END IF;
  IF v_loan_amount > 0 AND p_loan_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Say which loan this deduction is against.');
  END IF;
  IF p_loan_id IS NOT NULL AND v_loan_amount > 0 THEN
    SELECT * INTO v_loan FROM staff_loan WHERE id = p_loan_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'That loan no longer exists.');
    END IF;
    IF v_loan.staff_id <> p_staff_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'That loan belongs to a different worker.');
    END IF;
    IF v_loan.status <> 'active' THEN
      RETURN jsonb_build_object('ok', false,
        'error', format('That loan is %s, not active — nothing more is owed on it.', v_loan.status));
    END IF;
    IF v_loan_amount > v_loan.balance_remaining THEN
      RETURN jsonb_build_object('ok', false,
        'error', format('That deduction ($%s) is more than the loan balance ($%s).',
                        to_char(v_loan_amount, 'FM999999990.00'),
                        to_char(v_loan.balance_remaining, 'FM999999990.00')));
    END IF;
    -- THE DOUBLE-DEDUCT GUARD. This has bitten before: a top-up check cut after
    -- the main payout took the same installment a second time and the worker's
    -- net went negative. One installment per loan per pay date, full stop.
    IF EXISTS (SELECT 1 FROM staff_loan_installment i
                WHERE i.loan_id = p_loan_id AND i.taken_on = v_pay_date) THEN
      RETURN jsonb_build_object('ok', false,
        'error', format('An installment on this loan was already taken on %s. '
                        || 'Recording another would deduct it twice.',
                        to_char(v_pay_date, 'MM/DD/YYYY')));
    END IF;
    IF p_period_start IS NOT NULL AND EXISTS (
         SELECT 1 FROM staff_loan_installment i
          WHERE i.loan_id = p_loan_id
            AND i.period_start = p_period_start AND i.period_end = p_period_end) THEN
      RETURN jsonb_build_object('ok', false,
        'error', 'An installment on this loan was already taken for that pay period.');
    END IF;
  END IF;

  v_net := v_gross + v_adj_total - v_loan_amount;
  IF v_net < 0 THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('Net comes to -$%s. A payment cannot be negative — reduce the loan deduction '
                      || 'or split it across pay periods.', to_char(abs(v_net), 'FM999999990.00')));
  END IF;

  -- A repayable advance is a loan, not income. Never on a 1099.
  v_taxable := (p_payment_type <> 'loan_advance');

  -- Payee. Every active caregiver already has a vendor row (vendor.staff_id). A
  -- worker without one is NOT skipped and NO vendor is invented — the payment
  -- records and the caller is told it will not reconcile.
  SELECT v.id INTO v_vendor_id
    FROM vendor v
   WHERE v.staff_id = p_staff_id
   ORDER BY (COALESCE(v.is_active, v.active, true)) DESC, v.created_at
   LIMIT 1;
  IF v_vendor_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      'No vendor record for this worker — reconciliation will not match this payment.'::text);
  END IF;

  -- Same hard block /check-register and the payout run both enforce: a CHECK
  -- NUMBER is unique per bank account. LIVE CHECKS ONLY — one ACH trace
  -- legitimately covers a whole batch.
  IF p_method = 'check' AND v_bank_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM check_register cr
        WHERE cr.bank_account_id = v_bank_id
          AND btrim(cr.check_number) = v_reference
          AND cr.status <> 'void') THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('Check number %s is already recorded on that bank account. '
                      || 'Void the existing entry first, or use a different number.', v_reference));
  END IF;

  IF v_reference IS NULL THEN
    v_reference := 'NOREF-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb(
      'No payment reference given — recorded under a placeholder.'::text);
  END IF;

  -- ── The timecards this payment settles ───────────────────────────────────
  -- Joined through facility and honouring staff.payout_llc_override, which is
  -- what decides WHICH COMPANY pays a worker who covers a home belonging to
  -- another. Skipped entirely when the payment has no period: an adjustment-only
  -- or advance payment settles no days.
  IF p_period_start IS NOT NULL THEN
    SELECT COALESCE(array_agg(t.id), '{}'), COALESCE(SUM(t.pay_days), 0)
      INTO v_tc_ids, v_days
      FROM timecard t
      JOIN facility f ON f.id = t.facility_id
      JOIN staff st   ON st.id = t.staff_id
     WHERE t.staff_id = p_staff_id
       AND t.work_date BETWEEN p_period_start AND p_period_end
       AND t.status = 'approved'
       AND COALESCE(t.is_time_off, false) = false
       AND COALESCE(t.pay_code, 'regular') = 'regular'
       AND COALESCE(st.payout_llc_override, f.llc_id) = p_llc_id;

    -- The home most of the work happened at, for the ledger's facility column.
    -- Aggregated before it is used, never joined row-by-row.
    SELECT t.facility_id INTO v_facility_id
      FROM timecard t
     WHERE t.id = ANY(v_tc_ids)
     GROUP BY t.facility_id
     ORDER BY SUM(t.pay_days) DESC, t.facility_id
     LIMIT 1;
  END IF;
  v_days := NULLIF(COALESCE(v_days, 0), 0);
  -- The effective rate the gross actually implies. Reported, not assumed — a
  -- worker paid two different rates at two homes in one period has no single
  -- rate, and this is honestly the blended one.
  v_rate := CASE WHEN v_days IS NOT NULL AND v_days > 0
                 THEN round(v_gross / v_days, 2) END;

  v_category_id := public.payments_ui_category_id(p_payment_type);
  v_memo := public.payout_check_memo(v_worker, p_period_start, p_period_end, p_llc_id, p_notes);

  SELECT COALESCE(NULLIF(btrim(up.display_name), ''), up.email)
    INTO v_actor FROM user_profile up WHERE up.id = auth.uid();
  v_actor := COALESCE(NULLIF(btrim(COALESCE(p_entered_by, '')), ''), v_actor, 'payments ui');

  -- The allocation grid the check register and the clear-time auto-coder read.
  IF v_facility_id IS NOT NULL AND v_category_id IS NOT NULL THEN
    v_alloc := jsonb_build_array(jsonb_build_object(
      'facility_id',         v_facility_id,
      'expense_category_id', v_category_id,
      'resident_id',         NULL,
      'amount',              v_net,
      'notes',               ''));
  END IF;

  -- ── THE WRITES. All of them, or none of them. ────────────────────────────
  BEGIN
    INSERT INTO check_register
      (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
       memo, status, method, allocations, check_type, created_by_user_id)
    VALUES
      (v_reference, v_bank_id, p_llc_id, v_vendor_id, v_category_id, v_net, v_pay_date,
       v_memo, 'outstanding', public.payments_ui_register_method(p_method), v_alloc,
       'contractor', auth.uid())
    RETURNING id INTO v_check_id;

    INSERT INTO contractor_payment
      (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
       method, reference, bank_account_id, days, rate, gross, adjustments_total,
       loan_deduction, net_amount, payment_type, taxable_1099, check_register_id,
       status, source, notes, entered_by,
       covered_timecard_ids, applied_adjustment_ids, loan_id)
    VALUES
      (p_staff_id, v_vendor_id, p_llc_id, v_facility_id, p_period_start, p_period_end,
       v_pay_date, p_method, v_reference, v_bank_id, v_days, v_rate, v_gross, v_adj_total,
       v_loan_amount, v_net, p_payment_type, v_taxable, v_check_id,
       'recorded', 'payments_ui', NULLIF(btrim(COALESCE(p_notes, '')), ''), v_actor,
       NULLIF(v_tc_ids, '{}'), NULLIF(v_adj_ids, '{}'),
       CASE WHEN v_loan_amount > 0 THEN p_loan_id END)
    RETURNING id INTO v_payment_id;

    IF p_mark_timecards_paid AND array_length(v_tc_ids, 1) > 0 THEN
      UPDATE timecard SET status = 'paid'
       WHERE id = ANY(v_tc_ids) AND status = 'approved';
      GET DIAGNOSTICS v_tc_marked = ROW_COUNT;
    END IF;

    IF array_length(v_adj_ids, 1) > 0 THEN
      UPDATE staff_payroll_adjustment
         SET applied = true, applied_at = now()
       WHERE id = ANY(v_adj_ids) AND NOT applied;
      GET DIAGNOSTICS v_adj_applied = ROW_COUNT;
    END IF;

    IF v_loan_amount > 0 AND p_loan_id IS NOT NULL THEN
      -- period_start / period_end are NOT NULL on staff_loan_installment. A
      -- payment with no pay period (an advance, an adjustment-only top-up) still
      -- takes a real installment, so the pay date stands in for the period
      -- rather than the installment being skipped.
      INSERT INTO staff_loan_installment
        (loan_id, staff_id, period_start, period_end, amount, taken_on, notes)
      VALUES
        (p_loan_id, p_staff_id,
         COALESCE(p_period_start, v_pay_date), COALESCE(p_period_end, v_pay_date),
         v_loan_amount, v_pay_date,
         'Recorded with payment ' || v_reference || ' from the Payments screen.')
      RETURNING id INTO v_loan_inst_id;

      UPDATE staff_loan
         SET balance_remaining = balance_remaining - v_loan_amount,
             installments_paid = installments_paid + 1,
             status = CASE WHEN balance_remaining - v_loan_amount <= 0 THEN 'paid_off' ELSE status END,
             updated_at = now()
       WHERE id = p_loan_id;

      UPDATE contractor_payment
         SET loan_installment_id = v_loan_inst_id
       WHERE id = v_payment_id;
    END IF;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', CASE WHEN p_dry_run THEN 'would record' ELSE 'recorded' END,
      'payment_id', v_payment_id,
      'check_register_id', v_check_id,
      'worker', v_worker,
      'llc_id', p_llc_id,
      'llc_name', public.payout_llc_label(p_llc_id),
      'pay_date', v_pay_date,
      'method', p_method,
      'reference', v_reference,
      'gross', v_gross,
      'adjustments_total', v_adj_total,
      'loan_deduction', v_loan_amount,
      'net', v_net,
      'days', v_days,
      'rate', v_rate,
      'timecards_marked', v_tc_marked,
      'timecards_covered', COALESCE(array_length(v_tc_ids, 1), 0),
      'adjustments_applied', v_adj_applied,
      'loan_installment_id', v_loan_inst_id,
      'taxable_1099', v_taxable,
      'memo', v_memo,
      'warnings', v_warnings);

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'PAYUI', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'PAYUI' THEN
      -- Every write above is rolled back here. v_result is a PL/pgSQL variable,
      -- not a table, so the plan survives to be returned.
      NULL;
  END;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean) IS
  'Records one contractor payment in a single transaction: the contractor_payment '
  'ledger row, the matching check_register row, the timecard status flips, the '
  'adjustment applied flags and the loan installment. All of it or none of it. '
  'p_dry_run DEFAULTS TO TRUE and returns the same shape describing what WOULD '
  'happen. Validation failures return {ok:false, error} for the dialog to render; '
  'an adjustment that is already applied ABORTS rather than being skipped.';

-- ---------------------------------------------------------------------------
-- 4. void_contractor_payment — undo a mistyped payment without SQL
-- ---------------------------------------------------------------------------
-- Unwinds exactly what the payment recorded, using the id arrays it stored, so a
-- split payout's sibling check is untouched. Voiding the register row cascades
-- to the ledger row through trg_check_register_void_cascade; the ledger update
-- here is belt-and-braces for a payment whose register row went missing.
CREATE FUNCTION public.void_contractor_payment(
  p_payment_id uuid,
  p_reason     text,
  -- Defaults TRUE, exactly like record_contractor_payment. A bare call shows
  -- what a void WOULD unwind — how many days go back to approved, which
  -- adjustments become payable again, how much returns to the loan balance —
  -- and writes nothing. A void is as destructive as the payment it reverses;
  -- it gets the same brake.
  p_dry_run    boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_pay          contractor_payment%ROWTYPE;
  v_reason       text;
  v_tc_reverted  int := 0;
  v_adj_unapplied int := 0;
  v_inst_amount  numeric;
  v_inst_removed boolean := false;
  v_result       jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to void contractor payments';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'A void needs a typed reason — it is the only record of why the money moved back.');
  END IF;

  SELECT * INTO v_pay FROM contractor_payment WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  END IF;
  IF v_pay.status = 'voided' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment is already voided.');
  END IF;

  BEGIN
  -- 1. The bank side. The cascade trigger marks the ledger row voided too.
  IF v_pay.check_register_id IS NOT NULL THEN
    UPDATE check_register
       SET status        = 'void',
           voided_at     = now(),
           voided_reason = v_reason
     WHERE id = v_pay.check_register_id
       AND status <> 'void';
  END IF;

  -- 2. The ledger row, unconditionally — a payment with no register row (or one
  --    already voided, so the trigger did not fire) must still end up voided.
  UPDATE contractor_payment
     SET status = 'voided',
         notes  = btrim(COALESCE(notes, '') || ' — VOIDED: ' || v_reason)
   WHERE id = p_payment_id
     AND status <> 'voided';

  -- 3. The timecards THIS payment settled, back to approved so they are payable
  --    again. Never re-derived from (staff, llc, period): a split payout's other
  --    check covers different rows in the same period.
  IF v_pay.covered_timecard_ids IS NOT NULL THEN
    UPDATE timecard SET status = 'approved'
     WHERE id = ANY(v_pay.covered_timecard_ids) AND status = 'paid';
    GET DIAGNOSTICS v_tc_reverted = ROW_COUNT;
  END IF;

  -- 4. The adjustments it applied, back to unapplied.
  IF v_pay.applied_adjustment_ids IS NOT NULL THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL
     WHERE id = ANY(v_pay.applied_adjustment_ids) AND applied;
    GET DIAGNOSTICS v_adj_unapplied = ROW_COUNT;
  END IF;

  -- 5. The loan installment it wrote, reversed, and the balance restored. The
  --    installment row is DELETED rather than zeroed: the unique key is
  --    (loan_id, period_start, period_end), so a zeroed row would block the
  --    corrected payment from taking that period's installment at all.
  IF v_pay.loan_installment_id IS NOT NULL THEN
    DELETE FROM staff_loan_installment
     WHERE id = v_pay.loan_installment_id
     RETURNING amount INTO v_inst_amount;
    IF v_inst_amount IS NOT NULL THEN
      v_inst_removed := true;
      UPDATE staff_loan
         SET balance_remaining = balance_remaining + v_inst_amount,
             installments_paid = GREATEST(installments_paid - 1, 0),
             status = CASE WHEN status = 'paid_off' THEN 'active' ELSE status END,
             updated_at = now()
       WHERE id = v_pay.loan_id;
    END IF;
  END IF;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', CASE WHEN p_dry_run THEN 'would void' ELSE 'voided' END,
      'payment_id', p_payment_id,
      'check_register_id', v_pay.check_register_id,
      'reason', v_reason,
      'net_reversed', v_pay.net_amount,
      'timecards_reverted', v_tc_reverted,
      'adjustments_unapplied', v_adj_unapplied,
      'loan_installment_reversed', v_inst_removed,
      'loan_amount_restored', COALESCE(v_inst_amount, 0));

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'PAYUI', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'PAYUI' THEN
      -- Every write above is rolled back. v_result survives to be returned.
      NULL;
  END;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.void_contractor_payment(uuid, text, boolean) IS
  'Unwinds one recorded payment: voids the ledger row and its check_register row, '
  'reverts the timecards it settled to approved, un-applies the adjustments it '
  'applied and reverses the loan installment it wrote. Uses the id arrays the '
  'payment stored, so a split payout''s sibling check is never touched. Requires '
  'a typed reason. p_dry_run DEFAULTS TO TRUE and returns the same shape '
  'describing what WOULD be unwound.';

-- ---------------------------------------------------------------------------
-- 5. get_outstanding_payouts — everything still owed, ALL-TIME
-- ---------------------------------------------------------------------------
-- NOT period-scoped. Money owed from July does not stop being owed because the
-- screen is showing September, and a period-scoped view is exactly how a missed
-- payout stays missed. Every pay period from 2026-06-27 (the first period the
-- current timecard data covers) up to the period containing today.
--
-- ⚠️ RATE RESOLUTION — READ BEFORE EDITING ⚠️
-- staff_role_assignment has DUPLICATE active rows for the same (staff, home):
-- ten people carry them today. Joining that table directly FANS OUT the day
-- rows behind it, and one person's days were doubled into a real overpayment
-- exactly that way. The rate is therefore aggregated to ONE row per
-- (staff, facility) in its own CTE BEFORE anything joins to it. Do not replace
-- rate_at_home with an inline join.
CREATE FUNCTION public.get_outstanding_payouts(
  p_llc_id   text DEFAULT NULL,
  p_staff_id uuid DEFAULT NULL
) RETURNS TABLE (
  staff_id              uuid,
  worker                text,
  llc_id                text,
  llc_name              text,
  period_start          date,
  period_end            date,
  days                  numeric,
  rate                  numeric,
  gross                 numeric,
  unapplied_adjustments numeric,
  open_loan_installment numeric,
  est_net               numeric,
  payment_method        text,
  ach_status            text,
  days_unsettled        int,
  -- APPENDED, after every column the screen reads by name. The Outstanding tab
  -- needs a "Worked At" column and a tooltip that NAMES the open days rather
  -- than only counting them — "3 days unsettled" tells an operator nothing they
  -- can act on. New columns go on the end, the same convention
  -- get_period_payout_preview follows.
  worked_at             text,
  unsettled_dates       date[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
WITH periods AS (
  SELECT pp.period_start, pp.period_end
    FROM pay_period pp
   WHERE pp.period_start >= DATE '2026-06-27'
     AND pp.period_start <= (now() AT TIME ZONE 'America/Los_Angeles')::date
),
-- ONE row per (staff, facility). See the warning above.
rate_at_home AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM staff_role_assignment sra
   WHERE sra.status = 'active'
   GROUP BY sra.staff_id, sra.facility_id
),
-- Approved (= not yet paid) day rows, already carrying their paying LLC.
tc AS (
  SELECT t.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         t.pay_days,
         COALESCE(NULLIF(btrim(f.display_name), ''), f.name) AS home,
         COALESCE(r.pay_rate, st.pay_rate) AS eff_rate
    FROM timecard t
    JOIN facility f  ON f.id  = t.facility_id
    JOIN staff st    ON st.id = t.staff_id
    JOIN periods p   ON t.work_date BETWEEN p.period_start AND p.period_end
    LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id
   WHERE t.status = 'approved'
     AND COALESCE(t.is_time_off, false) = false
     AND COALESCE(t.pay_code, 'regular') = 'regular'
),
earned AS (
  SELECT tc.staff_id, tc.llc_id, tc.period_start, tc.period_end,
         SUM(tc.pay_days)                                  AS days,
         SUM(tc.pay_days * tc.eff_rate)                    AS gross,
         count(DISTINCT tc.eff_rate)                       AS rate_variants,
         min(tc.eff_rate)                                  AS one_rate,
         -- The homes behind those days. A worker who covered two homes for the
         -- same paying company reads as both, not as one of them.
         string_agg(DISTINCT tc.home, ', ' ORDER BY tc.home) AS worked_at
    FROM tc
   GROUP BY tc.staff_id, tc.llc_id, tc.period_start, tc.period_end
),
-- Unapplied adjustments. Signed off adjustment_type, not off the stored sign.
adj AS (
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end,
         SUM(CASE WHEN a.adjustment_type = 'deduction'
                  THEN -abs(a.amount) ELSE abs(a.amount) END) AS amt
    FROM staff_payroll_adjustment a
    JOIN periods p ON p.period_start = a.period_start AND p.period_end = a.period_end
   WHERE NOT a.applied
   GROUP BY a.staff_id, a.llc_id, a.period_start, a.period_end
),
-- Every (worker, company, period) that still owes something.
base AS (
  SELECT e.staff_id, e.llc_id, e.period_start, e.period_end FROM earned e
  UNION
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end FROM adj a
),
-- The LLC that gave this worker the most days in the period — the same rn = 1
-- fallback get_period_payout_preview uses, and the only thing it is used for
-- here is placing a loan whose lending LLC is blank or absent this period.
-- Without it a null-LLC loan would attach to EVERY row and be counted twice.
primary_llc AS (
  SELECT DISTINCT ON (b.staff_id, b.period_start)
         b.staff_id, b.period_start, b.period_end, b.llc_id
    FROM base b
    LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                      AND e.period_start = b.period_start
   ORDER BY b.staff_id, b.period_start, COALESCE(e.days, 0) DESC, b.llc_id
),
-- An active loan offers its installment for a period only when that period has
-- not already taken one.
loan_open AS (
  SELECT l.id AS loan_id, l.staff_id, l.llc_id AS lending_llc,
         p.period_start, p.period_end, l.installment_amount
    FROM staff_loan l
    CROSS JOIN periods p
   WHERE l.status = 'active'
     AND l.balance_remaining > 0
     AND NOT EXISTS (SELECT 1 FROM staff_loan_installment i
                      WHERE i.loan_id = l.id
                        AND i.period_start = p.period_start
                        AND i.period_end = p.period_end)
),
loan AS (
  SELECT x.staff_id,
         COALESCE(m.llc_id, pr.llc_id) AS llc_id,
         x.period_start, x.period_end,
         SUM(x.installment_amount) AS amt
    FROM loan_open x
    LEFT JOIN base m        ON m.staff_id = x.staff_id AND m.llc_id = x.lending_llc
                           AND m.period_start = x.period_start
    LEFT JOIN primary_llc pr ON pr.staff_id = x.staff_id AND pr.period_start = x.period_start
   WHERE COALESCE(m.llc_id, pr.llc_id) IS NOT NULL
   GROUP BY x.staff_id, COALESCE(m.llc_id, pr.llc_id), x.period_start, x.period_end
),
-- THE "DO NOT PAY YET" SIGNAL. A scheduled day at this company in this period
-- with no timecard, or with one that is neither approved nor paid (pending,
-- rejected). Counted per (home, date) so a two-slot day is one day.
unsettled AS (
  SELECT sa.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         count(DISTINCT (sa.facility_id, sa.service_date))::int AS n,
         array_agg(DISTINCT sa.service_date ORDER BY sa.service_date) AS dates
    FROM schedule_assignment sa
    JOIN facility f ON f.id = sa.facility_id
    JOIN staff st   ON st.id = sa.staff_id
    JOIN periods p  ON sa.service_date BETWEEN p.period_start AND p.period_end
   WHERE sa.staff_id IS NOT NULL
     AND sa.status <> 'cancelled'
     AND NOT EXISTS (
           SELECT 1 FROM timecard t
            WHERE t.staff_id = sa.staff_id
              AND t.facility_id = sa.facility_id
              AND t.work_date = sa.service_date
              AND t.status IN ('approved','paid'))
   GROUP BY sa.staff_id, COALESCE(st.payout_llc_override, f.llc_id),
            p.period_start, p.period_end
)
SELECT b.staff_id,
       btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS worker,
       b.llc_id,
       public.payout_llc_label(b.llc_id) AS llc_name,
       b.period_start,
       b.period_end,
       COALESCE(e.days, 0) AS days,
       -- One rate when there genuinely is one; otherwise the blended rate the
       -- gross implies, which is the only honest single number for a worker paid
       -- two rates at two homes in one period.
       CASE WHEN e.rate_variants = 1 THEN e.one_rate
            WHEN COALESCE(e.days, 0) > 0 THEN round(e.gross / e.days, 2) END AS rate,
       COALESCE(e.gross, 0) AS gross,
       COALESCE(a.amt, 0) AS unapplied_adjustments,
       COALESCE(l.amt, 0) AS open_loan_installment,
       COALESCE(e.gross, 0) + COALESCE(a.amt, 0) - COALESCE(l.amt, 0) AS est_net,
       st.payment_method,
       ach.status AS ach_status,
       COALESCE(u.n, 0) AS days_unsettled,
       e.worked_at,
       u.dates AS unsettled_dates
  FROM base b
  JOIN staff st ON st.id = b.staff_id
  LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                    AND e.period_start = b.period_start
  LEFT JOIN adj a    ON a.staff_id = b.staff_id AND a.llc_id = b.llc_id
                    AND a.period_start = b.period_start
  LEFT JOIN loan l   ON l.staff_id = b.staff_id AND l.llc_id = b.llc_id
                    AND l.period_start = b.period_start
  LEFT JOIN unsettled u ON u.staff_id = b.staff_id AND u.llc_id = b.llc_id
                       AND u.period_start = b.period_start
  LEFT JOIN staff_llc_ach_enrollment ach ON ach.staff_id = b.staff_id
                                        AND ach.llc_id = b.llc_id
 WHERE (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)
   AND (p_staff_id IS NULL OR b.staff_id = p_staff_id)
 ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;
$function$;

COMMENT ON FUNCTION public.get_outstanding_payouts(text, uuid) IS
  'Everything still owed to contractors, ALL-TIME rather than for one period: '
  'every (worker, paying LLC, pay period) back to 2026-06-27 with approved '
  'unpaid timecards or unapplied adjustments. days_unsettled counts scheduled '
  'days at that company in that period with no approved/paid timecard behind '
  'them — the do-not-pay-yet signal. The pay rate is aggregated to one row per '
  '(staff, facility) BEFORE it is joined: staff_role_assignment has duplicate '
  'active rows and joining it directly fans out the day count. worked_at and '
  'unsettled_dates are appended after the columns the screen reads by name.';

-- ---------------------------------------------------------------------------
-- 6. get_contractor_payments — the History tab's reader
-- ---------------------------------------------------------------------------
-- contractor_payment is FINANCE-ONLY at the RLS layer
-- (contractor_payment_finance_only USING has_finance_access()). The Payments
-- screen is gated on the PAYROLL tier instead, and the two sets are not the
-- same: can_run_payout() admits app_manager, executive_director and
-- office_manager, while has_finance_access() wants the admin role, the
-- accounting department or a finance grant.
--
-- So an office_manager can record a payment through the RPC above — it is
-- SECURITY DEFINER — and then see an EMPTY History tab. Not an error, not a
-- permission message: an empty table, which reads as "no payments have been
-- recorded". That is worse than a refusal.
--
-- SECURITY DEFINER, gated explicitly on the two tiers that legitimately read
-- this data, is the same answer get_staff_payment_history gives for the staff
-- file. It does not widen access — it stops the payroll tier being shown a
-- silent lie — and it RAISES for anyone outside both tiers rather than handing
-- back an empty list that means something else.
--
-- The optional filters also serve the dialog's duplicate-period warning, which
-- reads the same table and would otherwise fail open: no rows back means no
-- warning shown, and the warning silently disappearing is precisely the case it
-- exists to catch.
CREATE OR REPLACE FUNCTION public.get_contractor_payments(
  p_staff_id     uuid    DEFAULT NULL,
  p_llc_id       text    DEFAULT NULL,
  p_period_start date    DEFAULT NULL,
  p_period_end   date    DEFAULT NULL,
  p_include_voided boolean DEFAULT true,
  p_limit        int     DEFAULT 500
) RETURNS TABLE (
  id uuid, staff_id uuid, worker text, llc_id text, llc_name text,
  facility_name text, period_start date, period_end date, pay_date date,
  method text, reference text, days numeric, rate numeric, gross numeric,
  adjustments_total numeric, loan_deduction numeric, net_amount numeric,
  payment_type text, taxable_1099 boolean, status text, source text,
  notes text, entered_by text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.can_run_payout() OR public.has_finance_access()) THEN
    RAISE EXCEPTION 'Not authorized to read contractor payments';
  END IF;

  RETURN QUERY
  SELECT cp.id, cp.staff_id,
         btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')),
         cp.llc_id, public.payout_llc_label(cp.llc_id), f.name,
         cp.period_start, cp.period_end, cp.pay_date, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source,
         cp.notes, cp.entered_by
    FROM contractor_payment cp
    LEFT JOIN staff st   ON st.id = cp.staff_id
    LEFT JOIN facility f ON f.id = cp.facility_id
   WHERE (p_staff_id     IS NULL OR cp.staff_id = p_staff_id)
     AND (p_llc_id       IS NULL OR cp.llc_id = p_llc_id)
     AND (p_period_start IS NULL OR cp.period_start = p_period_start)
     AND (p_period_end   IS NULL OR cp.period_end = p_period_end)
     AND (p_include_voided OR cp.status <> 'voided')
   ORDER BY cp.pay_date DESC, cp.created_at DESC
   LIMIT GREATEST(COALESCE(p_limit, 500), 1);
END;
$function$;

COMMENT ON FUNCTION public.get_contractor_payments(uuid, text, date, date, boolean, int) IS
  'Reader for the Payments screen''s History tab and the record dialog''s '
  'duplicate-period warning. SECURITY DEFINER because contractor_payment is '
  'finance-only at the RLS layer while the screen is gated on the payroll tier — '
  'without it an office_manager sees an empty table rather than the payments '
  'they just recorded. Raises for anyone outside both tiers instead of returning '
  'an empty list that would mean something else.';

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
-- The two write RPCs must not be reachable with the anon key that ships inside
-- the browser bundle — same rule 20260903160100 applied to the other
-- money-writing functions. Both re-check can_run_payout() in Postgres anyway,
-- so a typed URL gets nowhere either.
REVOKE EXECUTE ON FUNCTION public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.void_contractor_payment(uuid, text, boolean) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) FROM public, anon;

GRANT EXECUTE ON FUNCTION public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_contractor_payment(uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) TO authenticated;

-- Read-only, and it checks the caller's tier itself.
REVOKE EXECUTE ON FUNCTION public.get_contractor_payments(uuid, text, date, date, boolean, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_contractor_payments(uuid, text, date, date, boolean, int) TO authenticated;

NOTIFY pgrst, 'reload schema';
