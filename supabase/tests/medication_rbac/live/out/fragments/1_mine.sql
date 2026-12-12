-- Medication RBAC (PR C): lock public.medication and public.medication_log. DRAFT, pending owner approval; not live until merged.
--
-- BEFORE: each table had ONE policy, authenticated_all (FOR ALL, USING true, WITH CHECK true), plus DELETE/INSERT/SELECT/UPDATE
-- granted to authenticated. Any signed-in login could read, change and delete every resident's medications and administration log.
--
-- WHO CAN DO WHAT (CLAUDE.md section 0B). Owner decisions 2026-12-02 / 2026-12-03.
-- "Held" roles = a login's primary functional role plus its additional_roles, exact token match, no legacy tokens, no normalisation
-- (care_home_staff / care_home_admin / care_home_director get NO access). The login must be active (user_profile.is_active).
--
--   READ medication and medication_log (NOT limited by home, as before):
--     any login that holds an EDIT role (below) or home_admin or caregiver; an Administrator Overseer reads only residents of her own homes
--     (the overseer portal's restrictive policy and public.overseer_can_access_resident). Everyone else: nothing.
--
--   EDIT = executive_director, app_manager, home_director, compliance_manager (Team Lead), resident_services_coordinator, office_manager
--     (primary or additional role), and a platform admin (user_profile.role = 'admin') with NO functional role (the app treats that login as App Manager):
--     insert and update medications and logs, and DELETE (see below).
--   ADMINISTRATOR OVERSEER (home_overseer, primary role only): insert / update medications and logs, only for a resident of her own homes
--     (same rule as migrations 2 and 3 of the overseer portal). She never deletes.
--   HOME ADMIN (home_admin, PRIMARY role only), only for a resident at one of the login's own homes:
--     insert and update medications ("option B", owner decision 2026-12-03) and insert medication logs. No log update, no delete.
--   CAREGIVER (caregiver, PRIMARY role only), only for a resident at one of the login's own homes and who has not left:
--     insert medication logs. No medication insert or update, no log update, no delete.
--   NO ACCESS: placement_agent, accounting_manager unless it also holds an edit role, it_department, any login with no functional role (except
--     the platform admin above), an inactive login, anon.
--
--   "OWN HOME" is decided the way the screen decides (src/lib/AuthContext.jsx, src/lib/limitedResidentView.js), not by the overseer rule:
--     the login's homes = EVERY user_facility_access row whose user_email equals the login's email (no main-type or active filter);
--     the resident's home = the facility of the resident's active assignment (assignment -> bed -> room), else of the LATEST assignment by
--     start_date. A caregiver may not act for a resident who has left (discharged, voluntary_left, evicted, deceased, archived); a home_admin may,
--     exactly as the screen lets home_admin open a former resident at their home. Email is compared case-insensitively (the screen compares exactly).
--
--   medication_log insert / update must name a medication of the SAME resident; an INSERT also needs that medication to be active
--     (status = 'active' or NULL: the mobile MAR tab treats NULL as active). The 1 existing orphan log row is not touched; its medication does not
--     exist, so an UPDATE of it is refused by that tie.
--
--   DELETE is allowed to the EDIT seats only, with two guards that apply to signed-in logins (current_user authenticated / anon) and not to
--     service_role or the table owner, the same pattern as the repo's guard_* triggers:
--       * a statement-level BEFORE DELETE trigger raises a plain error (42501) for any other login, instead of the silent "0 rows" that row security gives;
--       * a medication that has administration logs cannot be deleted (23001): stop it by setting status to 'discontinued'.
--     The audit trigger records who deleted (it reads auth.uid(); the old row is stored).
--
--   Not changed here: the MAR audit triggers, the overseer portal's restrictive policies, service_role (edge functions such as analyze-med-list
--   bypass row security). Also revoked, as a GUARD: TRUNCATE / REFERENCES / TRIGGER from authenticated and anon on both tables (TRUNCATE skips row
--   security and the delete trigger). Read on live 2026-12-09: authenticated already holds only SELECT, INSERT, UPDATE and DELETE and anon holds nothing,
--   so on live today these revokes change nothing; they keep a future default-privilege grant from reopening the tables.
--
-- DEPENDS ON the overseer portal migrations (PR A, PR B, B2 and the later fixes: 20261203040000 .. 20261203172000, in particular 20261203155500 which makes
-- public.overseer_lock_applies() fail closed): public.overseer_can_access_resident(text),
-- the restrictive policy *_overseer_home_lock on both tables (ANDed with the policies below) and the MAR audit triggers. It must be applied AFTER
-- them, and refuses to run otherwise (precondition below). It does not edit any of those files.
--
-- ROLLBACK: supabase/rollbacks/20261212120200_rollback_medication_rbac_policies.sql
-- PROOF: scripts/verify-medication-rbac-sql.sh (throwaway cluster) and supabase/tests/medication_rbac/ (rolled-back live batch).

