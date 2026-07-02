-- Check-group-aware bank reconciliation: reconcile a single deposit against one
-- physical check's WHOLE group — invoice payment rows (accounting_payment) AND a
-- carved-out PNI deposit row (pni_transaction) that share a check_group_id.
--
-- BUSINESS CONTEXT. A payer can mail ONE check covering invoice payment(s) plus a
-- Personal & Incidental (PNI) deposit — e.g. two $500 invoices + $50 PNI = a
-- $1,050 bank deposit. The invoice portion lands in accounting_payment and the
-- PNI portion in pni_transaction. Reconcile today only sees accounting_payment
-- rows, so a mixed check can never exact-sum match the $1,050 deposit. This
-- migration makes reconciliation see BOTH sides.
--
-- ── APPLY THIS MANUALLY ──────────────────────────────────────────────────────
-- Postgres functions/columns are NOT auto-applied from the repo. Run this whole
-- file in the Supabase SQL editor AFTER merge and BEFORE publishing the frontend.
-- Additive + idempotent: the column/index use IF NOT EXISTS; the function is
-- dropped-then-created. Existing single-payment reconciles are byte-identical
-- (empty p_pni_transaction_ids is the backward-compatible default).
--
-- ⚠️ OVERLOAD DISCIPLINE. The new function ADDS a third parameter. A bare CREATE
-- OR REPLACE would leave the old 2-arg function in place as a SECOND OVERLOAD,
-- and calling reconcile_deposit_to_payments(uuid, uuid[]) would then be ambiguous
-- against the new 3-arg version (whose third arg has a DEFAULT). We therefore
-- DROP the old 2-arg overload explicitly before creating the new one. Before
-- running, CONFIRM the live overload set with:
--   SELECT oid::regprocedure FROM pg_proc WHERE proname = 'reconcile_deposit_to_payments';
-- and DROP any additional overloads the query reveals.
--
-- Uses $fix$ dollar-quoting (repo convention — $function$ breaks the Supabase
-- SQL editor).

-- ── PART A: pni_transaction.bank_transaction_id (the reconcile link) ──────────
alter table public.pni_transaction
  add column if not exists bank_transaction_id uuid;

create index if not exists pni_transaction_bank_transaction_id_idx
  on public.pni_transaction (bank_transaction_id);

-- ── PART B: replace the reconcile function (drop old overload, create new) ────
drop function if exists public.reconcile_deposit_to_payments(uuid, uuid[]);

create function public.reconcile_deposit_to_payments(
  p_deposit_id uuid,
  p_payment_ids uuid[],
  p_pni_transaction_ids uuid[] default '{}'
)
 returns jsonb
 language plpgsql
 security definer
as $fix$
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

  -- at least one row (payment or PNI) must be selected
  if (p_payment_ids is null or array_length(p_payment_ids, 1) is null)
     and (p_pni_transaction_ids is null or array_length(p_pni_transaction_ids, 1) is null) then
    return jsonb_build_object('ok', false, 'error', 'no payment or PNI ids provided');
  end if;

  -- GUARD 2: every payment must exist, be UNLINKED, and not soft-deleted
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
      v_pay_total := v_pay_total + coalesce(v_pay.amount, 0);
      v_pay_count := v_pay_count + 1;
    end loop;
  end if;

  -- GUARD 3: every PNI row must exist, be UNLINKED, and not written off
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
      v_pni_total := v_pni_total + coalesce(v_pni.amount, 0);
      v_pni_count := v_pni_count + 1;
    end loop;
  end if;

  -- GUARD 4: selected rows must sum to the deposit (payments + PNI), same $0.005
  -- tolerance the single-payment reconcile used.
  v_total := v_pay_total + v_pni_total;
  if abs(v_total - v_dep.amount) >= 0.005 then
    return jsonb_build_object(
      'ok', false,
      'error', 'selected rows do not sum to the deposit',
      'difference', round(v_dep.amount - v_total, 2)
    );
  end if;

  -- WRITE: link only. Create nothing, touch no invoice.
  if v_pay_count > 0 then
    update accounting_payment
      set bank_transaction_id = p_deposit_id,
          updated_at = now()
    where id = any(p_payment_ids);
  end if;

  if v_pni_count > 0 then
    update pni_transaction
      set bank_transaction_id = p_deposit_id
    where id = any(p_pni_transaction_ids);
  end if;

  update bank_transaction
    set status = 'reconciled',
        has_matched_payments = true,
        updated_at = now()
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
