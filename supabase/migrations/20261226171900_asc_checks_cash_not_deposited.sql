-- ASC checks: mark as "cash not deposited" (data correction, owner decision 2026-12-24).
--
-- Checks from the ASC payer (Wells Fargo checks) are cashed by the owners and never mobile deposited.
-- Ten ASC check payments posted between 2026-07-02 and 2026-12-17 were posted as ordinary deposited
-- checks, so they showed up as "missing from the bank" and three of them opened Check Deposits items
-- for the depositor. This file:
--   1. sets cash_not_deposited / cash_taken_by / cash_disposition on exactly those ten rows (by id),
--      with the same notes stamp the Edit Payment dialog writes. The existing allocation trigger
--      (tg_accounting_payment_cash_allocation) then splits each one by the active cash_allocation_rule,
--      exactly as when staff tick the box on screen.
--   2. takes the three open Check Deposits items for checks 8110, 8111, 8112 out of the queue and
--      cancels their deposit tasks, the same way check_deposit_remove() does.
--
-- No amount, invoice, payer, date or bank link changes. A row that no longer qualifies (voided, now
-- linked to a bank deposit, already marked, or not an ASC check) is skipped, so re-running is a no-op.
-- Older ASC checks (before 2026-06-24) and ASC ACH payments are deliberately not touched.

do $$
declare
  v_ids uuid[] := array[
    'cc9e4de9-bdb5-4536-b45c-9db1690b8edb', -- 2026-07-02  3555.93  #7684
    'f5d27741-9ea7-44a3-9093-7d6f6cad32d9', -- 2026-07-20  1120.00  #7692
    '1f4a7612-3784-4138-9ce1-1ea4834bfb69', -- 2026-07-22  3755.93  #7720
    'ea47d4e6-69f4-46e2-ab30-2e0a7e0d194a', -- 2026-08-06  3755.93  #7727
    'f333b850-12e3-4e51-8dad-1118c85b6a9f', -- 2026-08-06  3555.93  #7726
    '4ea71ad2-3183-44ad-8008-4def278ec605', -- 2026-11-09  3755.93  #8019 (1 of 2)
    '9bd5d218-f7f0-4cc3-955f-c3428f3fd896', -- 2026-11-09  3755.93  #8019 (2 of 2)
    'ff2248e4-61e5-4ed6-abb8-2912d489d24a', -- 2026-12-17  3755.93  #8112
    'f3afacc1-01a0-4b78-8310-2ba38fe0af36', -- 2026-12-17  3555.93  #8111
    'b7aa4875-911f-4bdc-abc1-0e491fd6dc4d'  -- 2026-12-17  3033.33  #8110
  ]::uuid[];
  v_taken  constant text := 'Owners (ASC check)';
  v_reason constant text := 'ASC check - cashed by the owners, not deposited (marked cash not deposited).';
  v_marked int;
  d record;
begin
  with target as (
    select ap.id,
           'CASH NOT DEPOSITED — cashed by ' || v_taken || ' — 1099 — Home '
             || coalesce(f.name, ap.facility_id::text, '—') || ' — ' || coalesce(ap.payment_date::text, '')
             || ' — marked 2026-12-24 by Leadership: ASC checks are cashed by the owners, not deposited' as stamp
      from public.accounting_payment ap
      join public.payer_alias pa on pa.id = ap.payer_alias_id
      left join public.facility f on f.id = ap.facility_id
     where ap.id = any (v_ids)
       and pa.canonical = 'asc'
       and lower(coalesce(ap.method, '')) = 'check'
       and not coalesce(ap.is_soft_deleted, false)
       and ap.bank_transaction_id is null
       and not coalesce(ap.cash_not_deposited, false)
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
  raise notice 'ASC checks marked cash not deposited: %', v_marked;

  for d in
    select distinct cd.id, cd.task_id
      from public.check_deposit cd
      join public.check_deposit_payment cdp on cdp.deposit_id = cd.id
      join public.accounting_payment ap on ap.id = cdp.payment_id
     where cdp.payment_id = any (v_ids)
       and cd.status = 'to_deposit'
       and coalesce(ap.cash_not_deposited, false)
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
      if found then
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (d.task_id, 'cancelled', 'pending', 'cancelled', null, 'Taken out of Check Deposits: ' || v_reason);
      end if;
    end if;
    raise notice 'Check Deposits item removed: %', d.id;
  end loop;
end;
$$;
