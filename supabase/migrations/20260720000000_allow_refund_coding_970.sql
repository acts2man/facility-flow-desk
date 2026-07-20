-- Allow money-out (debit) transactions to be coded to a flagged contra-revenue
-- account — code 970 "Customer Refunds & Allowances" (account_type='income') —
-- while STILL blocking debits to every other income account.
--
-- ALREADY APPLIED TO PRODUCTION via direct SQL against the live Supabase
-- project. This file is a RECORD-OF-LIVE-STATE artifact so a schema rebuild
-- from migrations stays in parity with production. It is a no-op against the
-- live DB (idempotent: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE FUNCTION).
--
-- WHY: a customer refund is paid OUT (a debit) but must net against revenue, so
-- it is coded to the contra-revenue account 970. The prior code_transaction
-- guard rejected ANY debit coded to an income-type category
-- ("Expenses cannot be coded to income categories."), which blocked refunds.
--
-- HOW: a new gate column expense_category.allow_refund_coding marks the
-- accounts that debits may be coded to. The income-category guard in
-- code_transaction now only counts income categories WHERE
-- allow_refund_coding = false, so a debit to a flagged account (970) passes
-- while debits to all other income accounts still fail.

ALTER TABLE public.expense_category
  ADD COLUMN IF NOT EXISTS allow_refund_coding boolean NOT NULL DEFAULT false;

UPDATE public.expense_category
  SET allow_refund_coding = true
  WHERE code = '970';

CREATE OR REPLACE FUNCTION public.code_transaction(p_txn_id uuid, p_vendor_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_facility_id uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $fix$
declare
  t bank_transaction%rowtype;
  v_alloc_count int;
  v_missing_cat int;
  v_sum numeric;
  v_mismatches jsonb := '[]'::jsonb;
  v_is_deposit boolean;
  v_income_count int;
  v_ar_payments int;
begin
  select * into t from bank_transaction where id = p_txn_id;
  if not found then
    return jsonb_build_object('success', false, 'error', 'transaction not found');
  end if;

  v_is_deposit := (t.direction = 'credit')
                  or (t.direction is distinct from 'debit' and t.amount > 0);

  if v_is_deposit then
    select count(*) into v_ar_payments
      from accounting_payment where bank_transaction_id = p_txn_id;
    if v_ar_payments > 0 or coalesce(t.has_matched_payments,false) = true or t.status = 'reconciled' then
      return jsonb_build_object('success', false,
        'error', 'This deposit is already matched to invoices and cannot also be coded.');
    end if;
  end if;

  select count(*), coalesce(sum(a.amount),0),
         count(*) filter (where a.expense_category_id is null),
         count(*) filter (where coalesce(ec.account_type,
                   case left(ec.code,1) when '6' then 'income'
                                        when '9' then 'non_expense'
                                        else 'expense' end) = 'income'
                   and coalesce(ec.allow_refund_coding, false) = false)
    into v_alloc_count, v_sum, v_missing_cat, v_income_count
    from transaction_allocation a
    left join expense_category ec on ec.id = a.expense_category_id
    where a.bank_transaction_id = p_txn_id;

  if v_alloc_count = 0 then
    return jsonb_build_object('success', false, 'error', 'No category breakdown found for this transaction.');
  end if;

  if v_missing_cat > 0 then
    return jsonb_build_object('success', false, 'error', 'Every line needs a category.');
  end if;

  if not v_is_deposit then
    if v_income_count > 0 then
      return jsonb_build_object('success', false,
        'error', 'Expenses cannot be coded to income categories.');
    end if;
  end if;

  if abs(v_sum - abs(t.amount)) > 0.01 then
    return jsonb_build_object('success', false,
      'error', 'The split amounts do not add up to the transaction total.',
      'details', jsonb_build_object('allocated', v_sum, 'transaction', abs(t.amount),
                                    'difference', round(abs(t.amount) - v_sum, 2)));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'facility_id', a.facility_id,
           'facility_name', coalesce(f.name, '(unknown facility)'),
           'reason', case
                       when a.facility_id is null then 'No facility selected'
                       when f.id is null then 'Facility not found'
                       else 'Belongs to a different LLC than this bank account'
                     end)), '[]'::jsonb)
    into v_mismatches
    from transaction_allocation a
    left join facility f on f.id = a.facility_id
    where a.bank_transaction_id = p_txn_id
      and (a.facility_id is null or f.id is null or f.llc_id is distinct from t.llc_id);

  if jsonb_array_length(v_mismatches) > 0 then
    return jsonb_build_object('success', false,
      'error', 'Some lines are in a different LLC than this bank account.',
      'mismatches', v_mismatches);
  end if;

  if p_dry_run then
    return jsonb_build_object('success', true, 'dry_run', true,
      'would_set', jsonb_build_object('status', 'coded', 'lines', v_alloc_count, 'total', v_sum));
  end if;

  update bank_transaction set status = 'coded' where id = p_txn_id;

  return jsonb_build_object('success', true, 'dry_run', false,
    'bank_transaction_id', p_txn_id, 'status', 'coded', 'lines', v_alloc_count, 'total', v_sum);
end; $fix$;
