-- One resident check (#741, LLC-0006, 10/06/2026) was posted for $687.60. The check photo and the
-- bank both show $644.40: an untied MOBILE DEPOSIT of $644.40 on 10/06/2026 in the same company.
-- Leadership asked (2026-12-30) to correct the amount and log it as an Error Found correction.
--
-- 1. The payment's amount is set to $644.40 in place (old amount kept in its notes and in the
--    audit log). edit_payment_amount is NOT used: it voids and re-inserts the row, and the insert
--    would open a new Check Deposits item and task for a check deposited in October.
--    The invoice is then recomputed exactly as edit_payment_amount does (sum of live care payments;
--    balance = total - paid - credits - write-offs; settled -> 'open' when a balance is left), so
--    $43.20 stays owed, and the resident's open collection case balance is re-synced the way
--    payment_clears_collections_queue() does.
-- 2. The payment is tied to the 10/06 deposit with public.reconcile_deposit_to_payments__impl
--    (the Deposit Matching path).
-- 3. One completed Error Found task (wrong_amount) is recorded under the staff member who posted it.
-- Guarded: anything that no longer looks exactly as checked is skipped. Re-running changes nothing.
do $$
declare
  v_old     constant uuid := '93a51934-d1d9-4f5e-90ab-303a2c29d4be';
  v_dep     constant uuid := '318ae8c6-57c0-4ad4-8d5f-ddba38e5305b';
  v_made_by constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  p record; i record; c record; v jsonb; v_new uuid; v_paid numeric; v_bal numeric; v_ops uuid; v_tid uuid; nm text;
begin
  select ap.* into p from public.accounting_payment ap where ap.id = v_old;
  if not found or coalesce(p.is_soft_deleted, false) or p.amount <> 687.60
     or p.reference_number is distinct from '741' or p.bank_transaction_id is not null
     or p.llc_id is distinct from 'LLC-0006' or coalesce(p.cash_not_deposited, false)
     or exists (select 1 from public.bank_payment_match m where m.payment_id = v_old) then
    raise notice 'Check 741: payment no longer as checked, nothing done';
    return;
  end if;
  if not exists (select 1 from public.bank_transaction bt
                  where bt.id = v_dep and bt.amount = 644.40 and bt.direction = 'credit'
                    and bt.llc_id = 'LLC-0006' and bt.transaction_date = date '2026-10-06'
                    and coalesce(bt.has_matched_payments, false) = false
                    and bt.status is distinct from 'reconciled')
     or exists (select 1 from public.accounting_payment x where x.bank_transaction_id = v_dep
                   and not coalesce(x.is_soft_deleted, false))
     or exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = v_dep)
     or exists (select 1 from public.pni_transaction x where x.bank_transaction_id = v_dep
                   and x.voided_at is null and x.deleted_at is null)
     or exists (select 1 from public.transaction_allocation x where x.bank_transaction_id = v_dep) then
    raise warning 'Check 741: deposit no longer an untied $644.40 credit, nothing done';
    return;
  end if;

  update public.accounting_payment
     set amount = 644.40,
         notes  = coalesce(notes || E'\n', '') || '[AMOUNT CORRECTED old=687.60 new=644.40 by System on 2026-12-30: '
                  || 'check 741 photo and 10/06 mobile deposit show $644.40 (checks-not-in-bank review, Leadership)]'
   where id = v_old;
  v_new := v_old;

  perform pg_advisory_xact_lock(hashtext(p.invoice_id::text));
  select * into i from public.accounting_invoice where id = p.invoice_id for update;
  select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
   where invoice_id = i.id and not coalesce(is_soft_deleted, false)
     and coalesce(status, 'completed') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
  v_bal := greatest(0, coalesce(i.total, 0) - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0));
  update public.accounting_invoice
     set amount_paid = v_paid, balance = v_bal,
         status = case when v_bal > 0 then case when i.status in ('open','overdue') then i.status else 'open' end
                       when i.status = 'write_off' then 'write_off' else 'paid' end,
         -- Leadership decision 2026-12-30: the shortfall comes from our posting
         -- error, so no late fee and no past-due notice for this invoice.
         late_fee_applied = true,
         correction_note = coalesce(i.correction_note || E'\n', '') || 'Reopened 2026-12-30 by a check amount correction (posting error). No late fee by Leadership decision.'
   where id = i.id;

  for c in select cc.id, cc.resident_id, cc.payer_alias_id from public.collection_case cc
            where cc.resident_id = i.resident_id and cc.payer_alias_id = i.payer_alias_id and cc.status <> 'closed'
  loop
    update public.collection_case
       set balance_due = greatest((select coalesce(sum(ai.balance), 0) from public.accounting_invoice ai
                                    where ai.resident_id = c.resident_id and ai.payer_alias_id = c.payer_alias_id
                                      and ai.status not in ('paid','void') and not coalesce(ai.is_soft_deleted, false)
                                      and ai.voided_at is null), 0),
           last_activity_at = now()
     where id = c.id;
  end loop;

  v := public.reconcile_deposit_to_payments__impl(v_dep, array[v_new], '{}'::uuid[]);
  if not coalesce((v->>'ok')::boolean, false) then
    raise exception 'Check 741: reconcile refused: %', v->>'error';
  end if;

  v_ops := public.intercompany_send_assignee();
  select btrim(r.first_name || ' ' || r.last_name) into nm from public.resident r where r.id = p.resident_id;
  begin
    insert into public.task (title, task_type, status, source, priority, due_date, assigned_to, assigned_by,
                             resident_id, facility_id, error_type, error_made_by, error_what_wrong,
                             error_what_affected, error_corrected, error_review_outcome, source_entity_type,
                             source_entity_id, acceptance_criteria, closed_at, last_activity_at, error_closed_by)
    values (coalesce(nm, 'Resident') || ' - check #741 (10/06) posted for the wrong amount',
            'error_found', 'approved', 'auto', 'normal', (now() at time zone 'America/Los_Angeles')::date,
            v_made_by, null, p.resident_id, p.facility_id, 'wrong_amount', v_made_by,
            'A $644.40 check was posted as $687.60 (the invoice amount instead of the check amount).',
            'The payment overstated what was paid by $43.20 and could not be matched to its bank deposit.',
            true, null, 'accounting_payment', v_new,
            'Already corrected by System on 2026-12-30; recorded for tracking.', now(), now(), v_ops)
    returning id into v_tid;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'approved', null,
            'Recorded by System from the checks-not-in-bank review (Dec 2026). Already corrected: amount set to $644.40 and tied to the 10/06 deposit.');
  exception when others then
    raise warning 'Check 741: Error Found row not added: %', sqlerrm;
  end;
  raise notice 'Check 741: corrected to 644.40 (invoice balance %), deposit tied', v_bal;
