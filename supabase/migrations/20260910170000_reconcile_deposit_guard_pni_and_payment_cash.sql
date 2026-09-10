-- Merge the two cash-not-deposited guards into the LIVE reconcile RPC.
--
-- Supersedes:
--   20260720130100_cash_not_deposited_reconcile_guard.sql  (payment guard,
--       written against an older body and never applied)
--   20260824140400_pni_cash_not_deposited_reconcile_guard.sql (payment + PNI
--       guards; the "record of live state" it copied is now stale)
-- Both of the above are marked APPLIED in the history reconcile (they never run);
-- this migration is the one that actually lands the guards, on top of the CURRENT
-- live definition.
--
-- Verified 2026-09-10 by pg_get_functiondef against the live project
-- (ntkmjjfjlipdqxkykrtw): the live reconcile_deposit_to_payments already carries,
-- unchanged, the PNI guards (written_off / voided / deleted / txn_type='deposit')
-- and the payment guards (already-linked / is_soft_deleted). The ONLY difference
-- between the live body and this one is the TWO added cash-not-deposited guards
-- below — nothing else changes, so no hand-fix to the live function is rolled back.
--
-- WHY the guards: a cash-not-deposited payment or PNI deposit settled its ledger
-- but will never appear as a bank deposit, so it must never be reconciled to one.
-- The Deposit Matching UI already filters these rows out of both candidate lists;
-- this closes the loop at the SECURITY DEFINER write layer against a direct RPC
-- call with an explicit id.
--
-- Requires accounting_payment.cash_not_deposited and pni_transaction.cash_not_deposited
-- (both present in prod; verified 2026-09-10). Idempotent CREATE OR REPLACE.
-- $fix$ dollar-quoting per repo convention ($function$ breaks the Supabase editor).

CREATE OR REPLACE FUNCTION public.reconcile_deposit_to_payments(p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $fix$
declare
  v_dep         bank_transaction%rowtype;
  v_pay         accounting_payment%rowtype;
  v_pni         pni_transaction%rowtype;
  v_alloc_count int;
  v_pay_total   numeric := 0;
  v_pni_total   numeric := 0;
  v_pay_count   int := 0;
  v_pni_count   int := 0;
  v_total       numeric := 0;
  pid           uuid;
  tid           uuid;
begin
  select * into v_dep from bank_transaction where id = p_deposit_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'deposit not found');
  end if;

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

  if (p_payment_ids is null or array_length(p_payment_ids, 1) is null)
     and (p_pni_transaction_ids is null or array_length(p_pni_transaction_ids, 1) is null) then
    return jsonb_build_object('ok', false, 'error', 'no payment or PNI ids provided');
  end if;

  if p_payment_ids is not null then
    foreach pid in array p_payment_ids loop
      select * into v_pay from accounting_payment where id = pid for update;
      if not found then
        return jsonb_build_object('ok', false, 'error', 'payment not found: ' || pid);
      end if;
      if v_pay.bank_transaction_id is not null then
        return jsonb_build_object('ok', false, 'error', 'payment already linked to another deposit: ' || pid);
      end if;
      if coalesce(v_pay.is_soft_deleted, false) = true then
        return jsonb_build_object('ok', false, 'error', 'payment is deleted: ' || pid);
      end if;
      -- ADDED GUARD: a cash-not-deposited payment settled its invoice but will
      -- never appear as a bank deposit, so it must never be reconciled to one.
      if coalesce(v_pay.cash_not_deposited, false) = true then
        return jsonb_build_object('ok', false, 'error', 'payment is cash-not-deposited (never deposited): ' || pid);
      end if;
      v_pay_total := v_pay_total + coalesce(v_pay.amount, 0);
      v_pay_count := v_pay_count + 1;
    end loop;
  end if;

  if p_pni_transaction_ids is not null then
    foreach tid in array p_pni_transaction_ids loop
      select * into v_pni from pni_transaction where id = tid for update;
      if not found then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction not found: ' || tid);
      end if;
      if v_pni.bank_transaction_id is not null then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction already linked to another deposit: ' || tid);
      end if;
      if v_pni.written_off_at is not null then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction is written off: ' || tid);
      end if;
      if v_pni.voided_at is not null then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction is voided: ' || tid);
      end if;
      if v_pni.deleted_at is not null then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction is deleted: ' || tid);
      end if;
      if v_pni.txn_type <> 'deposit' then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction is not a deposit (money in): ' || tid);
      end if;
      -- ADDED GUARD: a cash-not-deposited PNI deposit posts to the resident's PNI
      -- ledger but will never appear as a bank deposit, so it must never be
      -- reconciled to one. Mirrors the payment guard above exactly.
      if coalesce(v_pni.cash_not_deposited, false) = true then
        return jsonb_build_object('ok', false, 'error', 'PNI transaction is cash-not-deposited (never deposited): ' || tid);
      end if;
      v_pni_total := v_pni_total + coalesce(v_pni.amount, 0);
      v_pni_count := v_pni_count + 1;
    end loop;
  end if;

  v_total := v_pay_total + v_pni_total;
  if abs(v_total - v_dep.amount) >= 0.005 then
    return jsonb_build_object(
      'ok', false,
      'error', 'selected rows do not sum to the deposit',
      'difference', round(v_dep.amount - v_total, 2)
    );
  end if;

  if v_pay_count > 0 then
    update accounting_payment
      set bank_transaction_id = p_deposit_id, updated_at = now()
    where id = any(p_payment_ids);
  end if;

  if v_pni_count > 0 then
    update pni_transaction
      set bank_transaction_id = p_deposit_id
    where id = any(p_pni_transaction_ids);
  end if;

  update bank_transaction
    set status = 'reconciled', has_matched_payments = true, updated_at = now()
  where id = p_deposit_id;

  return jsonb_build_object(
    'ok', true,
    'deposit_id', p_deposit_id,
    'deposit_amount', v_dep.amount,
    'payments_linked', v_pay_count,
    'pni_linked', v_pni_count,
    'rows_linked', v_pay_count + v_pni_count,
    'payments_total', v_pay_total,
    'pni_total', v_pni_total,
    'total', v_total
  );
end;
$fix$;

NOTIFY pgrst, 'reload schema';
