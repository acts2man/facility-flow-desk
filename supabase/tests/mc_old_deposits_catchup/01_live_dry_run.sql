-- Rolled-back dry run of 20261227183700: the migration body, then a RAISE EXCEPTION carrying every row and total, so
-- nothing persists. Run on live 2026-12-27 (read-only in effect): see PROOF_RESULT.txt.
-- Post 25 unposted MasterCare bank deposits (Feb-Nov 2026, CSV bank imports) to the 30 old invoices they pay.
-- One-off data correction. Each deposit equals the open balance of the invoice(s) it pays, sits in the same company's
-- bank account, and has no payment, allocation or bank match attached (read on live 2026-12-27, read-only).
-- It mirrors the "post_new" writes of mc_deposit_apply__impl (20261225211700): one accounting_payment per invoice
-- (a deposit that pays two invoices gets two rows sharing a reference number and bank_transaction_id), invoice
-- amount_paid / balance / status, open collection cases for that resident and payer, the bank line marked
-- reconciled, one billing_audit_log row per payment. Attributed to "System".
--
-- Guards, per deposit (all must hold or that deposit is skipped with a WARNING, and nothing of it is written):
--   the bank line exists, is a MasterCare credit, is pending_coding, not flagged matched, has the expected amount and
--   company, and has no accounting_payment, transaction_allocation or bank_payment_match row;
--   every invoice is open/overdue, not soft-deleted or voided, MasterCare, same company, has the expected balance,
--   nothing paid, credited or written off, and no live payment row; the invoice balances add up to the deposit.
-- Each deposit runs in its own sub-transaction, so one failure never stops the rest. Re-running writes nothing
-- (the deposit is then linked, so its guard fails).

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
    (1, '5833d7cf-7740-4623-9744-491cb2f02d4b'::uuid, 7104.6, 'LLC-0006', '6dc41855-3601-4ea8-8ae1-324aa189e21b'::uuid, 'LLC0006-INV-2026-0122', 7104.6),
    (2, 'c7714342-b33a-4091-9597-1913972d3fa1'::uuid, 6704.7, 'LLC-0006', '3bfbcb4a-0689-4b7f-8641-6037be15fe96'::uuid, 'LLC0006-INV-2026-0121', 6704.7),
    (3, '0f34ad4a-837c-4084-8813-6b9413b8809c'::uuid, 7181.05, 'LLC-0006', '4986f869-d254-48ed-ba63-20da53841544'::uuid, 'LLC0006-INV-2026-0109', 7181.05),
    (4, '53d8de0e-9dd3-4bda-88df-020430494886'::uuid, 6113.75, 'LLC-0006', 'f447b2ed-2c2e-45f9-bd81-47849d0e2f75'::uuid, 'LLC0006-INV-2026-0117', 6113.75),
    (5, '77b37151-e643-406d-9dd9-a2f7bc86a8d0'::uuid, 5647.07, 'LLC-0006', '7259f0a3-17fa-4aa5-9297-fb8f392be0ce'::uuid, 'LLC0006-INV-2026-0163', 5647.07),
    (6, 'c1da45d0-53f5-4dc3-9804-7ee73744273c'::uuid, 6500, 'LLC-0006', 'acbc081f-7978-426a-b0aa-c1a3d6aca5fa'::uuid, 'LLC0006-INV-2026-0120', 6500),
    (7, 'fe59c08f-77bd-4cda-aaf9-e36866f9483c'::uuid, 6500, 'LLC-0006', '4e828832-2e0f-47ca-b73e-180d9033ea03'::uuid, 'LLC0006-INV-2026-0166', 6500),
    (8, '1c05a3c6-8e91-42c5-94c6-5627579e16c4'::uuid, 3040.5, 'LLC-0006', '5d290af8-454e-4c53-9de2-3c6e9040f99f'::uuid, 'LLC0006-INV-2026-0092', 3040.5),
    (9, '73f6955f-cc38-4ff9-8300-de01b749a1bd'::uuid, 3040.5, 'LLC-0006', 'da812c52-1d50-4e17-9413-1b86afa242ff'::uuid, 'LLC0006-INV-2026-0136', 3040.5),
    (10, 'e6513764-35f2-4c5c-9b62-c3e470ab6c55'::uuid, 3243.2, 'LLC-0006', '989dfba3-fe8d-46cc-b963-a91dac41e415'::uuid, 'LLC0006-INV-2026-0127', 3243.2),
    (11, '04d99298-67ec-495f-b592-25e377c58192'::uuid, 202.7, 'LLC-0006', 'e69c6768-36c1-45d5-a580-fefa2bb78c8e'::uuid, 'LLC0006-INV-2026-0137', 202.7),
    (12, 'ebef3ac3-b032-4452-9783-e2c5059a4837'::uuid, 2635.1, 'LLC-0006', '5d9104e0-7a0c-420c-aa24-f9b55dd1731a'::uuid, 'LLC0006-INV-2026-0129', 2635.1),
    (13, 'fca616b5-aeae-4760-8e49-886443448e55'::uuid, 6355.93, 'LLC-0012', '888257ba-5295-4c59-b5bc-9f645a2b47c3'::uuid, 'LLC0012-INV-2026-0075', 6355.93),
    (14, 'f7981ba2-8def-4cb9-bbf7-18ff11658fb3'::uuid, 6000, 'LLC-0012', '6b734b53-dde8-4282-81c1-37e3a8dd4d2b'::uuid, 'LLC0012-INV-2026-0040', 6000),
    (15, '2eb05bd3-9531-42f8-882a-ea91c6a670b6'::uuid, 4822.58, 'LLC-0012', 'e41bcdd3-9103-4742-8d9a-17d8d3797844'::uuid, 'LLC0012-INV-2026-0109', 4822.58),
    (16, 'a554a29b-9756-4e6c-9af3-93c64975e471'::uuid, 6500, 'LLC-0012', '7c3e5d17-0137-415a-aa1e-2bf0c26c8418'::uuid, 'LLC0012-INV-2026-0169', 6500),
    (17, '842301c7-072c-4b7c-8fe8-ac256fd34be9'::uuid, 6334.2, 'LLC-0012', '5c8d627b-ae5d-403c-bbd2-7337b3dd8865'::uuid, 'LLC0012-INV-2026-0080', 6334.2),
    (18, 'a1871014-dbea-4c21-acaf-3780d8f8c50d'::uuid, 6334.2, 'LLC-0012', 'e932655a-d2dc-423d-9b5d-4624fcffa413'::uuid, 'LLC0012-INV-2026-0165', 6334.2),
    (19, 'd331faf6-7b6e-4c0b-be0b-e8f1fc1ba006'::uuid, 5328, 'LLC-0012', '6720a42d-e9c5-46c4-8bf7-5c60ec969eda'::uuid, 'LLC0012-INV-2026-0114', 5328),
    (20, 'ca21d1ae-1db4-4f4e-a823-93d7c3671326'::uuid, 5328, 'LLC-0012', '0a602268-cb6d-43f8-8e81-12676f542788'::uuid, 'LLC0012-INV-2026-0157', 5328),
    (21, 'f46ea32a-10d8-4b40-823b-fe3be2a48eb4'::uuid, 5675.6, 'LLC-0013', '68acbe1c-4d1f-4de7-89a9-ec1ecb15d246'::uuid, '1061-WBH', 3040.5),
    (22, 'f46ea32a-10d8-4b40-823b-fe3be2a48eb4'::uuid, 5675.6, 'LLC-0013', '0deccdaf-a66c-46e9-bc86-330628c62591'::uuid, '1062-WBH', 2635.1),
    (23, '5b3116d7-1626-45bd-8883-84186f2086e9'::uuid, 5675.6, 'LLC-0013', 'a07f018b-e82f-4063-b247-de521ab0f2e6'::uuid, '1051-RS', 3040.5),
    (24, '5b3116d7-1626-45bd-8883-84186f2086e9'::uuid, 5675.6, 'LLC-0013', '0ec572f5-4d0d-4ea0-8436-0534d9a2ab3a'::uuid, '1065-RS', 2635.1),
    (25, '2319d679-3ac0-4a9e-b042-0f27505db18f'::uuid, 5675.6, 'LLC-0013', 'c3bcf81f-e56c-4bc4-b4de-09a00d15727d'::uuid, '1054-MB', 3040.5),
    (26, '2319d679-3ac0-4a9e-b042-0f27505db18f'::uuid, 5675.6, 'LLC-0013', '43d979a2-d4bf-4988-9761-e74e80c6f5c8'::uuid, '1068-MB', 2635.1),
    (27, '02794f56-0b5f-4c98-8d15-73ce96fe3182'::uuid, 5675.6, 'LLC-0013', '1a495503-3afa-442a-9bbd-07ab91ddfbee'::uuid, '1052-DC', 3040.5),
    (28, '02794f56-0b5f-4c98-8d15-73ce96fe3182'::uuid, 5675.6, 'LLC-0013', '9d9368d7-f2c3-4b5d-a1c7-c93685a80a7c'::uuid, '1066-DC', 2635.1),
    (29, '6561a9e2-4e83-46a2-b762-b780987bb549'::uuid, 4054, 'LLC-0013', 'f45b2d4e-a80f-4b0e-95a8-4fe9f9e6f11a'::uuid, '1056-AF', 1418.9),
    (30, '6561a9e2-4e83-46a2-b762-b780987bb549'::uuid, 4054, 'LLC-0013', 'c1d14049-feea-4466-bc96-d38e60c573e8'::uuid, '1064-AF', 2635.1);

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
        raise warning 'MasterCare old-deposit batch: skipped deposit % ($%): %', dep.deposit_id, dep.deposit_amount, v_why;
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
                  || '. Posted by System from the bank deposit (old-deposit catch-up, Dec 2026).',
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
        values (inv.resident_id::text, 'accounting_payment', v_pid::text, 'mc_deposit_old_catchup',
                jsonb_build_object('bank_transaction_id', bt.id, 'invoice_id', inv.id, 'amount', v_amt)::text,
                'System', 'system', null,
                'MasterCare deposit of ' || to_char(bt.transaction_date, 'MM/DD/YY') || ' posted to invoice '
                  || inv.number || ' (old-deposit catch-up).');

        v_dep_n := v_dep_n + 1; v_dep_amt := v_dep_amt + v_amt;
      end loop;

      update bank_transaction set status = 'reconciled', updated_at = now() where id = bt.id;
      v_posted := v_posted + v_dep_n; v_total := v_total + v_dep_amt;
    exception when others then
      raise warning 'MasterCare old-deposit batch: deposit % failed and was not posted: %', dep.deposit_id, sqlerrm;
      v_skipped := v_skipped + 1;
    end;
  end loop;

  raise exception 'DRYRUN %', (select jsonb_build_object(
    'posted', v_posted, 'total', v_total, 'skipped', v_skipped,
    'rows', (select jsonb_agg(jsonb_build_object('n', b.n, 'inv', b.invoice_number,
        'pay', (select jsonb_agg(jsonb_build_object('amt', p.amount, 'ref', p.reference_number, 'date', p.payment_date,
                 'cascade_kids', (select count(*) from accounting_payment k where k.cascaded_from_payment_id = p.id)))
                from accounting_payment p where p.invoice_id = b.invoice_id and not coalesce(p.is_soft_deleted,false)),
        'inv_after', (select jsonb_build_object('bal', ai.balance, 'paid', ai.amount_paid, 'st', ai.status) from accounting_invoice ai where ai.id = b.invoice_id),
        'bt_st', (select status || '/' || coalesce(has_matched_payments::text,'null') from bank_transaction where id = b.deposit_id)) order by b.n) from _mc_old_batch b),
    'cases', (select jsonb_agg(jsonb_build_object('id', left(cc.id::text,8), 'st', cc.status, 'bal', cc.balance_due))
              from collection_case cc where cc.last_activity_at > now() - interval '1 minute'),
    'audit', (select count(*) from billing_audit_log where action = 'mc_deposit_old_catchup')));
end $mig$;
