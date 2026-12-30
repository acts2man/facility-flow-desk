CREATE OR REPLACE FUNCTION public.void_contractor_payment(p_payment_id uuid, p_reason text, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
  IF v_pay.check_register_id IS NOT NULL THEN
    UPDATE check_register
       SET status        = 'void',
           voided_at     = now(),
           voided_reason = v_reason
     WHERE id = v_pay.check_register_id
       AND status <> 'void';
  END IF;

  UPDATE contractor_payment
     SET status = 'voided',
         notes  = btrim(COALESCE(notes, '') || ' — VOIDED: ' || v_reason)
   WHERE id = p_payment_id
     AND status <> 'voided';

  IF v_pay.covered_timecard_ids IS NOT NULL THEN
    UPDATE timecard SET status = 'approved'
     WHERE id = ANY(v_pay.covered_timecard_ids) AND status = 'paid';
    GET DIAGNOSTICS v_tc_reverted = ROW_COUNT;
  END IF;

  IF v_pay.applied_adjustment_ids IS NOT NULL THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL
     WHERE id = ANY(v_pay.applied_adjustment_ids) AND applied;
    GET DIAGNOSTICS v_adj_unapplied = ROW_COUNT;
  END IF;

  IF v_pay.loan_installment_id IS NOT NULL THEN
    DELETE FROM staff_loan_installment
     WHERE id = v_pay.loan_installment_id
     RETURNING amount INTO v_inst_amount;
    IF v_inst_amount IS NOT NULL THEN
      v_inst_removed := true;
      UPDATE staff_loan
         SET balance_remaining = balance_remaining + v_inst_amount,
             installments_paid = GREATEST(installments_paid - 1, 0),
             status = CASE WHEN status = 'paid' AND balance_remaining + v_inst_amount > 0 THEN 'active' ELSE status END,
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
      NULL;
  END;

  RETURN v_result;
END;
$function$
