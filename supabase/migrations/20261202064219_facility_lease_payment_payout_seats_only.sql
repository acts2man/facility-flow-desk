-- facility_lease_payment: replace the open policy (any signed-in login, every command) with the three payout seats.
-- Proof (throwaway PostgreSQL, nothing touches live): bash scripts/verify-facility-lease-payment-gate-sql.sh
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/20261202064219_rollback_facility_lease_payment_payout_seats_only.sql
--
-- BEFORE (read from live 2026-12-01): RLS on, ONE policy `facility_lease_payment_authenticated_all`, FOR ALL TO authenticated,
-- USING (true) WITH CHECK (true). `authenticated` holds SELECT/INSERT/UPDATE/DELETE (arwd); anon and PUBLIC hold nothing; no TRUNCATE,
-- REFERENCES or TRIGGER for any client role. 33 rows: per-installment amounts, due days, autopay flag, bank memo, paying-bank label.
-- Nothing reads or writes the table from a client: no src/ reference, no edge function, no view, no cron job, no SQL function body
-- that names it; the only trigger is set_updated_at (BEFORE UPDATE). So no screen or job depends on the open policy.
--
-- AFTER: one policy per command, each `TO authenticated` and each gated on public.can_run_payout():
--     SELECT / INSERT / UPDATE / DELETE  -> primary functional role app_manager, executive_director or office_manager
--   Everyone else (every other role, a login with no functional role, anon) reads zero rows, and an INSERT is refused (42501);
--   an UPDATE or DELETE matches zero rows. service_role and postgres are unaffected (BYPASSRLS / owner), so migrations and the SQL
--   editor keep working. Existing rows, columns, grants, indexes, the trigger and every function are untouched.
--
-- READ THIS about can_run_payout() (it is the established payout predicate, reused as written, not re-implemented):
--   * It is public._has_functional_role(array['app_manager','executive_director','office_manager']), which ALSO counts
--     functional_assignment.additional_roles. A login whose PRIMARY role is something else but whose additional_roles holds one of
--     those three passes (the proof shows a caregiver with additional role office_manager passing). The seat gates written
--     "primary role only" elsewhere in this schema are narrower than this one.
--   * It does NOT check user_profile.is_active, so a deactivated login that still holds the role passes until its auth ban takes
--     effect (the leaver-lock ends sessions; the access-token window is up to an hour). The proof records this as documented behaviour.
--   * A platform admin with no functional role does NOT pass (unlike has_finance_access()).
--   Changing the predicate (primary role only, an is_active check) would change who can run payouts everywhere, so it is not done here.
--
-- DELETE is kept for the same three seats only so that an owner-tier cleanup does not need the SQL editor; no screen deletes today.
-- Dropping the delete policy is a one-line follow-up if the owner prefers nobody to delete through the API.
--
-- INDEPENDENT REVIEWER: this is money data (installment amounts, autopay, bank memo), so an independent second-agent review of this file and of
-- its rolled-back proof is requested before merge.
--
-- Ledger: re-stamped 2026-12-02 after two clashes. Checked against live (max 20261202050000), the newest file on main
-- (20261202050000_remove_daily_dispatch_caps.sql) and the migration versions in every open PR (highest 20261202060000, #1338). The earlier
-- stamps 20261201054500 (also used by #1274) and 20261201060731 (now behind the ledger) are retired. This stamp is later than all of them
-- and unique. Re-check again right before merge (CLAUDE.md 0A rule 3).
-- Idempotent: every policy is dropped if present and recreated, so a re-run (or a re-apply after the rollback) ends in the same state.

alter table public.facility_lease_payment enable row level security;

drop policy if exists facility_lease_payment_authenticated_all  on public.facility_lease_payment;
drop policy if exists facility_lease_payment_select_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_insert_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_update_payout_seat on public.facility_lease_payment;
drop policy if exists facility_lease_payment_delete_payout_seat on public.facility_lease_payment;

create policy facility_lease_payment_select_payout_seat on public.facility_lease_payment
  for select to authenticated
  using ((select public.can_run_payout()));

create policy facility_lease_payment_insert_payout_seat on public.facility_lease_payment
  for insert to authenticated
  with check ((select public.can_run_payout()));

create policy facility_lease_payment_update_payout_seat on public.facility_lease_payment
  for update to authenticated
  using ((select public.can_run_payout()))
  with check ((select public.can_run_payout()));

create policy facility_lease_payment_delete_payout_seat on public.facility_lease_payment
  for delete to authenticated
  using ((select public.can_run_payout()));

-- Self-check: exactly the four policies, none of them literally `true`, all limited to authenticated.
do $$
declare v_n int; v_open int; v_roles int;
begin
  select count(*), count(*) filter (where qual = 'true' or with_check = 'true'),
         count(*) filter (where roles <> '{authenticated}')
    into v_n, v_open, v_roles
    from pg_policies where schemaname = 'public' and tablename = 'facility_lease_payment';
  if v_n <> 4 or v_open <> 0 or v_roles <> 0 then
    raise exception 'facility_lease_payment policy self-check failed: policies=% open=% wrong_roles=%', v_n, v_open, v_roles;
  end if;
end $$;
