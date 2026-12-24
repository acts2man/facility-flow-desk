-- Card receipt upload for Administrator Overseers.
--
-- The receipt link (/submit-receipt/:token) uploads the photo to the
-- billing-documents bucket at receipts/<receipt_pending id>/<file> before it
-- calls receipt_submission_submit(). The permissive policy
-- billing_documents_receipt_insert allows that for any active login, but the
-- restrictive overseer_files_lock_insert policy asks
-- overseer_can_add_object(bucket, name), which had no billing-documents branch,
-- so every overseer card holder got "new row violates row-level security
-- policy" and could not send a receipt.
--
-- This adds ONE branch: an overseer may add an object to billing-documents only
-- under receipts/<id>/<file>, where <id> is a receipt request that is still
-- open (pending, submitted or rejected - the statuses receipt_submission_submit
-- accepts). Read, update and delete of billing-documents stay refused for her
-- (overseer_can_read_object / overseer_can_change_object are unchanged), and the
-- permissive policy still checks the path shape, file type and active login.
-- Every other branch is live's, byte for byte.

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
    else false end
$function$;

revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;
