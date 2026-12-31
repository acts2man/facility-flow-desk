-- Restores overseer_can_read_object() to the body it had before 20270103080500 (no hold-event arm).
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
    when p_bucket = 'care-home-files' then public.overseer_can_read_task_file(p_name)
    when p_bucket = 'task-attachments' then true
    else true end
$function$;
