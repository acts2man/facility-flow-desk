-- Tie checks Leadership confirmed (2026-12-30) are in the bank to their deposits, plus two amount corrections,
-- one wrong-company transfer, and cancelling two duplicate transfers. Data correction only.
--
-- Part A. Tie each check to its untied bank deposit with public.reconcile_deposit_to_payments__impl (the Deposit
--   Matching path; it refuses unless the rows sum exactly to the deposit). Any Check Deposits "to deposit" item whose
--   payments are all then tied is removed and its open task cancelled (same as 20261227023500). No amount, invoice,
--   balance or status changes in Part A. Each deposit is its own sub-transaction; anything that no longer looks exactly
--   as checked is skipped with a WARNING.
-- Part B. Check #1439826 (LLC-0001, 12/07) was posted as #1439827 for $1,444.07 (87.92 + 1,356.15); the check image and
--   the 12/07 mobile deposit show $1,440.07. The 1,356.15 row becomes 1,352.15, both rows get the right check number, its
--   invoice is recomputed ($4.00 more stays owed; that invoice already had a balance), both rows are tied to the 12/07
--   deposit, and one completed Error Found row (wrong_amount) is recorded under the staff member who posted it.
-- Part C. Check #00046831 (LLC-0001, 11/16) was posted for $3,112.32; the check shows $3,112.26, made out to Loving Legacy,
--   and was mobile deposited 11/30 into Loving Legacy (LLC-0009 ...4996). Amount corrected in place, invoice recomputed,
--   and the 6 cents that leaves are written off as a courtesy adjustment (Leadership, 2026-12-30), a pending transfer LLC-0009 ...4996 -> LLC-0001 ...2233 with no
--   invoice plus one send task for the transfer sender (by role), and one Error Found row. Not tied to the LLC-0009 deposit.
-- Part D. Check #1439115 (LLC-0006) went into LLC-0003 by mistake. Three pending transfers exist for it: one $2,172.50
--   drafted by Check Deposits on 12/18 (with its send task, kept) and two $1,086.25 ones entered by hand on 12/08 linked to
--   the invoices the check already paid (no send task). The two hand ones are cancelled so the money is not moved twice and
--   no second payment is ever posted from them. The kept
--   transfer may already be in transit or confirmed; the pair is cancelled only while both are still pending and unstarted.

-- Part A
do $mig$
declare
  v_plan jsonb := $plan$[
{"d":"dcf301fc-8f16-4428-95a2-b5734632535e","a":"5000","l":"LLC-0001","p":["a5310ace-2fab-432a-b830-0a9b73d857d9"],"t":[]},
{"d":"05619586-f850-48c8-adf1-0506ea1a6feb","a":"1444.07","l":"LLC-0001","p":["6cb50172-a2b0-434c-bd8c-ca6996716450"],"t":[]},
{"d":"2089141d-92d6-4a12-b8fc-69578db560e6","a":"1444.07","l":"LLC-0011","p":["eeebfa25-fc95-42a1-93b7-dd1610765bc2"],"t":[]},
{"d":"e0ee258a-066b-4b28-8d40-68c61950d538","a":"852.80","l":"LLC-0003","p":["79d3cdaf-206e-40ac-b4e2-eba7d346321f"],"t":[]},
{"d":"4c3e938c-6e27-4911-afe6-5eb95d29014e","a":"25","l":"LLC-0012","p":["28d67960-a4df-493e-a270-40e666524bff"],"t":[]},
{"d":"8170d90e-adce-4ada-82aa-18a080082fd1","a":"3000","l":"LLC-0010","p":["d364e9ce-eb9f-4c09-92bf-94042d19e168"],"t":[]},
{"d":"78b39307-fc3b-4557-89b9-714b53de6be8","a":"3000","l":"LLC-0010","p":["d6505ac0-51f0-4986-9069-13ee2f55f7ab"],"t":[]},
{"d":"c5b16f0a-ffab-4309-b2f2-673c3a5171d9","a":"3544.67","l":"LLC-0011","p":["ba015b65-cd39-49dc-9a89-172c9eebaa1d","bb59c82a-da6f-4a7c-bda4-dd16be423f19"],"t":["12b67654-0285-44d4-bc06-9b7a684c4544"]},
{"d":"11975245-56c0-4868-97e9-9b86d3838dde","a":"100","l":"LLC-0001","p":[],"t":["66fe8025-e37e-4402-b70d-45213550bdd2"]},
{"d":"5fe86bb2-1c0f-4f20-9941-fbc092b631fc","a":"129.56","l":"LLC-0012","p":[],"t":["441fe014-03cc-42db-a251-dc2ab81f2c28"]}
]$plan$::jsonb;
  v_reason constant text := 'Already deposited; tied to its bank deposit (Leadership, 2026-12-30 check review)';
  e jsonb; v jsonb; v_dep uuid; v_amt numeric; v_llc text; v_pay uuid[]; v_pni uuid[];
  q record; n_ok int := 0; n_skip int := 0;
