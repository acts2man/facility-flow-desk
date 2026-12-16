-- Rolled-back dry run for 20261216214900_collections_queue_business_days.sql.
-- Paste: this header block, then the migration file, then the CHECKS block.
-- The final DO block always raises, so nothing is kept. build_collections_worklist
-- creates a temp table _wl that is only dropped at commit, so between calls the
-- proof RENAMES it out of the way (the Supabase MCP asks for a click on DROP).
begin;
create temp table _res (phase text, d date, section text, track text, reason text, items int, amount numeric);
do $b$
declare d date; k int := 0;
begin
  foreach d in array array['2026-12-18','2026-12-19','2026-12-20','2026-12-21','2026-12-24','2026-12-25','2026-12-31','2027-01-01','2027-01-04']::date[] loop
    insert into _res select 'before', d, x.* from public.build_collections_worklist(d, true) x;
    k := k + 1; execute format('alter table _wl rename to _wl_%s', k);
  end loop;
end $b$;
-- Collections queue: business days, every-3-business-days follow-up, and the
-- day-before / day-of call for payers who pay late.
--
-- From the 2026-12-16 collections meeting (decided by Leadership):
--   1. The queue is Monday to Friday. Nothing is put on a Saturday, Sunday or
--      holiday list; what those days find lands on the next work day.
--      Reminders BEFORE a due date move earlier instead (Friday covers the
--      weekend's "due tomorrow" calls).
--   2. Once an account is in the queue it comes back every 3 BUSINESS days
--      until it is worked, for every track except MasterCare (which stays a
--      14-day Friday batch).
--   3. A payer with a record of paying late gets a call the day before and the
--      day of the due date (the day after is the existing "due now" item).
--
-- What changes:
--   * collections_cadence.repeat_in_work_days (new, default false). private_pay,
--     program_fast and program_slow -> true with repeat_interval_days = 3.
--     MasterCare and "excluded" are not touched.
--   * collections_late_payers(as_of): resident + payer pairs where 3 or more of the
--     invoices due in the last 180 days were paid after grace, or are still
--     unpaid past grace. Internal (no client grant).
--   * build_collections_worklist: the live body (md5 40205828302f96721b8c3bb75445afcd,
--     identical to 20261214224500) plus the changes above. Grants and the
--     public, pg_temp search_path are kept.
--   * carry_forward_collections_worklist: does nothing on a non-work day. The
--     live function is renamed to carry_forward_collections_worklist_any_day
--     (body untouched) and a thin wrapper takes its name.
--
-- Nothing here touches invoices, payments, billing profiles or the billing
-- engine. It only decides which collections items appear on which day.

alter table public.collections_cadence
  add column if not exists repeat_in_work_days boolean not null default false;

comment on column public.collections_cadence.repeat_in_work_days is
  'true: repeat_interval_days counts business days (is_work_day) and the repeat starts once the payer''s grace period ends. false: calendar days, after the last post-due step.';

update public.collections_cadence
   set repeat_in_work_days = true, repeat_interval_days = 3, updated_at = now()
 where track in ('private_pay', 'program_fast', 'program_slow');

create or replace function public.collections_late_payers(p_as_of date default null)
returns table (resident_id uuid, payer_alias_id uuid, late_count int)
language sql stable security definer set search_path = public, pg_temp as $fn$
  -- Set-based on purpose: accounting_payment has no index on invoice_id, so a
  -- per-invoice lookup is far too slow; this reads each table once.
  with asof as (select coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date) as d),
  inv as (
    select ai.id, ai.resident_id, ai.payer_alias_id, ai.status, ai.balance, ai.due_date,
           coalesce(pa.grace_period_days, 5) as g
      from public.accounting_invoice ai
      join public.payer_alias pa on pa.id = ai.payer_alias_id, asof
     where coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null
       and ai.status <> 'void'
       and ai.due_date >= asof.d - 180 and ai.due_date < asof.d
  ),
  paid as (
    select x.invoice_id, max(x.payment_date) as paid_on
      from public.accounting_payment x
     where coalesce(x.is_soft_deleted, false) = false
       and x.invoice_id in (select id from inv)
     group by x.invoice_id
  )
  select inv.resident_id, inv.payer_alias_id,
         (count(*) filter (where (inv.status = 'paid' and p.paid_on > inv.due_date + inv.g)
                              or (inv.status <> 'paid' and inv.balance > 0 and asof.d > inv.due_date + inv.g)))::int
    from inv left join paid p on p.invoice_id = inv.id, asof
   group by inv.resident_id, inv.payer_alias_id
  having count(*) filter (where (inv.status = 'paid' and p.paid_on > inv.due_date + inv.g)
                              or (inv.status <> 'paid' and inv.balance > 0 and asof.d > inv.due_date + inv.g)) >= 3;
$fn$;

revoke all on function public.collections_late_payers(date) from public, anon, authenticated;
grant execute on function public.collections_late_payers(date) to service_role;

