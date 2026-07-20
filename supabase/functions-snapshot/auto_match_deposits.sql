CREATE OR REPLACE FUNCTION public.auto_match_deposits(p_import_batch_id text DEFAULT NULL::text, p_date_window integer DEFAULT 7, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  t bank_transaction%rowtype; v_pay uuid; v_cands int;
  v_matched int := 0; v_skipped int := 0; v_results jsonb := '[]'::jsonb;
begin
  for t in
    select * from bank_transaction bt
    where bt.direction = 'credit' and bt.status <> 'reconciled'
      and (p_import_batch_id is null or bt.import_batch_id = p_import_batch_id)
      and not exists (select 1 from bank_payment_match m where m.bank_transaction_id = bt.id)
  loop
    select count(*) into v_cands
    from accounting_payment p
    where coalesce(p.is_soft_deleted,false)=false and coalesce(p.status,'completed')='completed'
      and not exists (select 1 from bank_payment_match m where m.payment_id = p.id)
      and abs(p.amount - t.amount) < 0.005
      and p.payment_date between t.transaction_date - p_date_window and t.transaction_date + p_date_window
      and (t.llc_id is null or p.llc_id is null or p.llc_id = t.llc_id);

    if v_cands = 1 then
      select p.id into v_pay
      from accounting_payment p
      where coalesce(p.is_soft_deleted,false)=false and coalesce(p.cash_not_deposited,false)=false and coalesce(p.status,'completed')='completed'
        and not exists (select 1 from bank_payment_match m where m.payment_id = p.id)
        and abs(p.amount - t.amount) < 0.005
        and p.payment_date between t.transaction_date - p_date_window and t.transaction_date + p_date_window
        and (t.llc_id is null or p.llc_id is null or p.llc_id = t.llc_id)
      limit 1;
      if not p_dry_run then
        insert into bank_payment_match (bank_transaction_id, payment_id, amount_applied, match_method)
        values (t.id, v_pay, t.amount, 'auto');
        update bank_transaction set status='reconciled' where id = t.id;
      end if;
      v_matched := v_matched + 1;
      v_results := v_results || jsonb_build_object('bank_transaction_id',t.id,'payment_id',v_pay,'amount',t.amount);
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,
    'auto_matched',v_matched,'left_for_manual',v_skipped,'matches',v_results);
end; $function$
