-- Overseer portal, migration 7: the overseer lock fails CLOSED.
--
-- WHY: public.overseer_lock_applies() (migration 3) answered "is this login an Administrator Overseer?" through
-- public.overseer__role(), which reads only the login's EARLIEST functional_assignment row, and only while user_profile.is_active is
-- true. So the lock switched OFF, and every restrictive overseer policy let the login through, in two cases:
--   - an overseer whose profile is inactive (overseer__role() returns nothing for an inactive login);
--   - an overseer who also has an OLDER row for another role (overseer__role() returns that other role).
-- A rolled-back run on live (2026-12-03) showed both cases reading every resident and every invoice.
--
-- WHAT IT DOES: replaces ONLY the body of public.overseer_lock_applies(). It is now true when the signed-in login has ANY
-- functional_assignment row whose role is home_overseer: any row, in any order, active login or not. Every restrictive overseer policy
-- and the billing_profile_operational view call this one function, so they all follow. Nothing else changes: overseer__role(),
-- overseer__is_overseer() and the "her homes" helpers (overseer__my_homes, overseer__home_ok) are untouched (owner decision, option 2).
-- An inactive overseer, or one with an older second role row, is therefore locked: she reads no resident row and no invoice, and nothing
-- outside her own homes. The home helpers still read her user_facility_access rows, so she can still read HER OWN homes' rooms, beds,
-- facility, care_home and facility_document rows (deactivating a login does not remove its user_facility_access rows). Accepted by the owner.
--
-- TRADE-OFF (owner decision, Troy, 2026-12-03): ANY login holding ANY home_overseer row is locked, even if its primary role is
-- executive or administrator. On 2026-12-03 no live login had a home_overseer row, so no current seat changes on day one.
-- Matching is by email (lower(functional_assignment.user_email) = lower(user_profile.email)), the same join the existing helpers use.
--
-- GRANTS: create or replace keeps the existing grants; they are restated below so the file stands on its own.
-- ORDER: apply after migrations 1-6 (20261203040000 ... 20261203155000); it replaces a function migration 3 creates.
--        Stamped 155500 so it sorts before every 20261203 16xxxx file in the open overseer PRs (none of them calls overseer_lock_applies()).
-- ROLLBACK: supabase/rollbacks/20261203155500_rollback_overseer_lock_fail_closed.sql (restores the migration 3 body).
-- PROOF: supabase/tests/overseer_portal/assemble_lock_fail_closed_proof.sh (one rolled-back batch; checks in 10a / 10b).

create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;

revoke all on function public.overseer_lock_applies() from public, anon;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
