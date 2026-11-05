-- Usage: replace __D__ with a date (all occurrences, e.g. sed "s/__D__/2026-11-03/g"). Pure SELECT;
-- it also calls build_collections_worklist(date, true), the live dry run, to check the re-creation.
-- READ-ONLY SQL re-creation of build_collections_worklist for one date, in two
-- versions: "before" = live rules; "after" = live rules with the repeat rule
-- changed as in the migration (non-MasterCare cases read the last date a person
-- contacted them). Every other rule is copied verbatim from the live function.
-- Also calls the live function in dry-run mode to check the "before" re-creation.
with d as (select date '__D__' as v, extract(dow from date '__D__')::int as dow),
vers as (select unnest(array['before','after']) as ver),
eff as (
  select e.id, e.collection_case_id, e.contact_date,
         (coalesce(e.outcome,'') in ('reminder_resent','statement_sent')
          or coalesce(e.contact_method,'') = 'system'
          or (e.contact_method = 'email' and e.outcome = 'other' and exists (
                select 1 from collection_case cc
                  join accounting_invoice ai on ai.resident_id = cc.resident_id
                  join invoice_delivery_log l on l.invoice_id = ai.id
                 where cc.id = e.collection_case_id and l.error is null
                   and coalesce(l.forced_real,false) = false and l.caller_source = 'user'
                   and l.sent_at between e.created_at - interval '10 minutes' and e.created_at))) as is_sys
  from collection_effort e),
lw as (
  select cc.id,
         greatest((select max(f.contact_date) from eff f where f.collection_case_id = cc.id and not f.is_sys),
                  case when cc.last_attempt_date is not null and not exists (
                         select 1 from eff f where f.collection_case_id = cc.id
                            and f.contact_date = cc.last_attempt_date and f.is_sys)
                       then cc.last_attempt_date end) as last_worked
  from collection_case cc),
r1 as (
  select 1 as rule_no, cc.id as case_id, null::uuid as invoice_id, pa.collections_track as track, 'plan_missed' as reason,
         case when pl.expected_amount is null
              then 'Payment plan - nothing received this month'
              else 'Payment plan - $'||to_char(pl.expected_amount,'FM999,990.00')
                   ||' expected by '||to_char((st->>'expected_by')::date,'Mon DD')
                   ||', $'||to_char((st->>'received_this_period')::numeric,'FM999,990.00')||' received' end as reason_detail,
         cc.balance_due as amt, 'broken_promise' as section
  from d, collection_payment_plan pl
  join collection_case cc on cc.id = pl.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  cross join lateral payment_plan_period_status(pl.id, (select v from d)) st
  where pl.status = 'active' and not (st->>'met')::boolean and (st->>'overdue_in_period')::boolean),
r2 as (
  select 2, cc.id, ptp.invoice_id, pa.collections_track, 'broken_promise',
         'Promised $'||to_char(ptp.amount,'FM999,999,990.00')||' by '||to_char(ptp.promise_date,'Mon DD')||' - not received',
         ptp.amount, 'broken_promise'
  from d, promise_to_pay ptp
  join collection_case cc on cc.id = ptp.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  where ptp.status in ('broken','partial') and coalesce(ptp.created_by,'') <> 'mastercare_remittance_import'
    and (d.v - ptp.promise_date) % 7 = 0
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= d.v)),
r3 as (
  select 3, cc.id, ai.id, pa.collections_track, 'pre_due_manual',
         'Hand-delivered - due in '||dd.n||' day'||case when dd.n=1 then '' else 's' end, ai.balance, 'due_soon'
  from d, accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days_manual,'{}')) as dd(n)
  left join collection_case cc on cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = d.v + dd.n and ai.delivery_status = 'manual_delivered'
    and coalesce(ai.collections_hold_until, d.v) <= d.v),
r4 as (
  select 4, null::uuid, null::uuid, pa.collections_track,
         case when cad.pre_due_auto_send and cad.pre_due_auto_send_from is not null and d.v >= cad.pre_due_auto_send_from
              then 'pre_due_email_auto' else 'pre_due_email_batch' end,
         count(*)||' emailed payer'||case when count(*)=1 then '' else 's' end||' - due in '||dd.n||' day'||case when dd.n=1 then '' else 's' end,
         sum(ai.balance), 'due_soon'
  from d, accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days,'{}')) as dd(n)
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = d.v + dd.n and coalesce(ai.delivery_status,'') <> 'manual_delivered'
    and coalesce(ai.collections_hold_until, d.v) <= d.v
  group by d.v, pa.collections_track, cad.pre_due_auto_send, cad.pre_due_auto_send_from, dd.n),
r5 as (
  select 5, cc.id, ai.id, pa.collections_track, 'due_now',
         case when (d.v - ai.due_date) = 1 then 'Due yesterday - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD')
              else (d.v - ai.due_date)||' days past due - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD') end,
         ai.balance, 'due_now'
  from d, accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  left join collection_case cc on cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date < d.v and d.v <= ai.due_date + coalesce(pa.grace_period_days,5)
    and coalesce(ai.collections_hold_until, d.v) <= d.v and cad.contact_floor_days = 0),
