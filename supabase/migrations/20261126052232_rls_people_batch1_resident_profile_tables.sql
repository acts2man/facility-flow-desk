-- PEOPLE LANE, BATCH 1 (draft). Six resident-profile tables that only the full resident profile and two report pages read.
-- Proof (rolled back, one batch): supabase/tests/rls_people_batch1/01_rollback_test.sql
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/<this stamp>_rollback_rls_people_batch1_resident_profile_tables.sql
--
-- BEFORE: each table carries one policy, `authenticated_all` (true), so any signed-in login, a caregiver included, can read AND change
-- every row. Live rows 2026-11-26: resident_stay 265 (move-in / discharge dates, reasons, notes), resident_income_pathway 5,
-- resident_income_step 39 (income-setup steps and notes), lic602_record 189, lic603_record 176, lic625_record 172 (licensing forms per resident).
--
-- AFTER: one policy per command, all on `can_open_resident_records()` (merged in batch C): primary role compliance_manager,
-- executive_director, office_manager, app_manager, accounting_manager, resident_services_coordinator or placement_agent, or a login holding the
-- "Residents" tab grant. Nobody else reads or writes these tables: caregiver, care_home_staff, care_home_admin, home_admin, home_director, it_department.
--   resident_stay             read only          (written by SECURITY DEFINER discharge / reactivation functions, never by a browser)
--   resident_income_pathway   read only          (written by definer functions)
--   resident_income_step      read + update      (IncomeTab marks a step done)
--   lic602/603/625_record     read + insert + update   (the Compliance tab sections); no delete anywhere
-- Neither `anon` nor PUBLIC holds anything on them (people PR 1; repeated here so this PR stands alone).
--
-- WHY NO CARE-HOME SCREEN BREAKS (traced 2026-11-26, not guessed)
--   * Every consumer is a screen the care-home seats cannot open: IncomeTab (Income tab), StayHistorySection (Assignment History tab) and
--     ComplianceTab (LIC sections) live only in the FULL resident profile; the limited view for caregiver / care_home_* / home_admin
--     (LimitedResidentView, tabs notes, mar, assessments, alerts, tasks, contacts, transportation) imports none of them.
--   * /compliance-reports is open to compliance_manager, office_manager, executive_director, app_manager; /finance-reports to accounting_manager,
--     resident_services_coordinator and those four; every one of these seats is inside can_open_resident_records().
--   * No signed-out page reads them: `anon` held nothing on them in live, and the two public portal functions (pay-portal, timesheet-portal)
--     use the service key and do not touch them. No view reads them. The only caller-rights SQL functions that read the lic tables are
--     generate_compliance_alerts() and sync_compliance_system_alerts(), run by the 14:00 UTC cron job as postgres (unaffected). A signed-in
--     login that called them by hand would now see no licence rows, and sync_compliance_system_alerts() would then auto-resolve every
--     open licence alert; so execute on the three functions is revoked from signed-in callers at the end of this file (finding A below).
-- Not claimed: dynamic SQL inside functions is invisible to the function scan.

drop policy if exists authenticated_all on public.resident_stay;
create policy resident_stay_select on public.resident_stay for select to authenticated using ((select public.can_open_resident_records()));
revoke all on public.resident_stay from public, anon;
revoke insert, update, delete on public.resident_stay from authenticated;

drop policy if exists authenticated_all on public.resident_income_pathway;
create policy resident_income_pathway_select on public.resident_income_pathway for select to authenticated using ((select public.can_open_resident_records()));
revoke all on public.resident_income_pathway from public, anon;
revoke insert, update, delete on public.resident_income_pathway from authenticated;

drop policy if exists authenticated_all on public.resident_income_step;
create policy resident_income_step_select on public.resident_income_step for select to authenticated using ((select public.can_open_resident_records()));
create policy resident_income_step_update on public.resident_income_step for update to authenticated
  using ((select public.can_open_resident_records())) with check ((select public.can_open_resident_records()));
revoke all on public.resident_income_step from public, anon;
revoke insert, delete on public.resident_income_step from authenticated;

do $lic$
declare t text;
begin
  foreach t in array array['lic602_record','lic603_record','lic625_record'] loop
    execute format('drop policy if exists %I on public.%I', t || '_authenticated_all', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_open_resident_records()))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.can_open_resident_records()))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.can_open_resident_records())) with check ((select public.can_open_resident_records()))', t || '_update', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('revoke delete on public.%I from authenticated', t);
  end loop;
end
$lic$;

-- FINDING A (independent review of this PR, 2026-11-27). sync_compliance_system_alerts() is SECURITY INVOKER and was executable by PUBLIC,
-- anon and authenticated. Its first statements auto-resolve every open lic602 / lic603 / lic625 expiry alert for which the CALLER cannot see a
-- matching licence row. Today every signed-in login sees every licence row, so a call resolves nothing; once the six tables are closed above,
-- a login outside the seats sees none, so ONE call by such a login would resolve all of them (263 open on live 2026-11-27, proved in a
-- rolled-back test: 263 -> 0 for a simulated caregiver). refresh_compliance_alerts() runs it, and generate_compliance_alerts() is the
-- other half of the same job, so all three are closed together.
-- Nothing calls them as a signed-in user (checked 2026-11-27): only refresh_compliance_alerts() calls the other two; only the cron job
-- `refresh-compliance-alerts-daily` calls it, as postgres; no client code, repo script, view, policy, default or trigger names them; none
-- of the 47 live edge functions names them; and the API logs show no REST call to any of the three in 72 hours.
-- postgres (owner, the cron job's account) and service_role keep execute; the grant to service_role is already held and is repeated so
-- this file states who may run them. Signed-in logins and signed-out callers can no longer run them.
revoke execute on function public.sync_compliance_system_alerts() from public, anon, authenticated;
revoke execute on function public.generate_compliance_alerts() from public, anon, authenticated;
revoke execute on function public.refresh_compliance_alerts() from public, anon, authenticated;
grant execute on function public.sync_compliance_system_alerts() to service_role;
grant execute on function public.generate_compliance_alerts() to service_role;
grant execute on function public.refresh_compliance_alerts() to service_role;
