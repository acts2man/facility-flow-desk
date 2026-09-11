-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function carry_forward_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_moved int := 0; v_deferred int := 0;
begin
  -- An item that was never worked does not disappear because the sun came up.
  -- It rolls to today, keeping its reason and naming the day it first appeared,
  -- until it is paid or notated. That is the Roles Charter rule verbatim:
  -- "it does not leave the queue until it is paid or notated."
  --
  -- EXCEPT where the operator set a future follow-up date. That is a decision,
  -- not neglect, so the item stands down until that date arrives.
  if p_dry_run then
    select count(*) filter (where cc.status <> 'closed'
             and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date)),
           count(*) filter (where cc.status = 'closed'
             or (cc.next_follow_up_date is not null and cc.next_follow_up_date > v_date))
      into v_moved, v_deferred
    from collections_worklist_item w
    join collection_case cc on cc.id = w.collection_case_id
    where w.work_date < v_date and w.status = 'open';

    return jsonb_build_object('work_date', v_date, 'dry_run', true,
      'would_carry_forward', v_moved, 'would_stand_down', v_deferred);
  end if;

  create temp table _stale on commit drop as
  select w.id, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
         w.days_offset, w.amount, w.section, w.work_date,
         cc.next_follow_up_date, cc.status as case_status
  from collections_worklist_item w
  join collection_case cc on cc.id = w.collection_case_id
  where w.work_date < v_date and w.status = 'open';

  insert into collections_worklist_item
    (work_date, collection_case_id, invoice_id, track, reason, reason_detail,
     days_offset, amount, section)
  select v_date, s.collection_case_id, s.invoice_id, s.track, s.reason,
         s.reason_detail || ' (carried from ' || to_char(s.work_date,'Mon DD') || ')',
         s.days_offset, s.amount, s.section
  from _stale s
  where s.case_status <> 'closed'
    and (s.next_follow_up_date is null or s.next_follow_up_date <= v_date)
  on conflict do nothing;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  update collections_worklist_item t set status='deferred'
  from _stale s where t.id = s.id
    and (s.case_status = 'closed'
         or (s.next_follow_up_date is not null and s.next_follow_up_date > v_date));
  GET DIAGNOSTICS v_deferred = ROW_COUNT;

  update collections_worklist_item t set status='done', completed_at=now()
  from _stale s where t.id = s.id and t.status = 'open';

  return jsonb_build_object('work_date', v_date, 'dry_run', false,
    'carried_forward', v_moved, 'stood_down', v_deferred);
end $$;
