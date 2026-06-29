CREATE OR REPLACE FUNCTION public.match_deposit_to_payments(p_bank_transaction_id uuid, p_payment_ids uuid[], p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  t bank_transaction%rowtype; v_total numeric := 0; v_count int := 0;
  v_already int; v_fully boolean; pid uuid; v_amt numeric;
begin
  select * into t from bank_transaction where id = p_bank_transaction_id;
  if not found then return jsonb_build_object('ok',false,'error','bank_transaction not found'); end if;
  if t.direction <> 'credit' then return jsonb_build_object('ok',false,'error','only deposits (credit) match payments'); end if;
  if t.status = 'reconciled' then return jsonb_build_object('ok',false,'error','transaction already reconciled'); end if;
  if p_payment_ids is null or array_length(p_payment_ids,1) is null then
    return jsonb_build_object('ok',false,'error','no payment ids provided'); end if;

  foreach pid in array p_payment_ids loop
    select amount into v_amt from accounting_payment where id = pid and coalesce(is_soft_deleted,false)=false;
    if v_amt is null then return jsonb_build_object('ok',false,'error','payment not found: '||pid); end if;
    select count(*) into v_already from bank_payment_match where payment_id = pid;
    if v_already > 0 then return jsonb_build_object('ok',false,'error','payment already matched: '||pid); end if;
    v_total := v_total + v_amt; v_count := v_count + 1;
  end loop;

  v_fully := abs(v_total - t.amount) < 0.005;

  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,'deposit_amount',t.amount,
      'payments',v_count,'total_applied',v_total,'fully_reconciles',v_fully,
      'difference',round(t.amount - v_total,2));
  end if;

  foreach pid in array p_payment_ids loop
    select amount into v_amt from accounting_payment where id = pid;
    insert into bank_payment_match (bank_transaction_id, payment_id, amount_applied, match_method)
    values (p_bank_transaction_id, pid, v_amt, 'manual');
  end loop;
  if v_fully then update bank_transaction set status='reconciled' where id = p_bank_transaction_id; end if;

  return jsonb_build_object('ok',true,'dry_run',false,'deposit_amount',t.amount,
    'payments',v_count,'total_applied',v_total,'fully_reconciles',v_fully,
    'status', case when v_fully then 'reconciled' else t.status end,
    'difference', round(t.amount - v_total,2));
end; $function$
