-- Owner request 2026-12-18: permanently remove the fake test lead cards made that day.
-- Exact ids only. Each lead is skipped (with a warning) unless it still looks like a test:
-- unconverted, no resident made from it, no real (non-test) MasterCare send, no placement payout.
-- Rows that cascade with the lead: events, conditions, documents, MasterCare track, send log, lock,
-- carry-over items. Assessments and the one placement-approval alert are removed explicitly.
do $$
declare
  v_ids uuid[] := array[
    '008ee33b-cc51-49d0-a605-3ff30dc0dccb',
    'a91b86f2-4f49-4620-a1c5-924b80479bc0',
    'd208686f-6025-4843-8e3e-aaf8b37a5a52',
    '436c7000-31ff-4f3e-bcbb-3cdd58ef83e4',
    'fc39008e-a233-48c8-a6e6-49b7a6a9b515'
  ]::uuid[];
  v_id uuid;
  v_ok uuid[] := '{}';
begin
  foreach v_id in array v_ids loop
    if exists (select 1 from lead l where l.id = v_id and l.converted_resident_id is null
                 and (l.first_name || ' ' || l.last_name) ~* 'test')
       and not exists (select 1 from resident r where r.source_lead_id = v_id)
       and not exists (select 1 from placement_payout p where p.lead_id = v_id)
       and not exists (select 1 from mc_lt_send_log s where s.lead_id = v_id and not coalesce(s.test_mode, false))
    then
      v_ok := v_ok || v_id;
    elsif exists (select 1 from lead where id = v_id) then
      raise warning 'test lead % skipped: something real is attached', v_id;
    end if;
  end loop;
  if array_length(v_ok, 1) is null then return; end if;

  delete from task where source_entity_id = any (v_ok)
     or source_entity_id in (select id from mc_lt_track where lead_id = any (v_ok));
  delete from system_alert a
   where exists (select 1 from unnest(v_ok) u where a.context_key like '%' || u::text || '%');
  delete from in_person_assessment where resident_id = any (v_ok);
  delete from pre_assessment where resident_id = any (v_ok);
  delete from lead where id = any (v_ok);
exception when others then
  raise warning 'remove_fake_test_leads did nothing: %', sqlerrm;
end $$;
