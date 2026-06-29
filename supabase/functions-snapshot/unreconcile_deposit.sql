CREATE OR REPLACE FUNCTION public.unreconcile_deposit(p_deposit_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_unlinked int;
begin
  -- clear the link on any payment(s) tied to this deposit (no deletion)
  update accounting_payment
    set bank_transaction_id = null,
        updated_at = now()
  where bank_transaction_id = p_deposit_id;
  get diagnostics v_unlinked = row_count;

  -- return the deposit to OPEN
  update bank_transaction
    set status = 'pending_coding',
        has_matched_payments = false,
        updated_at = now()
  where id = p_deposit_id;

  return jsonb_build_object('ok', true, 'deposit_id', p_deposit_id, 'payments_unlinked', v_unlinked);
end;
$function$
