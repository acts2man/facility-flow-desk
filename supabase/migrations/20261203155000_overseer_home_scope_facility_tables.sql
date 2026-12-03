-- Overseer portal, B3 (DRAFT, nothing applied): the Administrator Overseer reaches only HER homes in the home / facility / staff-role tables,
-- cannot write them, and cannot change the destination bed of an assignment.
--
-- WHY: PR B locked the resident tables, rooms, beds, invoices and the file buckets. The live rolled-back probes (2026-12-02, pieces 1 and 7) showed that a
-- signed-in overseer can still, for a home that is NOT hers: read and change the care_home and facility rows, read every login's user_facility_access row
-- and every functional_assignment row (staff and roles), and read the facility-documents bucket; and, with the Residents tab, read other homes' contacts,
-- transportation, LIC 602/603/625 records, stays and move history; and move her own resident into a bed of another home. All of those policies are
-- permissive "authenticated_all" (true) or tab-gated, so only a restrictive policy can narrow them.
--
-- WHAT IT DOES: RESTRICTIVE policies, each written TRUE for every login that is not an Administrator Overseer (public.overseer_lock_applies(), from PR B),
-- so leadership, administrators and every existing role keep exactly what they have.
--   PART 1 (the home / staff tables)
--     care_home, facility, facility_document   read: her homes only. add / change / delete: refused.
--     facility_license, facility_licensing_visit   no access at all (they are already closed by is_facility_licensing_access(); this is a second lock for rows that will arrive).
--     user_facility_access   add / change / delete refused (the table is already gated by can_administer_user_accounts(); reads are NOT changed here).
--     functional_assignment   read: her own row and the rows of staff of her homes' care homes. add / change / delete refused.
--     storage facility-documents bucket   read: only a folder named for one of her homes. (Add / replace / delete were already refused by PR B.)
--   PART 2 (found by the probe; remove this part from the file if the owner does not want it)
--     assignment   an overseer cannot put a resident into, or move one onto, a bed outside her homes, and cannot delete an assignment.
--     resident_contact, resident_transportation, resident_transportation_profile, lic602_record, lic603_record, lic625_record, resident_stay,
--     move_history   the same home lock PR B put on the other resident tables (these were reachable only if she were given the Residents tab).
-- NOT CHANGED: user_facility_access reads; PR B's functions (the fail-closed change to overseer_lock_applies() is a SEPARATE proposal, see the PR).
-- ORDER: apply after PR A, PR B and B2 (it calls functions they create). ROLLBACK: supabase/rollbacks/20261203155000_rollback_overseer_home_scope_facility_tables.sql
-- PROOF: supabase/tests/overseer_portal/09a_b3_before.sql + 09b_b3_after.sql (rolled back, real roles, before/after for the ten non-overseer seats).

-- ── helpers (policy expressions run with the CALLER's rights, so these are granted to signed-in logins) ──
create or replace function public.overseer_home_care_home_ok(p_care_home text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.care_home ch where ch.id::text = p_care_home and public.overseer__home_ok(ch.facility_id))
$$;

create or replace function public.overseer_own_email_ok(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select lower(coalesce(p_email, '')) = lower(coalesce((select up.email from public.user_profile up where up.id = auth.uid()), '~'))
$$;

create or replace function public.overseer_folder_home_ok(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.overseer__home_ok(split_part(p_name, '/', 1)::uuid) else false end
$$;

create or replace function public.overseer_home_bed_ok(p_bed uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.bed b join public.room rm on rm.id = b.room_id where b.id = p_bed and public.overseer__home_ok(rm.facility_id))
$$;

do $grants$
declare f text;
begin
  foreach f in array array['overseer_home_care_home_ok(text)', 'overseer_own_email_ok(text)', 'overseer_folder_home_ok(text)', 'overseer_home_bed_ok(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $grants$;

-- The same revokes written out function by function (the loop above does the same work; these literal lines are what the definer-grant guard reads).
revoke all on function public.overseer_home_care_home_ok(text) from public, anon;
grant execute on function public.overseer_home_care_home_ok(text) to authenticated, service_role;
revoke all on function public.overseer_own_email_ok(text) from public, anon;
grant execute on function public.overseer_own_email_ok(text) to authenticated, service_role;
revoke all on function public.overseer_folder_home_ok(text) from public, anon;
grant execute on function public.overseer_folder_home_ok(text) to authenticated, service_role;
revoke all on function public.overseer_home_bed_ok(uuid) from public, anon;
grant execute on function public.overseer_home_bed_ok(uuid) to authenticated, service_role;

-- ── PART 1 ──────────────────────────────────────────────────────────────────
-- care_home / facility / facility_document: read only her homes; no add, change or delete.
drop policy if exists care_home_overseer_home_lock on public.care_home;
create policy care_home_overseer_home_lock on public.care_home as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id))
  with check (not (select public.overseer_lock_applies()));
drop policy if exists care_home_overseer_no_delete on public.care_home;
create policy care_home_overseer_no_delete on public.care_home as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

drop policy if exists facility_overseer_home_lock on public.facility;
create policy facility_overseer_home_lock on public.facility as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id))
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_overseer_no_delete on public.facility;
create policy facility_overseer_no_delete on public.facility as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

