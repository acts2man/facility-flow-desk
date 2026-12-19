-- Close the 9 "Verify final billing" tasks created by the 2026-11-30 bed lease
-- discharges (migration 20261219004300), on Leadership's instruction.
--
-- Checked first (read-only, 2026-12-19): every resident who had an active
-- MasterCare Long-Term profile before discharge already has a non-void
-- November 1-30 invoice, so no final invoice is missing. The other two had only
-- expired Recuperative profiles (no profile to bill).
--
-- Writes: task (status approved, close stamps, review note), one task_event per
-- task, and resolves each task's open "Upcoming task" reminder alert.
-- Acts only on these exact ids while they are still pending, so a re-run does
-- nothing. No invoice, payment or billing profile is touched.
do $$
declare
  v_ids uuid[] := array[
    '3f15eec5-7363-454c-84d6-e7bd9e43704a', -- WH
    'c906f69f-ba7c-45d4-863a-d351fa9c9f71', -- JL
    '94941c43-5625-4339-8a6a-03c2e02c4e12', -- LS
    '5e5290b5-54c1-4c5f-99f8-e10c4a7e50c3', -- DA
    '9698ceda-e587-4198-bca3-de7de7a8aede', -- SD
    '82af8c0d-effa-414a-bdb8-064f33283938', -- OS
    'b63c2647-9c99-4a70-81b7-ee124b1ce267', -- RS
    '93392b2b-d543-46a4-a6ec-0bc99428a6e2', -- MD
    'd9e17405-35f5-439d-aa78-bc1efe2e75e9'  -- SB
  ]::uuid[];
  v_note text := 'Closed by System (Leadership): final November billing verified. Every resident with an active MasterCare Long-Term profile has a November 1-30 invoice; residents with only expired Recuperative profiles had nothing to bill.';
  v_inv_before text;
  v_inv_after text;
  v_closed int;
  v_alerts int;
begin
  select md5(coalesce(string_agg(i::text, '|' order by i.id), ''))
    into v_inv_before
    from accounting_invoice i
   where i.resident_id::text in (
     select t.source_entity_id::text from task t where t.id = any(v_ids));

  with upd as (
    update task t
       set status = 'approved',
           reviewed_at = coalesce(t.reviewed_at, now()),
           closed_at = coalesce(t.closed_at, now()),
           review_note = v_note
     where t.id = any(v_ids)
       and t.task_type = 'discharge_billing_review'
       and t.status = 'pending'
    returning t.id
  ), ev as (
    insert into task_event (task_id, event, from_status, to_status, actor_id, detail, created_at)
    select u.id, 'approved', 'pending', 'approved', null, v_note, now() from upd u
    returning task_id
  )
  select count(*) into v_closed from ev;

  update system_alert a
     set resolved_at = now()
   where a.resolved_at is null
     and a.alert_type = 'task_reminder'
     and a.context_key in (select 'task_reminder_' || x::text from unnest(v_ids) x);
  get diagnostics v_alerts = row_count;

  select md5(coalesce(string_agg(i::text, '|' order by i.id), ''))
    into v_inv_after
    from accounting_invoice i
   where i.resident_id::text in (
     select t.source_entity_id::text from task t where t.id = any(v_ids));

  if v_inv_before <> v_inv_after then
    raise exception 'Invoices changed for these residents; aborting';
  end if;

  raise notice 'closed % tasks, resolved % reminder alerts', v_closed, v_alerts;
end $$;
