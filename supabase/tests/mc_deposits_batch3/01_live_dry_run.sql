-- Rolled-back live dry run of batch 3 (always ends in RAISE EXCEPTION).
do $mig$
declare
  dep record; r record; bt bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_ok boolean; v_why text; v_sum numeric; v_pid uuid; v_amt numeric; v_bal numeric; v_ref text;
  c record; v_open numeric; v_dep_n int; v_dep_amt numeric; v_posted int := 0; v_skipped int := 0; v_total numeric := 0;
begin
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));
  create temp table _mc_old_batch (n int, deposit_id uuid, deposit_amount numeric, llc_id text,
                                   invoice_id uuid, invoice_number text, balance numeric);
  insert into _mc_old_batch values
    (1, 'd3a378d4-3b24-445a-806f-eb4d694170b0'::uuid, 7500, 'LLC-0001', '9c22634b-ab76-45f1-b263-42f1f723240d'::uuid, '356-AM', 7500),
    (2, 'e6d3c64b-8cf4-474a-a26e-0000b97698f3'::uuid, 7000, 'LLC-0005', '293d4c22-3bf1-4100-95a4-20ea3449d066'::uuid, '238-RN', 7000),
    (3, '9292908c-b29b-4019-bf88-3a694fba8081'::uuid, 5400, 'LLC-0003', '9412c9f1-a527-47d2-a5eb-e2f9b0a13253'::uuid, '11200632-DP', 5400),
    (4, '73e096af-7fcd-42fa-8372-4aa5be7b0881'::uuid, 2229.70, 'LLC-0007', '351175ce-9083-4181-bef3-f315a49ea3b3'::uuid, '101131-SB', 2229.70);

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
        raise warning 'MasterCare initial-memo batch: skipped deposit % ($%): %', dep.deposit_id, dep.deposit_amount, v_why;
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
                  || '. Posted by System from the bank deposit (initial-only memo catch-up, Dec 2026).',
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
        values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'mc_deposit_initial_memo_catchup',
                jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
                'System', 'system', null,
                'MasterCare deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' posted to invoice '
                  || inv.number || ' (initial-only memo catch-up).');

        v_dep_n := v_dep_n + 1; v_dep_amt := v_dep_amt + v_amt;
      end loop;

      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;
      v_posted := v_posted + v_dep_n; v_total := v_total + v_dep_amt;
    exception when others then
      raise warning 'MasterCare initial-memo batch: deposit % failed and was not posted: %', dep.deposit_id, sqlerrm;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  raise exception 'DRYRUN %', (select json_build_object('posted',v_posted,'total',v_total,'skipped',v_skipped,
    'rows',(select json_agg(json_build_object('inv',i.number,'bal',i.balance,'st',i.status) order by b.n) from _mc_old_batch b join accounting_invoice i on i.id=b.invoice_id),
    'bank',(select json_agg(json_build_object('id',left(t.id::text,8),'st',t.status)) from bank_transaction t where t.id in (select deposit_id from _mc_old_batch)),
    'audit',(select count(*) from billing_audit_log where action='mc_deposit_initial_memo_catchup'))::text);
end $mig$;
