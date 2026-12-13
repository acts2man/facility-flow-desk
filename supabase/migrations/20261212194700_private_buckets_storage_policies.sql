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
--     STAFF DOCUMENT (a first folder that is a staff id, or an object a care_home_file row points at; 170 of 272 files today):
--            READ / ADD / REPLACE / DELETE   public.can_use_staff_files() - THE list of 20261212190400_staff_files_lock (owner decision
--                   2026-12-12): app_manager, executive_director, office_manager, compliance_manager, home_director,
--                   accounting_manager, resident_services_coordinator, it_department, a platform admin, or the Workforce tab grant.
--                   This migration reuses that function and keeps no list of its own (an earlier draft of this file used the four
--                   people_admin seats, which would have taken staff documents away from the five other seats the lock keeps).
--     ANY OTHER OBJECT (older task attachments <task id>/..., correction copies <random uuid>/..., 102 of 272 files today):
--            READ   any active login. These are visible to whoever is a party to the task, and a correction copy is written to a folder that
--                   is not the task's id (the live RPC error_correction_attachments only checks the URL shape), so no folder rule can find
--                   its readers. Narrowing this would break tasks. The overseer lock still refuses an overseer.
--     WRITE  (add) people_admin seats, or the Operations seat that confirms corrections (can_close_error_found()), or any login adding a
--            file under the folder of a task it can see (task_attachment_can_add: the old fallback path of task uploads).
--            (replace / delete) people_admin seats only.
--     HOW IT COMBINES WITH care_home_files_staff_folder_lock (restrictive, FOR ALL, authenticated, from 20261212190400): a restrictive
--            policy is ANDed with every permissive one, so a staff document is reachable only when BOTH say yes. The policies below say yes
--            to exactly the lock's own list, so the lock stays the single decider for staff folders and nothing is narrowed twice.
--
-- HOME DIRECTOR (owner question 2026-12-12): no access to photos, discharge papers or communications, deliberately unchanged. Evidence: the
-- real canAccess() route list for home_director is /, /administrator-certificates, /attendance-alerts, /licensing, /licensing/:id, /links,
-- /reports/birthdays, /staff-data-health, /submit-receipt/:token, /support*, /tasks, /team-hub*, /timecard-approval, /training-dashboard. None
-- renders a resident photo, a discharge document or a communications attachment (no profile_image_url / bucket name in those pages or in
-- HomeDirectorDashboard). /tasks is the one that touches these buckets: old task files in care-home-files, which any active login keeps.
-- OVERSEER (owner decision 2026-12-12): read of resident-photos for residents in HER homes was already allowed by the unchanged
-- restrictive lock (overseer_can_access_resident on the first folder = resident id); this migration's permissive policy lets her through
-- it. Residents in another home stay refused. Old task files in care-home-files: see section 5.
--
-- NOT CLOSED HERE, BY DESIGN: a signed-in login still reads any resident photo (every resident-facing seat needs avatars), and any active
-- login still reads a non-staff-document object of care-home-files. Both are named above so nobody has to discover them.
--
-- WHAT CHANGES FOR WHOM TODAY (measured on live 2026-12-12 against the 16 active logins): see supabase/tests/private_buckets/PROOF_RESULT.txt.
--
-- DEPLOY ORDER: this migration before the PR B flips. It is safe at any time: it only narrows who may use the Storage API. Rollback:
-- supabase/rollbacks/20261212194700_rollback_private_buckets_storage_policies.sql

-- 0. Dependency guard. This file reuses can_use_staff_files() / is_staff_file_object() and sits on top of the restrictive policy
--    care_home_files_staff_folder_lock, all created by 20261212190400_staff_files_lock. Refuse to run without them, and refuse to run if
--    that policy is not the restrictive kind this file was written against (it is what keeps staff folders closed to everyone outside the list).
do $$
declare v_perm text; v_qual text;
begin
  if to_regprocedure('public.can_use_staff_files()') is null or to_regprocedure('public.is_staff_file_object(text)') is null then
    raise exception 'can_use_staff_files() / is_staff_file_object(text) not found: 20261212190400_staff_files_lock must be applied first';
  end if;
  select case when p.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end, pg_get_expr(p.polqual, p.polrelid) into v_perm, v_qual
    from pg_policy p where p.polrelid = 'storage.objects'::regclass and p.polname = 'care_home_files_staff_folder_lock';
  if v_perm is null then raise exception 'care_home_files_staff_folder_lock not found: 20261212190400_staff_files_lock must be applied first'; end if;
  if v_perm <> 'RESTRICTIVE' or v_qual not like '%is_staff_file_object%' or v_qual not like '%can_use_staff_files%' then
    raise exception 'care_home_files_staff_folder_lock is not what this migration expects (% / %); review before applying', v_perm, v_qual;
  end if;
