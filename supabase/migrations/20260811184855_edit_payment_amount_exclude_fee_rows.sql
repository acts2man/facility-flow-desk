-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Stripe fee booking (PR2): teach edit_payment_amount about fee rows
--
-- ⚠️ NOT YET APPLIED TO PRODUCTION. Forward migration. Apply WITH
-- 20260811120000_accounting_payment_fee_rows.sql (it depends on the columns that
-- file adds) and before the matching stripe-webhook deploy.
--
-- WHY ─────────────────────────────────────────────────────────────────────────
-- This RPC is THE ONE PLACE IN THE SYSTEM that derives an invoice's amount_paid
-- by SUMMING accounting_payment rows:
--
--     SELECT COALESCE(SUM(amount), 0) INTO v_amount_paid
--       FROM accounting_payment
--      WHERE invoice_id = v_inv.id
--        AND COALESCE(is_soft_deleted, false) = false
--        AND COALESCE(status, 'completed') <> 'reversed';
--
-- Everywhere else, balance is recomputed from the invoice's own stored fields
-- (recomputeInvoiceBalance: total - amount_paid - credits - write_offs), so a
-- new row on the table cannot reach it. Here it can — and would.
--
-- PR2 writes a SECOND accounting_payment row per surcharged Stripe payment,
-- carrying the same invoice_id as the care row because the fee was collected in
-- respect of that invoice. It is NOT money the resident owes. Left unfiltered,
-- the first amount-edit on ANY payment against that invoice would sweep the
-- surcharge into amount_paid and quietly under-state the balance by the fee —
-- e.g. a $2,000 invoice paid $2,000 + $60 surcharge would recompute to
-- amount_paid $2,060 and a -$60 "credit" the resident never earned.
--
-- Two changes below, both required:
--
--   1. The SUM filters payment_kind = 'care'. Fee rows are excluded BY DESIGN;
--      see src/lib/paymentKind.js for the single shared definition of that
--      predicate. NULL reads as 'care' (COALESCE) so the 1,777 pre-PR2 rows and
--      any writer that predates fees keep counting exactly as they do today.
--
--   2. The replacement row COPIES payment_kind, expense_category_id and
--      parent_payment_intent_id from the row being edited. Without this, editing
--      a fee row's amount would silently CONVERT it into a care row (the columns
--      would fall back to their defaults: 'care' / NULL) and re-introduce the
--      exact bug fix 1 prevents, one step removed. It would also violate
--      accounting_payment_fee_row_coded_check. transaction_id is still
--      deliberately NOT copied, so an edit can never collide with
--      ux_accounting_payment_transaction_id_active.
--
-- Everything else in this function is byte-identical to
-- 20260630000000_edit_payment_amount_rpc.sql (verified against the live
-- definition on 2026-08-11 before rewriting).

