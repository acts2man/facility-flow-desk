-- Resident CDF (#16, LLC-0006): intercompany transfer clean-up. Owner-approved 2026-12-29 (items 2 and 3 of the review).
--   * cancel the pending 11/16 $3,040.50 transfer Loving Legacy -> Legacy Lane (its invoice was already paid)
--   * add a pending $1,216.20 transfer Legacy Lane (...9090) -> Loving Legacy (...4996) for LLC0009-INV-2026-0020,
--     as a cash-only transfer (invoice_id null: the invoice is already paid, so confirming posts nothing), plus the usual "send bank transfer" task for the operations holder (intercompany_send_assignee()).
-- No invoice, payment or billing profile is touched. Guarded: if the state differs from what was read, nothing changes.
do $cdf$
declare
  v_res     constant uuid := 'f4782907-447d-47e0-95f9-5150c9680ab9';
  v_ict_old constant uuid := '1520effc-9ab8-41e1-b41c-f6c3b150e99f';
  v_inv0020 constant uuid := 'a84c807a-9e58-4fd7-9201-100821d435d0';
  v_ba4996  constant uuid := 'be128ae5-a842-4c00-b14b-dd4c120e3e50';
  v_ba9090  constant uuid := '422e79e4-0390-4dae-bc0a-84fedd225561';
  v_today   date := (now() at time zone 'America/Los_Angeles')::date;
  v_new_ict uuid; v_sender uuid; v_task uuid;
begin
  if not exists (select 1 from public.intercompany_transfer where id = v_ict_old and status = 'pending' and amount = 3040.50)
     or not exists (select 1 from public.accounting_invoice where id = v_inv0020 and resident_id = v_res and status = 'paid' and total = 1216.20)
     or exists (select 1 from public.intercompany_transfer where resident_id = v_res and status <> 'canceled'
                  and (invoice_id = v_inv0020 or reference = 'ICT LLC0009-INV-2026-0020 (paid into ...9090 on 11/23)')) then
    raise warning 'CDF ICT: state no longer as read on 2026-12-29, nothing changed';
    return;
  end if;

  update public.intercompany_transfer
     set status = 'canceled', canceled_at = now(),
         cancel_reason = 'Not needed: invoice LLC0006-INV-2026-0132 was paid by MasterCare''s 11/23 deposit into Legacy Lane (...9090). Which period MasterCare''s 11/16 $3,040.50 deposit in ...4996 was for is still open and is being asked separately.'
   where id = v_ict_old and status = 'pending';
  if not found then raise exception 'CDF ICT: % not canceled', v_ict_old; end if;
  -- same clean-up the app's cancel does: drop the in-transit collections hold it left on LLC0006-INV-2026-0132 (paid)
  update public.accounting_invoice set collections_hold_until = null, collections_hold_reason = null
   where number = 'LLC0006-INV-2026-0132' and resident_id = v_res and collections_hold_reason = 'funds_in_transit_intercompany';

  insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, reference, reason, reason_id,
                                            status, payment_method, from_bank_account_id, to_bank_account_id, created_by_email)
  values ('LLC-0006', 'LLC-0009', v_res, null, 1216.20, 'ICT LLC0009-INV-2026-0020 (paid into ...9090 on 11/23)',
          'MasterCare''s 11/23 $1,851.79 deposit into Legacy Lane (...9090) covered $1,216.20 for Loving Legacy invoice LLC0009-INV-2026-0020 (6/16-6/22) plus $635.59 for LLC0006-INV-2026-0132. The CRM payment is already posted; this moves the $1,216.20 to Loving Legacy (...4996).',
          'f39058ae-bbe6-4be6-8927-011f9a0f4e95', 'pending', 'intercompany', v_ba9090, v_ba4996, 'system')
  returning id into v_new_ict;

  v_sender := public.intercompany_send_assignee();
  if v_sender is not null then
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values ('Send bank transfer $1,216.20: Legacy Lane ...9090 to Loving Legacy ...4996',
            'MasterCare paid a Loving Legacy invoice (LLC0009-INV-2026-0020, 6/16-6/22) into Legacy Lane on 11/23 as part of a $1,851.79 deposit.'
              || E'\nAmount: $1,216.20' || E'\nFrom: Legacy Lane ...9090' || E'\nTo: Loving Legacy ...4996'
              || E'\nSend it at the bank, then on Intercompany Transfers press Transfer on it and enter the date you sent it '
              || 'and the date it should arrive. Accounting then gets a task to check the bank on that date.'
              || E'\nOpen: /intercompany-transfers',
            'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
            v_today, 'normal', 'auto', 'intercompany_send',
            v_sender, v_sender, v_sender, 'pending', 'intercompany_transfer', v_new_ict, 'accounting', now())
    returning id into v_task;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', null, 'Created with an owner-approved intercompany transfer correction');
  end if;

  raise notice 'CDF ICT: % canceled, new ICT %, send task %', v_ict_old, v_new_ict, v_task;
end
$cdf$;
