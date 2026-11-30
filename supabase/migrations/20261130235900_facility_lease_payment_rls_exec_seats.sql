-- facility_lease_payment: replace the open "authenticated_all" policy with a gate for executive_director, app_manager, office_manager.
-- Proof (live, rolled back):  supabase/tests/facility_lease_payment_rls/01_rollback_test.sql  (migration + checks in ONE batch, always ends in RAISE EXCEPTION)
-- One-step undo (outside supabase/migrations on purpose): supabase/rollbacks/20261130235900_rollback_facility_lease_payment_rls_exec_seats.sql
--
-- BEFORE (read from live 2026-11-30): one policy facility_lease_payment_authenticated_all, FOR ALL TO authenticated, using (true) with check (true).
-- Any signed-in login could read and write every rent installment (amount, due day, bank memo, paying bank label, notes).
-- AFTER: one policy per command, TO authenticated, each `using / with check (public.can_run_payout())`.
--   can_run_payout() = _has_functional_role(array['app_manager','executive_director','office_manager']) (live definition read 2026-11-30),
--   the repo's existing helper for exactly these three seats. It reads auth.uid(); no role comes from the client.
--   Note: _has_functional_role also counts additional_roles, so a login that holds one of the three as an ADDITIONAL role passes too (existing helper behaviour, unchanged here).
-- Who can read: the three seats. Who can write (insert/update/delete): the three seats. anon: nothing. Everyone else: no rows, writes refused (42501 on insert; update/delete match 0 rows).
--
-- Nothing else uses the table (live re-read 2026-11-30): no function body, view, materialized view, policy, cron job or inbound FK references it; its only
-- trigger is the BEFORE UPDATE set_updated_at; no file in src/ or supabase/functions/ names it (the Operations -> Lease tab reads facility_lease only).
-- facility_lease itself is NOT changed here.

alter table public.facility_lease_payment enable row level security;

drop policy if exists facility_lease_payment_authenticated_all on public.facility_lease_payment;
drop policy if exists facility_lease_payment_select_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_insert_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_update_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_delete_exec on public.facility_lease_payment;

create policy facility_lease_payment_select_exec on public.facility_lease_payment
  for select to authenticated using (public.can_run_payout());
create policy facility_lease_payment_insert_exec on public.facility_lease_payment
  for insert to authenticated with check (public.can_run_payout());
create policy facility_lease_payment_update_exec on public.facility_lease_payment
  for update to authenticated using (public.can_run_payout()) with check (public.can_run_payout());
create policy facility_lease_payment_delete_exec on public.facility_lease_payment
  for delete to authenticated using (public.can_run_payout());

-- privileges: nobody signed out; no table-level extras for signed-in logins
revoke all on public.facility_lease_payment from anon;
revoke truncate, references, trigger on public.facility_lease_payment from authenticated;

notify pgrst, 'reload schema';
