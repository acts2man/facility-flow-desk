-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function build_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
)
returns table (out_section text, out_track text, out_reason text, out_items int, out_amount numeric)
language plpgsql security definer as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_dow  int  := extract(dow from coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
begin
  create temp table _wl (
    collection_case_id uuid, invoice_id uuid, track text, reason text,
    reason_detail text, days_offset int, amt numeric, section text
  ) on commit drop;

  -- A. BROKEN PROMISES. Someone said they would pay, the date passed, no money
  -- arrived. The warmest lead in the queue: contact is already established and
  -- a commitment was made. Ranks above everything except nothing.
  insert into _wl
  select cc.id, ptp.invoice_id, pa.collections_track, 'broken_promise',
         'Promised $'||to_char(ptp.amount,'FM999,999,990.00')||' by '
           ||to_char(ptp.promise_date,'Mon DD')||' - not received',
         (v_date - ptp.promise_date), ptp.amount, 'broken_promise'
  from promise_to_pay ptp
  join collection_case cc on cc.id = ptp.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  where ptp.status in ('broken','partial')
    and coalesce(ptp.created_by,'') <> 'mastercare_remittance_import'
    -- Resurface every 7 days rather than every morning; a broken promise needs
    -- a real conversation, not a daily reappearance nobody acts on.
    and (v_date - ptp.promise_date) % 7 = 0
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

  -- B1. PRE-DUE, HAND-DELIVERED
  insert into _wl
  select cc.id, ai.id, pa.collections_track, 'pre_due_manual',
         'Hand-delivered - due in '||d.n||' day'||case when d.n=1 then '' else 's' end,
         -d.n, ai.balance, 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days_manual,'{}')) as d(n)
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = v_date + d.n and ai.delivery_status = 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date;

  -- B2. PRE-DUE, EMAILED (batch)
  insert into _wl
  select null, null, pa.collections_track,
         case when cad.pre_due_auto_send and cad.pre_due_auto_send_from is not null
               and v_date >= cad.pre_due_auto_send_from then 'pre_due_email_auto'
              else 'pre_due_email_batch' end,
         count(*)||' emailed payer'||case when count(*)=1 then '' else 's' end||
           ' - due in '||d.n||' day'||case when d.n=1 then '' else 's' end,
         -d.n, sum(ai.balance), 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days,'{}')) as d(n)
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = v_date + d.n
    and coalesce(ai.delivery_status,'') <> 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date
  group by pa.collections_track, cad.pre_due_auto_send, cad.pre_due_auto_send_from, d.n;

  -- C. DUE NOW (inside grace)
  insert into _wl
  select cc.id, ai.id, pa.collections_track, 'due_now',
         case when (v_date - ai.due_date) = 1 then 'Due yesterday - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD')
              else (v_date - ai.due_date)||' days past due - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD') end,
         (v_date - ai.due_date), ai.balance, 'due_now'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date < v_date
    and v_date <= ai.due_date + coalesce(pa.grace_period_days,5)
    and coalesce(ai.collections_hold_until, v_date) <= v_date
    and cad.contact_floor_days = 0;

  -- D. POST-DUE MILESTONES
  insert into _wl
  select cc.id, null, pa.collections_track, 'post_due', d.n||' days past due', d.n, cc.balance_due,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end
  from collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.post_due_days,'{}')) as d(n)
  where cc.status <> 'closed' and cc.oldest_due_date is not null
    and cc.oldest_due_date = v_date - d.n
    and (v_date - cc.oldest_due_date) >= cad.contact_floor_days
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = v_dow);

  -- E. REPEAT INTERVAL
  insert into _wl
  select cc.id, null, pa.collections_track, 'repeat',
         case when cc.last_attempt_date is null then 'Never contacted'
              else 'No contact in '||(v_date - cc.last_attempt_date)||' days' end,
         v_date - cc.oldest_due_date, cc.balance_due,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end
  from collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  where cc.status <> 'closed' and cad.repeat_interval_days is not null
    and cc.oldest_due_date is not null
    and (v_date - cc.oldest_due_date) >= cad.contact_floor_days
    and (v_date - cc.oldest_due_date) > coalesce((select max(x) from unnest(cad.post_due_days) x),0)
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = v_dow)
    and (cc.last_attempt_date is null or (v_date - cc.last_attempt_date) >= cad.repeat_interval_days)
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

  -- F. REMITTANCE
  insert into _wl
  select null, null, 'mastercare', 'remittance_unmatched',
         count(*)||' unmatched remittance lines', null, sum(r.amount), 'remittance'
  from mastercare_remittance r where r.match_status='unmatched' having count(*)>0;

  -- One item per case per day; broken promise outranks overdue outranks due_now.
  delete from _wl a using _wl b
  where a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                        when 'due_now' then 3 else 4 end)
      > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                        when 'due_now' then 3 else 4 end);
  delete from _wl a using _wl b
  where a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and a.section = b.section and a.ctid > b.ctid;

  if not p_dry_run then
    insert into collections_worklist_item
      (work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section)
    select v_date, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
           w.days_offset, w.amt, w.section
    from _wl w on conflict do nothing;
  end if;

  return query select w.section, w.track, w.reason, count(*)::int, sum(w.amt)
               from _wl w group by 1,2,3 order by 1,2,3;
end $$;