create or replace function public.build_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
)
returns table (out_section text, out_track text, out_reason text, out_items int, out_amount numeric)
language plpgsql security definer set search_path = public, pg_temp as $$

declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_dow  int  := extract(dow from coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
  -- WORK DAYS ONLY (2026-12-16). The collector works Monday to Friday, so a
  -- list for a Saturday, Sunday or holiday is never shown to anyone. The sweep
  -- still runs every calendar day (every ladder below matches an exact day),
  -- but whatever a non-work day finds is written onto the NEXT work day's list.
  v_work boolean := public.is_work_day(coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
  v_item_date date := case when public.is_work_day(coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date))
                           then coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date)
                           else public.add_work_days(coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date), 1) end;
  -- Reminders BEFORE a due date move EARLIER, not later: a "due tomorrow" call
  -- that falls on a Saturday is made on Friday. So a work day also covers the
  -- pre-due reminders of the non-work days up to the next work day, and a
  -- non-work day adds none.
  v_pre_to date := case when public.is_work_day(coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date))
                        then public.add_work_days(coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date), 1) - 1
                        else null end;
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
         'Hand-delivered - due in '||(ai.due_date - v_date)||' day'||case when (ai.due_date - v_date)=1 then '' else 's' end,
         -(ai.due_date - v_date), ai.balance, 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days_manual,'{}')) as d(n)
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and v_pre_to is not null and ai.due_date - d.n between v_date and v_pre_to
    and ai.delivery_status = 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date;

  insert into _wl
  select null, null, pa.collections_track,
         case when cad.pre_due_auto_send and cad.pre_due_auto_send_from is not null
               and v_date >= cad.pre_due_auto_send_from then 'pre_due_email_auto'
              else 'pre_due_email_batch' end,
         count(*)||' emailed payer'||case when count(*)=1 then '' else 's' end||
           ' - due in '||(ai.due_date - v_date)||' day'||case when (ai.due_date - v_date)=1 then '' else 's' end,
         -(ai.due_date - v_date), sum(ai.balance), 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days,'{}')) as d(n)
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and v_pre_to is not null and ai.due_date - d.n between v_date and v_pre_to
    and coalesce(ai.delivery_status,'') <> 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date
    and not public.collections_pays_automatically(ai.resident_id, ai.payer_alias_id)
  group by pa.collections_track, cad.pre_due_auto_send, cad.pre_due_auto_send_from, (ai.due_date - v_date);

  -- PAYS LATE: THE DAY BEFORE AND THE DAY OF (2026-12-16). A payer with a
  -- record of paying late (collections_late_payers) gets a call the day
  -- before the due date and on the due date itself, on top of everything else.
  -- The day after is already the first due_now item. Only tracks chased from
  -- day one (contact floor 0, i.e. private pay); program payers and MasterCare
  -- are never called before their floor.
  insert into _wl
  select cc.id, ai.id, pa.collections_track, 'pre_due_late_payer',
         'Pays late - '||case when ai.due_date = v_date then 'due today'
                              when ai.due_date = v_date + 1 then 'due tomorrow'
                              else 'due '||to_char(ai.due_date,'Dy Mon DD') end,
         -(ai.due_date - v_date), ai.balance, 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(array[1,0]) as d(n)
  join public.collections_late_payers(v_date) lp
    on lp.resident_id = ai.resident_id and lp.payer_alias_id = ai.payer_alias_id
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and cad.contact_floor_days = 0
    and v_pre_to is not null and ai.due_date - d.n between v_date and v_pre_to
    and coalesce(ai.collections_hold_until, v_date) <= v_date;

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
    -- A track that repeats in BUSINESS days (2026-12-16: every 3 business days
    -- for everything but MasterCare) comes back from the end of grace onward,
    -- not only after the whole ladder; a calendar-day track keeps the old rule.
    and (case when cad.repeat_in_work_days
              then (v_date - cc.oldest_due_date) > coalesce(pa.grace_period_days,5)
              else (v_date - cc.oldest_due_date) > coalesce((select max(x) from unnest(cad.post_due_days) x),0) end)
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = v_dow)
    and (cc.last_attempt_date is null
         or (case when cad.repeat_in_work_days
                  then public.add_work_days(cc.last_attempt_date, cad.repeat_interval_days) <= v_date
                  else (v_date - cc.last_attempt_date) >= cad.repeat_interval_days end))
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

  insert into _wl
  select null, null, 'mastercare', 'remittance_unmatched',
         count(*)||' unmatched remittance lines', null, sum(r.amount), 'remittance'
  from mastercare_remittance r where r.match_status='unmatched' having count(*)>0;

  -- USUAL PAYMENT METHOD (TKT-01039). A payer recorded as paying by Zelle,
  -- ACH or a recurring payment is not chased BEFORE the due date or inside the
  -- payer alias's grace window: the money is expected to arrive on its own.
  -- Past grace nothing changes (post_due / repeat / broken promises still run),
  -- so a payment that did not come is still chased.
  delete from _wl w
   using accounting_invoice ai
   where w.invoice_id = ai.id
     and w.reason in ('pre_due_manual', 'pre_due_late_payer', 'due_now')
     and public.collections_pays_automatically(ai.resident_id, ai.payer_alias_id);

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
    select v_item_date, w.collection_case_id, w.invoice_id, w.track, w.reason,
           w.reason_detail || case when v_work then '' else ' (found '||to_char(v_date,'Dy Mon DD')||')' end,
           w.days_offset, w.amt, w.section
    from _wl w on conflict do nothing;

    -- One open item per case per day, highest section wins (the same rule as
    -- above and as carry-forward): a non-work day writes onto the next work
    -- day's list, which also gets its own sweep.
    delete from collections_worklist_item a
    using collections_worklist_item b
    where a.work_date = v_item_date and b.work_date = v_item_date
      and a.status='open' and b.status='open'
      and a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
      and a.id <> b.id
      and ( (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                            when 'due_now' then 3 else 4 end)
          > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                            when 'due_now' then 3 else 4 end)
         or ( a.section = b.section and a.ctid > b.ctid ) );
  end if;

  return query select w.section, w.track, w.reason, count(*)::int, sum(w.amt)
               from _wl w group by 1,2,3 order by 1,2,3;
