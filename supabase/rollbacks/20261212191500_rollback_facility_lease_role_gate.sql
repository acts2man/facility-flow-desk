-- Rollback for 20261212191500_facility_lease_role_gate.sql. NOT in supabase/migrations on purpose: a merge must never apply it.
-- Restores facility_lease to exactly what live had on 2026-12-02: ONE policy `facility_lease_authenticated_all`,
-- FOR ALL TO authenticated, USING (true) WITH CHECK (true), PERMISSIVE - and removes the two gate functions.
-- Run it by hand (SQL editor or a reviewed one-off) only if the role gate has to be undone. Idempotent.
-- Order matters: the policies reference the functions, so they go first.

drop policy if exists facility_lease_select_readers    on public.facility_lease;
drop policy if exists facility_lease_insert_writers    on public.facility_lease;
drop policy if exists facility_lease_update_writers    on public.facility_lease;
drop policy if exists facility_lease_delete_writers    on public.facility_lease;
drop policy if exists facility_lease_authenticated_all on public.facility_lease;

create policy facility_lease_authenticated_all on public.facility_lease
  as permissive for all to authenticated using (true) with check (true);

drop function if exists public.can_read_facility_lease();
drop function if exists public.can_write_facility_lease();

notify pgrst, 'reload schema';
