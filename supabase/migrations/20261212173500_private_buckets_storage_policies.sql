-- Private buckets, PR A (policies half): who may list / open / add / change files in four buckets that are still PUBLIC.
--   communication-attachments, care-home-files, resident-photos, discharge-paperwork
--
-- THIS MIGRATION DOES NOT MAKE ANY BUCKET PRIVATE. storage.buckets is not touched. A public bucket's links ignore these policies, so
-- every stored link keeps opening exactly as today. What changes is the signed-in (Storage API) side: today policy app_buckets_all lets
-- ANY signed-in login list, open, replace and delete every file in care-home-files, discharge-paperwork and resident-photos, and
-- comm_attachments_auth_all does the same for communication-attachments. After this, each bucket has one policy per command limited to
-- the seats that have a screen using it. The bucket flip is a separate migration per bucket (PR B), merged only after these policies
-- have been proved with real roles and the screens in PR A are live.
--
-- LIVE FACTS (read 2026-12-12). Files: care-home-files 272, communication-attachments 1,502, resident-photos 195, discharge-paperwork 6.
-- Policy app_buckets_all lists exactly: resident-documents, care-home-files, discharge-paperwork, care-home-activity, resident-photos,
-- resident-consent, facility-images, facility-documents, ivr-audio, call-recordings (this file fails loudly if that moved). 16 active
-- logins. The restrictive overseer policies (overseer_files_lock_*) are NOT changed and still apply on top of everything below.
--
-- WHO CAN DO WHAT AFTER (every rule is a SQL twin of a screen, derived from canAccess() in src/lib/permissions.js on 2026-12-12)
--   resident-photos
--     READ   active login whose PRIMARY role is one of: executive_director, app_manager, office_manager, compliance_manager,
--            accounting_manager, resident_services_coordinator, placement_agent, caregiver (incl. care_home_staff), home_admin
--            (incl. care_home_admin), home_overseer (her read stays limited to residents in her homes by the unchanged overseer lock);
--            or the tab token "Residents". These are exactly the seats whose routes include /residents, /residents/:id, /occupancy.
--     WRITE  (add / replace / delete) the same list WITHOUT home_overseer (she never uploads a photo; the overseer lock refuses her anyway).
--            The "Change Photo" button has no role check on screen, so every seat that can open a resident keeps it.
--   discharge-paperwork (6 files; the move-in email and the wrap packet read it with the service key, which ignores policies)
--     READ + WRITE  public.can_open_resident_records() (compliance_manager, executive_director, office_manager, app_manager,
--            accounting_manager, resident_services_coordinator, placement_agent, tab "Residents"). The activation wizard (the only uploader)
--            is open to a subset of these. Overseers: still never (overseer lock). Home directors / caregivers / IT: no.
--   communication-attachments (inbound files are written by resend-inbound with the service key; the thread view reads through
--            get-communication-attachment-url with the service key; only the composers upload with a login)
--     READ + WRITE  active login whose primary role is one of the seats whose routes include /communications: executive_director,
--            app_manager, office_manager, compliance_manager, accounting_manager, resident_services_coordinator, placement_agent,
--            it_department; or tab token "Communications". An overseer, home director, caregiver: no (the overseer previously could
--            read it: the lock's "else true" fell through to comm_attachments_auth_all).
--   care-home-files (staff documents + the OLDER task attachments + correction copies)
--     STAFF DOCUMENT (an object a care_home_file row points at, or whose first folder is a staff id):
--            READ   public.can_read_people_admin_data() (executive_director, app_manager, office_manager, compliance_manager), the same
--                   four seats that can open /staff/:id and /care-home/:slug.
--     ANY OTHER OBJECT (older task attachments <task id>/..., correction copies <random uuid>/..., 106 of 272 files today):
--            READ   any active login. These are visible to whoever is a party to the task, and a correction copy is written to a folder that
--                   is not the task's id (the live RPC error_correction_attachments only checks the URL shape), so no folder rule can find
--                   its readers. Narrowing this would break tasks. The overseer lock still refuses an overseer.
--     WRITE  (add) people_admin seats, or the Operations seat that confirms corrections (can_close_error_found()), or any login adding a
--            file under the folder of a task it can see (task_attachment_can_add: the old fallback path of task uploads).
--            (replace / delete) people_admin seats only.
--
-- NOT CLOSED HERE, BY DESIGN: a signed-in login still reads any resident photo (every resident-facing seat needs avatars), and any active
-- login still reads a non-staff-document object of care-home-files. Both are named above so nobody has to discover them.
--
-- WHAT CHANGES FOR WHOM TODAY (measured on live 2026-12-12 against the 16 active logins): see supabase/tests/private_buckets/PROOF_RESULT.txt.
--
-- DEPLOY ORDER: this migration before the PR B flips. It is safe at any time: it only narrows who may use the Storage API. Rollback:
-- supabase/rollbacks/20261212173500_rollback_private_buckets_storage_policies.sql

-- 1. Gates. SECURITY DEFINER so they can read user_profile / functional_assignment whatever the caller's own row security allows;
--    they read auth.uid() only, take no role or user argument, and are executable by signed-in logins only.
create or replace function public.storage_is_active_login()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false));
$$;

