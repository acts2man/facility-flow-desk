-- Money orders / owner-cashed checks marked "cash not deposited" (data correction, owner decision 2026-12-30).
--
-- Payments 68c8a882 (10/08, $127.75, ref 110) and 0b07988f (12/14, $127.75, ref 115), LLC-0012, are money
-- orders that were cashed, not deposited. Payment cfd9b5d6 (12/03, $1,157.40, ref 0074449, LLC-0007) is a
-- Wells Fargo check, also cashed and not deposited (no matching deposit in any account) (the same as this resident's other money orders already marked that
-- way). They were posted as ordinary deposited checks, so they showed as "missing from the bank".
--   1. Set cash_not_deposited / cash_taken_by / cash_disposition on exactly those two rows, with the notes stamp
--      the Edit Payment dialog writes. The allocation trigger then splits them as when staff tick the box.
--      cash_taken_by uses the existing envelope wording because the money was picked up months ago; no
--      envelope pickup task is created by this file (those tasks are made only by the screen).
--   2. Take any open Check Deposits item / pickup task for them out (none exist on 2026-12-30; kept as a guard).
--   3. Record one completed Error Found row per payment for the person who posted it, for tracking.
-- No amount, invoice, payer, date or bank link changes. A row that no longer qualifies is skipped; re-running
-- is a no-op.

do $$
declare
  v_ids uuid[] := array['68c8a882-06ac-4db7-b6b3-d24412474915', '0b07988f-b59c-4efa-8c98-73ca5eaa528e',
                         'cfd9b5d6-4df0-43b0-94b3-405965f13083']::uuid[];
  v_taken  constant text := 'In the MJ envelope';
  v_reason constant text := 'Money order or Wells Fargo check - cashed, not deposited (marked cash not deposited).';
  v_made_by constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  v_marked int; v_n int := 0; v_tid uuid; v_ops uuid;
  d record; e record;
begin
  with target as (
    select ap.id,
           'CASH NOT DEPOSITED — cashed by ' || v_taken || ' — 1099 — Home '
             || coalesce(regexp_replace(f.name, '^#\d+\s*', ''), '—') || ' — ' || coalesce(ap.payment_date::text, '')
             || ' — marked 2026-12-30 by Leadership: money order or Wells Fargo check, cashed and picked up, not deposited' as stamp
      from public.accounting_payment ap
      left join public.facility f on f.id = ap.facility_id
     where ap.id = any (v_ids)
       and lower(coalesce(ap.method, '')) = 'check'
       and not coalesce(ap.is_soft_deleted, false)
       and ap.bank_transaction_id is null
       and not coalesce(ap.cash_not_deposited, false)
       and not exists (select 1 from public.bank_payment_match m where m.payment_id = ap.id)
  )
  update public.accounting_payment ap
     set cash_not_deposited = true,
         cash_taken_by      = v_taken,
         cash_disposition   = '1099',
         notes              = case when nullif(btrim(ap.notes), '') is null then t.stamp
                                   else t.stamp || ' — ' || ap.notes end
    from target t
   where ap.id = t.id;
  get diagnostics v_marked = row_count;
  raise notice 'Money orders marked cash not deposited: %', v_marked;

  for d in
    select distinct cd.id, cd.task_id
      from public.check_deposit cd
      join public.check_deposit_payment cdp on cdp.deposit_id = cd.id
     where cdp.payment_id = any (v_ids) and cd.status = 'to_deposit'
  loop
    update public.check_deposit
       set status = 'removed', removed_at = now(), removed_reason = v_reason, updated_at = now()
     where id = d.id and status = 'to_deposit';
    insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
    values (d.id, 'removed', null, jsonb_build_object('reason', v_reason));
    if d.task_id is not null then
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
             review_note = 'Closed automatically - taken out of Check Deposits: ' || v_reason
       where id = d.task_id and status in ('pending', 'rework', 'submitted');
    end if;
  end loop;

  update public.task
     set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
         review_note = 'Closed automatically - cash was picked up months ago (System, 2026-12-30).'
   where task_type = 'cash_envelope_pickup' and source_entity_id = any (v_ids)
     and status in ('pending', 'rework', 'submitted');

  v_ops := public.intercompany_send_assignee();  -- Operations holder (by role), closes the record row
  if v_ops is null or not exists (select 1 from public.user_profile where id = v_made_by) then
    raise warning 'Money orders: no Operations holder or posting user missing; Error Found rows not added';
    return;
  end if;
  for e in
    select ap.id, ap.payment_date, ap.reference_number, ap.amount, ap.resident_id, ap.facility_id,
           btrim(r.first_name || ' ' || r.last_name) nm
      from public.accounting_payment ap join public.resident r on r.id = ap.resident_id
     where ap.id = any (v_ids) and coalesce(ap.cash_not_deposited, false)
  loop
    if exists (select 1 from public.task t where t.task_type = 'error_found'
                 and t.source_entity_type = 'accounting_payment' and t.source_entity_id = e.id) then
      continue;
    end if;
    begin
    insert into public.task (title, task_type, status, source, priority, due_date, assigned_to, assigned_by,
                             resident_id, facility_id, error_type, error_made_by, error_what_wrong,
                             error_what_affected, error_corrected, error_review_outcome, source_entity_type,
                             source_entity_id, acceptance_criteria, closed_at, last_activity_at, error_closed_by)
    values (e.nm || ' - check #' || coalesce(e.reference_number, '') || ' (' || to_char(e.payment_date, 'MM/DD') || ') not marked cash not deposited',
            'error_found', 'approved', 'auto', 'normal', (now() at time zone 'America/Los_Angeles')::date,
            v_made_by, null, e.resident_id, e.facility_id, 'wrong_status_or_coding', v_made_by,
            'A ' || to_char(e.amount, 'FM$999,990.00') || ' money order / check that was cashed was posted as a deposited check instead of cash not deposited.',
            'It showed as a check missing from the bank on the checks-not-in-bank report.',
            true, null, 'accounting_payment', e.id,
            'Already corrected by System on 2026-12-30; recorded for tracking.', now(), now(), v_ops)
    returning id into v_tid;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'approved', null,
            'Recorded by System from the checks-not-in-bank review (Dec 2026). Already corrected: marked cash not deposited.');
    v_n := v_n + 1;
    exception when others then
      raise warning 'Money orders: Error Found row for payment % not added: %', e.id, sqlerrm;
    end;
  end loop;
  raise notice 'Money orders: % Error Found rows added', v_n;
end;
$$;
