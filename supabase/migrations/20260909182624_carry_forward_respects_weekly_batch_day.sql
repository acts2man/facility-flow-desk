-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function carry_forward_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_dow  int  := extract(dow from coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
  v_moved int := 0; v_deferred int := 0; v_expired int := 0; v_wrong_day int := 0;
begin
  if p_dry_run then
    select count(*) into v_moved
    from collections_worklist_item w
    join collection_case cc on cc.id = w.collection_case_id
    where w.work_date < v_date and w.status = 'open'
      and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');
    return jsonb_build_object('work_date', v_date, 'dry_run', true, 'would_carry_forward', v_moved);
  end if;

  create temp table _stale on commit drop as
  select w.id, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
         w.days_offset, w.amount, w.section, w.work_date,
         cc.next_follow_up_date, cc.status as case_status,
         cad.weekly_report_dow
  from collections_worklist_item w
  join collection_case cc on cc.id = w.collection_case_id
  left join payer_alias pa on pa.id = cc.payer_alias_id
  left join collections_cadence cad on cad.track = pa.collections_track
  where w.work_date < v_date and w.status = 'open'
    and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');

  -- A TRACK WORKED AS A WEEKLY BATCH IS NOT CARRIED ON OTHER DAYS.
  -- MasterCare is a Friday lane on purpose: they pay on their own timeline and
  -- we follow up once a week when the report goes out. Carrying an unworked
  -- Friday item into Saturday, Sunday and every day after turns the weekly
  -- batch back into a daily one — which is the exact noise the lane exists to
  -- remove. If it was not worked on Friday it comes back NEXT Friday.
  insert into collections_worklist_item
    (work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section)
  select v_date, s.collection_case_id, s.invoice_id, s.track, s.reason,
         s.reason_detail || ' (carried from ' || to_char(s.work_date,'Mon DD') || ')',
         s.days_offset, s.amount, s.section
  from _stale s
  where s.case_status <> 'closed'
    and (s.next_follow_up_date is null or s.next_follow_up_date <= v_date)
    and (s.weekly_report_dow is null or s.weekly_report_dow = v_dow)
  on conflict do nothing;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  update collections_worklist_item t set status='deferred'
  from _stale s where t.id = s.id
    and s.weekly_report_dow is not null and s.weekly_report_dow <> v_dow;
  GET DIAGNOSTICS v_wrong_day = ROW_COUNT;

  update collections_worklist_item t set status='deferred'
  from _stale s where t.id = s.id and t.status = 'open'
    and (s.case_status = 'closed' or (s.next_follow_up_date is not null and s.next_follow_up_date > v_date));
  GET DIAGNOSTICS v_deferred = ROW_COUNT;

  update collections_worklist_item t set status='done', completed_at=now()
  from _stale s where t.id = s.id and t.status = 'open';

  update collections_worklist_item set status='deferred'
   where work_date < v_date and status='open';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  delete from collections_worklist_item a
  using collections_worklist_item b
  where a.work_date = v_date and b.work_date = v_date
    and a.status='open' and b.status='open'
    and a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and a.id <> b.id
    and ( (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
        > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
       or ( a.section = b.section and a.ctid > b.ctid ) );

  return jsonb_build_object('work_date', v_date, 'dry_run', false,
    'carried_forward', v_moved, 'held_for_batch_day', v_wrong_day,
    'stood_down', v_deferred, 'expired', v_expired);
end $$;
