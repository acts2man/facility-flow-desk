-- Overseers could not add a facility sketch or a shutoff photo on Home Setup ("new row violates row-level security policy").
--
-- Cause: the restrictive storage policy overseer_files_lock_insert asks overseer_can_add_object(bucket, name), and that function
-- ends in "else false". The buckets home-shutoff-photos (20261226214700) and home-sketches (20261230190000) were added without a
-- branch for them, so a login that holds a home_overseer role was refused at the storage layer even though the permissive
-- policies (home_*_photo_ok, which test the exact path shape and that the home is hers) said yes.
--
-- This adds two branches and changes nothing else (every other branch is live's, byte for byte, read 2026-12-30). Each branch
-- asks the same helper the permissive policy already uses, so she can add a photo only under HER OWN home's folder, with the exact
-- name shape. Read, update and delete are untouched (overseer_can_read_object already returns true for these buckets; update and
-- delete stay refused for her through overseer_can_change_object). Team Leads, Home Directors, executives and the Maintenance
-- group do not hold the overseer lock, so they were never affected.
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
    when p_bucket = 'home-sketches' then coalesce(public.home_sketch_photo_ok(p_name), false)        -- her own home's Home Setup sketch (this file)
    when p_bucket = 'home-shutoff-photos' then coalesce(public.home_shutoff_photo_ok(p_name), false)  -- her own home's shutoff photo (this file)
    else false end
$function$;

revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;
