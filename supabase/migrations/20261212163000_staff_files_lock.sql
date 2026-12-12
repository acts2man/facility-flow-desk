-- Staff files lock: staff documents stop being open to every signed-in login. (DRAFT, pending owner approval; not live until merged.)
--
-- THE FINDING (read on live 2026-12-12):
--   * public.care_home_file holds 167 rows and ALL 167 are staff documents (primary_entity_type = 'staff': CPR cards, health screenings,
--     fingerprints, ID, background checks, training certificates, time cards). Its only permissive policy is authenticated_all
--     (FOR ALL, true / true), so any signed-in login, a caregiver or a placement agent included, could read, change and delete every row.
--   * The files are in the storage bucket care-home-files. Its object policy app_buckets_all gives any signed-in login list, download,
--     upload, replace and delete on every object.
--   * The bucket is PUBLIC, so anyone holding an object's URL can open it with no login. THIS MIGRATION DOES NOT CHANGE THAT (see below).
--   * An Administrator Overseer is already locked out of both (care_home_file_overseer_lock and overseer_can_read_object); not touched.
--
-- WHAT THIS ADDS (one restrictive policy on each of two tables, plus three small functions; nothing is dropped or loosened):
--   1. public.staff_files_role_allowed(role, platform_role, tab_access): the ONE list of who may use staff files. No table access.
--   2. public.can_use_staff_files(): asks that list about the signed-in login (active login only).
--   3. public.is_staff_file_object(name): true when the first folder of a bucket path is a staff member (staff.id) or is recorded as a
--      staff folder in care_home_file. The bucket also holds care-home to-do / checklist uploads and Tasks "possible correction" copies in
--      OTHER folders; those are NOT staff files and stay exactly as open as they are today.
--   4. care_home_file_staff_lock (RESTRICTIVE, FOR ALL, authenticated): a staff row is visible / writable only to can_use_staff_files().
--   5. care_home_files_staff_folder_lock (RESTRICTIVE, FOR ALL, authenticated, on storage.objects): an object in a staff folder of
--      care-home-files is listable / readable / writable only to can_use_staff_files().
--
-- WHO KEEPS ACCESS (owner rule: "if unsure about a role, KEEP its access"): primary functional role app_manager, executive_director,
-- office_manager, compliance_manager (Team Lead), home_director, accounting_manager, resident_services_coordinator, it_department; a platform
-- admin; and any login holding the Workforce tab grant ("Workforce" or "Workforce:staff-directory"), because that grant is what opens
-- /staff/:id, the only screen that shows staff files. The first five are the seats the screen reaches today; the last three are the seats that
-- already hold the staff SSN / sensitive-document gates (_can_access_ssn(), _can_access_sensitive_docs()). Nothing from the merged Team Lead /
-- Home Director decisions (#1454, #1455, #1457: SSN view and input, full notes, SS Card / Cheema / W-9 with the PIN) is read from care_home_file,
-- and none of it changes: those documents live in other tables and buckets.
-- WHO LOSES ACCESS: placement_agent, caregiver, care_home_staff, care_home_admin, home_admin, and any role not listed above. None of them has
-- a screen that shows staff files. An overseer keeps being refused by her own lock.
--
-- WHAT THIS DOES NOT DO (reported, not hidden):
--   * It does NOT make care-home-files private. Public links to the 170 objects in staff folders still open for anyone who holds the link.
--     What changes: nobody outside the list above can any longer READ care_home_file.file_url (the only place those links are stored) or
--     list the bucket, so the links can no longer be discovered by a signed-in login. A link that was already copied elsewhere still works.
--     Closing that needs the files copied to a private bucket (a copy step, like the Cheema / SS Card move) and the screen to sign links: a
--     separate, owner-approved step.
--   * overseer_can_read_object / overseer_can_add_object / overseer_can_change_object are NOT redefined (byte-identical; the proof checks md5).
--   * No file, row, bucket setting, grant or existing policy is changed. The 102 non-staff objects in care-home-files keep their behaviour.
--   * service_role (edge functions, scheduled jobs) and the table owner bypass row security, so cpr renewal sync and the nightly jobs are unaffected.
--
-- Rollback: supabase/rollbacks/20261212163000_rollback_staff_files_lock.sql
-- Proof:    supabase/tests/staff_files_lock/ (assemble.sh builds rolled-back live batches; PROOF_RESULT.txt)

-- ── 1. the one list ────────────────────────────────────────────────────────────
create or replace function public.staff_files_role_allowed(p_primary_role text, p_platform_role text, p_tab_access jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(p_platform_role = 'admin', false)
      or coalesce(p_primary_role = any (array[
           'app_manager',
           'executive_director',
           'office_manager',
           'compliance_manager',
           'home_director',
           'accounting_manager',
           'resident_services_coordinator',
           'it_department'
         ]::text[]), false)
      or coalesce(p_tab_access, '[]'::jsonb) ?| array['Workforce', 'Workforce:staff-directory']::text[];
$$;

revoke all on function public.staff_files_role_allowed(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.staff_files_role_allowed(text, text, jsonb) to service_role;

comment on function public.staff_files_role_allowed(text, text, jsonb) is
  'The one list of who may use staff files (care_home_file staff rows + staff folders of the care-home-files bucket). Internal: called only by can_use_staff_files(). Primary role only; additional roles never widen it.';

-- ── 2. the signed-in login ─────────────────────────────────────────────────────
create or replace function public.can_use_staff_files()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and public.staff_files_role_allowed(public.normalize_role(nullif(fa.assigned_role, '')), up.role, up.tab_access)
  );
$$;

revoke all on function public.can_use_staff_files() from public, anon;
grant execute on function public.can_use_staff_files() to authenticated, service_role;

comment on function public.can_use_staff_files() is
  'True for an active login that may use staff files. SQL twin of the staff-file seats; keep staff_files_role_allowed() and src/lib/__tests__/staffFilesLock.test.js in step.';

-- ── 3. is this bucket path a staff folder? ─────────────────────────────────────
create or replace function public.is_staff_file_object(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select split_part(coalesce(p_name, ''), '/', 1) <> ''
     and (
       exists (select 1 from public.staff s where s.id::text = split_part(p_name, '/', 1))
       or exists (select 1 from public.care_home_file f
                   where f.primary_entity_type = 'staff'
                     and f.primary_entity_id = split_part(p_name, '/', 1))
     );
$$;

revoke all on function public.is_staff_file_object(text) from public, anon;
grant execute on function public.is_staff_file_object(text) to authenticated, service_role;

comment on function public.is_staff_file_object(text) is
  'True when the first folder of a care-home-files path is a staff member (or a folder care_home_file records as staff). Everything else in the bucket is not a staff file.';

-- ── 4. the table ───────────────────────────────────────────────────────────────
drop policy if exists care_home_file_staff_lock on public.care_home_file;
create policy care_home_file_staff_lock on public.care_home_file
  as restrictive
  for all
  to authenticated
  using (primary_entity_type is distinct from 'staff' or (select public.can_use_staff_files()))
  with check (primary_entity_type is distinct from 'staff' or (select public.can_use_staff_files()));

comment on policy care_home_file_staff_lock on public.care_home_file is
  'Staff document rows are visible and writable only to can_use_staff_files(). Added 2026-12-12; authenticated_all and care_home_file_overseer_lock are unchanged.';

-- ── 5. the bucket (object policy) ──────────────────────────────────────────────
drop policy if exists care_home_files_staff_folder_lock on storage.objects;
create policy care_home_files_staff_folder_lock on storage.objects
  as restrictive
  for all
  to authenticated
  using (bucket_id <> 'care-home-files' or not public.is_staff_file_object(name) or (select public.can_use_staff_files()))
  with check (bucket_id <> 'care-home-files' or not public.is_staff_file_object(name) or (select public.can_use_staff_files()));

notify pgrst, 'reload schema';
