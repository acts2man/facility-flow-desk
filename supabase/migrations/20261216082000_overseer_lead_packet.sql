-- Administrator Overseers can make a lead's admission packet from Document Generators (owner, 2026-12-15:
-- "everybody on that list can actually access that tab", overseers named).
--
--   1. public.can_generate_lead_packet() adds the PRIMARY functional role home_overseer. It already decides who may
--      call generate-admission-document in lead mode and who may read the five packet lead_document types
--      (policy lead_document_select_packet_generators); neither is changed here.
--   2. public.overseer_can_read_object(): the live body plus ONE added arm in the resident-documents branch, so an
--      overseer who may generate packets can open a lead's generated packet file (folder = the lead id, object = a
--      file_url of one of the five packet lead_document rows). This function is only asked when
--      overseer_lock_applies() is true, so nobody else's access changes. Every other arm is byte-for-byte the live text.
--
-- Not changed: the lead table (already readable by every signed-in login), every other overseer lock, the resident
-- branch of overseer_can_read_object, and every other bucket.

create or replace function public.can_generate_lead_packet()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select public.can_access_pipeline()
      or exists (
           select 1
             from public.user_profile up
             join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.id = auth.uid()
              and up.is_active
              and public.normalize_role(fa.assigned_role) in ('accounting_manager', 'home_director', 'home_overseer')
         );
$fn$;

revoke all on function public.can_generate_lead_packet() from public, anon;
grant execute on function public.can_generate_lead_packet() to authenticated, service_role;

create or replace function public.overseer_can_read_object(p_bucket text, p_name text)
returns boolean
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  select case
    when p_bucket = 'resident-documents' then
      (public.overseer_can_access_resident(split_part(p_name, '/', 1))
       and exists (select 1 from public.resident_document d
                   where d.resident_id::text = split_part(p_name, '/', 1)
                     and d.document_type = any (public.overseer_visible_doc_types())
                     and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name))
      or (public.can_generate_lead_packet()
          and exists (select 1 from public.lead_document ld
                      where ld.lead_id::text = split_part(p_name, '/', 1)
                        and ld.document_type in ('lic_604a', 'admission_agreement_addendum', 'optional_fees_and_services',
                                                 'rate_change_addendum', 'house_rules')
                        and public.overseer_url_decode(split_part(split_part(ld.file_url, '/resident-documents/', 2), '?', 1)) = p_name))
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then public.overseer_can_read_task_file(p_name)   -- staff documents stay refused (owner decision 2026-12-02); task files she may see are allowed
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_select policy decides (the task named by the first folder)
    else true end
$function$;

revoke all on function public.overseer_can_read_object(text, text) from public, anon;

notify pgrst, 'reload schema';
