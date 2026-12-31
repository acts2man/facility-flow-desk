-- An Administrator Overseer can open the hospital / SNF discharge paperwork attached to a RESIDENT HOLD EVENT.
--
-- Found 2026-12-30: the file she attached when she returned him sits in the private bucket
-- resident-documents and is pointed at only by resident_hold_event.discharge_document_url, with no resident_document
-- row. overseer_can_read_object() let her read a resident-documents object only when a resident_document row of a visible
-- type names it, so signing the link failed, the screen fell back to the old public link, and the browser showed
-- {"statusCode":"404","error":"Bucket not found"}.
--
-- Change: ONE extra OR arm in the resident-documents branch. Same two conditions as the first arm for who may see it
-- (the resident is active and in one of her homes), and the object must be the file a hold event of THAT resident names.
-- Discharge paperwork is already a visible type for her (discharge_paperwork), so no new kind of document is shown.
-- Everything else in the function is byte-for-byte the live body. Read-only function change: no table, policy or grant.
-- Also adds resident_hold_event.discharge_document_urls (text[], nullable): every discharge file attached when a resident
-- returns. discharge_document_url keeps the first file for older screens and reports; the array holds all of them.
set local lock_timeout = '3s';
alter table public.resident_hold_event add column if not exists discharge_document_urls text[];

-- One guarded data fix: a second faxed discharge document was uploaded with the first but could not be attached (the
-- dialog kept one file). Attach the stored copy to the same, already-returned hold. No-op unless the hold is exactly as
-- found (returned, first file as read, no list yet) and the stored object exists. Only the list column changes, so the
-- billing and alert triggers (which watch status / dates) do not fire. Duplicate copies in storage are left alone.
update public.resident_hold_event h
   set discharge_document_urls = array[h.discharge_document_url,
       'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/resident-documents/' || o.name]
  from storage.objects o
 where h.id = '97acfe14-6102-4821-b2ea-b2ff2b75fa4d'
   and h.status = 'returned'
   and h.discharge_document_urls is null
   and h.discharge_document_url like '%/' || h.resident_id::text || '/1798678438148-%'
   and o.bucket_id = 'resident-documents'
   and o.name like h.resident_id::text || '/1798678490392-%';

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
      or (public.overseer_can_access_resident(split_part(p_name, '/', 1))
          and exists (select 1 from public.resident_hold_event h
                      where h.resident_id::text = split_part(p_name, '/', 1)
                        and (public.overseer_url_decode(split_part(split_part(h.discharge_document_url, '/resident-documents/', 2), '?', 1)) = p_name
                             or exists (select 1 from unnest(coalesce(h.discharge_document_urls, '{}'::text[])) u
                                        where public.overseer_url_decode(split_part(split_part(u, '/resident-documents/', 2), '?', 1)) = p_name))))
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
grant execute on function public.overseer_can_read_object(text, text) to authenticated, service_role;