end;
$$;

-- Second correction: check #1429492 (resident C.F., posted 10/13/2026 on LLC-0006 for $55.80, applied to
-- invoice LLC0006-INV-2026-0246). The check photo shows $58.20, made out to Loving Legacy Senior Care II,
-- and Loving Legacy (LLC-0009) account ending 4996 has an untied $58.20 MOBILE DEPOSIT on 10/13/2026.
-- 1. Amount set to $58.20 in place and the invoice / open collection case recomputed (same rules as above).
-- 2. Same shape as 20261226183900 (her earlier check #1431670): a PENDING intercompany transfer
--    LLC-0009 ...4996 -> LLC-0006 ...9090 with no invoice (confirming it posts no payment) and one
--    'intercompany_send' task for the person who sends bank transfers. The payment is NOT tied to the
--    LLC-0009 deposit (it belongs to another company), as with #1431670.
-- 3. One completed Error Found task (wrong_amount) under the staff member who posted it.
do $$
declare
  v_old       constant uuid := '2d516b6f-adc5-45f4-b0bd-5049dc352c0e';
  v_dep       constant uuid := '6a432ba1-9efc-4113-bc49-70ea3b40248e';
  v_from_acct constant uuid := 'be128ae5-a842-4c00-b14b-dd4c120e3e50';  -- Loving Legacy ...4996
  v_to_acct   constant uuid := '422e79e4-0390-4dae-bc0a-84fedd225561';  -- Legacy Lane ...9090
  v_made_by   constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  p record; i record; c record; v_paid numeric; v_bal numeric; v_reason uuid; v_ict uuid; v_task uuid;
  v_ops uuid; v_tid uuid; nm text;
begin
  select ap.* into p from public.accounting_payment ap where ap.id = v_old;
  if not found or coalesce(p.is_soft_deleted, false) or p.amount <> 55.80
     or p.reference_number is distinct from '1429492' or p.bank_transaction_id is not null
     or p.llc_id is distinct from 'LLC-0006' or coalesce(p.cash_not_deposited, false)
     or exists (select 1 from public.bank_payment_match m where m.payment_id = v_old) then
    raise notice 'Check 1429492: payment no longer as checked, nothing done';
    return;
  end if;
  if not exists (select 1 from public.bank_transaction bt
                  where bt.id = v_dep and bt.amount = 58.20 and bt.direction = 'credit'
                    and bt.bank_account_id = v_from_acct and bt.transaction_date = date '2026-10-13'
                    and bt.status = 'pending_coding' and coalesce(bt.has_matched_payments, false) = false)
     or exists (select 1 from public.accounting_payment x where x.bank_transaction_id = v_dep
                   and not coalesce(x.is_soft_deleted, false))
     or exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = v_dep)
     or exists (select 1 from public.pni_transaction x where x.bank_transaction_id = v_dep
                   and x.voided_at is null and x.deleted_at is null)
     or exists (select 1 from public.transaction_allocation x where x.bank_transaction_id = v_dep) then
    raise warning 'Check 1429492: deposit no longer an untied $58.20 credit, nothing done';
    return;
  end if;

  update public.accounting_payment
     set amount = 58.20,
         notes  = coalesce(notes || E'\n', '') || '[AMOUNT CORRECTED old=55.80 new=58.20 by System on 2026-12-30: '
                  || 'check 1429492 photo and 10/13 mobile deposit show $58.20 (checks-not-in-bank review, Leadership)]'
   where id = v_old;

  perform pg_advisory_xact_lock(hashtext(p.invoice_id::text));
  select * into i from public.accounting_invoice where id = p.invoice_id for update;
  select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
   where invoice_id = i.id and not coalesce(is_soft_deleted, false)
     and coalesce(status, 'completed') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
  if v_paid > coalesce(i.total, 0) - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0) then
    raise exception 'Check 1429492: correction would overpay invoice % (paid %)', i.id, v_paid;
  end if;
  v_bal := greatest(0, coalesce(i.total, 0) - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0));
  update public.accounting_invoice
     set amount_paid = v_paid, balance = v_bal,
         status = case when v_bal > 0 then case when i.status in ('open','overdue') then i.status else 'open' end
                       when i.status = 'write_off' then 'write_off' else 'paid' end
   where id = i.id;

  for c in select cc.id, cc.resident_id, cc.payer_alias_id from public.collection_case cc
            where cc.resident_id = i.resident_id and cc.payer_alias_id = i.payer_alias_id and cc.status <> 'closed'
  loop
    update public.collection_case
       set balance_due = greatest((select coalesce(sum(ai.balance), 0) from public.accounting_invoice ai
                                    where ai.resident_id = c.resident_id and ai.payer_alias_id = c.payer_alias_id
                                      and ai.status not in ('paid','void') and not coalesce(ai.is_soft_deleted, false)
                                      and ai.voided_at is null), 0),
           last_activity_at = now()
     where id = c.id;
  end loop;

  v_ops := public.intercompany_send_assignee();

  if not exists (select 1 from public.intercompany_transfer
                  where resident_id = p.resident_id and amount = 58.20
                    and from_llc_id = 'LLC-0009' and to_llc_id = 'LLC-0006' and status <> 'canceled') then
    select id into v_reason from public.intercompany_reason
     where lower(label) = lower('Internal deposit error (our mistake)') limit 1;
    insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by,
                                              reference, reason, reason_id, status, payment_method,
                                              from_bank_account_id, to_bank_account_id, check_deposit_id)
    values ('LLC-0009', 'LLC-0006', p.resident_id, null, 58.20, null,
            'Check #1429492 deposited to wrong account (...4996)',
            'Drafted from the 2026-12-30 check review. Check #1429492 for Legacy Lane Senior Living LLC was mobile deposited '
              || 'into Loving Legacy Senior Care LLC''s account ending 4996 on 10/13/2026. The check already paid its invoice '
              || 'in the CRM, so confirming this transfer posts no payment; it only moves the cash to Legacy Lane Senior '
              || 'Living LLC''s account ending 9090.',
            v_reason, 'pending', 'intercompany', v_from_acct, v_to_acct, null)
    returning id into v_ict;

    if v_ops is not null then
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               department, last_activity_at)
      values (
        'Send bank transfer $58.20: Loving Legacy Senior Care LLC ...4996 to Legacy Lane Senior Living LLC ...9090',
        'Check #1429492 for Legacy Lane Senior Living LLC was deposited into the wrong account (Loving Legacy Senior Care '
          || 'LLC ...4996, mobile deposit 10/13/2026). The CRM drafted the intercompany transfer to move it back.'
          || E'\nAmount: $58.20'
          || E'\nFrom: Loving Legacy Senior Care LLC ...4996'
          || E'\nTo: Legacy Lane Senior Living LLC ...9090'
          || E'\nSend it at the bank, then on Intercompany Transfers press Transfer on it and enter the date you sent it '
          || 'and the date it should arrive. Accounting then gets a task to check the bank on that date.'
          || E'\nOpen: /intercompany-transfers',
        'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
        v_today, 'normal', 'auto', 'intercompany_send',
        v_ops, v_ops, v_ops, 'pending', 'intercompany_transfer', v_ict,
        'accounting', now()
      )
      returning id into v_task;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'created', null, 'pending', null,
              'Created for a check found deposited into the wrong company''s account (2026-12-30 check review)');
    end if;
  end if;

  select btrim(r.first_name || ' ' || r.last_name) into nm from public.resident r where r.id = p.resident_id;
  begin
    insert into public.task (title, task_type, status, source, priority, due_date, assigned_to, assigned_by,
                             resident_id, facility_id, error_type, error_made_by, error_what_wrong,
                             error_what_affected, error_corrected, error_review_outcome, source_entity_type,
                             source_entity_id, acceptance_criteria, closed_at, last_activity_at, error_closed_by)
    values (coalesce(nm, 'Resident') || ' - check #1429492 (10/13) posted for the wrong amount',
            'error_found', 'approved', 'auto', 'normal', v_today,
            v_made_by, null, p.resident_id, p.facility_id, 'wrong_amount', v_made_by,
            'A $58.20 check was posted as $55.80.',
            'The payment understated what was paid by $2.40 and could not be matched to its bank deposit.',
            true, null, 'accounting_payment', v_old,
            'Already corrected by System on 2026-12-30; recorded for tracking.', now(), now(), v_ops)
    returning id into v_tid;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'approved', null,
            'Recorded by System from the checks-not-in-bank review (Dec 2026). Already corrected: amount set to $58.20; the deposit went to the wrong company, so a transfer was drafted.');
  exception when others then
    raise warning 'Check 1429492: Error Found row not added: %', sqlerrm;
  end;
  raise notice 'Check 1429492: corrected to 58.20 (invoice balance %), transfer %', v_bal, v_ict;
end;
$$;

-- Third correction: check #196 (resident C.H., 11/30/2026, $2,059.93, LLC-0004, invoice LLC0004-INV-2026-0125) is a
-- Wells Fargo check that was cashed, not deposited (same as her check #193, already marked that way). Same block as
-- 20270102230500: mark it cash not deposited ('In the MJ envelope', disposition 1099, notes stamp), take out any
-- Check Deposits item or pickup task (none exist on 2026-12-30), and record one completed Error Found row.
-- Her 9/29 $2,159.93 posting that also carries #196 is NOT touched (no photo; left for a person to check).
do $$
declare
  v_ids uuid[] := array['83132cf0-880f-4aff-8eba-94f0e6a96375']::uuid[];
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
  raise notice 'Check 196 marked cash not deposited: %', v_marked;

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
    raise warning 'Check 196: no Operations holder or posting user missing; Error Found rows not added';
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
      raise warning 'Check 196: Error Found row for payment % not added: %', e.id, sqlerrm;
    end;
  end loop;
  raise notice 'Check 196: % Error Found rows added', v_n;
end;
$$;
