-- Owner answers of 2026-12-26 on six 2026 bookkeeping questions (CRM updates log items 142, 145-148).
-- Ids only. Each item is its own all-or-nothing step: it runs only if every record is still exactly as it
-- was read from live on 2026-12-26, otherwise it is skipped with a warning and nothing of that step is kept.
-- Never fails the deploy. Re-running changes nothing (each step's "still as planned" test no longer holds).
--
--  145  Check 2184 (LLC-0012, 2026-08-03, $920) was a worker's back pay, sent to his landlord as rent on his
--       behalf. Owner: it is the worker's income, not the landlord's. The contractor payment moves from the
--       landlord's vendor record to the worker (staff + his linked vendor); the bank line is coded 320
--       Contract Labor at home #23 with the worker as payee. Effect on the 1099 report: worker +$920, the
--       landlord's $920 NEC row goes away (his rent total is unchanged).
--  146  Check 1262 (LLC-0013, 2026-12-07, $846) reimbursed an owner for job ads paid on a personal card.
--       Not income to him (it is check_type 'payment', already off the 1099). The bank line is coded 420
--       Marketing & Advertising (recruiting ads) at the check's own home, and the check's coding moves from
--       410 Software & Subscriptions to 420 so the two agree.
--  147  LLC-0015 2026-06-01 $5,000 "Initial Start Up" debit: owner says it is the rent deposit (security
--       deposit) for the home's lease. There is no deposit category; recoded 550 -> 510 Rent / Lease with a
--       note. No payee vendor on the line, so it never reaches a 1099.
--  148  Three LLC-0006 Republic Services trash lines ($126.42 each) coded 510 Rent / Lease -> 200 Utilities.
--       Two of them carried a landlord as payee (counted as his 1099-MISC rent, $252.84); their payee is set
--       to the trash company's vendor record.
--  142  A resident's $2,500 check (LLC-0004, deposited 2026-02-25, returned unpaid 2026-03-02, no redeposit
--       found in any company account through 2026-12-21). Owner: write it off as bad debt. The payment is
--       voided exactly as record_returned_payment does it (no fee, no resend), the return is recorded in
--       returned_payment_event, and the $2,500 now owing is written off on the invoice (write_offs_applied,
--       status stays paid, balance 0, as the earlier partial write-offs from the QuickBooks import were recorded). Bank lines are not touched
--       here: how a returned deposit item is coded is being settled with the returned-payment screen.
--  The $2,028.41 LLC-0002 insurance line is NOT in this file (held for the owner's answer).
do $mig$
declare
  c_worker_staff  constant uuid := '58893c82-90c8-43d0-95b0-1badcb6c02d9';
  c_worker_vendor constant uuid := '4ce5769d-6ea4-4522-8ff5-63688d0f8e5b';
  c_cat_200 constant uuid := 'e166ceb9-f6a5-4a78-9793-790297dc548a';
  c_cat_320 constant uuid := '5913f091-1612-4dd0-ba88-05e26c54a7da';
  c_cat_410 constant uuid := '581cd3be-090e-4f74-95b5-3460445a96f5';
  c_cat_420 constant uuid := '67e076ab-3821-4b75-ad45-19bdc8aa354a';
  c_cat_510 constant uuid := '78f6af0a-132d-451a-acf8-e034078db65c';
  c_cat_550 constant uuid := 'aad0c79b-5aaf-475c-abb5-441b2c187d9e';
  c_tag constant text := '2026 owner answers 142-148 (2026-12-26)';
  v jsonb;
  n int;
  v_done text[] := '{}';
  v_reason text;
begin
  perform set_config('lock_timeout', '10s', true);  -- a locked row skips the step instead of stalling the deploy
  ---------------------------------------------------------------- 145
  begin
    perform 1 from public.contractor_payment c
     where c.id = '55042ae2-18fb-4b63-8c29-2093881ea188' and c.staff_id is null
       and c.vendor_id = '064b3d0d-358f-44b9-a0a8-1858fb3528fb' and c.net_amount = 920
       and c.llc_id = 'LLC-0012' and coalesce(c.status, '') <> 'voided'
       and c.check_register_id = '31d085f6-6854-4f52-baf2-83ed34c51d50'
     for update;
    if not found then raise exception 'payment changed since the plan'; end if;
    perform 1 from public.bank_transaction b
     where b.id = 'ea3a1edc-7dda-4352-8076-c6815d051656' and b.status = 'pending_coding'
       and b.direction = 'debit' and abs(b.amount) = 920 and b.llc_id = 'LLC-0012'
       and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
       and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
     for update;
    if not found then raise exception 'bank line changed since the plan'; end if;

    update public.contractor_payment
       set staff_id = c_worker_staff, vendor_id = c_worker_vendor,
           notes = btrim(coalesce(notes, '') || E'\n' || '[' || c_tag || ': per leadership decision this $920 is the worker''s own income (back pay sent to his landlord as rent on his behalf); payee moved from the landlord to the worker]')
     where id = '55042ae2-18fb-4b63-8c29-2093881ea188';

    update public.bank_transaction set payee_vendor_id = c_worker_vendor
     where id = 'ea3a1edc-7dda-4352-8076-c6815d051656';
    insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
    values ('ea3a1edc-7dda-4352-8076-c6815d051656', '9dc95263-0e93-4909-ac53-c881b802c542', c_cat_320, c_worker_staff, 920,
            c_tag || ': contractor payment 55042ae2-18fb-4b63-8c29-2093881ea188 (worker back pay, check written to his landlord)');
    v := public.code_transaction('ea3a1edc-7dda-4352-8076-c6815d051656', null, null, null, false);
    if (v->>'success') is distinct from 'true' then raise exception 'code_transaction refused: %', v; end if;
    v_done := v_done || '145'::text;
  exception when others then
    raise warning 'owner answers 142-148: step 145 skipped (%)', sqlerrm;
  end;

  ---------------------------------------------------------------- 146
  begin
    perform 1 from public.bank_transaction b
     where b.id = '39f82ecf-1a23-4f74-a3a3-f23aa25c8ade' and b.status = 'pending_coding'
       and b.direction = 'debit' and abs(b.amount) = 846 and b.llc_id = 'LLC-0013'
       and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
       and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
     for update;
    if not found then raise exception 'bank line changed since the plan'; end if;
    perform 1 from public.check_register c
     where c.id = 'dd02ed58-1223-4740-92a3-60d83485ea40' and c.amount = 846 and c.check_type = 'payment'
       and c.category_id = c_cat_410 and c.matched_bank_transaction_id = '39f82ecf-1a23-4f74-a3a3-f23aa25c8ade'
       and jsonb_array_length(c.allocations) = 1
       and (c.allocations->0->>'expense_category_id')::uuid = c_cat_410
       and (c.allocations->0->>'amount')::numeric = 846
     for update;
    if not found then raise exception 'check changed since the plan'; end if;

    update public.check_register
       set category_id = c_cat_420,
           allocations = jsonb_build_array(jsonb_set(allocations->0, '{expense_category_id}', to_jsonb(c_cat_420::text)))
     where id = 'dd02ed58-1223-4740-92a3-60d83485ea40';
    insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
    values ('39f82ecf-1a23-4f74-a3a3-f23aa25c8ade', '465f51e0-dbfc-4a62-a021-62c52e1831a2', c_cat_420, 846,
            c_tag || ': check dd02ed58-1223-4740-92a3-60d83485ea40, reimbursement of recruiting job ads paid on a personal card (not income)');
    v := public.code_transaction('39f82ecf-1a23-4f74-a3a3-f23aa25c8ade', null, null, null, false);
    if (v->>'success') is distinct from 'true' then raise exception 'code_transaction refused: %', v; end if;
    v_done := v_done || '146'::text;
  exception when others then
    raise warning 'owner answers 142-148: step 146 skipped (%)', sqlerrm;
  end;

  ---------------------------------------------------------------- 147
  begin
    update public.transaction_allocation a
       set expense_category_id = c_cat_510,
           notes = btrim(coalesce(a.notes, '') || ' ' || c_tag || ': rent deposit (security deposit) on the home''s lease, per leadership decision; no deposit category exists')
     where a.id = 'e50f5a56-453d-488c-af9e-34750b410228' and a.expense_category_id = c_cat_550 and a.amount = 5000
       and a.bank_transaction_id = 'b664bb10-edd3-42d3-83d6-25421dd5e5bf'
       and (select count(*) from public.transaction_allocation x where x.bank_transaction_id = 'b664bb10-edd3-42d3-83d6-25421dd5e5bf') = 1
       and exists (select 1 from public.bank_transaction b where b.id = a.bank_transaction_id and b.status = 'coded'
                    and b.llc_id = 'LLC-0015' and abs(b.amount) = 5000 and b.payee_vendor_id is null);
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'allocation changed since the plan'; end if;
    v_done := v_done || '147'::text;
  exception when others then
    raise warning 'owner answers 142-148: step 147 skipped (%)', sqlerrm;
  end;

  ---------------------------------------------------------------- 148
  begin
    update public.transaction_allocation a
       set expense_category_id = c_cat_200,
           notes = btrim(coalesce(a.notes, '') || ' ' || c_tag || ': trash service, Utilities not Rent')
      from (values ('81bce3e8-4acf-485b-8f2a-45905a9c4728'::uuid, 'bfb24e6f-4bd1-47ba-b7ee-143df84921e1'::uuid),
                   ('51d7fbfd-47d3-4096-903f-d19d535c2d7e'::uuid, '57f68164-7c74-4eb4-bc2d-cc27e1278499'::uuid),
                   ('b3ff67cf-10bd-40b0-a678-4e895217e47c'::uuid, '9a5a3434-c683-4987-b236-c2f1648c94b6'::uuid)) p(alloc, txn)
     where a.id = p.alloc and a.bank_transaction_id = p.txn and a.expense_category_id = c_cat_510 and a.amount = 126.42
       and (select count(*) from public.transaction_allocation x where x.bank_transaction_id = p.txn) = 1
       and exists (select 1 from public.bank_transaction b where b.id = p.txn and b.status = 'coded'
                    and b.llc_id = 'LLC-0006' and abs(b.amount) = 126.42);
    get diagnostics n = row_count;
    if n <> 3 then raise exception 'only % of 3 allocations still as planned', n; end if;
    update public.bank_transaction set payee_vendor_id = '8a247b2d-dd33-4175-9882-cb256df39217'
     where id in ('57f68164-7c74-4eb4-bc2d-cc27e1278499', '9a5a3434-c683-4987-b236-c2f1648c94b6')
       and payee_vendor_id = '2619e876-b88c-4170-b05e-20be56ef5c45';
    get diagnostics n = row_count;
    if n <> 2 then raise exception 'payee changed on % of 2 lines', 2 - n; end if;
    v_done := v_done || '148'::text;
  exception when others then
    raise warning 'owner answers 142-148: step 148 skipped (%)', sqlerrm;
  end;

  ---------------------------------------------------------------- 142
  begin
    perform 1 from public.accounting_payment p
     where p.id = '75868018-b5cc-492d-913c-cfe337fc7e81' and p.amount = 2500 and coalesce(p.is_soft_deleted, false) = false
       and coalesce(p.payment_kind, 'care') = 'care' and p.cascaded_from_payment_id is null
       and p.invoice_id = 'c7a7dda3-3f57-4a07-95ed-c32d9bd252da'
       and p.bank_transaction_id = 'b942c170-39e6-47ae-ae61-45127cb2bff8'
       and not exists (select 1 from public.accounting_payment c where c.cascaded_from_payment_id = p.id)
       and not exists (select 1 from public.returned_payment_event e where e.payment_id = p.id)
     for update;
    if not found then raise exception 'payment changed since the plan'; end if;
    perform 1 from public.accounting_invoice i
     where i.id = 'c7a7dda3-3f57-4a07-95ed-c32d9bd252da' and i.total = 3742 and i.amount_paid = 3742
       and coalesce(i.credits_applied, 0) = 0 and coalesce(i.write_offs_applied, 0) = 0
       and i.balance = 0 and i.status = 'paid' and coalesce(i.is_soft_deleted, false) = false and i.llc_id = 'LLC-0004'
     for update;
    if not found then raise exception 'invoice changed since the plan'; end if;
    -- the other live payments on the invoice still add up to the $1,242 that stays paid
    if (select coalesce(sum(amount), 0) from public.accounting_payment
         where invoice_id = 'c7a7dda3-3f57-4a07-95ed-c32d9bd252da' and coalesce(is_soft_deleted, false) = false
           and id <> '75868018-b5cc-492d-913c-cfe337fc7e81') <> 1242 then
      raise exception 'other payments on the invoice changed since the plan';
    end if;

    v_reason := 'returned unpaid 03/02/2026 (returned by the bank) - no redeposit found; written off as bad debt per leadership decision';
    update public.accounting_payment
       set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System', soft_deleted_reason = v_reason,
           notes = btrim(coalesce(notes, '') || E'\n' ||
                   format('[VOIDED %s by System: %s]', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), v_reason))
     where id = '75868018-b5cc-492d-913c-cfe337fc7e81';

    insert into public.returned_payment_event (payment_id, resident_id, invoice_id, return_date, reason_code, note,
                                               reversed_payment_ids, reversed_amount, fee_amount, fee_line_item_id,
                                               resend_queued, created_by)
    select p.id, p.resident_id, p.invoice_id, date '2026-03-02', 'other',
           'Bank: deposited item returned unpaid. No redeposit found. Written off as bad debt per leadership decision.',
           array[p.id], 2500, null, null, false, null
      from public.accounting_payment p where p.id = '75868018-b5cc-492d-913c-cfe337fc7e81';

    update public.accounting_invoice
       set amount_paid = 1242, write_offs_applied = 2500, balance = 0, status = 'paid', last_edited_at = now(),
           notes = btrim(coalesce(notes, '') || E'\n' || '[' || c_tag || ': $2,500 check returned unpaid 03/02/2026, no redeposit; $2,500 written off as bad debt per leadership decision]')
     where id = 'c7a7dda3-3f57-4a07-95ed-c32d9bd252da';

    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
    select p.resident_id::text, 'Payment', p.id::text, 'payment_returned',
           'Payment of $2500.00 returned (returned by the bank) on 03/02/2026; 1 row(s) reversed. No returned check fee.', 'System', now()
      from public.accounting_payment p where p.id = '75868018-b5cc-492d-913c-cfe337fc7e81';
    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
    select i.resident_id::text, 'Invoice', i.id::text, 'write_off',
           'Bad debt write-off of $2500 against invoice #' || i.number || ' (returned check, no redeposit), per leadership decision', 'System', now()
      from public.accounting_invoice i where i.id = 'c7a7dda3-3f57-4a07-95ed-c32d9bd252da';
    v_done := v_done || '142'::text;
  exception when others then
    raise warning 'owner answers 142-148: step 142 skipped (%)', sqlerrm;
  end;

  raise notice 'owner answers 142-148: steps applied %', v_done;
  if coalesce(array_length(v_done, 1), 0) < 5 then
    raise warning 'owner answers 142-148: % of 5 steps applied (see the skipped warnings)', coalesce(array_length(v_done, 1), 0);
  end if;
exception when others then
  raise warning 'owner answers 142-148: stopped (%), nothing from any step was kept', sqlerrm;
end
$mig$;
