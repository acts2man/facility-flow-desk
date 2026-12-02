-- Medication RBAC (PR C): lock public.medication and public.medication_log. DRAFT, pending owner approval; not live until merged.
--
-- BEFORE: each table had ONE policy, authenticated_all (FOR ALL, USING true, WITH CHECK true), plus DELETE/INSERT/SELECT/UPDATE
-- granted to authenticated. Any signed-in login could read, change and delete every resident's medications and administration log.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B). "Held" roles = a login's primary functional role plus its additional_roles, counting
-- ONLY the tokens listed here (exact match, no legacy tokens, no normalisation). The login must be active (user_profile.is_active).
--   VIEW AND EDIT (read, insert, update, never delete):
--     executive_director, app_manager, home_director, compliance_manager (Team Lead), resident_services_coordinator, office_manager,
--     and a platform admin (user_profile.role = 'admin') who has NO functional role.
--     Administrator Overseer (home_overseer, PRIMARY role only): read, insert, update, but ONLY for a resident with an active assignment
--     in one of her own homes (public.overseer_can_access_resident, migration 2 of the overseer portal). Same rule as migrations 2 and 3.
--   VIEW ONLY (read; no insert, no update, no delete): home_admin, caregiver.
--   NO ACCESS: everyone else (placement_agent, accounting_manager unless it also holds a listed role, it_department, any login with no
--     functional role, an inactive login, anon). A login holding several roles gets the HIGHEST level among the listed ones.
--   NOBODY DELETES: there is no DELETE policy and DELETE is revoked from authenticated. A medication is stopped by status
--     ('discontinued'). service_role (edge functions such as analyze-med-list) bypasses row security and is not affected.
--   medication_log ties to medication: an insert or update must name a medication that belongs to the SAME resident as the log row.
--   The 1 existing orphan log row is not touched; because its medication does not exist, an UPDATE of it is refused by that tie.
--
-- DEPENDS ON the overseer portal migrations (20261201140500 .. 20261201203000): public.overseer_can_access_resident(text), the
-- restrictive policy overseer_home_lock on both tables (ANDed with the policies below), and the MAR audit triggers. It must be applied AFTER
-- them, and refuses to run otherwise (precondition below). It does not edit any of those files.
-- The MAR audit triggers (trg_medication_audit_write, trg_medication_log_audit_write) are not touched; deletes can no longer reach them
-- from a signed-in login.
--
-- ROLLBACK: supabase/rollbacks/20261204000000_rollback_medication_rbac_policies.sql
-- PROOF: scripts/verify-medication-rbac-sql.sh (throwaway cluster) and supabase/tests/medication_rbac/ (rolled-back live batch).

do $pre$
begin
  if to_regprocedure('public.overseer_can_access_resident(text)') is null then
    raise exception 'medication RBAC needs the overseer portal migrations first (public.overseer_can_access_resident(text) is missing)';
  end if;
  if to_regclass('public.medication') is null or to_regclass('public.medication_log') is null then
    raise exception 'public.medication / public.medication_log not found';
  end if;
end $pre$;

-- ── 1. one question, asked by every policy: what level does this login have? ──
-- Returns 'edit', 'view' or NULL. SECURITY DEFINER because user_profile / functional_assignment are not readable by every login the same
-- way; it reads auth.uid() only, so a caller cannot ask about anyone else.
create or replace function public.medication_access_level() returns text
language sql stable security definer set search_path = public as $$
  with me as (
    select up.email, up.role
    from public.user_profile up
    where up.id = auth.uid() and coalesce(up.is_active, false)
    limit 1
  ), fa as (
    select f.assigned_role, f.additional_roles
    from me join public.functional_assignment f on lower(f.user_email) = lower(me.email)
  ), held as (
    select assigned_role as r from fa where assigned_role is not null
    union
    select ar from fa, jsonb_array_elements_text(
      case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar
  )
  select case
    when exists (select 1 from held where r = any (array['executive_director', 'app_manager', 'home_director', 'compliance_manager',
                                                          'resident_services_coordinator', 'office_manager'])) then 'edit'
    when exists (select 1 from me) and not exists (select 1 from fa where assigned_role is not null)
         and (select role from me) = 'admin' then 'edit'
    when exists (select 1 from held where r = any (array['home_admin', 'caregiver'])) then 'view'
  end
$$;
revoke all on function public.medication_access_level() from public;
revoke all on function public.medication_access_level() from anon;
grant execute on function public.medication_access_level() to authenticated, service_role;

-- ── 2. replace the open policy with one policy per command (no DELETE policy) ──
drop policy if exists authenticated_all on public.medication;
drop policy if exists authenticated_all on public.medication_log;

drop policy if exists medication_select on public.medication;
create policy medication_select on public.medication for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_insert on public.medication;
create policy medication_insert on public.medication for insert to authenticated
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_update on public.medication;
create policy medication_update on public.medication for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_select on public.medication_log;
create policy medication_log_select on public.medication_log for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_insert on public.medication_log;
create policy medication_log_insert on public.medication_log for insert to authenticated
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

drop policy if exists medication_log_update on public.medication_log;
create policy medication_log_update on public.medication_log for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

-- ── 3. nobody deletes: the privilege goes too, so the refusal does not depend on a policy being absent ──
revoke delete on public.medication from authenticated;
revoke delete on public.medication_log from authenticated;

notify pgrst, 'reload schema';