do $pre$
begin
  if to_regprocedure('public.overseer_can_access_resident(text)') is null then
    raise exception 'medication RBAC needs the overseer portal migrations first (public.overseer_can_access_resident(text) is missing)';
  end if;
  if to_regclass('public.medication') is null or to_regclass('public.medication_log') is null then
    raise exception 'public.medication / public.medication_log not found';
  end if;
  if to_regclass('public.user_profile') is null or to_regclass('public.functional_assignment') is null or to_regclass('public.user_facility_access') is null
     or to_regclass('public.assignment') is null or to_regclass('public.bed') is null or to_regclass('public.room') is null or to_regclass('public.resident') is null then
    raise exception 'medication RBAC needs user_profile, functional_assignment, user_facility_access, assignment, bed, room and resident';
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

-- ── 2. the screen's home rules, for home_admin and caregiver ──
-- The login's PRIMARY functional role (the screen gates on it; additional roles do not count here), exact token, active login only.
create or replace function public.medication__primary_role() returns text
language sql stable security definer set search_path = public as $$
  select f.assigned_role
  from public.user_profile up
  join public.functional_assignment f on lower(f.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by f.created_at limit 1
$$;
revoke all on function public.medication__primary_role() from public, anon, authenticated;

-- Is this resident at one of the caller's own homes, the way the screen decides it (residentHomeId + allowedFacilityIds).
create or replace function public.medication__resident_home_ok(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with me as (
    select up.email from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false)
  ), mine as (
    select u.facility_id from public.user_facility_access u join me on lower(u.user_email) = lower(me.email) where u.facility_id is not null
  ), a as (
    select rm.facility_id, x.status, x.start_date
    from public.assignment x
    left join public.bed b on b.id = x.bed_id
    left join public.room rm on rm.id = b.room_id
    where x.resident_id = p_resident
  )
  select exists (select 1 from a where a.status = 'active' and a.facility_id in (select facility_id from mine))
      or (not exists (select 1 from a where a.status = 'active')
          and coalesce((select l.facility_id from (select facility_id from a order by start_date desc nulls last limit 1) l)
                       in (select facility_id from mine), false))
$$;
revoke all on function public.medication__resident_home_ok(uuid) from public, anon, authenticated;

-- A resident who has left: the terminal statuses of RESIDENT_STATUSES in src/lib/residentStatus.js (isInactiveResident).
create or replace function public.medication__resident_left(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.status in ('discharged', 'voluntary_left', 'evicted', 'deceased', 'archived') from public.resident r where r.id = p_resident), false)
$$;
revoke all on function public.medication__resident_left(uuid) from public, anon, authenticated;

-- May the caller INSERT a medication_log row for this resident? Primary role caregiver (not for a resident who has left) or home_admin, own home.
create or replace function public.medication_can_log(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(case public.medication__primary_role()
    when 'home_admin' then public.medication__resident_home_ok(p_resident)
    when 'caregiver' then public.medication__resident_home_ok(p_resident) and not public.medication__resident_left(p_resident)
    else false end, false)
$$;
revoke all on function public.medication_can_log(uuid) from public;
revoke all on function public.medication_can_log(uuid) from anon;
grant execute on function public.medication_can_log(uuid) to authenticated, service_role;

-- May the caller INSERT or UPDATE a medication row for this resident? Primary role home_admin, own home (option B, owner decision 2026-12-03).
create or replace function public.medication_can_manage(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.medication__primary_role() = 'home_admin' and public.medication__resident_home_ok(p_resident), false)
$$;
revoke all on function public.medication_can_manage(uuid) from public;
revoke all on function public.medication_can_manage(uuid) from anon;
grant execute on function public.medication_can_manage(uuid) to authenticated, service_role;

-- ── 3. replace the open policy with one policy per command ──
drop policy if exists authenticated_all on public.medication;
drop policy if exists authenticated_all on public.medication_log;

drop policy if exists medication_select on public.medication;
create policy medication_select on public.medication for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_insert on public.medication;
create policy medication_insert on public.medication for insert to authenticated
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
              or public.medication_can_manage(resident_id));