create or replace function public.storage_can_read_resident_photos()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.batch_c_seat(
    array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager',
          'resident_services_coordinator','placement_agent','caregiver','home_admin','home_overseer'],
    array['Residents']);
$$;

create or replace function public.storage_can_write_resident_photos()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.batch_c_seat(
    array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager',
          'resident_services_coordinator','placement_agent','caregiver','home_admin'],
    array['Residents']);
$$;

create or replace function public.storage_can_use_communications()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.batch_c_seat(
    array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager',
          'resident_services_coordinator','placement_agent','it_department'],
    array['Communications']);
$$;

-- Is this care-home-files object a staff document? True when a care_home_file row points at it, or its first folder is a staff id
-- (4 objects today have no row yet). Definer: it must see care_home_file and staff whatever the caller's row security.
create or replace function public.storage_is_staff_document(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(p_name, '') <> '' and (
    exists (select 1 from public.care_home_file c where c.storage_path = p_name)
    or exists (select 1 from public.staff s where s.id::text = split_part(p_name, '/', 1))
  );
$$;

create or replace function public.storage_can_read_care_home_file(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_is_active_login()
     and (not public.storage_is_staff_document(p_name) or public.can_read_people_admin_data());
$$;

create or replace function public.storage_can_add_care_home_file(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.can_read_people_admin_data() or public.can_close_error_found();
$$;

do $g$
declare f text;
begin
  foreach f in array array[
    'storage_is_active_login()', 'storage_can_read_resident_photos()', 'storage_can_write_resident_photos()',
    'storage_can_use_communications()', 'storage_is_staff_document(text)', 'storage_can_read_care_home_file(text)',
    'storage_can_add_care_home_file(text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $g$;

-- Literal copies of the revokes above for the definer-grant guard (scripts/lint-definer-grants.mjs).
revoke all on function public.storage_is_active_login() from public, anon;
revoke all on function public.storage_can_read_resident_photos() from public, anon;
revoke all on function public.storage_can_write_resident_photos() from public, anon;
revoke all on function public.storage_can_use_communications() from public, anon;
revoke all on function public.storage_is_staff_document(text) from public, anon;
revoke all on function public.storage_can_read_care_home_file(text) from public, anon;
revoke all on function public.storage_can_add_care_home_file(text) from public, anon;

-- 2. app_buckets_all without the three buckets (guarded: fail loudly if the policy is not what this file was written against).
do $$
declare
  v_expected text[] := array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings'];
  v_qual text; v_check text; v_found text[];
begin
  select pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) into v_qual, v_check
    from pg_policy p where p.polrelid = 'storage.objects'::regclass and p.polname = 'app_buckets_all';
  if v_qual is null then raise exception 'app_buckets_all not found; refusing to guess'; end if;
  select array_agg(m[1] order by m[1]) into v_found from regexp_matches(v_qual, '''([a-z-]+)''::text', 'g') m;
  if v_found is distinct from (select array_agg(x order by x) from unnest(v_expected) x) then
    raise exception 'app_buckets_all lists % but this migration expects %; review before applying', v_found, v_expected;
  end if;
  if v_check is distinct from v_qual then raise exception 'app_buckets_all USING and WITH CHECK differ; review before applying'; end if;
end $$;

alter policy app_buckets_all on storage.objects
  using (bucket_id = any (array['resident-documents','care-home-activity','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-activity','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']));

-- 3. comm_attachments_auth_all (any signed-in login, all commands) is replaced by the per-command policies below.
do $$
declare v_qual text;
begin
  select pg_get_expr(p.polqual, p.polrelid) into v_qual from pg_policy p
   where p.polrelid = 'storage.objects'::regclass and p.polname = 'comm_attachments_auth_all';
  if v_qual is null then raise exception 'comm_attachments_auth_all not found; refusing to guess'; end if;
  if v_qual not like '%communication-attachments%' then raise exception 'comm_attachments_auth_all is not about communication-attachments: %', v_qual; end if;
end $$;
drop policy comm_attachments_auth_all on storage.objects;

-- 4. One policy per command per bucket, authenticated only. (anon has no policy on any of these buckets.)
-- resident-photos
drop policy if exists private_buckets_resident_photos_select on storage.objects;
drop policy if exists private_buckets_resident_photos_insert on storage.objects;
drop policy if exists private_buckets_resident_photos_update on storage.objects;
drop policy if exists private_buckets_resident_photos_delete on storage.objects;
create policy private_buckets_resident_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'resident-photos' and (select public.storage_can_read_resident_photos()));
create policy private_buckets_resident_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'resident-photos' and (select public.storage_can_write_resident_photos()));
create policy private_buckets_resident_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'resident-photos' and (select public.storage_can_write_resident_photos()))
  with check (bucket_id = 'resident-photos' and (select public.storage_can_write_resident_photos()));
create policy private_buckets_resident_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'resident-photos' and (select public.storage_can_write_resident_photos()));

-- discharge-paperwork
drop policy if exists private_buckets_discharge_paperwork_select on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_insert on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_update on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_delete on storage.objects;
create policy private_buckets_discharge_paperwork_select on storage.objects for select to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));
create policy private_buckets_discharge_paperwork_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));
create policy private_buckets_discharge_paperwork_update on storage.objects for update to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()))
  with check (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));
create policy private_buckets_discharge_paperwork_delete on storage.objects for delete to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));

-- communication-attachments
drop policy if exists private_buckets_comm_attachments_select on storage.objects;
drop policy if exists private_buckets_comm_attachments_insert on storage.objects;
drop policy if exists private_buckets_comm_attachments_update on storage.objects;
drop policy if exists private_buckets_comm_attachments_delete on storage.objects;
create policy private_buckets_comm_attachments_select on storage.objects for select to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));
create policy private_buckets_comm_attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));
create policy private_buckets_comm_attachments_update on storage.objects for update to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()))
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));
create policy private_buckets_comm_attachments_delete on storage.objects for delete to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));

-- care-home-files
drop policy if exists private_buckets_care_home_files_select on storage.objects;
drop policy if exists private_buckets_care_home_files_insert on storage.objects;
drop policy if exists private_buckets_care_home_files_update on storage.objects;
drop policy if exists private_buckets_care_home_files_delete on storage.objects;
create policy private_buckets_care_home_files_select on storage.objects for select to authenticated
  using (bucket_id = 'care-home-files' and (select public.storage_can_read_care_home_file(name)));
create policy private_buckets_care_home_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'care-home-files'
    and ((select public.storage_can_add_care_home_file(name)) or public.task_attachment_can_add(name)));
create policy private_buckets_care_home_files_update on storage.objects for update to authenticated
  using (bucket_id = 'care-home-files' and (select public.can_read_people_admin_data()))
  with check (bucket_id = 'care-home-files' and (select public.can_read_people_admin_data()));
create policy private_buckets_care_home_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'care-home-files' and (select public.can_read_people_admin_data()));

notify pgrst, 'reload schema';
