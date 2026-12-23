-- TKT-01081: an Administrator Overseer cannot attach a file to her own help ticket.
--
-- Cause (read on live 2026-12-14): the restrictive storage policy
-- overseer_files_lock_insert asks public.overseer_can_add_object(bucket, name), and
-- that function answers false for every bucket it does not name. 'support-attachments'
-- (where uploadTicketAttachment() in src/components/support/supportApi.js puts files,
-- path '<ticket id>/<uuid>_<name>') was never named, so her uploads were refused and
-- her tickets (TKT-01078 / 01079) were saved with no attachment.
--
-- Change: one more branch. She may add a file to 'support-attachments' only under the
-- folder of a support ticket she reported herself. Every other branch is live's,
-- unchanged (read with pg_get_functiondef before writing this file). Reading stays as it
-- was (overseer_can_read_object already answers true for this bucket), and update /
-- delete stay refused (overseer_can_change_object is untouched). Nobody else is affected:
-- the lock only applies to logins overseer_lock_applies() flags.

create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $function$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_insert policy decides (a task she can see, exact path shape)
    when p_bucket = 'support-attachments' then exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(p_name, '/', 1)
        and t.reporter_id = auth.uid())             -- only her own ticket's folder (TKT-01081)
    else false end
$function$;

revoke all on function public.overseer_can_add_object(text, text) from public, anon;
grant execute on function public.overseer_can_add_object(text, text) to authenticated, service_role;
