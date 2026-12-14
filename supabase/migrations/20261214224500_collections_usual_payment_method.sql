-- TKT-01039: "Assign a usual payment method to a resident who always pays by
-- Zelle, ACH or a recurring payment, so we don't bother them when the payment
-- should already be coming in."
--
-- Design: a COLLECTIONS setting, not a billing-profile column. The collections
-- design rule (collections_case_stood_down, src/lib/paymentArrangements.js) is
-- that nothing on the billing profile changes how collections behaves, so this
-- lives in its own table, keyed by resident + payer, written only through one
-- gated function.
--
-- Effect, and only this: build_collections_worklist leaves such a payer out of
-- the pre-due rows (hand-delivered and the emailed batch) and the "due now /
-- inside grace" rows. Past the payer alias's grace window the payer is chased
-- exactly as today. Nothing here touches an invoice, a balance, a due date, a
-- late fee, a billing profile or the billing cycle.
--
-- build_collections_worklist body: live's (md5 of prosrc dcc43328407a80d87aa7ee46b248703e
-- on 2026-12-14, identical to 20260902180106) plus the two marked TKT-01039 edits.
--
-- Who can read / write: collection_usual_payment_method is readable only by the
-- finance seats (can_use_billing_money_tables(), the same gate as the other
-- collections money tables) and writable by nobody directly; the setter function
-- checks that same gate. anon has nothing.

create table if not exists public.collection_usual_payment_method (
  id              uuid primary key default gen_random_uuid(),
  resident_id     uuid not null references public.resident(id) on delete cascade,
  payer_alias_id  uuid not null references public.payer_alias(id),
  method          text not null check (method in ('none', 'zelle', 'ach', 'recurring')),
  note            text check (note is null or char_length(note) <= 500),
  set_by          uuid,
  set_at          timestamptz not null default now(),
  constraint collection_usual_payment_method_one_per_payer unique (resident_id, payer_alias_id)
);

alter table public.collection_usual_payment_method enable row level security;
revoke all on table public.collection_usual_payment_method from public, anon, authenticated;
grant select on table public.collection_usual_payment_method to authenticated;
grant all on table public.collection_usual_payment_method to service_role;

drop policy if exists collection_usual_payment_method_select_finance on public.collection_usual_payment_method;
create policy collection_usual_payment_method_select_finance on public.collection_usual_payment_method
  for select to authenticated
  using ((select public.can_use_billing_money_tables()));

-- True when this resident's payer is recorded as paying on its own.
create or replace function public.collections_pays_automatically(p_resident_id uuid, p_payer_alias_id uuid)
returns boolean
language sql stable security definer set search_path = public as $fn$
  select exists (
    select 1 from public.collection_usual_payment_method m
     where m.resident_id = p_resident_id
       and m.payer_alias_id = p_payer_alias_id
       and m.method <> 'none')
$fn$;
revoke all on function public.collections_pays_automatically(uuid, uuid) from public, anon, authenticated;
grant execute on function public.collections_pays_automatically(uuid, uuid) to service_role;

-- The only writer. 'none' clears the setting (the row stays, with who and when).
create or replace function public.collections_set_usual_payment_method(
  p_resident_id uuid, p_payer_alias_id uuid, p_method text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_row    public.collection_usual_payment_method;
begin
  if not public.can_use_billing_money_tables() then
    raise exception 'Only finance staff can set a usual payment method' using errcode = '42501';
  end if;
  if v_method not in ('none', 'zelle', 'ach', 'recurring') then
    raise exception 'Unknown payment method: %', p_method using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Note is too long (500 characters at most)' using errcode = '22023';
  end if;
  if not exists (select 1 from public.resident where id = p_resident_id) then
    raise exception 'Unknown resident' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.payer_alias where id = p_payer_alias_id) then
    raise exception 'Unknown payer' using errcode = 'P0002';
  end if;

  insert into public.collection_usual_payment_method as m
         (resident_id, payer_alias_id, method, note, set_by, set_at)
  values (p_resident_id, p_payer_alias_id, v_method, v_note,
          public.effective_actor_uuid(auth.uid()), now())
  on conflict (resident_id, payer_alias_id) do update
     set method = excluded.method, note = excluded.note,
         set_by = excluded.set_by, set_at = excluded.set_at
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'method', v_row.method, 'set_at', v_row.set_at);
end $fn$;
revoke all on function public.collections_set_usual_payment_method(uuid, uuid, text, text) from public, anon;
grant execute on function public.collections_set_usual_payment_method(uuid, uuid, text, text) to authenticated, service_role;

create or replace function public.build_collections_worklist(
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
    and not public.collections_pays_automatically(ai.resident_id, ai.payer_alias_id)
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

  -- USUAL PAYMENT METHOD (TKT-01039). A payer recorded as paying by Zelle,
  -- ACH or a recurring payment is not chased BEFORE the due date or inside the
  -- payer alias's grace window: the money is expected to arrive on its own.
  -- Past grace nothing changes (post_due / repeat / broken promises still run),
  -- so a payment that did not come is still chased.
  delete from _wl w
   using accounting_invoice ai
   where w.invoice_id = ai.id
     and w.reason in ('pre_due_manual', 'due_now')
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
    select v_date, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
           w.days_offset, w.amt, w.section
    from _wl w on conflict do nothing;
  end if;

  return query select w.section, w.track, w.reason, count(*)::int, sum(w.amt)
               from _wl w group by 1,2,3 order by 1,2,3;
end $$;
revoke all on function public.build_collections_worklist(date, boolean) from public, anon, authenticated;
grant execute on function public.build_collections_worklist(date, boolean) to service_role;
