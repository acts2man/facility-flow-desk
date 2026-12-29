-- Rolled-back live dry run of the batch-2 migration body. Always ends in RAISE EXCEPTION, so nothing persists.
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
    (1, 'cde37f3c-4f1e-455a-8f08-c4c10cd54ebb'::uuid, 8000, 'LLC-0006', '6ccab593-e634-4dcf-af29-5575495ae7d5'::uuid, '117449-BM', 8000),
    (2, 'a0460691-405b-4d62-adc7-e98d7515ac02'::uuid, 5400, 'LLC-0003', '57ae5da9-4b1c-4773-8543-479f6fc5d79c'::uuid, 'LLC0003-INV-2026-0176', 5400),
    (3, '6df4cf41-9b4d-4479-9b91-962395b1458d'::uuid, 6413.75, 'LLC-0001', 'f35374ad-256b-4ad5-833d-a72eff41f9a8'::uuid, 'LLC0001-INV-2026-0202', 6413.75),
    (4, 'd9a80bac-b053-4e20-98b2-a17e7055373c'::uuid, 2516.13, 'LLC-0006', '3cb97ae3-d890-442c-853e-2091ebf267e2'::uuid, '267-JL', 2516.13),
    (5, '8febc913-5e15-4268-8fad-df8b4afa115e'::uuid, 6500, 'LLC-0006', '51caa280-143b-4833-8c99-d0f697ef953d'::uuid, '285-JL', 6500),
    (6, '89e6048f-40ce-48d7-95e8-97ec0c652a52'::uuid, 6500, 'LLC-0006', 'e8e3a3a7-23fd-4ed7-b798-92f11c10a0f9'::uuid, 'LLC0006-INV-2026-0112', 6500);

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
        raise warning 'MasterCare remittance batch: skipped deposit % ($%): %', dep.deposit_id, dep.deposit_amount, v_why;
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
                  || '. Posted by System from the bank deposit (Bill.com remittance catch-up, Dec 2026).',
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
        values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'mc_deposit_remittance_catchup',
                jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
                'System', 'system', null,
                'MasterCare deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' posted to invoice '
                  || inv.number || ' (Bill.com remittance catch-up).');

        v_dep_n := v_dep_n + 1; v_dep_amt := v_dep_amt + v_amt;
      end loop;

      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;
      v_posted := v_posted + v_dep_n; v_total := v_total + v_dep_amt;
    exception when others then
      raise warning 'MasterCare remittance batch: deposit % failed and was not posted: %', dep.deposit_id, sqlerrm;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  raise exception 'DRYRUN %', (select json_build_object('posted',v_posted,'total',v_total,'skipped',v_skipped,
    'rows',(select json_agg(json_build_object('inv',i.number,'bal',i.balance,'st',i.status,'paid',i.amount_paid) order by b.n)
            from _mc_old_batch b join accounting_invoice i on i.id=b.invoice_id),
    'bank',(select json_agg(json_build_object('id',left(t.id::text,8),'st',t.status,'m',t.has_matched_payments))
            from bank_transaction t where t.id in (select deposit_id from _mc_old_batch)),
    'audit',(select count(*) from billing_audit_log where action='mc_deposit_remittance_catchup'),
    'cascade_children',(select count(*) from accounting_payment p where p.bank_transaction_id in (select deposit_id from _mc_old_batch) and p.invoice_id not in (select invoice_id from _mc_old_batch)))::text);
end $mig$;
