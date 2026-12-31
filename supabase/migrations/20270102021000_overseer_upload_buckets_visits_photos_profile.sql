-- Overseers could not upload in three more places, all with "new row violates row-level security policy" (same cause as 20270102003000):
--   * Licensing / Ombudsman visit photos, documents and report scans, and civil-penalty notice photos (bucket facility-documents)
--   * Care-home Photos tab, "Log Activity" (bucket care-home-activity)
--   * Her own profile photo (bucket user-profile-photos)
-- The restrictive policy overseer_files_lock_insert asks overseer_can_add_object(bucket, name), which ends in "else false", so any
-- bucket without a branch is refused to a login that holds a home_overseer role. Found by listing every bucket the app uploads to.
--
-- Three branches added; every other branch is live's, byte for byte (read 2026-12-31). Each branch is narrow:
--   facility-documents: only <her home>/licensing_visit/... and <her home>/civil_penalty/..., home judged by overseer_folder_home_ok()
--   care-home-activity: only a folder that is a care_home of her own home (overseer_home_care_home_ok())
--   user-profile-photos: only the folder named with her own user id
-- The permissive policies and the other restrictive policies (licensing_visit_add, civil_penalty_add, ...) still apply on top.
-- Read stays as is; update and delete stay refused for her (overseer_can_change_object). Other roles do not hold the lock.
set local lock_timeout = '3s';

create or replace function public.overseer_can_add_object(p_bucket text, p_name text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_insert policy decides (a task she can see, exact path shape)
    when p_bucket = 'care-home-files' then public.care_home_task_photo_can_add(p_name)  -- checklist / to-do photo in her own or covered home
    when p_bucket = 'support-attachments' then exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(p_name, '/', 1)
        and t.reporter_id = auth.uid())             -- only her own ticket's folder (TKT-01081, 20261214223000)
    when p_bucket = 'billing-documents' then
      p_name ~ '^receipts/[^/]+/[^/]+$'
      and exists (
        select 1 from public.receipt_pending rp
        where rp.id::text = split_part(p_name, '/', 2)
          and rp.status in ('pending', 'submitted', 'rejected'))  -- card receipt photo for an open request (20261225223100)
    when p_bucket = 'home-sketches' then coalesce(public.home_sketch_photo_ok(p_name), false)        -- her own home's Home Setup sketch (20270102003000)
    when p_bucket = 'home-shutoff-photos' then coalesce(public.home_shutoff_photo_ok(p_name), false)  -- her own home's shutoff photo (20270102003000)
    when p_bucket = 'facility-documents' then
      split_part(p_name, '/', 2) in ('licensing_visit', 'civil_penalty')
      and coalesce(public.overseer_folder_home_ok(p_name), false)    -- visit / penalty files, her own home's folder only (this file)
    when p_bucket = 'care-home-activity' then
      coalesce(public.overseer_home_care_home_ok(split_part(p_name, '/', 1)), false)  -- Photos tab, her own home's care_home folder (this file)
    when p_bucket = 'user-profile-photos' then
      auth.uid() is not null and split_part(p_name, '/', 1) = auth.uid()::text  -- her own profile photo (this file)
    else false end
$function$;

revoke all on function public.overseer_can_add_object(text, text) from public, anon;
grant execute on function public.overseer_can_add_object(text, text) to authenticated, service_role;
