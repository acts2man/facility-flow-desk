-- MasterCare October remittance that reached the bank on 12/28 (Dec 2026), batch 4.
-- Part 1: 26 deposits, each posted to the one open October MasterCare invoice of its amount for the resident its memo
-- names (Bill.com remittance pages say October). Same guards as batch 3 (20261228143000); a deposit that fails a check is
-- skipped with a WARNING. Left out on purpose: JW's 12/28 deposit landed in another company's bank account (his invoice
-- belongs to a different LLC), so it needs a transfer decision first; HJ's 12/28 deposit is handled in Part 2.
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
    (1, '3fd599d9-69fe-405d-bdd2-399ecbae226c'::uuid, 6500, 'LLC-0005', '577b86c0-9e91-408c-98a6-9c6d98a1508d'::uuid, 'LLC0005-INV-2026-0071', 6500),
    (2, '4b42a2cd-e6da-48e2-a030-b7ca22c9c347'::uuid, 7500, 'LLC-0005', '9ba4f7e7-62be-4e99-807d-9605b81d2881'::uuid, 'LLC0005-INV-2026-0073', 7500),
    (3, '6344082a-ab79-4d54-b970-9516777ee53a'::uuid, 4863.60, 'LLC-0005', 'c16739af-3af3-4b1d-a3eb-6ad591c40d60'::uuid, 'LLC0005-INV-2026-0076', 4863.60),
    (4, '51263e69-d420-4d24-9c8a-adfcb5a6abdf'::uuid, 6186.27, 'LLC-0005', 'ede04502-ca7b-490c-a1e5-2c452dea0ff4'::uuid, 'LLC0005-INV-2026-0072', 6186.27),
    (5, '41044d12-ca2b-4d0b-a58e-37e9dcd92ac2'::uuid, 4064.52, 'LLC-0005', 'c2988b7b-3e09-4880-97df-ef61467cb756'::uuid, 'LLC0005-INV-2026-0077', 4064.52),
    (6, 'a7560df5-ba27-4c45-a71f-b2d47f43330c'::uuid, 5375, 'LLC-0005', '68dca4cc-9343-4fb9-bd67-75f2cfd873e4'::uuid, 'LLC0005-INV-2026-0079', 5375),
    (7, '83e39980-a1dc-419b-be51-fd5bcb7384cc'::uuid, 6960.84, 'LLC-0005', '744b19bf-59ab-4744-b414-42f5f62556ca'::uuid, 'LLC0005-INV-2026-0075', 6960.84),
    (8, '0acb6eae-dab0-4976-8c2b-7a63a45adee6'::uuid, 7000, 'LLC-0005', '7a1465a7-64e8-453f-883b-5bfd8215801e'::uuid, 'LLC0005-INV-2026-0074', 7000),
    (9, '5f5541f4-58fb-4224-964c-fa144d2c40ae'::uuid, 6944.20, 'LLC-0006', '9b9ee8fc-29ee-4b15-9ad1-b7a90d1231a6'::uuid, 'LLC0006-INV-2026-0196', 6944.20),
    (10, '46888214-369e-49b8-86a0-688e9675e92a'::uuid, 6500, 'LLC-0006', 'bd413620-fb2b-40e4-8441-a94a00dec8ea'::uuid, 'LLC0006-INV-2026-0202', 6500),
    (11, 'bc24270a-9a66-40a9-9685-6faefe739bfb'::uuid, 6095.75, 'LLC-0006', 'a4c692f2-1589-4a8d-af51-34b9a3329281'::uuid, 'LLC0006-INV-2026-0195', 6095.75),
    (12, 'fc5c6bdf-9cda-40e9-b9b9-8ed256ffc55e'::uuid, 6000, 'LLC-0006', '85f2a96c-48e5-4bf1-853c-639dc36c8c10'::uuid, 'LLC0006-INV-2026-0201', 6000),
    (13, 'c9f701a4-f91d-4a91-a1b8-6a78a570bf65'::uuid, 5518.30, 'LLC-0006', 'a8ed48a8-c2ad-4bcc-8c1a-a90c5df085d2'::uuid, 'LLC0006-INV-2026-0206', 5518.30),
    (14, 'dc8cce37-8e6e-4f90-8823-83b4ffa7a40e'::uuid, 5032.71, 'LLC-0006', 'abea18bd-7c96-4a4e-9c1d-040f56421548'::uuid, 'LLC0006-INV-2026-0194', 5032.71),
    (15, 'e3f473ba-56ba-48e7-b3c3-0bc8e687fc85'::uuid, 4387.10, 'LLC-0006', '22ba53c5-86d2-40c0-bd18-79296e8c45d0'::uuid, 'LLC0006-INV-2026-0203', 4387.10),
    (16, '872bd0f5-a1f2-4bd0-bbe1-af25f03f0d93'::uuid, 6300.01, 'LLC-0006', 'f614b57b-d3da-42eb-af80-660d08b630f0'::uuid, 'LLC0006-INV-2026-0198', 6300.01),
    (17, '73d93732-def4-46f3-95d2-3a0b76fddc49'::uuid, 6278.70, 'LLC-0006', 'fd959a74-eafe-4824-bb36-1b376dffa636'::uuid, 'LLC0006-INV-2026-0197', 6278.70),
    (18, '4309515d-7971-4130-82b5-456b68f3bd86'::uuid, 6900, 'LLC-0006', '1e3e5418-2355-4919-adb4-529d9ff6c104'::uuid, 'LLC0006-INV-2026-0209', 6900),
    (19, 'bd8af47a-9b38-41ad-93bc-b4cc12251c7b'::uuid, 5800, 'LLC-0006', '0f3ac036-f2b0-4f08-894d-28ada3e47035'::uuid, 'LLC0006-INV-2026-0193', 5800),
    (20, 'c047ff75-3887-4c18-baed-71d2e52c0f75'::uuid, 5713.75, 'LLC-0006', '2aa2ce30-5dc4-4367-99f3-6250a98a0edb'::uuid, 'LLC0006-INV-2026-0200', 5713.75),
    (21, 'de7688d6-adcf-408c-8545-8efcdd1781c6'::uuid, 6704.70, 'LLC-0006', '8b15be89-07a9-4614-8568-ff69d9d73eb6'::uuid, 'LLC0006-INV-2026-0204', 6704.70),
    (22, '3a5b58e4-e0c0-4635-9e8f-e97cd724b755'::uuid, 6500, 'LLC-0006', '180ac511-c729-41f9-85ab-127fb9f7b536'::uuid, 'LLC0006-INV-2026-0192', 6500),
    (23, 'ba422a65-1cea-4d52-8737-ea3f400482f3'::uuid, 7181.05, 'LLC-0006', '163a74d1-6cd3-42e1-bf88-bd02c77fe349'::uuid, 'LLC0006-INV-2026-0191', 7181.05),
    (24, 'b98d62f7-4610-439f-a013-6aa0c46aa144'::uuid, 7104.60, 'LLC-0006', '486961a4-cf8c-47da-bd76-84458d784dcb'::uuid, 'LLC0006-INV-2026-0205', 7104.60),
    (25, '11c0f3af-f802-4dd1-8b91-912f14f3a240'::uuid, 6700, 'LLC-0007', '4ef0b3c0-20dc-42af-b4d4-2adb31e55256'::uuid, 'LLC0007-INV-2026-0105', 6700),
    (26, 'e92eb151-e9d5-4c21-a0c5-2fd6f442b60a'::uuid, 6744.20, 'LLC-0009', '49d85f3f-658f-4ae2-aa5e-65a68ac5682a'::uuid, 'LLC0009-INV-2026-0077', 6744.20);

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
        raise warning 'MasterCare October batch 4: skipped deposit % ($%): %', dep.deposit_id, dep.deposit_amount, v_why;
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
                  || '. Posted by System from the bank deposit (October remittance of 12/28, Dec 2026).',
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
        values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'mc_deposit_oct_remittance_batch4',
                jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
                'System', 'system', null,
                'MasterCare deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' posted to invoice '
                  || inv.number || ' (October remittance of 12/28).');

        v_dep_n := v_dep_n + 1; v_dep_amt := v_dep_amt + v_amt;
      end loop;

      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;
      v_posted := v_posted + v_dep_n; v_total := v_total + v_dep_amt;
    exception when others then
      raise warning 'MasterCare October batch 4: deposit % failed and was not posted: %', dep.deposit_id, sqlerrm;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  raise notice 'MasterCare October batch 4: % payments posted, $% total, % deposits skipped',
    v_posted, v_total, v_skipped;
