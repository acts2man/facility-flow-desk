-- ONE helper for who may ADD a checklist / to-do mark-done photo to the care-home-files bucket (owner decision 2026-12-13).
--
-- WHAT THE SCREENS DO. ChecklistTab.jsx and ToDoTab.jsx upload the photo to bucket care-home-files at
--   care-home/<taskId>/<Date.now()>-0.<ext>        (<taskId> = public.task.id; the ComplianceTask entity is the task table)
-- and then store the link on the task.
--
-- WHY IT FAILS TODAY FOR home_admin AND OVERSEERS (read from live 2026-12-13, after #1475 was applied).
--   The insert policy private_buckets_care_home_files_insert allows only storage_can_add_care_home_file(name) (primary role app_manager,
--   executive_director, office_manager, compliance_manager, or the operations / app_manager token) OR task_attachment_can_add(name) (a plain
--   <uuid>/<name> path, which care-home/<id>/... is not). home_admin is in neither list. The overseer lock
--   (overseer_files_lock_insert -> overseer_can_add_object) returns false for care-home-files on top of that.
--
-- WHAT THIS DOES (additive; nobody who can add today loses anything):
--   1. public.care_home_task_photo_can_add(p_name): the ONE rule. An active login, a path of exactly the shape above, and then
--        - a seat in the array below (today: home_admin; adding a role later is one word in that array), or
--        - an overseer (overseer_lock_applies()) whose home or covered home (overseer__home_ok, which includes today's cover) is the task's home.
--      Caregivers (and legacy care_home_staff, which normalize_role maps to caregiver) are NOT in the list for now. Anything else: false.
--   2. The care-home-files insert policy gets ONE added arm: ... or care_home_task_photo_can_add(name). The two existing arms are unchanged.
--   3. overseer_can_add_object gets ONE added branch for care-home-files that hands the decision to the same helper, so the restrictive
--      overseer lock and the permissive policy cannot disagree. Every other branch is byte-for-byte live's.
--   Reads, replaces and deletes are not touched. The staff-files lock (care_home_files_staff_folder_lock) is untouched and still applies:
--   a care-home/<uuid>/... path is not a staff folder, and the helper also refuses any object that storage_is_staff_document() says is one.
-- WHO CAN WRITE: home_admin (any home), an overseer in her own / covered homes, and every seat that can add today. WHO CAN READ: unchanged.
-- ROLLBACK: supabase/rollbacks/20261212194750_rollback_care_home_task_photo_add_helper.sql
-- PROOF: supabase/tests/care_home_task_photo_add/ (rolled-back batch).

create or replace function public.care_home_task_photo_can_add(p_name text)
returns boolean language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v_task uuid; v_facility uuid;
begin
  if auth.uid() is null or not public.storage_is_active_login() then return false; end if;
  -- the exact path the two screens write: care-home/<task uuid>/<one file name>
  if coalesce(p_name, '') !~* '^care-home/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$' then return false; end if;
  if public.storage_is_staff_document(p_name) then return false; end if;

  -- THE LIST. One role per word; add a role here and nowhere else. (batch_c_seat reads the PRIMARY functional role, real auth.uid().)
  if public.batch_c_seat(array['home_admin'], array[]::text[]) then return true; end if;

  -- An overseer: only in a home she works today (own homes + dated cover), judged by the task the photo belongs to.
  if public.overseer_lock_applies() then
    v_task := split_part(p_name, '/', 2)::uuid;
    select t.facility_id into v_facility from public.task t where t.id = v_task;
    return public.overseer__home_ok(v_facility);
  end if;
  return false;
end $$;

-- care-home-files insert: the two existing arms exactly as live has them, plus the helper.
drop policy if exists private_buckets_care_home_files_insert on storage.objects;
create policy private_buckets_care_home_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'care-home-files'
    and ((select public.storage_can_add_care_home_file(name)) or public.task_attachment_can_add(name)
         or (select public.care_home_task_photo_can_add(name))));

-- overseer lock: live's definition (read 2026-12-13) plus the one care-home-files branch.
create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_insert policy decides (a task she can see, exact path shape)
    when p_bucket = 'care-home-files' then public.care_home_task_photo_can_add(p_name)  -- checklist / to-do photo in her own or covered home
    else false end
$$;

revoke all on function public.care_home_task_photo_can_add(text) from public, anon;
grant execute on function public.care_home_task_photo_can_add(text) to authenticated, service_role;
revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;

notify pgrst, 'reload schema';
