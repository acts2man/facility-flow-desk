-- ROLLBACK for supabase/migrations/20261212191400_facility_lease_payment_payout_seats_only.sql. Emergency undo; not applied.
--
-- This file lives in supabase/rollbacks/ (NOT supabase/migrations, on purpose) (the production applier runs every pending
-- file in supabase/migrations on merge). To use it: copy it to supabase/migrations/ under a version LATER than max(version)
-- in the live ledger (CLAUDE.md section 0A rules 1 and 3), merge, and verify. Break-glass over MCP follows section 0A rule 7.
--
-- RESTORES the policy exactly as read from live on 2026-12-01: facility_lease_payment_authenticated_all, FOR ALL TO authenticated,
-- USING (true) WITH CHECK (true), and removes the four per-command policies. This re-opens the table to any signed-in login.
-- Also drops public.can_use_facility_lease_payment() (added by the migration). No row, column, grant or trigger changes. Idempotent.

drop policy if exists facility_lease_payment_select_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_insert_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_update_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_delete_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_authenticated_all  on public.facility_lease_payment;

create policy facility_lease_payment_authenticated_all on public.facility_lease_payment
  as permissive for all to authenticated
  using (true) with check (true);

drop function if exists public.can_use_facility_lease_payment();
