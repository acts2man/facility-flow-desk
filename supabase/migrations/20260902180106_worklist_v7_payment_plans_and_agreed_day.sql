-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Cases the worklist must LEAVE ALONE today.
--   1. An active payment plan whose current period is met, or whose expected
--      day has not yet arrived. The arrangement is working; there is nothing to
--      chase and putting it on the list every morning is exactly the menial
--      noise this queue exists to remove.
--   2. A payer with an AGREED payment day that has not yet passed this month.
--      The invoice is genuinely due on the 4th, but we agreed they pay on the
--      20th, so they are not late until the 20th.
create or replace function collections_case_stood_down(p_case_id uuid, p_as_of date default null)
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; st jsonb; cc record; v_day int; v_agreed date;
begin
  select * into pl from collection_payment_plan
   where collection_case_id = p_case_id and status = 'active' limit 1;
  if found then
    st := payment_plan_period_status(pl.id, v_as_of);
    -- Met, or not yet due this period. Only a MISSED period surfaces.
    if (st->>'met')::boolean or not (st->>'overdue_in_period')::boolean then
      return true;
    end if;
    return false;
  end if;

  select * into cc from collection_case where id = p_case_id;
  if not found then return false; end if;

  select bp.expected_payment_day into v_day
    from billing_profile bp
   where bp.resident_id = cc.resident_id and bp.payer_alias_id = cc.payer_alias_id
     and coalesce(bp.billing_active,true) and coalesce(bp.status,'active') <> 'inactive'
   limit 1;

  if v_day is not null then
    v_agreed := least(date_trunc('month', v_as_of)::date + (v_day - 1),
                      (date_trunc('month', v_as_of) + interval '1 month - 1 day')::date);
    if v_as_of <= v_agreed then return true; end if;
  end if;

  return false;
end $$;

grant execute on function collections_case_stood_down(uuid, date) to authenticated;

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

  -- A. MISSED PAYMENT PLAN. Ranks with broken promises: an arrangement that
  -- stopped being honoured is a conversation, not another dunning letter.
  insert into _wl
  select cc.id, null, pa.collections_track, 'plan_missed',
         case when pl.expected_amount is null
              then 'Payment plan - nothing received this month'
              else 'Payment plan - $'||to_char(pl.expected_amount,'FM999,990.00')
                   ||' expected by '||to_char((st->>'expected_by')::date,'Mon DD')
                   ||', $'||to_char((st->>'received_this_period')::numeric,'FM999,990.00')||' received' end,
         (v_date - (st->>'expected_by')::date), cc.balance_due, 'broken_promise'
  from collection_payment_plan pl
  join collection_case cc on cc.id = pl.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  cross join lateral payment_plan_period_status(pl.id, v_date) st
  where pl.status = 'active'
    and not (st->>'met')::boolean
    and (st->>'overdue_in_period')::boolean;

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
    and (v_date - ptp.promise_date) % 7 = 0
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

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

  insert into _wl
  select null, null, 'mastercare', 'remittance_unmatched',
         count(*)||' unmatched remittance lines', null, sum(r.amount), 'remittance'
  from mastercare_remittance r where r.match_status='unmatched' having count(*)>0;

  -- STAND-DOWN. A case on a current payment plan, or a payer whose agreed day
  -- has not arrived, is removed from EVERY section except plan_missed.
  delete from _wl w
   where w.collection_case_id is not null
     and w.reason <> 'plan_missed'
     and collections_case_stood_down(w.collection_case_id, v_date);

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