end $$;

revoke all on function public.build_collections_worklist(date, boolean) from public, anon, authenticated;
grant execute on function public.build_collections_worklist(date, boolean) to service_role;

-- Carry-forward: the existing function keeps its body under a new name; the
-- wrapper skips Saturdays, Sundays and holidays, so Friday's unworked items
-- wait on Friday's list and are carried straight onto the next work day.
alter function public.carry_forward_collections_worklist(date, boolean)
  rename to carry_forward_collections_worklist_any_day;

revoke all on function public.carry_forward_collections_worklist_any_day(date, boolean) from public, anon, authenticated;
grant execute on function public.carry_forward_collections_worklist_any_day(date, boolean) to service_role;

create or replace function public.carry_forward_collections_worklist(
  p_work_date date default null, p_dry_run boolean default true
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
begin
  if not public.is_work_day(v_date) then
    return jsonb_build_object('work_date', v_date, 'dry_run', p_dry_run,
      'skipped', 'not a work day; items wait for the next work day');
  end if;
  return public.carry_forward_collections_worklist_any_day(v_date, p_dry_run);
end $fn$;

revoke all on function public.carry_forward_collections_worklist(date, boolean) from public, anon, authenticated;
grant execute on function public.carry_forward_collections_worklist(date, boolean) to service_role;
-- CHECKS
do $c$
declare d date; k int := 100; v_cf jsonb; v_out jsonb; v_cnt_before int; v_cnt_after int; v_ins int;
begin
  foreach d in array array['2026-12-18','2026-12-19','2026-12-20','2026-12-21','2026-12-24','2026-12-25','2026-12-31','2027-01-01','2027-01-04']::date[] loop
    insert into _res select 'after', d, x.* from public.build_collections_worklist(d, true) x;
    k := k + 1; execute format('alter table _wl rename to _wl_%s', k);
  end loop;
  -- A real (non-dry) Saturday build writes onto Monday, inside this rolled-back transaction.
  select count(*) into v_cnt_before from collections_worklist_item where work_date = '2026-12-21';
  perform public.build_collections_worklist('2026-12-19', false); alter table _wl rename to _wl_done;
  select count(*) into v_ins from collections_worklist_item where work_date = '2026-12-19';
  select count(*) into v_cnt_after from collections_worklist_item where work_date = '2026-12-21';
  v_cf := public.carry_forward_collections_worklist('2026-12-19', false);
  select jsonb_build_object(
    'sat_rows_dated_sat', v_ins, 'monday_before', v_cnt_before, 'monday_after_sat_build', v_cnt_after,
    'carry_forward_sat', v_cf,
    'cadence', (select jsonb_agg(jsonb_build_object('t',track,'r',repeat_interval_days,'wd',repeat_in_work_days) order by sort_order) from collections_cadence),
    'pays_late_payers', (select count(*) from public.collections_late_payers('2026-12-16') l
         join resident r on r.id = l.resident_id and r.status='active'
         join payer_alias pa on pa.id = l.payer_alias_id and pa.collections_track='private_pay'),
    'search_path', (select proconfig::text from pg_proc where proname='build_collections_worklist'),
    'acl_any_day', (select proacl::text from pg_proc where proname='carry_forward_collections_worklist_any_day'),
    'results', (select jsonb_agg(jsonb_build_object('p',r.phase,'d',r.d,'s',r.section,'t',r.track,'r',r.reason,'n',r.items) order by r.d, r.phase, r.section, r.reason) from _res r))
  into v_out;
  raise exception 'ROLLBACK %', v_out;
end $c$;
