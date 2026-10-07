-- Turn row-level security ON for public.timesheet_link and let only the roles
-- that manage caregiver timesheet links read or write it.
--
-- WHY. timesheet_link holds caregiver sign-in tokens (the /t/<token> links).
-- RLS was off and `authenticated` held SELECT/INSERT/UPDATE/DELETE, so ANY
-- signed-in login (a caregiver, a placement agent) could read every token
-- through PostgREST and sign in as any caregiver, or rewrite/revoke links.
-- anon was already revoked in 20261007043130.
--
-- WHO MAY READ AND WRITE (all homes), decided by the owner 2026-10-07:
--   * platform admins: user_profile.role = 'admin'
--   * functional roles: executive_director, app_manager, office_manager,
--     compliance_manager, home_director
--     -- matched on functional_assignment.assigned_role OR any entry of
--        additional_roles, both through normalize_role() (so the legacy
--        'care_home_director' spelling counts as home_director).
--   Both require user_profile.is_active, like is_exec_or_home_director().
--   That list is the same as TIMECARD_APPROVER_ROLES in
--   src/lib/timecardApprovalAccess.js, which owns the reject / re-send screens.
--
-- DELIBERATELY EXCLUDED (see 0 rows): accounting_manager,
-- resident_services_coordinator, it_department, placement_agent, caregiver,
-- and home_admin (to be added later by a separate migration).
--
-- WHAT IS NOT AFFECTED.
--   * service_role (every edge function: timesheet-portal, issue-timesheet-links,
--     send-timesheet-reminders, ...) bypasses RLS.
--   * Every database function that touches this table is SECURITY DEFINER owned
--     by postgres, the table owner, so RLS does not apply to it (not FORCEd):
--     extend_timesheet_links, preview_extend_timesheet_links,
--     _timesheet_link_extend_plan, check_missing/orphaned/mismatched_timesheet_links,
--     drain_timesheet_link_dispatch, tg_timesheet_link_on_schedule_change,
--     alert_on_link_send_failure, resolve_link_send_failure,
--     set_timesheet_link_expiry, enforce_timesheet_link_identity.
--     enforce_timesheet_link_grace is INVOKER but never reads this table.
--   * ON DELETE CASCADE from schedule_assignment runs as the table owner.
--   * No grant changes. anon, service_role and authenticated grants stay as
--     they are; the policy is the new gate.
--
-- ROLLBACK:
--   drop policy if exists timesheet_link_managers_all on public.timesheet_link;
--   alter table public.timesheet_link disable row level security;
--   drop function if exists public.can_manage_timesheet_links();

create or replace function public.can_manage_timesheet_links()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
           select 1 from user_profile up
            where up.id = auth.uid() and up.is_active and up.role = 'admin')
      or exists (
           select 1
             from user_profile up
             join functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.id = auth.uid()
              and up.is_active
              and (
                normalize_role(fa.assigned_role) = any (array[
                  'executive_director','app_manager','office_manager',
                  'compliance_manager','home_director'])
                or exists (
                  select 1
                    from jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
                   where normalize_role(ar) = any (array[
                     'executive_director','app_manager','office_manager',
                     'compliance_manager','home_director'])
                )
              )
         );
$$;

revoke all on function public.can_manage_timesheet_links() from public, anon;
grant execute on function public.can_manage_timesheet_links() to authenticated;

alter table public.timesheet_link enable row level security;

create policy timesheet_link_managers_all
  on public.timesheet_link
  for all
  to authenticated
  using ((select public.can_manage_timesheet_links()))
  with check ((select public.can_manage_timesheet_links()));
