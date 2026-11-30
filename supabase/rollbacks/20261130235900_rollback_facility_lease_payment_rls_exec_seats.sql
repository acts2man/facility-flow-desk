-- Rollback for 20261130235900_facility_lease_payment_rls_exec_seats.sql. NOT in supabase/migrations on purpose (a merge must never apply it).
-- REOPENS public.facility_lease_payment to every signed-in login (the state read from live 2026-11-30): tell the owner first.
-- TRUNCATE/REFERENCES/TRIGGER stay revoked from authenticated (they were already revoked on live before this change).
drop policy if exists facility_lease_payment_select_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_insert_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_update_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_delete_exec on public.facility_lease_payment;
drop policy if exists facility_lease_payment_authenticated_all on public.facility_lease_payment;
create policy facility_lease_payment_authenticated_all on public.facility_lease_payment
  for all to authenticated using (true) with check (true);
notify pgrst, 'reload schema';
