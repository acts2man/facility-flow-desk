-- user_facility_access: reads stay open to signed-in users (unchanged), WRITES only for account administrators.
--
-- WHY. public.user_facility_access says which homes a login belongs to (88 rows, 4 people, read from live 2026-11-27). It is
-- the key every home-limited screen and the planned resident-read lock are built on. Its single policy was `authenticated_all`
-- (FOR ALL TO authenticated, using true / with check true), so ANY signed-in login could insert a row giving itself another
-- home, or delete its own scoping rows. A caregiver could therefore widen their own homes, which would defeat every later
-- row-security rule that reads this table. There is no guard trigger on the table (live: no non-internal trigger), and
-- unlike user_profile and functional_assignment it was never put behind can_administer_user_accounts().
--
-- WHO WRITES TODAY (searched 2026-11-27: src/, supabase/functions/, scripts/, .github/, every committed migration, every live
-- public function body, live cron jobs, live triggers, and the source of the 10 live-only edge functions):
--   * the ONLY writer is src/pages/AdminUsers.jsx, handleFacilityAccessSave: it deletes a person's rows and re-creates them.
--     The page's own gate (isAppManager) is platform role 'admin' OR primary functional role 'app_manager', which is exactly
--     public.can_administer_user_accounts(). So the same two seats keep working and nobody who could use that screen changes.
--   * no database function, trigger, cron job or committed migration inserts, updates or deletes this table, and no edge function
--     writes it (the repo's use the service role anyway, which bypasses row security).
--   * postgres and service_role carry BYPASSRLS (live catalogue), so migrations, hand-run SQL and edge functions are unaffected.
--
-- WHAT CHANGES.
--   1. The single FOR ALL policy is replaced by one SELECT policy (true, so reading is identical to today) and three write
--      policies (INSERT / UPDATE / DELETE) gated on public.can_administer_user_accounts(), the SAME function that already guards
--      user_profile's account fields. That function is NOT recreated here: it already exists (migration 20261009030049).
--   2. NO privilege change. Live already gives `authenticated` only INSERT, SELECT, UPDATE, DELETE on this table and `anon`
--      nothing (migration 20261126030851 revoked TRUNCATE, REFERENCES and TRIGGER), so there is nothing left to revoke.
--
-- WHAT A REFUSED WRITE LOOKS LIKE. PostgreSQL treats the two kinds differently: an INSERT that fails the policy RAISES 42501
-- ("new row violates row-level security policy"); an UPDATE or DELETE that fails it matches ZERO rows and raises nothing. The
-- proof asserts both, and that the table is unchanged afterwards.
--
-- DELIBERATELY NOT CHANGED: reading. Every signed-in login can still read every row. Narrowing reads for home-limited seats
-- (a login sees only its own rows) is the separate, later resident-read PR; closing writes first is its precondition.
--
-- DOES NOT touch any row: there is no INSERT / UPDATE / DELETE against the table in this file (a test pins it).

alter table public.user_facility_access enable row level security;

drop policy if exists authenticated_all on public.user_facility_access;
drop policy if exists user_facility_access_read on public.user_facility_access;
drop policy if exists user_facility_access_insert on public.user_facility_access;
drop policy if exists user_facility_access_update on public.user_facility_access;
drop policy if exists user_facility_access_delete on public.user_facility_access;

create policy user_facility_access_read on public.user_facility_access
  for select to authenticated using (true);

create policy user_facility_access_insert on public.user_facility_access
  for insert to authenticated with check (public.can_administer_user_accounts());

create policy user_facility_access_update on public.user_facility_access
  for update to authenticated
  using (public.can_administer_user_accounts())
  with check (public.can_administer_user_accounts());

create policy user_facility_access_delete on public.user_facility_access
  for delete to authenticated using (public.can_administer_user_accounts());