drop policy if exists medication_update on public.medication;
create policy medication_update on public.medication for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
         or public.medication_can_manage(resident_id))
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
              or public.medication_can_manage(resident_id));

drop policy if exists medication_delete on public.medication;
create policy medication_delete on public.medication for delete to authenticated
  using ((select public.medication_access_level()) = 'edit');

drop policy if exists medication_log_select on public.medication_log;
create policy medication_log_select on public.medication_log for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_insert on public.medication_log;
create policy medication_log_insert on public.medication_log for insert to authenticated
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
     or public.medication_can_log(resident_id))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id
                  and (m.status = 'active' or m.status is null)));

drop policy if exists medication_log_update on public.medication_log;
create policy medication_log_update on public.medication_log for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

drop policy if exists medication_log_delete on public.medication_log;
create policy medication_log_delete on public.medication_log for delete to authenticated
  using ((select public.medication_access_level()) = 'edit');

-- ── 4. delete guards (signed-in logins only; service_role and the owner pass through) ──
-- (a) a plain, hard error instead of row security's silent "0 rows". A statement-level BEFORE trigger fires once per statement even when row
--     security hides every row, which a row-level trigger would not. The role names are the CRM's own labels (ROLE_LABELS / roleDisplayName in
--     src/lib/permissions.js); src/lib/__tests__/medicationRbac.test.js fails if they drift.
create or replace function public.medication_delete_gate() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and coalesce((select public.medication_access_level()), '') <> 'edit' then
    raise exception 'Only an Executive Director, App Manager, Home Director, Team Lead, Resident Services Coordinator or Office Manager can delete a medication or an administration log. To stop a medication, set its status to Discontinued.'
      using errcode = '42501';
  end if;
  return null;
end $$;
revoke all on function public.medication_delete_gate() from public, anon;

-- (b) a medication that has administration logs is stopped, not deleted.
create or replace function public.medication_delete_block_logs() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and exists (select 1 from public.medication_log l where l.medication_id = old.id) then
    raise exception 'This medication has administration logs, so it cannot be deleted. Set its status to Discontinued to stop it.'
      using errcode = '23001';
  end if;
  return old;
end $$;
revoke all on function public.medication_delete_block_logs() from public, anon;

drop trigger if exists trg_medication_delete_gate on public.medication;
create trigger trg_medication_delete_gate before delete on public.medication
  for each statement execute function public.medication_delete_gate();
drop trigger if exists trg_medication_log_delete_gate on public.medication_log;
create trigger trg_medication_log_delete_gate before delete on public.medication_log
  for each statement execute function public.medication_delete_gate();
drop trigger if exists trg_medication_delete_block_logs on public.medication;
create trigger trg_medication_delete_block_logs before delete on public.medication
  for each row execute function public.medication_delete_block_logs();

-- ── 5. table privileges ──
-- Row security still decides every row; these say what a signed-in login may ATTEMPT. TRUNCATE skips row security and the delete triggers,
-- so no client role keeps it. Nothing here widens anything: SELECT/INSERT/UPDATE/DELETE were already granted to authenticated, and the
-- three revoked privileges were already absent on live (2026-12-09): this is a guard, not a change.
revoke all on public.medication from anon;
revoke all on public.medication_log from anon;
revoke truncate, references, trigger on public.medication from authenticated;
revoke truncate, references, trigger on public.medication_log from authenticated;
grant select, insert, update, delete on public.medication to authenticated;
grant select, insert, update, delete on public.medication_log to authenticated;

notify pgrst, 'reload schema';