end $mig$;

-- Part 2: tie two hand-entered payments to their bank lines and correct one note (no amount, invoice or balance changes).
--   HJ: payment bbbbb666 (Oct 0208, entered 11/18 with another resident's note, no bank line) belongs to the 12/28 deposit
--       for HJ October; it is moved to that deposit (date, Bill.com id, note). HJ's September payment 53920ed4 is tied to
--       the 11/17 deposit 5e792ea1 (Bill.com 996QHQIMZ1GJZT9) it came from.
--   TL: July payment ed693694 carries a note copied from another resident; the note is corrected. Her June (28f02e90) and
--       July payments are tied to the two 8/18 $6,000 deposits (which Bill.com id is which month is not known; both are hers).
-- Old values go to billing_audit_log so this can be reversed. A failed check skips that item with a WARNING.
do $fix$
declare
  f record; p accounting_payment%rowtype; bt bank_transaction%rowtype; v_old jsonb; v_done int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));
  for f in
    select * from (values
      (1, 'bbbbb666-6a2c-4fca-8970-1dacef5993cb'::uuid, 'ff5d08c5-0a86-47c0-936e-bea582b6f7f2'::uuid, '44f0a36e-45d6-4e4d-83d2-0eca1c4c126f'::uuid, 5800.00, 'LLC-0006', true,  true,
         'MasterCare deposit 12/28/26 (bank import), {MEMO} Oct. Tied by System to its bank deposit; the 11/18 hand entry carried another resident''s note (Dec 2026).'),
      (2, '53920ed4-ca1e-45e4-8276-9df589daecd2'::uuid, '0005d611-5e1f-4d60-914f-763a36187c42'::uuid, '5e792ea1-96cb-4ed8-9163-1dbc8d9d104c'::uuid, 5800.00, 'LLC-0006', false, true,
         null),
      (3, '28f02e90-d3e6-40a1-9d8e-52ce4204e0e5'::uuid, null::uuid,                                   '91b7016e-3aa0-4113-87c7-9167e69b5148'::uuid, 6000.00, 'LLC-0012', false, false,
         null),
      (4, 'ed693694-0950-431e-8719-452389396020'::uuid, null::uuid,                                   'dba3f149-ead0-4623-894c-dd4b6f48ca6e'::uuid, 6000.00, 'LLC-0012', false, false,
         'Account WELLS FARGO BANK, N.A. ******3856. Invoice {NAME} Jul. Memo {MEMO} Jul. (Note corrected by System, Dec 2026: it had been copied from another resident''s payment.)')
    ) as v(n, payment_id, invoice_id, bank_id, amount, llc_id, move_date, set_ref, new_note)
    order by n
  loop
    begin
      select * into p from accounting_payment where id = f.payment_id for update;
      select * into bt from bank_transaction where id = f.bank_id for update;
      if p.id is null or bt.id is null then
        raise warning 'MasterCare batch 4 fix %: payment or bank line not found', f.n; continue;
      end if;
      if coalesce(p.is_soft_deleted, false) or p.bank_transaction_id is not null or abs(p.amount - f.amount) >= 0.005
         or p.llc_id is distinct from f.llc_id or (f.invoice_id is not null and p.invoice_id is distinct from f.invoice_id) then
        raise warning 'MasterCare batch 4 fix %: payment % changed, skipped', f.n, p.id; continue;
      end if;
      if bt.direction <> 'credit' or bt.description !~* 'mastercare' or bt.status <> 'pending_coding' or coalesce(bt.pending, false)
         or coalesce(bt.has_matched_payments, false) or abs(bt.amount - f.amount) >= 0.005 or bt.llc_id is distinct from f.llc_id
         or exists (select 1 from accounting_payment x where x.bank_transaction_id = bt.id)
         or exists (select 1 from transaction_allocation a where a.bank_transaction_id = bt.id)
         or exists (select 1 from bank_payment_match m where m.bank_transaction_id = bt.id) then
        raise warning 'MasterCare batch 4 fix %: bank line % changed or already used, skipped', f.n, bt.id; continue;
      end if;

      if f.new_note is not null and substring(bt.description from 'Inv (\S+ \S+)\s*$') is null then
        raise warning 'MasterCare batch 4 fix %: bank memo has no name to build the note from, skipped', f.n; continue;
      end if;
      v_old := jsonb_build_object('payment_date', p.payment_date, 'reference_number', p.reference_number,
                                  'notes', p.notes, 'bank_transaction_id', p.bank_transaction_id);
      update accounting_payment
         set bank_transaction_id = bt.id,
             payment_date = case when f.move_date then bt.transaction_date else payment_date end,
             reference_number = case when f.set_ref then public.mc_deposit_memo_parse(bt.description)->>'billcom_id' else reference_number end,
             notes = coalesce(replace(replace(f.new_note, '{MEMO}', substring(bt.description from '(Inv \S+ \S+)\s*$')),
                                      '{NAME}', substring(bt.description from 'Inv (\S+ \S+)\s*$')), notes)
       where id = p.id;
      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;

      insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                     performed_by_email, performed_by_id, notes)
      values (p.resident_id::text, 'accounting_payment', p.id::text, 'mc_deposit_batch4_tie_payment',
              jsonb_build_object('old', v_old, 'bank_transaction_id', bt.id)::text, 'System', 'system', null,
              'Hand-entered MasterCare payment tied to its bank deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY')
                || case when f.new_note is not null then '; note corrected (old note kept in field_changes).' else '.' end);
      v_done := v_done + 1;
    exception when others then
      raise warning 'MasterCare batch 4 fix % failed and was not applied: %', f.n, sqlerrm;
    end;
  end loop;
  raise notice 'MasterCare batch 4 fixes: % of 4 applied', v_done;
