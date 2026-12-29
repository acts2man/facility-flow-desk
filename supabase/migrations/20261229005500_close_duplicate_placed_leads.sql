-- Four leads sat in the Placed column with a Convert button although the resident had already been converted
-- from a SECOND lead for the same person (read on live 2026-12-29: each twin lead is placed and its
-- converted_resident_id points at the resident). These four are the unconverted duplicates.
-- Each one moves to Closed - Lost with reason "other" and a note naming the twin lead. Guarded: a row is touched only
-- while it is still placed, still unconverted, and its twin is still converted. Nothing is deleted.
do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select * from (values
      ('0da1c204-0430-4c66-8a1a-a00cfb8b329f'::uuid, 'bd51a3ca-b8fa-408a-a571-4aaee32a9b4b'::uuid),
      ('0c8e296e-2c4b-46ab-837f-2836290a00e7'::uuid, 'd5becc08-b3d8-48dd-ab29-a11fecd4f402'::uuid),
      ('311b713f-deae-497c-9694-6ffe4c875e4c'::uuid, '3d372daa-87d5-4ffa-9433-bccddba65fd7'::uuid),
      ('34533ff3-871a-46e0-9e76-dbb3db6c304b'::uuid, 'b6903eb5-2935-4689-9c59-8aac0798760b'::uuid)
    ) as t(dup_id, twin_id)
  loop
    if exists (select 1 from public.lead d where d.id = r.dup_id and d.status = 'placed' and d.converted_resident_id is null)
       and exists (select 1 from public.lead w where w.id = r.twin_id and w.converted_resident_id is not null) then
      update public.lead set status = 'closed_lost', last_activity_at = now() where id = r.dup_id;
      insert into public.lead_event (lead_id, event_type, from_stage, to_stage, reason_code, detail, actor_role, occurred_at)
      values (r.dup_id, 'closed_lost', 'placed', 'closed_lost', 'other',
              'Duplicate lead. The resident was converted from lead ' || r.twin_id || '.', 'System', now());
      n := n + 1;
    end if;
  end loop;
  raise notice 'closed % duplicate placed leads', n;
end $$;
