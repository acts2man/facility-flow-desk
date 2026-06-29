CREATE OR REPLACE FUNCTION public.reconcile_deposit_to_payment(p_deposit_id uuid, p_payment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_dep   bank_transaction%rowtype;
  v_pay   accounting_payment%rowtype;
  v_alloc_count int;
begin
  -- lock the deposit row
  select * into v_dep from bank_transaction where id = p_deposit_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'deposit not found');
  end if;

  -- GUARD 1: deposit must be a credit and OPEN
  if v_dep.direction <> 'credit' then
    return jsonb_build_object('ok', false, 'error', 'not a deposit (credit)');
  end if;
  if coalesce(v_dep.has_matched_payments, false) = true
     or v_dep.status in ('reconciled','coded') then
    return jsonb_build_object('ok', false, 'error', 'deposit already resolved (matched/coded/reconciled)');
  end if;
  select count(*) into v_alloc_count from transaction_allocation where bank_transaction_id = p_deposit_id;
  if v_alloc_count > 0 then
    return jsonb_build_object('ok', false, 'error', 'deposit already has coding allocations');
  end if;

  -- lock the payment row
  select * into v_pay from accounting_payment where id = p_payment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'payment not found');
  end if;

  -- GUARD 2: payment must be UNLINKED + not soft-deleted
  if v_pay.bank_transaction_id is not null then
    return jsonb_build_object('ok', false, 'error', 'payment already linked to another deposit');
  end if;
  if coalesce(v_pay.is_soft_deleted, false) = true then
    return jsonb_build_object('ok', false, 'error', 'payment is deleted');
  end if;

  -- WRITE: link only. Create nothing, touch no invoice.
  update accounting_payment
    set bank_transaction_id = p_deposit_id,
        updated_at = now()
  where id = p_payment_id;

  update bank_transaction
    set status = 'reconciled',
        has_matched_payments = true,
        updated_at = now()
  where id = p_deposit_id;

  return jsonb_build_object(
    'ok', true,
    'deposit_id', p_deposit_id,
    'payment_id', p_payment_id,
    'payment_amount', v_pay.amount,
    'deposit_amount', v_dep.amount
  );
end;
$function$