begin
  if jsonb_array_length(v_plan) <> 10
     or (select sum((x->>'a')::numeric) from jsonb_array_elements(v_plan) x) <> 18540.17 then
    raise warning 'tie checks: plan check failed, nothing changed';
    return;
  end if;

  for e in select * from jsonb_array_elements(v_plan) loop
    v_dep := (e->>'d')::uuid; v_amt := (e->>'a')::numeric; v_llc := e->>'l';
    select coalesce(array_agg(x::uuid), '{}') into v_pay from jsonb_array_elements_text(e->'p') x;
    select coalesce(array_agg(x::uuid), '{}') into v_pni from jsonb_array_elements_text(e->'t') x;
    begin
      if (select count(*) from public.accounting_payment ap
           where ap.id = any(v_pay) and ap.llc_id = v_llc and ap.bank_transaction_id is null
             and not coalesce(ap.is_soft_deleted, false) and not coalesce(ap.cash_not_deposited, false)
             and lower(coalesce(ap.method, '')) = 'check'
             and not exists (select 1 from public.bank_payment_match m where m.payment_id = ap.id)) <> cardinality(v_pay)
         or (select count(*) from public.pni_transaction t
              where t.id = any(v_pni) and t.llc_id = v_llc and t.bank_transaction_id is null
                and t.voided_at is null and t.deleted_at is null and t.txn_type = 'deposit') <> cardinality(v_pni)
         or not exists (select 1 from public.bank_transaction b
                         where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding'
                           and coalesce(b.has_matched_payments, false) = false and b.amount = v_amt and b.llc_id = v_llc
                           and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                           and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                           and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)
                           and not exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = b.id)) then
        raise warning 'deposit % skipped: no longer as checked', v_dep;
        n_skip := n_skip + 1; continue;
      end if;

      v := public.reconcile_deposit_to_payments__impl(v_dep, v_pay, v_pni);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      for q in
        select cd.id, cd.task_id from public.check_deposit cd
         where cd.status = 'to_deposit'
           and exists (select 1 from public.check_deposit_payment c2 where c2.deposit_id = cd.id and c2.payment_id = any(v_pay))
           and not exists (select 1 from public.check_deposit_payment c3 join public.accounting_payment ap on ap.id = c3.payment_id
                            where c3.deposit_id = cd.id and ap.bank_transaction_id is null and not coalesce(ap.is_soft_deleted, false))
      loop
        update public.check_deposit
           set status = 'removed', removed_at = now(), removed_reason = v_reason, updated_at = now()
         where id = q.id and status = 'to_deposit';
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (q.id, 'removed', null, jsonb_build_object('reason', v_reason, 'bank_transaction_id', v_dep));
        if q.task_id is not null then
          update public.task
             set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
                 review_note = 'Closed automatically - taken out of Check Deposits: ' || v_reason
           where id = q.task_id and status in ('pending', 'rework', 'submitted');
          if found then
            insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
            values (q.task_id, 'cancelled', 'pending', 'cancelled', null, 'Taken out of Check Deposits: ' || v_reason);
          end if;
        end if;
      end loop;
      n_ok := n_ok + 1;
    exception when others then
      raise warning 'deposit % failed, nothing kept for it: %', v_dep, sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'tie checks: % tied, % skipped, of 10', n_ok, n_skip;
end
$mig$;

-- Part B
do $$
declare
  v_a       constant uuid := '7894ab5f-3ae7-4107-bec6-ff7b2a365bf4';  -- 87.92
  v_b       constant uuid := 'd84fef4e-86d0-47f6-a77e-f269d903cb2b';  -- 1356.15 -> 1352.15
  v_dep     constant uuid := 'e38f938e-f4ac-43c6-b308-0e25917e1843';
  v_made_by constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  pa record; pb record; i record; c record; v jsonb; v_paid numeric; v_bal numeric; v_ops uuid; v_tid uuid; nm text;
