-- MasterCare October remittance that reached the bank on 12/29 (Dec 2026), batch 5.
-- 5 deposits into one company's account, each posted to the one open October MasterCare invoice of its amount for the
-- resident its memo names (the Bill.com remittance pages say October). Same guards as batch 4 (20261231103000); a deposit
-- that fails a check is skipped with a WARNING.
do $mig$
declare
  dep record; r record; bt bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_ok boolean; v_why text; v_sum numeric; v_pid uuid; v_amt numeric; v_bal numeric; v_ref text;
  c record; v_open numeric; v_dep_n int; v_dep_amt numeric; v_posted int := 0; v_skipped int := 0; v_total numeric := 0;
begin
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));
  create temp table _mc_old_batch (n int, deposit_id uuid, deposit_amount numeric, llc_id text,
                                   invoice_id uuid, invoice_number text, balance numeric) on commit drop;
  insert into _mc_old_batch values
    (1, 'efb8f05b-3b6d-41cf-80ce-b7b212494938'::uuid, 7275.80, 'LLC-0010', '1efd1a8b-e3d5-4bcd-bb00-91c45595aa61'::uuid, 'LLC0010-INV-2026-0120', 7275.80),
    (2, '29cdfafb-a988-45c5-aed0-71b9f2820d32'::uuid, 8195.75, 'LLC-0010', '28898ce2-8de2-4059-916b-d3d545ab3501'::uuid, 'LLC0010-INV-2026-0124', 8195.75),
    (3, 'cb2ddc37-5611-4efa-b4a8-58f82a21ea85'::uuid, 6100, 'LLC-0010', 'f9ee42c8-37ba-40f6-8326-0863af18aa3d'::uuid, 'LLC0010-INV-2026-0119', 6100),
    (4, 'c13765d7-110e-4dff-b76f-ea18823693be'::uuid, 7055.93, 'LLC-0010', '4ffb9825-7391-41ca-8212-81169346115a'::uuid, 'LLC0010-INV-2026-0118', 7055.93),
    (5, 'ea7ae179-c696-4c01-acd1-c5f606fc1ce4'::uuid, 6417.90, 'LLC-0010', 'c7993aa8-2fe5-4b3b-a44b-5c00644d4cab'::uuid, 'LLC0010-INV-2026-0117', 6417.90);

  for dep in
    select deposit_id, max(deposit_amount) as deposit_amount, max(llc_id) as llc_id, sum(balance) as inv_sum,
           count(*) as n_inv
      from _mc_old_batch group by deposit_id order by min(n)
  loop
    begin
      v_ok := true; v_why := null;
      if abs(dep.inv_sum - dep.deposit_amount) >= 0.005 then
        v_ok := false; v_why := 'invoice balances do not add up to the deposit';
      end if;

      select * into bt from bank_transaction where id = dep.deposit_id for update;
      if not found then
        v_ok := false; v_why := 'bank line not found';
      elsif v_ok and (bt.direction <> 'credit' or bt.description !~* 'mastercare' or bt.status <> 'pending_coding' or coalesce(bt.pending, false)
            or coalesce(bt.has_matched_payments, false) or abs(bt.amount - dep.deposit_amount) >= 0.005
            or bt.llc_id is distinct from dep.llc_id) then
        v_ok := false; v_why := 'bank line changed (status, amount, company or matched flag)';
      elsif v_ok and (exists (select 1 from accounting_payment p where p.bank_transaction_id = bt.id)
            or exists (select 1 from transaction_allocation a where a.bank_transaction_id = bt.id)
            or exists (select 1 from bank_payment_match m where m.bank_transaction_id = bt.id)) then
        v_ok := false; v_why := 'bank line already has a payment, allocation or match';
      elsif v_ok and public.mc_deposit_memo_parse(bt.description)->>'billcom_id' is not null and exists (
              select 1 from accounting_payment p where not coalesce(p.is_soft_deleted, false)
                 and p.reference_number = public.mc_deposit_memo_parse(bt.description)->>'billcom_id') then
        v_ok := false; v_why := 'a payment already carries this Bill.com id';
      end if;

      if v_ok then
        for r in select * from _mc_old_batch where deposit_id = dep.deposit_id order by n loop
          select * into inv from accounting_invoice where id = r.invoice_id for update;
          if not found or inv.status not in ('open', 'overdue') or coalesce(inv.is_soft_deleted, false)
             or inv.voided_at is not null or inv.llc_id is distinct from dep.llc_id
             or abs(inv.balance - r.balance) >= 0.005 or abs(inv.total - r.balance) >= 0.005
             or coalesce(inv.amount_paid, 0) <> 0 or coalesce(inv.credits_applied, 0) <> 0
             or coalesce(inv.write_offs_applied, 0) <> 0
             or not exists (select 1 from payer_alias pa where pa.id = inv.payer_alias_id
                              and pa.canonical in ('mastercare_recuperative', 'mastercare_long_term'))
             or exists (select 1 from accounting_payment p where p.invoice_id = inv.id
                          and not coalesce(p.is_soft_deleted, false)) then
            v_ok := false; v_why := 'invoice ' || r.invoice_number || ' changed or already has a payment';
            exit;
          end if;
        end loop;
      end if;

      if not v_ok then
        raise warning 'MasterCare October batch 5: skipped deposit % ($%): %', dep.deposit_id, dep.deposit_amount, v_why;
        v_skipped := v_skipped + 1;
        continue;
      end if;

      v_ref := coalesce(public.mc_deposit_memo_parse(bt.description)->>'billcom_id', 'BANK-' || left(bt.id::text, 8)); v_dep_n := 0; v_dep_amt := 0;
      for r in select * from _mc_old_batch where deposit_id = dep.deposit_id order by n loop
        select * into inv from accounting_invoice where id = r.invoice_id for update;

        insert into accounting_payment
          (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
           reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
        values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, r.balance,
                bt.transaction_date, 'ach', v_ref, 'completed',
                'MasterCare deposit ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' (bank import)'
                  || case when dep.n_inv > 1 then ', $' || to_char(bt.amount, 'FM999999990.00') || ' split over '
                       || dep.n_inv || ' invoices' else '' end
                  || '. Posted by System from the bank deposit (October remittance of 12/29, Dec 2026).',
                'system', null, 'care', bt.id)
        returning id into v_pid;

        select amount into v_amt from accounting_payment where id = v_pid;
        if abs(v_amt - r.balance) >= 0.005 then
          raise exception 'the overpayment cascade moved money off invoice %', inv.number;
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
             and ai.status not in ('paid', 'void') and coalesce(ai.is_soft_deleted, false) = false
             and ai.voided_at is null;
          update collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = c.id;
          if v_open <= 0 then
            update collection_case set status = 'closed', closed_at = now(), balance_due = 0,
              notes = coalesce(notes || ' | ', '') || 'Closed automatically on '
                      || to_char(bt.transaction_date, 'Mon DD YYYY') || ' - balance paid in full.'
             where id = c.id;
            update collection_payment_plan set status = 'completed', updated_at = now()
             where collection_case_id = c.id and status = 'active';
            update collections_worklist_item set status = 'done', completed_at = now()
             where collection_case_id = c.id and status = 'open';
          end if;
        end loop;

        insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                       performed_by_email, performed_by_id, notes)
        values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'mc_deposit_oct_remittance_batch5',
                jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
                'System', 'system', null,
                'MasterCare deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' posted to invoice '
                  || inv.number || ' (October remittance of 12/29).');

        v_dep_n := v_dep_n + 1; v_dep_amt := v_dep_amt + v_amt;
      end loop;

      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;
      v_posted := v_posted + v_dep_n; v_total := v_total + v_dep_amt;
    exception when others then
      raise warning 'MasterCare October batch 5: deposit % failed and was not posted: %', dep.deposit_id, sqlerrm;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  raise notice 'MasterCare October batch 5: % payments posted, $% total, % deposits skipped',
    v_posted, v_total, v_skipped;
end $mig$;
