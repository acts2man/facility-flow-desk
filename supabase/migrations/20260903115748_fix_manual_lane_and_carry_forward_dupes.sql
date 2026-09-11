-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- WHO IS "HAND DELIVERED"
-- Was: delivery_status = 'manual_delivered' on the invoice. That is how ONE
-- copy happened to go out, not whether we can reach them. Candy French is CEPS
-- with sacam6@cepsonline.org on her profile and her invoice was stamped
-- manual_delivered, which put a CEPS resident in the hand-delivery queue.
-- Now: the manual lane is "no email resolves for this payer" — which is what
-- the queue was always for.
create or replace function collections_invoice_recipient(p_invoice_id uuid)
returns text language sql stable security definer set search_path to 'public' as $$
  select lower(nullif(trim(coalesce(
           nullif(trim(ai.delivery_email),''),
           nullif(trim(bp.billing_contact_email),''),
           nullif(trim(bp.payer_email),''),
           nullif(trim(pa.invoice_email),''),
           nullif(trim(r.responsible_party_email),''),
           '')), ''))
  from accounting_invoice ai
  left join billing_profile bp on bp.id = ai.billing_profile_id
  left join payer_alias pa on pa.id = ai.payer_alias_id
  left join resident r on r.id = ai.resident_id
  where ai.id = p_invoice_id;
$$;

grant execute on function collections_invoice_recipient(uuid) to authenticated;

create or replace function carry_forward_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_moved int := 0; v_deferred int := 0; v_expired int := 0;
begin
  if p_dry_run then
    select count(*) filter (where cc.status <> 'closed'
             and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date)),
           count(*) filter (where cc.status = 'closed'
             or (cc.next_follow_up_date is not null and cc.next_follow_up_date > v_date))
      into v_moved, v_deferred
    from collections_worklist_item w
    join collection_case cc on cc.id = w.collection_case_id
    where w.work_date < v_date and w.status = 'open'
      and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');
    return jsonb_build_object('work_date', v_date, 'dry_run', true,
      'would_carry_forward', v_moved, 'would_stand_down', v_deferred);
  end if;

  -- A PRE-DUE REMINDER IS NEVER CARRIED.
  -- It is tied to a specific ladder day, so carrying it produces a row that
  -- says "due in 3 days" about an invoice due tomorrow, AND it duplicates the
  -- overdue row for the same case — which is how David Webb, Dinari Duke and
  -- Kenneth Ginnings each appeared twice. The sweep re-creates a pre-due row on
  -- the correct day; once the due date passes, due_now and overdue take over.
  create temp table _stale on commit drop as
  select w.id, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
         w.days_offset, w.amount, w.section, w.work_date,
         cc.next_follow_up_date, cc.status as case_status
  from collections_worklist_item w
  join collection_case cc on cc.id = w.collection_case_id
  where w.work_date < v_date and w.status = 'open'
    and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');

  insert into collections_worklist_item
    (work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section)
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
    and (s.case_status = 'closed' or (s.next_follow_up_date is not null and s.next_follow_up_date > v_date));
  GET DIAGNOSTICS v_deferred = ROW_COUNT;

  update collections_worklist_item t set status='done', completed_at=now()
  from _stale s where t.id = s.id and t.status = 'open';

  -- Every remaining stale row, pre-due included, stands down. Its day has passed.
  update collections_worklist_item set status='deferred'
   where work_date < v_date and status='open';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  -- SAFETY NET: the same case must never hold two open rows today. The sweep
  -- de-dupes its own output, but carry-forward inserts straight in, so the two
  -- together could produce a pair. Highest-priority section wins.
  delete from collections_worklist_item a
  using collections_worklist_item b
  where a.work_date = v_date and b.work_date = v_date
    and a.status='open' and b.status='open'
    and a.collection_case_id is not null
    and a.collection_case_id = b.collection_case_id
    and a.id <> b.id
    and ( (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
        > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
       or ( a.section = b.section and a.ctid > b.ctid ) );

  return jsonb_build_object('work_date', v_date, 'dry_run', false,
    'carried_forward', v_moved, 'stood_down', v_deferred, 'pre_due_expired', v_expired);
end $$;
