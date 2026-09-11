-- Wire payout_check_memo's new p_is_admin parameter into the two live
-- functions that build a payout check memo, so administrator payouts read
-- "administrator payout" instead of "caregiver payout". Only the one v_memo
-- line changes in each function; everything else is reproduced verbatim from
-- the live definition (via pg_get_functiondef) so this migration is a
-- faithful CREATE OR REPLACE, not a rewrite.

CREATE OR REPLACE FUNCTION public.record_contractor_payment(p_staff_id uuid, p_llc_id text, p_period_start date, p_period_end date, p_pay_date date, p_method text, p_reference text, p_bank_account_id uuid, p_gross numeric, p_adjustment_ids uuid[] DEFAULT '{}'::uuid[], p_loan_id uuid DEFAULT NULL::uuid, p_loan_amount numeric DEFAULT 0, p_payment_type text DEFAULT 'contractor_payout'::text, p_notes text DEFAULT NULL::text, p_entered_by text DEFAULT NULL::text, p_mark_timecards_paid boolean DEFAULT true, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to record contractor payments';
  END IF;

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

  IF (p_period_start IS NULL) <> (p_period_end IS NULL) THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'Give both period dates or neither. A payment with no period is fine — a half-open one is not.');
  END IF;
  IF p_period_start IS NOT NULL AND p_period_start > p_period_end THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The period ends before it starts.');
  END IF;

  v_pay_date := COALESCE(p_pay_date, (now() AT TIME ZONE 'America/Los_Angeles')::date);

  v_reference := NULLIF(btrim(COALESCE(p_reference, '')), '');
  IF v_reference IS NULL AND p_method = 'check' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  END IF;
  IF v_reference IS NULL AND p_method = 'ach' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'An ACH payment needs its reference or trace number.');
  END IF;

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

    SELECT COALESCE(SUM(CASE WHEN a.adjustment_type = 'deduction'
                             THEN -abs(a.amount) ELSE abs(a.amount) END), 0),
           array_agg(a.id)
      INTO v_adj_total, v_adj_ids
      FROM staff_payroll_adjustment a
     WHERE a.id = ANY(p_adjustment_ids);
  END IF;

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

  v_taxable := (p_payment_type <> 'loan_advance');

  SELECT v.id INTO v_vendor_id
    FROM vendor v
   WHERE v.staff_id = p_staff_id
   ORDER BY (COALESCE(v.is_active, v.active, true)) DESC, v.created_at
   LIMIT 1;
  IF v_vendor_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      'No vendor record for this worker — reconciliation will not match this payment.'::text);
  END IF;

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

    SELECT t.facility_id INTO v_facility_id
      FROM timecard t
     WHERE t.id = ANY(v_tc_ids)
     GROUP BY t.facility_id
     ORDER BY SUM(t.pay_days) DESC, t.facility_id
     LIMIT 1;
  END IF;
  v_days := NULLIF(COALESCE(v_days, 0), 0);
  v_rate := CASE WHEN v_days IS NOT NULL AND v_days > 0
                 THEN round(v_gross / v_days, 2) END;

  v_category_id := public.payments_ui_category_id(p_payment_type);
  -- Memo fix: pass whether this worker is an administrator so the memo reads
  -- "administrator payout" instead of always "caregiver payout".
  v_memo := public.payout_check_memo(v_worker, p_period_start, p_period_end, p_llc_id, p_notes,
                                      public.staff_is_administrator(p_staff_id));

  SELECT COALESCE(NULLIF(btrim(up.display_name), ''), up.email)
    INTO v_actor FROM user_profile up WHERE up.id = auth.uid();
  v_actor := COALESCE(NULLIF(btrim(COALESCE(p_entered_by, '')), ''), v_actor, 'payments ui');

  IF v_facility_id IS NOT NULL AND v_category_id IS NOT NULL THEN
    v_alloc := jsonb_build_array(jsonb_build_object(
      'facility_id',         v_facility_id,
      'expense_category_id', v_category_id,
      'resident_id',         NULL,
      'amount',              v_net,
      'notes',               ''));
  END IF;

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
             status = CASE WHEN balance_remaining - v_loan_amount <= 0 THEN 'paid' ELSE status END,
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
      NULL;
  END;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_disbursement_entry_paid(p_entry_id uuid, p_payment_method text, p_payment_reference text DEFAULT NULL::text, p_paid_date date DEFAULT NULL::date, p_bank_account_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_memo_note text DEFAULT NULL::text, p_payment_status text DEFAULT 'sent'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_entry disbursement_entry%ROWTYPE; v_batch disbursement_batch%ROWTYPE;
  v_llc text; v_facility_llc text; v_worker text; v_amount numeric;
  v_vendor_id uuid; v_bank_id uuid; v_category_id uuid; v_paid_date date;
  v_reference text; v_memo text; v_check_id uuid; v_ledger_id uuid;
  v_alloc jsonb; v_actor text; v_warnings jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN RAISE EXCEPTION 'Not authorized to record payouts'; END IF;
  IF p_payment_method IS NULL OR p_payment_method NOT IN ('live_check','direct_deposit','zelle','cash','other') THEN
    RAISE EXCEPTION 'Unknown payment method %', COALESCE(p_payment_method,'(null)'); END IF;
  IF COALESCE(p_payment_status,'sent') NOT IN ('sent','cleared','returned') THEN
    RAISE EXCEPTION 'Unknown payment status %', COALESCE(p_payment_status,'(null)'); END IF;

  SELECT * INTO v_entry FROM disbursement_entry WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Disbursement entry % not found', p_entry_id; END IF;
  IF v_entry.payment_status = 'voided' THEN
    RAISE EXCEPTION 'This payout was voided. Reissue it instead of re-marking the voided row.'; END IF;
  IF COALESCE(v_entry.payment_status,'pending') <> 'pending' THEN
    RAISE EXCEPTION 'This payout is already marked %. Void or reissue it first.', v_entry.payment_status; END IF;

  SELECT * INTO v_batch FROM disbursement_batch WHERE id = v_entry.batch_id;
  v_facility_llc := public.payout_paying_llc(v_entry.staff_id, v_entry.facility_id);
  v_llc := COALESCE(v_entry.llc_id, v_batch.llc_id, v_facility_llc);
  IF v_llc IS NULL THEN
    RAISE EXCEPTION 'No paying LLC on this payout (entry, batch and facility are all blank) — cannot record the payment'; END IF;

  v_amount := v_entry.net_disbursement;
  IF COALESCE(v_amount,0) <= 0 THEN
    RAISE EXCEPTION 'Net payout is % — there is nothing to pay', COALESCE(v_amount,0); END IF;

  v_worker := NULLIF(btrim(v_entry.staff_name),'');
  IF v_worker IS NULL THEN
    SELECT NULLIF(btrim(COALESCE(s.first_name,'')||' '||COALESCE(s.last_name,'')),'')
      INTO v_worker FROM staff s WHERE s.id = v_entry.staff_id; END IF;

  SELECT v.id INTO v_vendor_id FROM vendor v WHERE v.staff_id = v_entry.staff_id
   ORDER BY (COALESCE(v.is_active, v.active, true)) DESC, v.created_at LIMIT 1;
  IF v_vendor_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb('no vendor record — reconciliation will not match this one'::text); END IF;

  v_bank_id := COALESCE(p_bank_account_id, public.payout_default_bank_account(v_llc));
  IF p_bank_account_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM bank_account ba WHERE ba.id = p_bank_account_id AND ba.llc_id = v_llc) THEN
    RAISE EXCEPTION 'That bank account does not belong to %', public.payout_llc_label(v_llc); END IF;
  IF v_bank_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(('no bank account resolved for '||public.payout_llc_label(v_llc)
      ||' — reconciliation will not match this one')::text); END IF;

  v_category_id := COALESCE(p_category_id,
    (SELECT ec.id FROM expense_category ec WHERE ec.code='320' AND COALESCE(ec.active,true) LIMIT 1));

  v_paid_date := COALESCE(p_paid_date,
    (SELECT pp.pay_date FROM pay_period pp WHERE pp.period_start = v_batch.period_start
       AND pp.period_end = v_batch.period_end LIMIT 1),
    (now() AT TIME ZONE 'America/Los_Angeles')::date);

  v_reference := NULLIF(btrim(COALESCE(p_payment_reference,'')),'');
  IF v_reference IS NULL AND p_payment_method = 'live_check' THEN
    RAISE EXCEPTION 'A live check needs its check number'; END IF;
  IF v_reference IS NULL THEN
    v_reference := 'NOREF-' || left(replace(v_entry.id::text,'-',''),8);
    v_warnings := v_warnings || to_jsonb('no payment reference given — recorded as a placeholder'::text); END IF;

  IF p_payment_method = 'live_check' AND v_bank_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM check_register cr WHERE cr.bank_account_id = v_bank_id
        AND btrim(cr.check_number) = v_reference AND cr.status <> 'void') THEN
    RAISE EXCEPTION 'Check number % is already recorded on that bank account. Void the existing entry first, or use a different number.', v_reference; END IF;

  -- Memo fix: pass whether this worker is an administrator so the memo reads
  -- "administrator payout" instead of always "caregiver payout".
  v_memo := public.payout_check_memo(v_worker, v_batch.period_start, v_batch.period_end, v_llc, p_memo_note,
                                      public.staff_is_administrator(v_entry.staff_id));
  SELECT COALESCE(NULLIF(btrim(up.display_name),''), up.email) INTO v_actor FROM user_profile up WHERE up.id = auth.uid();

  IF v_entry.facility_id IS NOT NULL AND v_category_id IS NOT NULL THEN
    v_alloc := jsonb_build_array(jsonb_build_object('facility_id', v_entry.facility_id,
      'expense_category_id', v_category_id, 'resident_id', NULL, 'amount', v_amount, 'notes', '')); END IF;

  INSERT INTO check_register (check_number, bank_account_id, llc_id, vendor_id, category_id, amount,
    check_date, memo, status, method, allocations, check_type, disbursement_entry_id, created_by_user_id)
  VALUES (v_reference, v_bank_id, v_llc, v_vendor_id, v_category_id, v_amount, v_paid_date, v_memo,
    'outstanding', public.payout_register_method(p_payment_method), v_alloc, 'contractor', v_entry.id, auth.uid())
  RETURNING id INTO v_check_id;

  INSERT INTO contractor_payment (staff_id, vendor_id, llc_id, facility_id, period_start, period_end,
    pay_date, method, reference, bank_account_id, days, rate, gross, adjustments_total, net_amount,
    payment_type, taxable_1099, check_register_id, status, source, notes, entered_by)
  VALUES (v_entry.staff_id, v_vendor_id, v_llc, v_entry.facility_id, v_batch.period_start, v_batch.period_end,
    v_paid_date, public.payout_ledger_method(p_payment_method), v_reference, v_bank_id, v_entry.days_worked,
    v_entry.rate, v_entry.gross_disbursement, COALESCE(v_entry.adjustments_total,0), v_amount,
    'contractor_payout', true, v_check_id, 'recorded', 'batch', v_memo, COALESCE(v_actor,'payout run'))
  RETURNING id INTO v_ledger_id;

  UPDATE disbursement_entry SET payment_status = COALESCE(p_payment_status,'sent'), paid_date = v_paid_date,
    payment_method = p_payment_method, payment_reference = v_reference, paid_at = now(), paid_by = auth.uid(),
    payment_note = NULLIF(btrim(COALESCE(p_memo_note,'')),''), check_register_id = v_check_id,
    contractor_payment_id = v_ledger_id WHERE id = v_entry.id;

  RETURN jsonb_build_object('ok', true, 'entry_id', v_entry.id, 'worker', v_worker,
    'payment_status', COALESCE(p_payment_status,'sent'), 'check_register_id', v_check_id,
    'contractor_payment_id', v_ledger_id, 'check_number', v_reference,
    'method', public.payout_register_method(p_payment_method), 'llc_id', v_llc,
    'llc_name', public.payout_llc_label(v_llc), 'vendor_id', v_vendor_id,
    'bank_account_id', v_bank_id, 'amount', v_amount, 'paid_date', v_paid_date,
    'memo', v_memo, 'warnings', v_warnings);
END; $function$;
