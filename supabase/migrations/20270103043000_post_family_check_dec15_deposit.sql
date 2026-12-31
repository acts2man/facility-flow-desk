-- Post one family check that was mobile-deposited on 12/15 (Dec 2026) but never posted (Leadership, Dec 30 2026).
-- Bank line 574e224d (LLC-0004, $1,203.30, mobile deposit 12/15, pending_coding, no payment tied) is the
-- resident's Dec 1 check (photo matches: $1,203.30, payable to the company). It goes as ONE check payment on the
-- resident's-portion invoice LLC0004-INV-2026-0151 ($2,406.60 for Dec + Jan, open, nothing paid), leaving $1,203.30
-- open for January. The payment is created already tied to the bank line, so the Check Deposits queue skips it.
-- Every guard below must hold or nothing is written (a WARNING says why).
do $mig$
declare
  bt bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_pid uuid; v_amt numeric; v_bal numeric; c record; v_open numeric;
begin
  select * into bt from bank_transaction where id = '574e224d-99bb-4b98-ab01-629e349266d4'::uuid for update;
  if not found or bt.direction <> 'credit' or bt.status <> 'pending_coding' or coalesce(bt.pending, false)
     or coalesce(bt.has_matched_payments, false) or abs(bt.amount - 1203.30) >= 0.005
     or bt.llc_id is distinct from 'LLC-0004' or bt.transaction_date <> date '2026-12-15'
     or exists (select 1 from accounting_payment p where p.bank_transaction_id = bt.id)
     or exists (select 1 from pni_transaction p where p.bank_transaction_id = bt.id)
     or exists (select 1 from transaction_allocation a where a.bank_transaction_id = bt.id)
     or exists (select 1 from bank_payment_match m where m.bank_transaction_id = bt.id) then
    raise warning 'family check 12/15: bank line changed or already used; nothing posted';
    return;
  end if;

  select * into inv from accounting_invoice where number = 'LLC0004-INV-2026-0151' for update;
  if not found or inv.status not in ('open', 'overdue') or coalesce(inv.is_soft_deleted, false)
     or inv.voided_at is not null or inv.llc_id is distinct from 'LLC-0004'
     or abs(inv.total - 2406.60) >= 0.005 or abs(inv.balance - 2406.60) >= 0.005
     or coalesce(inv.amount_paid, 0) <> 0 or coalesce(inv.credits_applied, 0) <> 0
     or coalesce(inv.write_offs_applied, 0) <> 0
     or exists (select 1 from accounting_payment p where p.invoice_id = inv.id and not coalesce(p.is_soft_deleted, false)) then
    raise warning 'family check 12/15: invoice changed or already has a payment; nothing posted';
    return;
  end if;

  insert into accounting_payment
    (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
     reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
  values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, 1203.30,
          bt.transaction_date, 'check', null, 'completed',
          'Check dated 12/01/26 (December family share), mobile-deposited 12/15/26 (WF ref 215150488633) but not '
            || 'posted at the time. Posted by System from the bank deposit (Leadership, Dec 30 2026).',
          'system', null, 'care', bt.id)
  returning id into v_pid;

  select amount into v_amt from accounting_payment where id = v_pid;
  if abs(v_amt - 1203.30) >= 0.005 then
    raise exception 'family check 12/15: payment amount moved (%)', v_amt;
  end if;
  if exists (select 1 from check_deposit_payment where payment_id = v_pid) then
    raise exception 'family check 12/15: a Check Deposits item was opened for a payment already in the bank';
  end if;

  v_bal := round(inv.total - (coalesce(inv.amount_paid, 0) + v_amt) - coalesce(inv.credits_applied, 0)
                 - coalesce(inv.write_offs_applied, 0), 2);
  update accounting_invoice
     set amount_paid = round(coalesce(amount_paid, 0) + v_amt, 2),
         balance = v_bal,
         status = case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end
   where id = inv.id;

  for c in
    select cc.id from collection_case cc
     where cc.resident_id = inv.resident_id and cc.payer_alias_id = inv.payer_alias_id and cc.status <> 'closed'
  loop
    select coalesce(sum(ai.balance), 0) into v_open from accounting_invoice ai
     where ai.resident_id = inv.resident_id and ai.payer_alias_id = inv.payer_alias_id
       and ai.status not in ('paid', 'void') and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
    update collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = c.id;
  end loop;

  insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                 performed_by_email, performed_by_id, notes)
  values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'unposted_check_deposit_posted',
          jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
          'System', 'system', null,
          'Mobile deposit of 12/15/26 posted to invoice ' || inv.number || ' (check dated 12/01/26).');

  update bank_transaction set status = 'reconciled', has_matched_payments = true, updated_at = now() where id = bt.id;
  raise notice 'family check 12/15: posted $% to %, balance now $%', v_amt, inv.number, v_bal;
end $mig$;
