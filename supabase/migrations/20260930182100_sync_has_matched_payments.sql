-- Keep bank_transaction.has_matched_payments in step with the link rows.
--
-- has_matched_payments is a cached boolean. It was hand-set by whichever
-- reconcile path ran and nothing kept it in sync, so it drifted (e.g. five
-- auto-matched deposits with a bank_payment_match row but flag=false, three
-- deposits with a linked accounting_payment but flag=false). The UI no longer
-- reads it for any displayed number (src/lib/depositMatchLinks.js); these
-- triggers make it follow the truth for the RPC guards that still read it
-- (reconcile_deposit_to_payment(s), code_transaction, edit_payment_amount).
--
-- "Matched" = ANY live link row, the same predicate the UI uses:
--   * bank_payment_match.bank_transaction_id      (match_deposit_to_payments /
--                                                  auto_match_deposits)
--   * accounting_payment.bank_transaction_id      (reconcile_deposit_to_payment(s),
--     where is_soft_deleted is not true             Post-payment split, payer lump)
--   * pni_transaction.bank_transaction_id         (PNI deposits)
--     where voided_at and deleted_at are null
--
-- bank_payment_match alone is NOT the truth: the main Reconcile flow links via
-- accounting_payment / pni_transaction and never writes bank_payment_match.
-- A bank_payment_match-only trigger would clear the flag on genuinely
-- reconciled deposits whenever a bank_payment_match row was deleted.
--
-- This migration does NOT rebuild existing flag values. The triggers only
-- recompute a deposit when one of its link rows (or the flag itself) is
-- written from now on. Rebuilding the current values is a separate data
-- change for the owner to approve.

create or replace function public.bank_transaction_is_linked(p_bank_transaction_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (select 1 from public.bank_payment_match m
                  where m.bank_transaction_id = p_bank_transaction_id)
      or exists (select 1 from public.accounting_payment p
                  where p.bank_transaction_id = p_bank_transaction_id
                    and p.is_soft_deleted is not true)
      or exists (select 1 from public.pni_transaction t
                  where t.bank_transaction_id = p_bank_transaction_id
                    and t.voided_at is null
                    and t.deleted_at is null);
$$;

create or replace function public.recompute_has_matched_payments(p_bank_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_linked boolean;
begin
  if p_bank_transaction_id is null then
    return;
  end if;
  v_linked := public.bank_transaction_is_linked(p_bank_transaction_id);
  -- Only write when the value actually changes, so this never bumps
  -- updated_at (or fires audit) on a deposit whose flag is already right.
  update public.bank_transaction
     set has_matched_payments = v_linked
   where id = p_bank_transaction_id
     and has_matched_payments is distinct from v_linked;
end;
$$;

-- One trigger function for all three link tables: recompute the OLD and NEW
-- deposit (an UPDATE can move a link from one deposit to another).
create or replace function public.tg_sync_has_matched_payments()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.recompute_has_matched_payments(old.bank_transaction_id);
  end if;
  -- An UPDATE that keeps the same deposit (e.g. a soft-void) was already
  -- recomputed through OLD above; only recompute NEW when it is a different one.
  if tg_op = 'INSERT'
     or (tg_op = 'UPDATE' and new.bank_transaction_id is distinct from old.bank_transaction_id) then
    perform public.recompute_has_matched_payments(new.bank_transaction_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_bank_payment_match_sync_flag on public.bank_payment_match;
create trigger trg_bank_payment_match_sync_flag
  after insert or delete or update of bank_transaction_id on public.bank_payment_match
  for each row execute function public.tg_sync_has_matched_payments();

drop trigger if exists trg_accounting_payment_sync_matched_flag on public.accounting_payment;
create trigger trg_accounting_payment_sync_matched_flag
  after insert or delete or update of bank_transaction_id, is_soft_deleted on public.accounting_payment
  for each row execute function public.tg_sync_has_matched_payments();

drop trigger if exists trg_pni_transaction_sync_matched_flag on public.pni_transaction;
create trigger trg_pni_transaction_sync_matched_flag
  after insert or delete or update of bank_transaction_id, voided_at, deleted_at on public.pni_transaction
  for each row execute function public.tg_sync_has_matched_payments();

-- A direct write to the flag itself (the client's markDepositReconciled /
-- void path, or any hand UPDATE) is overridden with the computed value, so a
-- hand-set flag can never disagree with the link rows again. Fires only when
-- the UPDATE names has_matched_payments; every existing writer already sets it
-- AFTER linking (or after unlinking), so each gets the value it intended.
create or replace function public.tg_bank_transaction_guard_matched_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.has_matched_payments := public.bank_transaction_is_linked(new.id);
  return new;
end;
$$;

drop trigger if exists trg_bank_transaction_guard_matched_flag on public.bank_transaction;
create trigger trg_bank_transaction_guard_matched_flag
  before update of has_matched_payments on public.bank_transaction
  for each row execute function public.tg_bank_transaction_guard_matched_flag();

revoke all on function public.recompute_has_matched_payments(uuid) from public, anon, authenticated;
revoke all on function public.tg_sync_has_matched_payments() from public, anon, authenticated;
revoke all on function public.tg_bank_transaction_guard_matched_flag() from public, anon, authenticated;
