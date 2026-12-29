-- Owner request 2026-12-28 (PT): permanently delete the five test leads created that day, and take the four
-- duplicate leads (T.F., R.G., Z.C., C.M.) out of the Placed column.
--
-- Part 1 - duplicates. Each person has two placed leads; only one was converted to the resident. The unconverted
-- twin moves to Closed - Lost with reason "other" and a note naming the converted lead. Nothing is deleted.
-- Guarded: touched only while still placed, still unconverted, and its twin is still converted.
--
-- Part 2 - test leads. Deleted with their placement-payout record (no payment linked; checked per row), the
-- tasks made from them, and the cascaded lead rows (events, documents, MasterCare track, send log, carry-over).
-- The test resident converted from the first test lead is NOT touched here. Each lead is deleted only if it is still a
-- test lead created on 2026-12-28, and its payout only if no payment is linked. A failure on one lead is
-- reported as a warning and skipped, so the deploy never stops on it.
do $$
declare
  r record;
  v_id uuid;
  n_closed int := 0;
  n_deleted int := 0;
begin
  for r in
    select * from (values
      ('0da1c204-0430-4c66-8a1a-a00cfb8b329f'::uuid, 'bd51a3ca-b8fa-408a-a571-4aaee32a9b4b'::uuid),
      ('0c8e296e-2c4b-46ab-837f-2836290a00e7'::uuid, 'd5becc08-b3d8-48dd-ab29-a11fecd4f402'::uuid),
      ('311b713f-deae-497c-9694-6ffe4c875e4c'::uuid, '3d372daa-87d5-4ffa-9433-bccddba65fd7'::uuid),
      ('34533ff3-871a-46e0-9e76-dbb3db6c304b'::uuid, 'b6903eb5-2935-4689-9c59-8aac0798760b'::uuid)
    ) as t(dup_id, twin_id)
  loop
    begin
    if exists (select 1 from public.lead d where d.id = r.dup_id and d.status = 'placed' and d.converted_resident_id is null)
       and exists (select 1 from public.lead w where w.id = r.twin_id and w.converted_resident_id is not null) then
      update public.lead set status = 'closed_lost', last_activity_at = now() where id = r.dup_id;
      insert into public.lead_event (lead_id, event_type, from_stage, to_stage, reason_code, detail, actor_role, occurred_at)
      values (r.dup_id, 'closed_lost', 'placed', 'closed_lost', 'other',
              'Duplicate lead. The resident was converted from lead ' || r.twin_id || '.', 'System', now());
      n_closed := n_closed + 1;
    end if;
    exception when others then
      raise warning 'duplicate lead % not closed: %', r.dup_id, sqlerrm;
    end;
  end loop;

  foreach v_id in array array[
    '5b986f04-411d-4373-8bee-56080d8e5520'::uuid,
    '168dac63-c6b9-404c-b748-c4c0c768f0d3'::uuid,
    'cddc8e9e-b406-4327-a67a-176a6cbf8470'::uuid,
    '191c0444-3987-4420-8648-443b3d3e1fbc'::uuid,
    '59bf01bf-afb7-4c71-abb7-1d57f5c23ea7'::uuid]
  loop
    begin
      if not exists (
        select 1 from public.lead l
         where l.id = v_id
           and (l.created_at at time zone 'America/Los_Angeles')::date = date '2026-12-28'
           and l.first_name ilike 'test%') then
        continue;
      end if;
      if exists (
        select 1 from public.placement_payout p
          left join public.placement_payout_line x on x.payout_id = p.id
          left join public.placement_payout_payment pp on pp.payout_id = p.id
         where p.lead_id = v_id
           and (pp.payout_id is not null or x.contractor_payment_id is not null or x.check_register_id is not null)) then
        raise warning 'test lead % has a linked payout payment; left alone', v_id;
        continue;
      end if;
      delete from public.placement_payout where lead_id = v_id;
      delete from public.task where source_entity_id = v_id;
      delete from public.lead where id = v_id;
      n_deleted := n_deleted + 1;
    exception when others then
      raise warning 'test lead % not deleted: %', v_id, sqlerrm;
    end;
  end loop;

  raise notice 'closed % duplicate leads, deleted % test leads', n_closed, n_deleted;
end $$;
