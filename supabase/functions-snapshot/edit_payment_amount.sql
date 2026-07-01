CREATE OR REPLACE FUNCTION public.edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_email  text;
  v_pay         accounting_payment%ROWTYPE;
  v_inv         accounting_invoice%ROWTYPE;
  v_dep         bank_transaction%ROWTYPE;
  v_new_id      uuid;
  v_old_amount  numeric;
  v_amount_paid numeric;
  v_new_balance numeric;
  v_new_status  text;
  v_void_note   text;
BEGIN
  v_user_email := COALESCE(
    (current_setting('request.jwt.claims', true)::jsonb ->> 'email'),
    'system'
  );

  IF p_new_amount IS NULL OR p_new_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'New amount must be greater than $0.');
  END IF;

  SELECT * INTO v_pay FROM accounting_payment WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment not found.');
  END IF;
  IF COALESCE(v_pay.is_soft_deleted, false) = true THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment is voided and cannot be edited.');
  END IF;
  IF v_pay.invoice_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error',
      'This is an unapplied (cash-on-account) payment. Editing its amount is not supported yet.');
  END IF;

  IF v_pay.bank_transaction_id IS NOT NULL THEN
    SELECT * INTO v_dep FROM bank_transaction WHERE id = v_pay.bank_transaction_id;
    IF FOUND AND (COALESCE(v_dep.has_matched_payments, false) = true
                  OR v_dep.status = 'reconciled') THEN
      RETURN jsonb_build_object('ok', false, 'error',
        'This payment is matched to a bank deposit. Un-reconcile the deposit first, then edit this payment.');
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_pay.invoice_id::text));
  SELECT * INTO v_inv FROM accounting_invoice WHERE id = v_pay.invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Linked invoice not found.');
  END IF;

  v_old_amount := COALESCE(v_pay.amount, 0);
  v_void_note  := '[AMOUNT EDIT old=' || v_old_amount::text
                  || ' new=' || p_new_amount::text
                  || ' by ' || v_user_email
                  || ' on ' || to_char(CURRENT_DATE, 'YYYY-MM-DD')
                  || COALESCE(': ' || NULLIF(p_reason, ''), '') || ']';

  UPDATE accounting_payment
     SET is_soft_deleted = true,
         status          = 'reversed',
         notes           = COALESCE(v_pay.notes || E'\n', '') || v_void_note,
         updated_at      = now()
   WHERE id = v_pay.id;

  INSERT INTO accounting_payment (
    llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id,
    amount, payment_date, method, reference_number, status, notes,
    posted_by_email, attachment_urls
  )
  VALUES (
    v_pay.llc_id, v_pay.facility_id, v_pay.invoice_id, v_pay.resident_id,
    v_pay.customer_id, v_pay.payer_alias_id,
    p_new_amount, v_pay.payment_date, v_pay.method, v_pay.reference_number, 'completed',
    COALESCE(v_pay.notes || ' ', '') || '[amount-edited from ' || v_old_amount::text || ']',
    v_pay.posted_by_email, v_pay.attachment_urls
  )
  RETURNING id INTO v_new_id;

  SELECT COALESCE(SUM(amount), 0) INTO v_amount_paid
    FROM accounting_payment
   WHERE invoice_id = v_inv.id
     AND COALESCE(is_soft_deleted, false) = false
     AND COALESCE(status, 'completed') <> 'reversed';

  v_new_balance := GREATEST(
    0,
    COALESCE(v_inv.total, 0)
      - v_amount_paid
      - COALESCE(v_inv.credits_applied, 0)
      - COALESCE(v_inv.write_offs_applied, 0)
  );

  IF v_new_balance > 0 THEN
    IF v_inv.status IN ('open', 'overdue') THEN
      v_new_status := v_inv.status;
    ELSE
      v_new_status := 'open';
    END IF;
  ELSE
    IF v_inv.status = 'write_off' THEN
      v_new_status := 'write_off';
    ELSE
      v_new_status := 'paid';
    END IF;
  END IF;

  UPDATE accounting_invoice
     SET amount_paid = v_amount_paid,
         balance     = v_new_balance,
         status      = v_new_status
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'ok',             true,
    'payment_id',     v_new_id,
    'old_amount',     v_old_amount,
    'new_amount',     p_new_amount,
    'invoice_number', v_inv.number,
    'new_balance',    v_new_balance,
    'new_status',     v_new_status
  );
END $function$