end $fix$;

-- Part 3: record the two wrong-resident notes on the Error Found list (task_type error_found), as "needs review":
-- the entries were made under the bookkeeping login, so who typed them is for the Operations reviewer to confirm.
-- Both are already corrected by Part 2, so no fix task is created. Routed to the Operations holder by role.
do $err$
declare
  e record; v_ops uuid; v_tid uuid; v_name text; v_fac uuid; v_res uuid; v_made_by uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  v_today date := (now() at time zone 'America/Los_Angeles')::date; v_n int := 0;
begin
  v_ops := public.intercompany_send_assignee();
  if v_ops is null or not exists (select 1 from user_profile where id = v_made_by) then
    raise warning 'MasterCare batch 4: no Operations holder or the entry user is missing; Error Found rows not added';
    return;
  end if;
  for e in
    select * from (values
      ('bbbbb666-6a2c-4fca-8970-1dacef5993cb'::uuid, 'Oct',
       'A MasterCare payment for October was entered on 11/18 with another resident''s note and no bank deposit link.',
       'The October invoice showed as paid by an entry that did not match any deposit for this resident; the real October deposit arrived 12/28. Corrected by System on the 12/28 batch: the payment now carries the 12/28 deposit, date and Bill.com id.'),
      ('ed693694-0950-431e-8719-452389396020'::uuid, 'Jul',
       'The July MasterCare payment (8/18, $6,000) was entered with a note copied from another resident and no bank deposit link.',
       'The payment record named the wrong resident, which makes the deposit look like it belongs to someone else. Amount and invoice were right. Corrected by System on the 12/28 batch: note fixed and the payment tied to its 8/18 deposit.')
    ) as v(payment_id, month_label, what_wrong, what_affected)
  loop
    if exists (select 1 from task t where t.task_type = 'error_found' and t.source_entity_type = 'accounting_payment'
                 and t.source_entity_id = e.payment_id) then
      continue;
    end if;
    select p.resident_id, i.facility_id, btrim(r.first_name || ' ' || r.last_name)
      into v_res, v_fac, v_name
      from accounting_payment p join accounting_invoice i on i.id = p.invoice_id join resident r on r.id = p.resident_id
     where p.id = e.payment_id;
    if v_res is null then
      raise warning 'MasterCare batch 4: payment % not found, Error Found row skipped', e.payment_id; continue;
    end if;
    begin
    insert into task (title, task_type, status, source, priority, due_date, assigned_to, assigned_by, resident_id, facility_id,
                      error_type, error_made_by, error_what_wrong, error_what_affected, error_corrected, error_review_outcome,
                      source_entity_type, source_entity_id, acceptance_criteria)
    values (v_name || ' - MasterCare ' || e.month_label || ' payment entered with another resident''s note',
            'error_found', 'pending', 'auto', 'normal', v_today + 7, v_ops, null, v_res, v_fac,
            'wrong_account_or_invoice', v_made_by, e.what_wrong, e.what_affected, true, null,
            'accounting_payment', e.payment_id,
            'Confirm who made this entry and mark the review outcome. The payment is already corrected; nothing else to fix.')
    returning id into v_tid;
    insert into task_event (task_id, event, to_status, actor_id, detail)
    values (v_tid, 'created', 'pending', null,
            'Recorded by System from the MasterCare deposit review (Dec 2026). Already corrected; please confirm who made the entry.');
    v_n := v_n + 1;
    exception when others then
      raise warning 'MasterCare batch 4: Error Found row for payment % not added: %', e.payment_id, sqlerrm;
    end;
  end loop;
  raise notice 'MasterCare batch 4: % Error Found rows added', v_n;
end $err$;