drop policy if exists facility_document_overseer_home_lock on public.facility_document;
create policy facility_document_overseer_home_lock on public.facility_document as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id))
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_document_overseer_no_delete on public.facility_document;
create policy facility_document_overseer_no_delete on public.facility_document as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

-- facility_license / facility_licensing_visit: no access at all for an overseer.
drop policy if exists facility_license_overseer_lock on public.facility_license;
create policy facility_license_overseer_lock on public.facility_license as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_licensing_visit_overseer_lock on public.facility_licensing_visit;
create policy facility_licensing_visit_overseer_lock on public.facility_licensing_visit as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));

-- user_facility_access: writes refused for an overseer (reads untouched).
drop policy if exists user_facility_access_overseer_no_insert on public.user_facility_access;
create policy user_facility_access_overseer_no_insert on public.user_facility_access as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
drop policy if exists user_facility_access_overseer_no_update on public.user_facility_access;
create policy user_facility_access_overseer_no_update on public.user_facility_access as restrictive for update to authenticated
  using (true) with check (not (select public.overseer_lock_applies()));
drop policy if exists user_facility_access_overseer_no_delete on public.user_facility_access;
create policy user_facility_access_overseer_no_delete on public.user_facility_access as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

-- functional_assignment: she reads her own row and the staff rows of her homes' care homes; she writes nothing.
-- (The existing trigger that guards role / email changes is untouched.)
drop policy if exists functional_assignment_overseer_home_lock on public.functional_assignment;
create policy functional_assignment_overseer_home_lock on public.functional_assignment as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies())
         or public.overseer_own_email_ok(user_email)
         or public.overseer_home_care_home_ok(care_home_id::text));
drop policy if exists functional_assignment_overseer_no_insert on public.functional_assignment;
create policy functional_assignment_overseer_no_insert on public.functional_assignment as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
drop policy if exists functional_assignment_overseer_no_update on public.functional_assignment;
create policy functional_assignment_overseer_no_update on public.functional_assignment as restrictive for update to authenticated
  using (true) with check (not (select public.overseer_lock_applies()));
drop policy if exists functional_assignment_overseer_no_delete on public.functional_assignment;
create policy functional_assignment_overseer_no_delete on public.functional_assignment as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

-- facility-documents bucket: an overseer reads only a folder named for one of her homes (folder 1 = the home's id).
drop policy if exists overseer_facility_documents_lock_select on storage.objects;
create policy overseer_facility_documents_lock_select on storage.objects as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or bucket_id <> 'facility-documents' or public.overseer_folder_home_ok(name));

-- ── PART 2 ──────────────────────────────────────────────────────────────────
-- assignment: the bed must be in one of her homes (insert and update); no delete.
drop policy if exists assignment_overseer_bed_insert on public.assignment;
create policy assignment_overseer_bed_insert on public.assignment as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or public.overseer_home_bed_ok(bed_id));
drop policy if exists assignment_overseer_bed_update on public.assignment;
create policy assignment_overseer_bed_update on public.assignment as restrictive for update to authenticated
  using (true) with check (not (select public.overseer_lock_applies()) or public.overseer_home_bed_ok(bed_id));
drop policy if exists assignment_overseer_no_delete on public.assignment;
create policy assignment_overseer_no_delete on public.assignment as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

-- the tables that are open to anyone holding the Residents tab: the same home lock PR B put on the other resident tables.
do $lock$
declare t text;
begin
  foreach t in array array['resident_contact', 'resident_transportation', 'resident_transportation_profile', 'lic602_record', 'lic603_record',
                           'lic625_record', 'resident_stay', 'move_history'] loop
    if to_regclass('public.' || t) is null then raise exception 'B3: table public.% does not exist', t; end if;
    execute format('drop policy if exists %I on public.%I', t || '_overseer_home_lock', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated '
      'using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text)) '
      'with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text))',
      t || '_overseer_home_lock', t);
  end loop;
end $lock$;

notify pgrst, 'reload schema';