end $$;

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

-- Is this care-home-files object a staff document? The lock's own test (is_staff_file_object: first folder is a staff id, or a folder
-- care_home_file records as staff) OR a care_home_file row points at the object. The two agree on all 272 objects today (170 staff);
-- the extra arm only matters for a future non-staff care_home_file row, which then fails closed (staff seats only, never an overseer).
create or replace function public.storage_is_staff_document(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(p_name, '') <> '' and (
    public.is_staff_file_object(p_name)
    or exists (select 1 from public.care_home_file c where c.storage_path = p_name)
  );
$$;

create or replace function public.storage_can_read_care_home_file(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_is_active_login()
     and (not public.storage_is_staff_document(p_name) or public.can_use_staff_files());
$$;

-- Add: a staff folder -> the lock's list; any other folder -> people_admin seats or the Operations seat that confirms corrections.
create or replace function public.storage_can_add_care_home_file(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_is_active_login()
     and case when public.storage_is_staff_document(p_name) then public.can_use_staff_files()
              else public.can_read_people_admin_data() or public.can_close_error_found() end;
$$;

-- Replace / delete: a staff folder -> the lock's list; any other folder -> people_admin seats (unchanged).
create or replace function public.storage_can_change_care_home_file(p_name text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_is_active_login()
     and case when public.storage_is_staff_document(p_name) then public.can_use_staff_files()
              else public.can_read_people_admin_data() end;
$$;

do $g$
declare f text;
begin
  foreach f in array array[
    'storage_is_active_login()', 'storage_can_read_resident_photos()', 'storage_can_write_resident_photos()',
    'storage_can_use_communications()', 'storage_is_staff_document(text)', 'storage_can_read_care_home_file(text)',
    'storage_can_add_care_home_file(text)', 'storage_can_change_care_home_file(text)'] loop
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
revoke all on function public.storage_can_change_care_home_file(text) from public, anon;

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
  using (bucket_id = 'care-home-files' and (select public.storage_can_change_care_home_file(name)))
  with check (bucket_id = 'care-home-files' and (select public.storage_can_change_care_home_file(name)));
create policy private_buckets_care_home_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'care-home-files' and (select public.storage_can_change_care_home_file(name)));

-- 5. Overseers and the OLDER task attachments in care-home-files (owner decision 2026-12-12: do not regress).
--    The restrictive lock overseer_files_lock_select asks overseer_can_read_object(), whose care-home-files branch has been a flat
--    `false` since 2026-12-02 (staff documents live in that bucket). Before this migration that did not matter for task files because the
--    bucket is public and a task attachment opens by its link. After the flip it would have made every old attachment unopenable for her.
--    New rule for HER only (every other login is unchanged): she may read a care-home-files object when it is NOT a staff document AND
--    a task, or a comment on a task, lists it as an attachment AND that task is (a) one she is a party to (assigned to / assigned by /
--    reviewer / requested approver / escalated to) or (b) a task whose home (task.facility_id) is one of her homes. Staff documents, the
--    objects no task lists (16 of 102 non-staff objects on 2026-12-12) and every file of a task outside both arms stay refused. She still cannot add, replace or delete
--    in this bucket (overseer_can_add_object / overseer_can_change_object are unchanged). Not included: coverage-for arms of
--    can_see_task (user_coverage); she is not a covering user for task files today and none is listed.
--    Speed (measured on live 2026-12-12, real overseer logins, per object): the first version of this function scanned every task and every
--    comment and URL-decoded each whole attachments column on every call, ~640 ms per object. This version (1) looks only at rows whose
--    attachments array is non-empty (26 of 1,463 tasks, 30 of 637 comments), found through two small partial indexes, (2) reduces each stored
--    link to the object name it points at and compares that name for EQUALITY with the requested one (so one name cannot match inside a longer
--    one, and no quote / query-string trick is needed), (3) runs the party test on the few matching rows, and (4) reads her homes ONCE per call
--    (an uncorrelated subquery, evaluated at most once, and only when no party arm already answered) instead of once per task.
--    URL-decoding is skipped for a link that holds no '%' (overseer_url_decode is a per-character loop). plpgsql, so the plan is cached per session.

-- 5a. The object name a stored task link points at (care-home-files only; NULL for any other link). Pure string work, no table read.
--     The name is what follows the first '/care-home-files/' up to a '?' (query string) or the end, URL-decoded.
create or replace function public.overseer_care_home_file_ref_name(p_url text)
returns text language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case
           when p_url is null or strpos(p_url, '/care-home-files/') = 0 then null
           else (select case when strpos(raw, '%') = 0 then raw else public.overseer_url_decode(raw) end
                   from (select substring(p_url from '/care-home-files/([^?]*)') as raw) s)
         end
$$;
revoke all on function public.overseer_care_home_file_ref_name(text) from public, anon;
grant execute on function public.overseer_care_home_file_ref_name(text) to authenticated, service_role;

-- 5b. Two partial indexes: only the rows that list at least one attachment (about 2% of the rows). Not unique, no data change.
create index if not exists task_attachments_nonempty_idx on public.task (id) where attachments <> '[]'::jsonb;
create index if not exists task_comment_attachments_nonempty_idx on public.task_comment (task_id) where attachments <> '[]'::jsonb;

-- 5c. May an overseer read this care-home-files object as a task attachment?
create or replace function public.overseer_can_read_task_file(p_name text)
returns boolean language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or coalesce(p_name, '') = '' then return false; end if;
  if public.storage_is_staff_document(p_name) then return false; end if;   -- staff documents stay refused for her
  return exists (
    with refs as materialized (
      select t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to, t.facility_id
        from public.task t
       where t.attachments is not null and t.attachments <> '[]'::jsonb
         and case when jsonb_typeof(t.attachments) = 'array'
                  then exists (select 1 from jsonb_array_elements(t.attachments) a
                                where public.overseer_care_home_file_ref_name(a ->> 'url') = p_name)
                  else false end
      union all
      select t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to, t.facility_id
        from public.task_comment c join public.task t on t.id = c.task_id
       where c.attachments is not null and c.attachments <> '[]'::jsonb
         and case when jsonb_typeof(c.attachments) = 'array'
                  then exists (select 1 from jsonb_array_elements(c.attachments) a
                                where public.overseer_care_home_file_ref_name(a ->> 'url') = p_name)
                  else false end)
    select 1 from refs r
     where auth.uid() in (r.assigned_to, r.assigned_by, r.reviewer_id, r.requested_approver_id, r.escalated_to)
        or public.overseer__home_ok(r.facility_id));   -- her own homes AND homes she covers (overseer__work_homes)
end
$$;
revoke all on function public.overseer_can_read_task_file(text) from public, anon;
grant execute on function public.overseer_can_read_task_file(text) to authenticated, service_role;

-- Live definition read 2026-12-12; the ONLY change is the care-home-files branch (was `false`).
create or replace function public.overseer_can_read_object(p_bucket text, p_name text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select case
    when p_bucket = 'resident-documents' then
      public.overseer_can_access_resident(split_part(p_name, '/', 1))
      and exists (select 1 from public.resident_document d
                  where d.resident_id::text = split_part(p_name, '/', 1)
                    and d.document_type = any (public.overseer_visible_doc_types())
                    and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name)
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then public.overseer_can_read_task_file(p_name)   -- staff documents stay refused (owner decision 2026-12-02); task files she may see are allowed
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_select policy decides (the task named by the first folder)
    else true end
$$;
revoke all on function public.overseer_can_read_object(text, text) from public, anon;
grant execute on function public.overseer_can_read_object(text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
