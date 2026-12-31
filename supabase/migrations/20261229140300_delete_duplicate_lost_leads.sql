-- Owner request 2026-12-29 (PT): permanently delete the four duplicate leads that 20261229034700 moved to Closed - Lost,
-- so they do not count against the agents in reports. Each person keeps the lead that was converted to the resident.
-- Exact ids only. A row is deleted only while it is still closed_lost, still unconverted, carries the "Duplicate lead"
-- event written by that migration, and its converted twin still exists. Its lead_event / document / track rows cascade.
-- No placement payout, task or outside placement points at these four (read 2026-12-29); any that does is left alone.
-- A failure on one lead is reported as a warning and skipped, so the deploy never stops on it.
do $$
declare
  x record;
  n_deleted int := 0;
begin
  for x in
    select * from (values
      ('0da1c204-0430-4c66-8a1a-a00cfb8b329f'::uuid, 'bd51a3ca-b8fa-408a-a571-4aaee32a9b4b'::uuid),
      ('0c8e296e-2c4b-46ab-837f-2836290a00e7'::uuid, 'd5becc08-b3d8-48dd-ab29-a11fecd4f402'::uuid),
      ('311b713f-deae-497c-9694-6ffe4c875e4c'::uuid, '3d372daa-87d5-4ffa-9433-bccddba65fd7'::uuid),
      ('34533ff3-871a-46e0-9e76-dbb3db6c304b'::uuid, 'b6903eb5-2935-4689-9c59-8aac0798760b'::uuid)
    ) as t(dup_id, twin_id)
  loop
    begin
      if exists (select 1 from public.lead l
                  where l.id = x.dup_id
                    and l.status = 'closed_lost'
                    and l.converted_resident_id is null)
         and exists (select 1 from public.lead_event e
                      where e.lead_id = x.dup_id and e.detail like 'Duplicate lead.%')
         and exists (select 1 from public.lead t
                      where t.id = x.twin_id and t.converted_resident_id is not null)
         and not exists (select 1 from public.placement_payout p where p.lead_id = x.dup_id)
         and not exists (select 1 from public.outside_placement o where o.lead_id = x.dup_id)
      then
        delete from public.task where source_entity_id = x.dup_id;
        delete from public.lead where id = x.dup_id;
        n_deleted := n_deleted + 1;
      else
        raise notice 'duplicate lead % not deleted: guard not met', x.dup_id;
      end if;
    exception when others then
      raise warning 'duplicate lead % not deleted: %', x.dup_id, sqlerrm;
    end;
  end loop;
  raise notice 'deleted % duplicate leads', n_deleted;
end $$;