begin
  select * into pa from public.accounting_payment where id = v_a;
  select * into pb from public.accounting_payment where id = v_b;
  if pa.id is null or pb.id is null or pa.amount <> 87.92 or pb.amount <> 1356.15
     or pa.reference_number is distinct from '1439827' or pb.reference_number is distinct from '1439827'
     or pa.bank_transaction_id is not null or pb.bank_transaction_id is not null
     or coalesce(pa.is_soft_deleted, false) or coalesce(pb.is_soft_deleted, false)
     or coalesce(pa.cash_not_deposited, false) or coalesce(pb.cash_not_deposited, false)
     or pa.llc_id is distinct from 'LLC-0001' or pb.llc_id is distinct from 'LLC-0001'
     or exists (select 1 from public.bank_payment_match m where m.payment_id in (v_a, v_b)) then
    raise notice 'Check 1439826: payments no longer as checked, nothing done';
    return;
  end if;
  if not exists (select 1 from public.bank_transaction b
                  where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding' and b.amount = 1440.07
                    and b.llc_id = 'LLC-0001' and b.transaction_date = date '2026-12-07'
                    and coalesce(b.has_matched_payments, false) = false
                    and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                    and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                    and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)
                    and not exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = b.id)) then
    raise warning 'Check 1439826: deposit no longer an untied $1,440.07 credit, nothing done';
    return;
  end if;

  update public.accounting_payment
     set reference_number = '1439826',
         notes = coalesce(notes || E'\n', '') || '[CHECK NUMBER CORRECTED old=1439827 new=1439826 by System on 2026-12-30: check image]'
   where id = v_a;
  update public.accounting_payment
     set amount = 1352.15, reference_number = '1439826',
         notes = coalesce(notes || E'\n', '') || '[AMOUNT CORRECTED old=1356.15 new=1352.15, CHECK NUMBER old=1439827 new=1439826 by System on 2026-12-30: '
                 || 'check image and 12/07 mobile deposit show $1,440.07 for the whole check (checks-not-in-bank review, Leadership)]'
   where id = v_b;

  perform pg_advisory_xact_lock(hashtext(pb.invoice_id::text));
  select * into i from public.accounting_invoice where id = pb.invoice_id for update;
  select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
   where invoice_id = i.id and not coalesce(is_soft_deleted, false)
     and coalesce(status, 'completed') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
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

  v := public.reconcile_deposit_to_payments__impl(v_dep, array[v_a, v_b], '{}'::uuid[]);
  if not coalesce((v->>'ok')::boolean, false) then
    raise exception 'Check 1439826: reconcile refused: %', v->>'error';
  end if;

  v_ops := public.intercompany_send_assignee();
  select btrim(r.first_name || ' ' || r.last_name) into nm from public.resident r where r.id = pb.resident_id;
  begin
    insert into public.task (title, task_type, status, source, priority, due_date, assigned_to, assigned_by,
                             resident_id, facility_id, error_type, error_made_by, error_what_wrong,
                             error_what_affected, error_corrected, error_review_outcome, source_entity_type,
                             source_entity_id, acceptance_criteria, closed_at, last_activity_at, error_closed_by)
    values (coalesce(nm, 'Resident') || ' - check #1439826 (12/07) posted for the wrong amount and number',
            'error_found', 'approved', 'auto', 'normal', (now() at time zone 'America/Los_Angeles')::date,
            v_made_by, null, pb.resident_id, pb.facility_id, 'wrong_amount', v_made_by,
            'A $1,440.07 check (#1439826) was posted as $1,444.07 under check number 1439827.',
            'The payment overstated what was paid by $4.00 and could not be matched to its bank deposit.',
            true, null, 'accounting_payment', v_b,
            'Already corrected by System on 2026-12-30; recorded for tracking.', now(), now(), v_ops)
    returning id into v_tid;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'approved', null,
            'Recorded by System from the checks-not-in-bank review (Dec 2026). Already corrected: amount and check number fixed and tied to the 12/07 deposit.');
  exception when others then
    raise warning 'Check 1439826: Error Found row not added: %', sqlerrm;
  end;
  raise notice 'Check 1439826: corrected, invoice balance %, deposit tied', v_bal;
