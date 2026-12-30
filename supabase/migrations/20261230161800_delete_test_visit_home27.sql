-- Owner request 2026-12-29: delete the TEST licensing visit entered on Home #27 (visit date 2025-02-19, entered
-- 2026-12-29, 3 citations, 1 attached document, no task, no civil penalty). Exact id; does nothing if the row is
-- gone, is not that home's test entry, or has gained a task or a civil penalty since it was read.
-- The uploaded file stays in the private facility-documents bucket (storage objects are not removed from SQL).

do $$
declare
  v_visit constant uuid := 'c62f33f0-64e3-4e91-b91f-0a325f6de86f';
  v_ok boolean;
begin
  select exists (
    select 1 from public.facility_licensing_visit v
      join public.facility f on f.id = v.facility_id
     where v.id = v_visit and btrim(f.home_number::text) = '27' and v.visit_date = date '2025-02-19'
       and (v.created_at at time zone 'America/Los_Angeles')::date = date '2026-12-29')
    and not exists (select 1 from public.facility_licensing_deficiency d where d.visit_id = v_visit and d.task_id is not null)
    and not exists (select 1 from public.task t where t.source_entity_id::text in
                      (select d.id::text from public.facility_licensing_deficiency d where d.visit_id = v_visit))
    and (to_regclass('public.facility_visit_civil_penalty') is null
         or not exists (select 1 from public.facility_visit_civil_penalty p where p.visit_id = v_visit))
    into v_ok;
  if not v_ok then
    raise notice 'Test visit on Home #27 not deleted: not found or it changed since it was read.';
    return;
  end if;

  update public.system_alert set resolved_at = now()
   where resolved_at is null and alert_type = 'facility_visit_cited'
     and context_key like 'facility_visit_cited:' || v_visit::text || ':%';
  delete from public.facility_document where entity_type = 'licensing_visit' and entity_id = v_visit;
  delete from public.facility_licensing_visit where id = v_visit;
  raise notice 'Test visit on Home #27 deleted.';
end $$;
