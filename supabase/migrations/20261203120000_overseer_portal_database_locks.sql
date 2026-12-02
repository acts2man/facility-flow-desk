-- Overseer portal, migration 3: database locks. Until now the Administrator Overseer's limits were screen-only.
--
-- WHAT IT DOES: adds ONE RESTRICTIVE policy per table below. A restrictive policy is ANDed with the policies already there, and it is
-- written so that it is TRUE for every login that is not an Administrator Overseer. So every other role keeps exactly what it has.
-- An Administrator Overseer (primary functional role home_overseer) can then reach only rows of residents who have an active
-- assignment in her own homes, only rooms and beds of her own homes, and no invoices at all.
--
-- TABLES: care_home_file (staff rows only), billing_profile_operational (view), resident, resident_note, assignment, medication, medication_log, resident_document, resident_alert,
--         resident_health_flag, resident_hold_event, resident_billing_flag, insurance_policy, bed, room, accounting_invoice.
-- NOT LOCKED HERE (listed so nobody assumes): facility, facility_document, the private storage bucket for resident documents (separate policies), and any table not listed.
-- WHO ELSE READS THESE TABLES: anon has no privilege on them. The edge functions that touch them use the service-role key, which
--   bypasses row security. So only signed-in logins are affected, and only overseers change.
-- ROLLBACK: supabase/rollbacks/20261203120000_rollback_overseer_portal_database_locks.sql drops the 14 policies and the 3 helpers.
-- PROOF: supabase/tests/overseer_portal/02_locks_rollback_test.sql (before/after counts for 12 seats, plus two overseers).

-- Granted wrappers: a policy expression runs with the CALLER's privileges, so it can only call functions the caller may execute.
create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__is_overseer() $$;

create or replace function public.overseer_home_facility_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__home_ok(p_facility) $$;

create or replace function public.overseer_home_room_ok(p_room uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.room rm where rm.id = p_room and public.overseer__home_ok(rm.facility_id))
$$;

do $grants$
declare f text;
begin
  foreach f in array array['overseer_lock_applies()', 'overseer_home_facility_ok(uuid)', 'overseer_home_room_ok(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $grants$;

-- The same revokes written out function by function (the loop above does the same work; these literal lines are what the
-- definer-grant guard reads).
revoke all on function public.overseer_lock_applies() from public, anon;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
revoke all on function public.overseer_home_facility_ok(uuid) from public, anon;
grant execute on function public.overseer_home_facility_ok(uuid) to authenticated, service_role;
revoke all on function public.overseer_home_room_ok(uuid) from public, anon;
grant execute on function public.overseer_home_room_ok(uuid) to authenticated, service_role;


-- Tables keyed by resident_id (uuid): the row is visible only if the caller is not an overseer, or the resident is in her homes.
do $lock$
declare t text;
begin
  foreach t in array array['resident_note', 'assignment', 'medication', 'medication_log', 'resident_document', 'resident_alert',
                           'resident_health_flag', 'resident_hold_event', 'resident_billing_flag', 'insurance_policy'] loop
    execute format('drop policy if exists %I on public.%I', t || '_overseer_home_lock', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated '
      'using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text)) '
      'with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text))',
      t || '_overseer_home_lock', t);
  end loop;
end $lock$;

drop policy if exists resident_overseer_home_lock on public.resident;
create policy resident_overseer_home_lock on public.resident as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(id::text))
  with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(id::text));

drop policy if exists room_overseer_home_lock on public.room;
create policy room_overseer_home_lock on public.room as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id))
  with check (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id));

drop policy if exists bed_overseer_home_lock on public.bed;
create policy bed_overseer_home_lock on public.bed as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_room_ok(room_id))
  with check (not (select public.overseer_lock_applies()) or public.overseer_home_room_ok(room_id));

-- Invoices: an overseer reads none (no overseer screen uses them), and writes none.
-- care_home_file: the 163 staff-document rows (primary_entity_type = 'staff') are hidden from, and cannot be written by, an overseer
-- (owner decision 2026-12-02, Option 1). Every other row type is unchanged, and the policy is TRUE for every login that is not an overseer.
drop policy if exists care_home_file_overseer_lock on public.care_home_file;
create policy care_home_file_overseer_lock on public.care_home_file as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or primary_entity_type is distinct from 'staff')
  with check (not (select public.overseer_lock_applies()) or primary_entity_type is distinct from 'staff');

drop policy if exists accounting_invoice_overseer_lock on public.accounting_invoice;
create policy accounting_invoice_overseer_lock on public.accounting_invoice as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));

-- billing_profile_operational: a nine-column projection (no money) that every signed-in login reads. For an overseer it now returns only
-- residents in her homes. Same columns, same order, same grants; every other login gets every row, as before.
create or replace view public.billing_profile_operational as
  select bp.id, bp.resident_id, bp.status, bp.billing_active, bp.billing_type, bp.start_date, bp.recoup_start_date, bp.recoup_override, bp.is_soft_deleted
  from public.billing_profile bp
  where not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(bp.resident_id::text);

notify pgrst, 'reload schema';