end;
$$;

-- Part C
do $$
declare
  v_old       constant uuid := 'b40f5b3f-b3fb-4e50-907e-8e4dc18c368e';
  v_dep       constant uuid := 'f70715e7-a48e-4698-aec7-1f2dca87545b';
  v_from_acct constant uuid := 'be128ae5-a842-4c00-b14b-dd4c120e3e50';  -- Loving Legacy ...4996
  v_to_acct   constant uuid := '5b6f8a16-6d87-4598-aade-d92d8cf294ee';  -- Abounding Peace ...2233
  v_made_by   constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  p record; i record; c record; v_paid numeric; v_bal numeric; v_reason uuid; v_ict uuid; v_task uuid;
  v_ops uuid; v_tid uuid; nm text;
begin
  select ap.* into p from public.accounting_payment ap where ap.id = v_old;
  if not found or coalesce(p.is_soft_deleted, false) or p.amount <> 3112.32
     or p.reference_number is distinct from '00046831' or p.bank_transaction_id is not null
     or p.llc_id is distinct from 'LLC-0001' or coalesce(p.cash_not_deposited, false)
     or exists (select 1 from public.bank_payment_match m where m.payment_id = v_old) then
    raise notice 'Check 00046831: payment no longer as checked, nothing done';
    return;
  end if;
  if not exists (select 1 from public.bank_transaction bt
                  where bt.id = v_dep and bt.amount = 3112.26 and bt.direction = 'credit'
                    and bt.bank_account_id = v_from_acct and bt.transaction_date = date '2026-11-30'
                    and bt.status = 'pending_coding' and coalesce(bt.has_matched_payments, false) = false)
     or exists (select 1 from public.accounting_payment x where x.bank_transaction_id = v_dep and not coalesce(x.is_soft_deleted, false))
     or exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = v_dep)
     or exists (select 1 from public.pni_transaction x where x.bank_transaction_id = v_dep and x.voided_at is null and x.deleted_at is null)
     or exists (select 1 from public.transaction_allocation x where x.bank_transaction_id = v_dep) then
    raise warning 'Check 00046831: deposit no longer an untied $3,112.26 credit, nothing done';
    return;
  end if;

  update public.accounting_payment
     set amount = 3112.26,
         notes  = coalesce(notes || E'\n', '') || '[AMOUNT CORRECTED old=3112.32 new=3112.26 by System on 2026-12-30: '
                  || 'check 00046831 image and 11/30 mobile deposit show $3,112.26 (checks-not-in-bank review, Leadership)]'
   where id = v_old;

  perform pg_advisory_xact_lock(hashtext(p.invoice_id::text));
  select * into i from public.accounting_invoice where id = p.invoice_id for update;
  select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
   where invoice_id = i.id and not coalesce(is_soft_deleted, false)
     and coalesce(status, 'completed') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
  v_bal := greatest(0, coalesce(i.total, 0) - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0));
  update public.accounting_invoice
     set amount_paid = v_paid, balance = v_bal,
         status = case when v_bal > 0 then case when i.status in ('open','overdue') then i.status else 'open' end
                       when i.status = 'write_off' then 'write_off' else 'paid' end
   where id = i.id;
  -- Courtesy write-off of the 6 cents left by the correction (Leadership, 2026-12-30). Same fields the screen's
  -- partial write-off uses: write_offs_applied goes up, balance is recomputed. Only when exactly $0.06 is left.
  if v_bal = 0.06 then
    update public.accounting_invoice
       set write_offs_applied = coalesce(write_offs_applied, 0) + 0.06, balance = 0, status = 'paid',
           correction_note = coalesce(correction_note || ' | ', '')
                             || 'Courtesy adjustment: $0.06 written off after check 00046831 was corrected to $3,112.26 (Leadership, 2026-12-30)'
     where id = i.id and balance = 0.06;
    if not found then raise exception 'Check 00046831: courtesy write-off not applied'; end if;
    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
    values (i.resident_id::text, 'Invoice', i.id::text, 'write_off',
            'write_offs_applied: ' || coalesce(i.write_offs_applied, 0) || ' -> ' || (coalesce(i.write_offs_applied, 0) + 0.06)
              || '; balance: 0.06 -> 0; status -> paid',
            'System', now(), 'Courtesy adjustment of $0.06 (Leadership decision 2026-12-30), checks-not-in-bank review');
    v_bal := 0;
  end if;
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
                  where resident_id = p.resident_id and amount = 3112.26
                    and from_llc_id = 'LLC-0009' and to_llc_id = 'LLC-0001' and status <> 'canceled') then
    select id into v_reason from public.intercompany_reason
     where lower(label) = lower('Internal deposit error (our mistake)') limit 1;
    insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by,
                                              reference, reason, reason_id, status, payment_method,
                                              from_bank_account_id, to_bank_account_id, check_deposit_id)
    values ('LLC-0009', 'LLC-0001', p.resident_id, null, 3112.26, null,
            'Check #00046831 deposited to wrong account (...4996)',
            'Drafted from the 2026-12-30 check review. Check #00046831 for Abounding Peace was made out to Loving Legacy '
              || 'and mobile deposited into Loving Legacy Senior Care LLC''s account ending 4996 on 11/30/2026. The check already '
              || 'paid its invoice in the CRM, so confirming this transfer posts no payment; it only moves the cash to '
              || 'Abounding Peace''s account ending 2233.',
            v_reason, 'pending', 'intercompany', v_from_acct, v_to_acct, null)
    returning id into v_ict;

    if v_ops is not null then
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               department, last_activity_at)
      values (
        'Send bank transfer $3,112.26: Loving Legacy Senior Care LLC ...4996 to Abounding Peace ...2233',
        'Check #00046831 for Abounding Peace was deposited into the wrong account (Loving Legacy Senior Care LLC ...4996, '
          || 'mobile deposit 11/30/2026). The CRM drafted the intercompany transfer to move it.'
          || E'\nAmount: $3,112.26'
          || E'\nFrom: Loving Legacy Senior Care LLC ...4996'
          || E'\nTo: Abounding Peace ...2233'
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
    values (coalesce(nm, 'Resident') || ' - check #00046831 (11/16) posted for the wrong amount',
            'error_found', 'approved', 'auto', 'normal', v_today,
            v_made_by, null, p.resident_id, p.facility_id, 'wrong_amount', v_made_by,
            'A $3,112.26 check was posted as $3,112.32.',
            'The payment overstated what was paid by $0.06 and could not be matched to its bank deposit.',
            true, null, 'accounting_payment', v_old,
            'Already corrected by System on 2026-12-30; recorded for tracking.', now(), now(), v_ops)
    returning id into v_tid;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'approved', null,
            'Recorded by System from the checks-not-in-bank review (Dec 2026). Already corrected: amount set to $3,112.26; the deposit went to another company, so a transfer was drafted.');
  exception when others then
    raise warning 'Check 00046831: Error Found row not added: %', sqlerrm;
  end;
  raise notice 'Check 00046831: corrected (invoice balance %), transfer %', v_bal, v_ict;
