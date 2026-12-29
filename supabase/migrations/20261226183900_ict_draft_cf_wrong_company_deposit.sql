-- Draft ONE intercompany transfer for a check that was deposited into the wrong company's bank account.
--
-- Leadership asked (2026-12-24) for transfers to be drafted for six checks that were posted to one company but whose money
-- appears to have gone into another company's account. Each was checked for another explanation in the receiving company.
-- Only one passed; the other five are held and drafted by nobody:
--   - $3,800 x2 into Golden Heritage (8/24, 9/8): that company has its own resident paying $3,800 a month by check, with
--     unlinked payments on 8/20 and 9/7, so those deposits are probably hers.
--   - $1,444.07 into Golden Legacy (9/8): two Golden Legacy residents paid that same amount by check on 9/1 and 9/3.
--   - $500 money order into Golden Legacy (7/7): deposited before the money order's date (7/10), and a Golden Legacy
--     resident had a $500 July invoice open.
--   - $5,000 into Sacramento Senior Care (7/20): already coded on 2026-12-23 as consulting fee income.
--
-- The one drafted here: check #1431670 (resident C.F., $1,385.87, 7 payment rows dated 2026-09-15 on Legacy Lane Senior Living
-- LLC, LLC-0006) has no bank link, and Loving Legacy Senior Care LLC (LLC-0009) account ending 4996 shows an unclaimed mobile
-- deposit of exactly $1,385.87 on 2026-10-01 (bank_transaction c1cbc876...). No payment or invoice of that amount exists in
-- Loving Legacy around that date.
--
-- Same shape as check_deposit_draft_transfer() (migration 20261218144100): a PENDING transfer with no invoice (confirming
-- it posts no payment; the check already paid its invoices), plus one 'intercompany_send' task for the person who sends
-- bank transfers (intercompany_send_assignee(): the 'operations' token holder, else the oldest executive director). The
-- existing trigger closes that task when the transfer is marked in transit or confirmed, and cancels it if the transfer is
-- canceled. check_deposit_id stays NULL (the check never had a Check Deposits item).
--
-- Guarded: does nothing if a live transfer of this amount between these companies for this resident already exists, if the
-- payments are no longer 7 rows totalling $1,385.87 with no bank link, or if the bank line is no longer unclaimed.
-- Writes intercompany_transfer, task and task_event only. No payment, invoice, billing or bank row is written.

do $$
declare
  v_resident   constant uuid := 'f4782907-447d-47e0-95f9-5150c9680ab9';
  v_bank_txn   constant uuid := 'c1cbc876-c014-4a38-ad3f-9d205ae92e71';
  v_from_acct  constant uuid := 'be128ae5-a842-4c00-b14b-dd4c120e3e50';  -- Loving Legacy ...4996
  v_to_acct    constant uuid := '422e79e4-0390-4dae-bc0a-84fedd225561';  -- Legacy Lane ...9090
  v_amount     constant numeric := 1385.87;
  v_reason     uuid;
  v_ict        uuid;
  v_task       uuid;
  v_sender     uuid;
  v_n          int;
  v_sum        numeric;
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if exists (select 1 from public.intercompany_transfer
              where resident_id = v_resident and amount = v_amount
                and from_llc_id = 'LLC-0009' and to_llc_id = 'LLC-0006' and status <> 'canceled') then
    raise notice 'ICT already exists; nothing to do';
    return;
  end if;

  select count(*), sum(amount) into v_n, v_sum
    from public.accounting_payment
   where resident_id = v_resident and reference_number = '1431670' and llc_id = 'LLC-0006'
     and payment_date = date '2026-09-15' and bank_transaction_id is null
     and not coalesce(is_soft_deleted, false) and coalesce(status, '') <> 'reversed'
     and not coalesce(cash_not_deposited, false);
  if v_n <> 7 or v_sum is distinct from v_amount then
    raise notice 'payments changed (% rows, %); nothing drafted', v_n, v_sum;
    return;
  end if;

  if not exists (select 1 from public.bank_transaction t
                  where t.id = v_bank_txn and t.bank_account_id = v_from_acct and t.amount = v_amount
                    and t.transaction_date = date '2026-10-01' and t.status = 'pending_coding')
     or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank_txn)
     or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank_txn) then
    raise notice 'bank line no longer unclaimed; nothing drafted';
    return;
  end if;

  select id into v_reason from public.intercompany_reason
   where lower(label) = lower('Internal deposit error (our mistake)') limit 1;

  insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by,
                                            reference, reason, reason_id, status, payment_method,
                                            from_bank_account_id, to_bank_account_id, check_deposit_id)
  values ('LLC-0009', 'LLC-0006', v_resident, null, v_amount, null,
          'Check #1431670 deposited to wrong account (...4996)',
          'Drafted from the 2026-12-24 check hunt. Check #1431670 for Legacy Lane Senior Living LLC was mobile deposited '
            || 'into Loving Legacy Senior Care LLC''s account ending 4996 on 10/01/2026. The check already paid its invoices '
            || 'in the CRM, so confirming this transfer posts no payment; it only moves the cash to Legacy Lane Senior '
            || 'Living LLC''s account ending 9090.',
          v_reason, 'pending', 'intercompany', v_from_acct, v_to_acct, null)
  returning id into v_ict;

  v_sender := public.intercompany_send_assignee();
  if v_sender is not null then
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values (
      'Send bank transfer $1,385.87: Loving Legacy Senior Care LLC ...4996 to Legacy Lane Senior Living LLC ...9090',
      'Check #1431670 for Legacy Lane Senior Living LLC was deposited into the wrong account (Loving Legacy Senior Care '
        || 'LLC ...4996, mobile deposit 10/01/2026). The CRM drafted the intercompany transfer to move it back.'
        || E'\nAmount: $1,385.87'
        || E'\nFrom: Loving Legacy Senior Care LLC ...4996'
        || E'\nTo: Legacy Lane Senior Living LLC ...9090'
        || E'\nSend it at the bank, then on Intercompany Transfers press Transfer on it and enter the date you sent it '
        || 'and the date it should arrive. Accounting then gets a task to check the bank on that date.'
        || E'\nFive other possible wrong-company deposits from the same review were held, not drafted, because '
        || 'something in the receiving company may explain them; they wait on a person to check.'
        || E'\nOpen: /intercompany-transfers',
      'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
      v_today, 'normal', 'auto', 'intercompany_send',
      v_sender, v_sender, v_sender, 'pending', 'intercompany_transfer', v_ict,
      'accounting', now()
    )
    returning id into v_task;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', null,
            'Created for a check found deposited into the wrong company''s account (2026-12-24 check review)');
  end if;

  raise notice 'drafted transfer % task %', v_ict, v_task;
end;
$$;
