-- user_profile and functional_assignment: read and write need an active login that holds a functional role,
-- OR the row is the caller's own (so first login, the "under construction" screen and own-profile edits still work).
-- Existing BEFORE triggers (guard_user_profile_role_email, guard_functional_assignment_role_email, account-field guard)
-- still decide who may change roles, emails and account fields; the restrictive overseer policies are untouched.
-- Who can read: any active role-holder, plus each login its own row. Who can write: the same, subject to those triggers.
-- anon: nothing. Policies altered in place; nothing is dropped.
alter policy authenticated_all on public.user_profile
  using ((select public.can_file_incident_report()) or id = (select auth.uid()))
  with check ((select public.can_file_incident_report()) or id = (select auth.uid()));
alter policy authenticated_all on public.functional_assignment
  using ((select public.can_file_incident_report()) or lower(user_email) = lower(coalesce((select auth.jwt() ->> 'email'), '')))
  with check ((select public.can_file_incident_report()) or lower(user_email) = lower(coalesce((select auth.jwt() ->> 'email'), '')));