end;
$$;

-- Part D
do $$
declare
  v_ids constant uuid[] := array['7213cd8b-e634-40fe-8075-24deb0b8b457','fcee307b-27d8-4f13-add7-c85c0389e534']::uuid[];
  v_keep constant uuid := '4c5e31bc-20f4-4395-a287-5b0561477a9c';
  n int;
begin
  if not exists (select 1 from public.intercompany_transfer where id = v_keep and status in ('pending', 'in_transit', 'confirmed') and amount = 2172.50)
     or (select count(*) from public.intercompany_transfer
          where id = any(v_ids) and status = 'pending' and amount = 1086.25
            and from_llc_id = 'LLC-0003' and to_llc_id = 'LLC-0006'
            and confirmed_at is null and transfer_started_date is null and confirmed_payment_id is null) <> 2
     or exists (select 1 from public.task k where k.source_entity_id = any(v_ids) and k.status in ('pending','rework','submitted')) then
    raise notice 'Check 1439115 transfers: no longer as checked, nothing cancelled';
    return;
  end if;
  update public.intercompany_transfer
     set status = 'canceled', canceled_at = now(),
         cancel_reason = 'Duplicate of the $2,172.50 transfer drafted by Check Deposits on 12/18 for the same check #1439115; the check already paid these invoices (System, 2026-12-30 check review)'
   where id = any(v_ids) and status = 'pending';
  get diagnostics n = row_count;
  raise notice 'Check 1439115: % duplicate transfers cancelled', n;
end;
$$;
