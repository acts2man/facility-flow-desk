CREATE OR REPLACE FUNCTION public.reconcile_deposit_to_payments__impl(p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb LANGUAGE plpgsql AS $function$
declare
  v_dep bank_transaction%rowtype; v_pay accounting_payment%rowtype; v_pni pni_transaction%rowtype;
  v_alloc_count int; v_pay_total numeric := 0; v_pni_total numeric := 0; v_pay_count int := 0; v_pni_count int := 0; v_total numeric := 0; pid uuid; tid uuid;
begin
  select * into v_dep from bank_transaction where id = p_deposit_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'deposit not found'); end if;
  if v_dep.direction <> 'credit' then return jsonb_build_object('ok', false, 'error', 'not a deposit (credit)'); end if;
  if coalesce(v_dep.has_matched_payments, false) = true or v_dep.status in ('reconciled','coded') then
    return jsonb_build_object('ok', false, 'error', 'deposit already resolved (matched/coded/reconciled)'); end if;
  select count(*) into v_alloc_count from transaction_allocation where bank_transaction_id = p_deposit_id;
  if v_alloc_count > 0 then return jsonb_build_object('ok', false, 'error', 'deposit already has coding allocations'); end if;
  if (p_payment_ids is null or array_length(p_payment_ids, 1) is null) and (p_pni_transaction_ids is null or array_length(p_pni_transaction_ids, 1) is null) then
    return jsonb_build_object('ok', false, 'error', 'no payment or PNI ids provided'); end if;
  if p_payment_ids is not null then
    foreach pid in array p_payment_ids loop
      select * into v_pay from accounting_payment where id = pid for update;
      if not found then return jsonb_build_object('ok', false, 'error', 'payment not found: ' || pid); end if;
      if v_pay.bank_transaction_id is not null then return jsonb_build_object('ok', false, 'error', 'payment already linked to another deposit: ' || pid); end if;
      if coalesce(v_pay.is_soft_deleted, false) = true then return jsonb_build_object('ok', false, 'error', 'payment is deleted: ' || pid); end if;
      if coalesce(v_pay.cash_not_deposited, false) = true then return jsonb_build_object('ok', false, 'error', 'payment is cash-not-deposited (never deposited): ' || pid); end if;
      v_pay_total := v_pay_total + coalesce(v_pay.amount, 0); v_pay_count := v_pay_count + 1;
    end loop;
  end if;
  v_total := v_pay_total + v_pni_total;
  if abs(v_total - v_dep.amount) >= 0.005 then return jsonb_build_object('ok', false, 'error', 'selected rows do not sum to the deposit', 'difference', round(v_dep.amount - v_total, 2)); end if;
  if v_pay_count > 0 then update accounting_payment set bank_transaction_id = p_deposit_id, updated_at = now() where id = any(p_payment_ids); end if;
  update bank_transaction set status = 'reconciled', has_matched_payments = true, updated_at = now() where id = p_deposit_id;
  return jsonb_build_object('ok', true, 'deposit_id', p_deposit_id, 'payments_linked', v_pay_count, 'total', v_total);
end; $function$;

CREATE OR REPLACE FUNCTION public.code_transaction(p_txn_id uuid, p_vendor_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_facility_id uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT true)
 RETURNS jsonb LANGUAGE plpgsql AS $function$
declare
  t bank_transaction%rowtype; v_alloc_count int; v_missing_cat int; v_sum numeric; v_mismatches jsonb := '[]'::jsonb;
  v_is_deposit boolean; v_income_count int; v_ar_payments int; v_company_level boolean;
begin
  select * into t from bank_transaction where id = p_txn_id;
  if not found then return jsonb_build_object('success', false, 'error', 'transaction not found'); end if;
  v_is_deposit := (t.direction = 'credit') or (t.direction is distinct from 'debit' and t.amount > 0);
  if v_is_deposit then
    select count(*) into v_ar_payments from accounting_payment where bank_transaction_id = p_txn_id;
    if v_ar_payments > 0 or coalesce(t.has_matched_payments,false) = true or t.status = 'reconciled' then
      return jsonb_build_object('success', false, 'error', 'This deposit is already matched to invoices and cannot also be coded.'); end if;
  end if;
  select count(*), coalesce(sum(a.amount),0), count(*) filter (where a.expense_category_id is null),
         count(*) filter (where coalesce(ec.account_type, case left(ec.code,1) when '6' then 'income' when '9' then 'non_expense' else 'expense' end) = 'income' and coalesce(ec.allow_refund_coding, false) = false)
    into v_alloc_count, v_sum, v_missing_cat, v_income_count
    from transaction_allocation a left join expense_category ec on ec.id = a.expense_category_id where a.bank_transaction_id = p_txn_id;
  if v_alloc_count = 0 then return jsonb_build_object('success', false, 'error', 'No category breakdown found for this transaction.'); end if;
  if v_missing_cat > 0 then return jsonb_build_object('success', false, 'error', 'Every line needs a category.'); end if;
  if not v_is_deposit then if v_income_count > 0 then return jsonb_build_object('success', false, 'error', 'Expenses cannot be coded to income categories.'); end if; end if;
  if abs(v_sum - abs(t.amount)) > 0.01 then return jsonb_build_object('success', false, 'error', 'The split amounts do not add up to the transaction total.'); end if;
  v_company_level := (not v_is_deposit) and coalesce(public.is_company_level_coding(t.llc_id), false);
  select coalesce(jsonb_agg(jsonb_build_object('facility_id', a.facility_id)), '[]'::jsonb) into v_mismatches
    from transaction_allocation a left join facility f on f.id = a.facility_id
    where a.bank_transaction_id = p_txn_id and ((a.facility_id is null and not v_company_level) or (a.facility_id is not null and (f.id is null or f.llc_id is distinct from t.llc_id)));
  if jsonb_array_length(v_mismatches) > 0 then return jsonb_build_object('success', false, 'error', 'Some lines are in a different LLC than this bank account.', 'mismatches', v_mismatches); end if;
  if p_dry_run then return jsonb_build_object('success', true, 'dry_run', true); end if;
  update bank_transaction set status = 'coded' where id = p_txn_id;
  return jsonb_build_object('success', true, 'dry_run', false, 'status', 'coded');
end; $function$;
