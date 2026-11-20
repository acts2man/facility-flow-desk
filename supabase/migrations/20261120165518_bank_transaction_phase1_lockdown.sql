-- bank_transaction security cleanup, PHASE 1 (before any live Plaid connection).
-- Separate from the Plaid PRs. Who can READ, INSERT or UPDATE bank_transaction is
-- UNCHANGED (every signed-in user keeps all three, as under authenticated_all).
-- Phase 2 (a caller-role check inside the functions, finance-role-only writes) is
-- NOT part of this migration; see docs/BANK_TRANSACTION_PHASE2_DESIGN.md.
--
-- 1. Table: browser users can no longer DELETE rows or TRUNCATE the table.
--    Nothing in the app, in any database function, trigger or cron job, or in
--    any of the 43 live edge functions deletes bank_transaction rows (recon
--    2026-11-20). service_role and the database owner keep all privileges.
-- 2. Table: anon (and PUBLIC) lose every privilege. anon already had no RLS
--    policy, but it held TRUNCATE (which ignores RLS) and the other default grants.
-- 3. Functions: six SECURITY DEFINER functions that change money data had no
--    login check and were executable by anon through the public key. Revoke
--    EXECUTE from PUBLIC and anon (anon holds its own explicit grant, so revoking
--    PUBLIC alone is not enough); keep authenticated and service_role.
--      unreconcile_deposit(uuid)
--      reconcile_deposit_to_payment(uuid, uuid)
--      reconcile_deposit_to_payments(uuid, uuid[], uuid[])
--      apply_vendor_rules(uuid[], boolean)   -- NULL ids = ALL transactions
--      recompute_has_matched_payments(uuid)
--      edit_payment_amount(uuid, numeric, text)  -- reads bank_transaction; edits
--                                                -- accounting_payment / invoice
--    Trigger functions (trg_*) are deliberately NOT touched.
-- Out of scope: other tables' anon grants, default privileges for new functions.

-- ── 1 + 2. Table policy and grants ───────────────────────────────────────────
drop policy if exists authenticated_all on public.bank_transaction;

create policy bank_transaction_select on public.bank_transaction
  for select to authenticated using (true);
create policy bank_transaction_insert on public.bank_transaction
  for insert to authenticated with check (true);
create policy bank_transaction_update on public.bank_transaction
  for update to authenticated using (true) with check (true);
-- No DELETE policy on purpose.

revoke all on public.bank_transaction from public, anon;
revoke delete, truncate, references, trigger on public.bank_transaction from authenticated;

-- ── 3. Function EXECUTE ──────────────────────────────────────────────────────
revoke execute on function public.unreconcile_deposit(uuid)                       from public, anon;
revoke execute on function public.reconcile_deposit_to_payment(uuid, uuid)        from public, anon;
revoke execute on function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) from public, anon;
revoke execute on function public.apply_vendor_rules(uuid[], boolean)             from public, anon;
revoke execute on function public.recompute_has_matched_payments(uuid)            from public, anon;
revoke execute on function public.edit_payment_amount(uuid, numeric, text)        from public, anon;

grant execute on function public.unreconcile_deposit(uuid)                       to authenticated, service_role;
grant execute on function public.reconcile_deposit_to_payment(uuid, uuid)        to authenticated, service_role;
grant execute on function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) to authenticated, service_role;
grant execute on function public.apply_vendor_rules(uuid[], boolean)             to authenticated, service_role;
grant execute on function public.recompute_has_matched_payments(uuid)            to authenticated, service_role;
grant execute on function public.edit_payment_amount(uuid, numeric, text)        to authenticated, service_role;

notify pgrst, 'reload schema';