r6 as (
  select 6, cc.id, null::uuid, pa.collections_track, 'post_due', dd.n||' days past due', cc.balance_due,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end
  from d, collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.post_due_days,'{}')) as dd(n)
  where cc.status <> 'closed' and cc.oldest_due_date is not null
    and cc.oldest_due_date = d.v - dd.n
    and (d.v - cc.oldest_due_date) >= cad.contact_floor_days
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = d.dow)),
r7 as (   -- THE ONLY RULE THAT DIFFERS BETWEEN THE TWO VERSIONS
  select vs.ver, 7 as rule_no, cc.id as case_id, null::uuid as invoice_id, pa.collections_track as track, 'repeat' as reason,
         case when la.last_dt is null then 'Never contacted' else 'No contact in '||(d.v - la.last_dt)||' days' end as reason_detail,
         cc.balance_due as amt,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end as section
  from d, vers vs, collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  join lw on lw.id = cc.id
  cross join lateral (select case when vs.ver = 'before' or pa.collections_track = 'mastercare'
                                  then cc.last_attempt_date else lw.last_worked end as last_dt) la
  where cc.status <> 'closed' and cad.repeat_interval_days is not null
    and cc.oldest_due_date is not null
    and (d.v - cc.oldest_due_date) >= cad.contact_floor_days
    and (d.v - cc.oldest_due_date) > coalesce((select max(x) from unnest(cad.post_due_days) x),0)
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = d.dow)
    and (la.last_dt is null or (d.v - la.last_dt) >= cad.repeat_interval_days)
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= d.v)),
r8 as (
  select 8, null::uuid, null::uuid, 'mastercare', 'remittance_unmatched', count(*)||' unmatched remittance lines', sum(r.amount), 'remittance'
  from mastercare_remittance r where r.match_status='unmatched' having count(*)>0),
common as (select * from r1 union all select * from r2 union all select * from r3 union all select * from r4
           union all select * from r5 union all select * from r6 union all select * from r8),
allr as (
  select vs.ver, c.* from vers vs cross join common c
  union all select * from r7),
ord as (
  select a.*, a.rule_no * 1000000 + row_number() over (partition by a.ver, a.rule_no
            order by a.case_id, a.invoice_id, a.reason_detail) as o,
         case a.section when 'broken_promise' then 1 when 'overdue' then 2 when 'due_now' then 3 else 4 end as srank
  from allr a),
kept as (select o2.* from ord o2, d
         where o2.case_id is null or o2.reason = 'plan_missed'
            or not collections_case_stood_down(o2.case_id, d.v)),
m1 as (select k.*, min(k.srank) over (partition by k.ver, k.case_id) as minr from kept k),
m2 as (select m.*, min(m.o) over (partition by m.ver, m.case_id, m.section) as mino from m1 m
       where m.case_id is null or m.srank = m.minr),
fin as (select m2.*, row_number() over (partition by m2.ver, m2.case_id, m2.invoice_id, m2.reason order by m2.o) as rk
          from m2 where case_id is null or o = mino),
b as (select * from fin where ver = 'before'),
a as (select * from fin where ver = 'after'),
live as (select out_section, out_track, out_reason, out_items, out_amount
           from build_collections_worklist((select v from d), true)),
mine as (select section, track, reason, count(*)::int n, sum(amt) amt from b group by 1,2,3),
chk as (
  select count(*) filter (where l.out_items is distinct from m.n or l.out_amount is distinct from m.amt) as mismatched_groups,
         count(*) as groups, coalesce(sum(l.out_items),0) as live_items, coalesce(sum(m.n),0) as recreated_items
  from live l full join mine m on m.section = l.out_section and m.track = l.out_track and m.reason = l.out_reason),
j as (
  select coalesce(a.case_id,b.case_id) case_id, coalesce(a.track,b.track) track,
         case when b.reason is null then 'APPEARS' when a.reason is null then 'DISAPPEARS'
              when a.section is distinct from b.section or a.reason_detail is distinct from b.reason_detail
                or a.amt is distinct from b.amt then 'CHANGED' end as change,
         b.section||' | '||b.reason||' | '||b.reason_detail before_row,
         a.section||' | '||a.reason||' | '||a.reason_detail after_row
  from a full join b on a.case_id is not distinct from b.case_id and a.invoice_id is not distinct from b.invoice_id
                     and a.reason = b.reason and a.rk = b.rk)
select 'DIFF' kind, j.change, j.track, nullif(btrim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'') resident,
       j.before_row, j.after_row, cc.last_attempt_date::text stored_last_attempt, lw.last_worked::text last_person_contact,
       cc.next_follow_up_date::text next_follow_up,
       (select e.contact_date||' '||e.contact_method||'/'||e.outcome||case when f.is_sys then ' [system]' else '' end
          from collection_effort e join eff f on f.id = e.id
         where e.collection_case_id = cc.id order by e.contact_date desc, e.created_at desc limit 1) latest_effort
from j left join collection_case cc on cc.id = j.case_id left join lw on lw.id = cc.id
left join resident r on r.id = cc.resident_id
where j.change is not null
union all
select 'SUMMARY', null, t.track, null,
       'before items='||count(*) filter (where t.ver='before')||' $'||coalesce(sum(t.amt) filter (where t.ver='before'),0),
       'after items='||count(*) filter (where t.ver='after')||' $'||coalesce(sum(t.amt) filter (where t.ver='after'),0),
       null, null, null, null
from fin t group by t.track
union all
select 'MC_IDENTICAL',
       ((select count(*) from (select case_id, invoice_id, reason, section, reason_detail, amt from b where track='mastercare'
                               except all select case_id, invoice_id, reason, section, reason_detail, amt from a where track='mastercare') x)
      + (select count(*) from (select case_id, invoice_id, reason, section, reason_detail, amt from a where track='mastercare'
                               except all select case_id, invoice_id, reason, section, reason_detail, amt from b where track='mastercare') y) = 0)::text,
       'mastercare', null,
       'mc before='||(select count(*) from b where track='mastercare'),
       'mc after='||(select count(*) from a where track='mastercare'), null, null, null, null
union all
select 'CHECK_vs_LIVE_FUNCTION', null, null, null,
       'live function items='||live_items||', re-created before items='||recreated_items,
       'groups='||groups||', mismatched groups='||mismatched_groups, null, null, null, null
from chk
order by 1, 3, 4;