CREATE OR REPLACE FUNCTION public.edit_payment_amount(
  p_payment_id uuid,
  p_new_amount numeric,
  p_reason     text DEFAULT NULL::text
)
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

  -- ── Validate the new amount ────────────────────────────────────────────────
  IF p_new_amount IS NULL OR p_new_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'New amount must be greater than $0.');
  END IF;

  -- ── Lock + load the payment row ────────────────────────────────────────────
  SELECT * INTO v_pay FROM accounting_payment WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment not found.');
  END IF;
  IF COALESCE(v_pay.is_soft_deleted, false) = true THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment is voided and cannot be edited.');
  END IF;
  -- Held cash-on-account (no invoice) is out of scope for this sub-slice.
  IF v_pay.invoice_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error',
      'This is an unapplied (cash-on-account) payment. Editing its amount is not supported yet.');
  END IF;

  -- ── Bank-matched guard: refuse if linked to a RECONCILED deposit ───────────
  -- (same stance as the Slice-1 void). Do NOT auto-unreconcile.
  IF v_pay.bank_transaction_id IS NOT NULL THEN
    SELECT * INTO v_dep FROM bank_transaction WHERE id = v_pay.bank_transaction_id;
    IF FOUND AND (COALESCE(v_dep.has_matched_payments, false) = true
                  OR v_dep.status = 'reconciled') THEN
      RETURN jsonb_build_object('ok', false, 'error',
        'This payment is matched to a bank deposit. Un-reconcile the deposit first, then edit this payment.');
    END IF;
  END IF;

  -- ── Serialize concurrent balance edits on this invoice, then lock it ───────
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

  -- 1) Soft-void the OLD payment row (retained for audit). status='reversed' so
  --    the SUM recompute below and the held-funds readers both exclude it.
  UPDATE accounting_payment
     SET is_soft_deleted = true,
         status          = 'reversed',
         notes           = COALESCE(v_pay.notes || E'\n', '') || v_void_note,
         updated_at      = now()
   WHERE id = v_pay.id;

  -- 2) Insert the NEW payment row — copy ALL attribution from the old row, with
  --    the new amount. bank_transaction_id is deliberately NOT copied (the new
  --    row is unlinked; reconciled deposits were already refused above), and
  --    neither is transaction_id (so an edit cannot collide with
  --    ux_accounting_payment_transaction_id_active).
  --
  --    PR2: payment_kind / expense_category_id / parent_payment_intent_id ARE
  --    copied. A fee row that is amount-edited must stay a fee row — falling
  --    back to the 'care' default would convert a surcharge into a payment on
  --    the resident's invoice.
  INSERT INTO accounting_payment (
    llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id,
    amount, payment_date, method, reference_number, status, notes,
    posted_by_email, attachment_urls,
    payment_kind, expense_category_id, parent_payment_intent_id
  )
  VALUES (
    v_pay.llc_id, v_pay.facility_id, v_pay.invoice_id, v_pay.resident_id,
    v_pay.customer_id, v_pay.payer_alias_id,
    p_new_amount, v_pay.payment_date, v_pay.method, v_pay.reference_number, 'completed',
    COALESCE(v_pay.notes || ' ', '') || '[amount-edited from ' || v_old_amount::text || ']',
    v_pay.posted_by_email, v_pay.attachment_urls,
    COALESCE(v_pay.payment_kind, 'care'), v_pay.expense_category_id, v_pay.parent_payment_intent_id
  )
  RETURNING id INTO v_new_id;

  -- 3) RECOMPUTE the invoice FROM SUM (the self-healing part). amount_paid is the
  --    sum of LIVE payments on this invoice; balance follows CLAUDE.md §17.1:
  --    total - amount_paid - credits_applied - write_offs_applied (floored at 0).
  --
  --    payment_kind = 'care' is the PR2 fee exclusion. Surcharge / processing-fee
  --    rows share this invoice_id but are NOT money owed on the invoice, so they
  --    must never reach amount_paid. COALESCE so pre-PR2 NULLs count as care.
  SELECT COALESCE(SUM(amount), 0) INTO v_amount_paid
    FROM accounting_payment
   WHERE invoice_id = v_inv.id
     AND COALESCE(is_soft_deleted, false) = false
     AND COALESCE(status, 'completed') <> 'reversed'
     AND COALESCE(payment_kind, 'care') = 'care';

  v_new_balance := GREATEST(
    0,
    COALESCE(v_inv.total, 0)
      - v_amount_paid
      - COALESCE(v_inv.credits_applied, 0)
      - COALESCE(v_inv.write_offs_applied, 0)
  );

  -- Ported deriveInvoiceStatus (src/lib/invoiceStatus.js). No 'partially_paid'
  -- status exists in this system. balance>0 keeps open/overdue (re-opens an
  -- already-settled invoice to 'open'); balance<=0 settles to 'paid' unless the
  -- invoice was closed by write-off, which is preserved.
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

  -- NOTE: CollectionCase.balance_due is re-synced by the FRONTEND caller via
  -- syncCollectionBalanceFromInvoices(residentId) after this RPC succeeds — the
  -- same non-atomic pattern every existing payment path uses. This function
  -- guarantees invoice.balance is correct so that sync is accurate.

  RETURN jsonb_build_object(
    'ok',             true,
    'payment_id',     v_new_id,
    'old_amount',     v_old_amount,
    'new_amount',     p_new_amount,
    'invoice_number', v_inv.number,
    'new_balance',    v_new_balance,
    'new_status',     v_new_status
  );
END $function$;
