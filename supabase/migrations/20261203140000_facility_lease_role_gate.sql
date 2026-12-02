-- facility_lease: replace the open policy (any signed-in login, every command) with a role gate.
-- Proof (throwaway PostgreSQL 16, nothing touches live): bash scripts/verify-facility-lease-role-gate-sql.sh
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/20261203140000_rollback_facility_lease_role_gate.sql
--
-- BEFORE (read from live 2026-12-02, selects only): RLS on, ONE policy `facility_lease_authenticated_all`, FOR ALL TO authenticated,
-- USING (true) WITH CHECK (true). `authenticated` holds SELECT/INSERT/UPDATE/DELETE (arwd); anon and PUBLIC hold nothing; no TRUNCATE,
-- REFERENCES or TRIGGER for any client role. 29 rows (one active lease per home): landlord name / phone / email / address, rent, deposit,
-- payment method, autopay, portal URL, portal login email and notes, bank memo.
--
-- WHO, after this migration (decision of the owner, 2026-12-02):
--     WRITE (insert / update / delete): the three payout seats - app_manager, executive_director, office_manager - exactly the seats of
--                                       public.can_run_payout(), AND the login must be active.
--     READ  (select):                   those three, plus accounting_manager and resident_services_coordinator, AND the login must be active.
--     EVERYONE ELSE and anon:           nothing. A select returns zero rows, an insert is refused (42501), an update or delete matches zero rows.
--   service_role and postgres are unaffected (BYPASSRLS / owner), so migrations, edge functions and the SQL editor keep working.
--   Rows, columns, grants, indexes, the updated_at trigger and every existing function are untouched.
--
-- TWO NEW FUNCTIONS (SECURITY DEFINER, PUBLIC and anon revoked, EXECUTE for authenticated / service_role only):
--     public.can_write_facility_lease() = public.can_run_payout() AND an active user_profile.
--     public.can_read_facility_lease()  = can_write_facility_lease() OR (active AND PRIMARY functional role is accounting_manager or
--                                         resident_services_coordinator).
--   public.can_run_payout() is REUSED AS WRITTEN and is not changed.
--
-- READ THIS about can_run_payout() (reused, not re-implemented):
--   * It is public._has_functional_role(array['app_manager','executive_director','office_manager']), which ALSO counts
--     functional_assignment.additional_roles. So a login whose PRIMARY role is something else but whose additional_roles holds one of the
--     three passes the WRITE gate (and therefore the read gate). The two READ-ONLY seats (accounting_manager, resident_services_coordinator)
--     are matched on the PRIMARY role only, like the other "primary functional role" seat gates in this schema, so an additional role of
--     either one grants nothing. Live 2026-12-02: no active login gets in through additional_roles alone (0 of 19 active).
--   * It does NOT check user_profile.is_active. This migration does: both new gates require an active login, so a deactivated login that still
--     holds a role is refused here even before its auth ban takes effect (the leaver-lock's access-token window is up to an hour).
--   * A platform admin with no functional role does NOT pass.
--   Changing can_run_payout() would change who can run payouts everywhere, so it is not done here.
--
-- WHAT THIS DOES NOT CLOSE (named follow-ups, not in this change):
--   * public.facility (the parent) and its ON DELETE CASCADE to facility_lease: a cascade delete runs as the table owner and ignores row
--     security on the child, so anyone who may delete a facility row removes its leases. Gate the parent table separately.
--   * public.facility_lease_payment: gated by its own change (#1288).
--   * facility_document rows with entity_type 'lease' (the lease documents) and their storage objects keep their own access rules.
--   * Row security is row-level: a seat allowed to read a lease receives every column, including the portal login email and notes.
--   * get_reserve_targets() for a seat that cannot read leases: lease rent is null; where a home has category-510 bank history the function
--     falls back to that bank-history estimate and adds it into the total (status 'bank_history'); and a home known ONLY through its lease row
--     (no payroll, utility account or coded spend) drops out of the result. The Reserve Planning screen says so (floor figures, notice).
--     Making the function itself role-aware is a separate change.
--
-- SCREENS THAT DEPEND ON THIS (changed in the same pull request, so no screen shows a wrong "No lease" to a seat the database refuses):
--   * Operations -> Lease tab (LeaseTab.jsx): hidden for seats that cannot read; read-only seats get no Add / Edit.
--   * Reserve Planning (get_reserve_targets is SECURITY INVOKER and reads facility_lease for rent): a seat that cannot read leases now sees
--     "Rent not available for your role" and every figure marked as a floor, instead of rent silently missing.
--
-- INDEPENDENT REVIEWER: this is money and landlord data; an independent second-agent review of this file and of its rolled-back proof is
-- requested before merge.
--
-- Ledger: 20261203140000 is later than the live ledger max (20261202080000, read 2026-12-02), later than the newest file on main
-- (20261202080000_recover_stalled_runs.sql) and later than the migration version in every open PR (highest 20261203130000, #1274), and it
-- is unique. Re-stamped once already (20261203130000 was taken by #1274 while this was in review). Re-check before merge (CLAUDE.md 0A rule 3).
-- Idempotent: functions are create-or-replace, every policy is dropped if present and recreated, so a re-run (or a re-apply after the
-- rollback) ends in the same state.

-- 1. The two gates -----------------------------------------------------------------------------------------------------------------
create or replace function public.can_write_facility_lease()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.can_run_payout()
     and exists (
       select 1 from public.user_profile up
        where up.id = auth.uid() and coalesce(up.is_active, false)
     );
$$;

create or replace function public.can_read_facility_lease()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.can_write_facility_lease()
      or exists (
        select 1
          from public.user_profile up
          join public.functional_assignment fa on fa.user_email = up.email
         where up.id = auth.uid()
           and coalesce(up.is_active, false)
           and public.normalize_role(fa.assigned_role) in ('accounting_manager', 'resident_services_coordinator')
      );
$$;

revoke all on function public.can_write_facility_lease() from public, anon;
revoke all on function public.can_read_facility_lease()  from public, anon;
grant execute on function public.can_write_facility_lease() to authenticated, service_role;
grant execute on function public.can_read_facility_lease()  to authenticated, service_role;

-- 2. The policies ------------------------------------------------------------------------------------------------------------------
alter table public.facility_lease enable row level security;

drop policy if exists facility_lease_authenticated_all on public.facility_lease;
drop policy if exists facility_lease_select_readers    on public.facility_lease;
drop policy if exists facility_lease_insert_writers    on public.facility_lease;
drop policy if exists facility_lease_update_writers    on public.facility_lease;
drop policy if exists facility_lease_delete_writers    on public.facility_lease;

create policy facility_lease_select_readers on public.facility_lease
  for select to authenticated
  using ((select public.can_read_facility_lease()));

create policy facility_lease_insert_writers on public.facility_lease
  for insert to authenticated
  with check ((select public.can_write_facility_lease()));

create policy facility_lease_update_writers on public.facility_lease
  for update to authenticated
  using ((select public.can_write_facility_lease()))
  with check ((select public.can_write_facility_lease()));

create policy facility_lease_delete_writers on public.facility_lease
  for delete to authenticated
  using ((select public.can_write_facility_lease()));

-- 3. Self-check: exactly the four policies, none literally `true`, all limited to authenticated, and the gates are not callable signed out.
do $$
declare v_n int; v_open int; v_roles int;
begin
  select count(*), count(*) filter (where qual = 'true' or with_check = 'true'),
         count(*) filter (where roles <> '{authenticated}')
    into v_n, v_open, v_roles
    from pg_policies where schemaname = 'public' and tablename = 'facility_lease';
  if v_n <> 4 or v_open <> 0 or v_roles <> 0 then
    raise exception 'facility_lease policy self-check failed: policies=% open=% wrong_roles=%', v_n, v_open, v_roles;
  end if;
  if has_function_privilege('anon', 'public.can_read_facility_lease()', 'execute')
     or has_function_privilege('anon', 'public.can_write_facility_lease()', 'execute') then
    raise exception 'facility_lease gate self-check failed: anon can execute a gate function';
  end if;
end $$;

notify pgrst, 'reload schema';
