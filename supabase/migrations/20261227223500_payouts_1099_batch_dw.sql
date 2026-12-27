-- 2026 payouts / 1099: one staff member's checks (leadership decision on the
-- approval card for PR 1953). Ids only, no names. Re-running changes nothing.
-- One DO block, all or nothing; on any problem it raises a WARNING, keeps
-- nothing, and never fails the deploy.
--
-- 1. LLC-0001 check 1866 ($640, 5/22) was recorded twice by the old
--    disbursement backfill for the same pay period (5/02-5/15), once at home
--    #15 and once at home #20. The bank paid it once. The home #15 copy is
--    voided (same effect as void_contractor_payment: status voided + reason;
--    it has no check register row, time cards, adjustments or loan). The
--    home #20 copy gets the bank account, method and check number.
-- 2. LLC-0004 check 1048 ($139.07, 5/06) and LLC-0009 check 1128 ($694.07,
--    5/06) have no CRM payment. The check images name this staff member
--    with "SR" in the memo; leadership decided they are his. One payment
--    each is recorded (1099, contract labor).
-- 3. The three bank lines are coded 320 Contract Labor to this staff
--    member: check 1866 to home #20; checks 1048 and 1128 split evenly by
--    census across the paying company's homes on 5/06 (6/6/6 and 5/5),
--    as earlier payout coding batches did when the home is unknown.
do $d$
declare
  c_staff  constant uuid := '20d8a7d6-fc57-4409-8efc-cca5d5e77404';
  c_vendor constant uuid := '53095cda-e74b-4a8f-b8e3-bf52045edf71';
  c_cat    constant uuid := '5913f091-1612-4dd0-ba88-05e26c54a7da';  -- 320 Contract Labor
  c_void   constant uuid := 'f5ea2bf4-c7a9-4674-bbe8-0002214a6b5f';  -- home #15 copy
  c_keep   constant uuid := '8fce0701-dfbe-4e59-b22a-6507ff160dc8';  -- home #20 copy
  c_b1866  constant uuid := 'c8205fe8-0aa5-4805-85a7-5b63d9aaa71e';
  c_b1048  constant uuid := 'c27107eb-8eb3-4abd-98d8-f7335ff2c24f';
  c_b1128  constant uuid := 'fd329600-457d-4e11-bb3a-8e03da6ef1bf';
  c_tag    constant text := 'payouts 1099 batch DW';
  b record; v jsonb; n int;
begin
  -- already applied?
  if exists (select 1 from public.contractor_payment where notes like '%(' || c_tag || ')%') then
    raise notice 'payouts DW: already applied, nothing changed'; return;
  end if;

  -- preconditions: the two backfill copies, exactly as planned
  select count(*) into n from public.contractor_payment
   where id in (c_void, c_keep) and staff_id = c_staff and status = 'recorded'
     and source = 'disbursement_backfill' and llc_id = 'LLC-0001' and net_amount = 640
     and pay_date = '2026-05-22' and period_start = '2026-05-02' and period_end = '2026-05-15'
     and bank_account_id is null and check_register_id is null
     and covered_timecard_ids is null and applied_adjustment_ids is null and loan_installment_id is null;
  if n <> 2 then raise exception 'the two check 1866 payments are not as planned (% of 2)', n; end if;
  if (select facility_id from public.contractor_payment where id = c_void) <> 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'
     or (select facility_id from public.contractor_payment where id = c_keep) <> 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c' then
    raise exception 'the two check 1866 payments are not at the planned homes';
  end if;
  if not exists (select 1 from public.vendor where id = c_vendor and is_1099) then
    raise exception 'vendor not as planned';
  end if;

  -- preconditions: the three bank lines, untouched since the plan
  select count(*) into n from public.bank_transaction x
   where x.direction = 'debit' and x.status = 'pending_coding'
     and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = x.id)
     and not exists (select 1 from public.check_register r where r.matched_bank_transaction_id = x.id)
     and not exists (select 1 from public.contractor_payment p where p.notes like '%' || x.id::text || '%')
     and ((x.id = c_b1866 and x.llc_id = 'LLC-0001' and x.check_number = '1866' and abs(x.amount) = 640 and x.transaction_date = '2026-05-22'
           and x.bank_account_id = '5b6f8a16-6d87-4598-aade-d92d8cf294ee')
       or (x.id = c_b1048 and x.llc_id = 'LLC-0004' and x.check_number = '1048' and abs(x.amount) = 139.07 and x.transaction_date = '2026-05-06'
           and x.bank_account_id = 'a8aaa20a-1d1b-4f03-9470-524bf3fa2751')
       or (x.id = c_b1128 and x.llc_id = 'LLC-0009' and x.check_number = '1128' and abs(x.amount) = 694.07 and x.transaction_date = '2026-05-06'
           and x.bank_account_id = 'be128ae5-a842-4c00-b14b-dd4c120e3e50'));
  if n <> 3 then raise exception 'the bank lines are not as planned (% of 3)', n; end if;

  -- no other payment of this person already backs checks 1048 / 1128
  if exists (select 1 from public.contractor_payment p
              where (p.staff_id = c_staff or p.vendor_id = c_vendor) and coalesce(p.status, '') <> 'voided'
                and ((p.llc_id = 'LLC-0004' and p.net_amount = 139.07) or (p.llc_id = 'LLC-0009' and p.net_amount = 694.07))
                and p.pay_date between '2026-04-20' and '2026-05-20') then
    raise exception 'a payment for check 1048 or 1128 already exists';
  end if;

  -- 1. void the home #15 copy, stamp the home #20 copy
  update public.contractor_payment
     set status = 'voided',
         notes = btrim(coalesce(notes, '') || ' — VOIDED: duplicate of payment ' || c_keep::text
                 || ' (same check 1866, same pay period; the bank paid it once) per leadership decision (' || c_tag || ')')
   where id = c_void;
  update public.contractor_payment
     set bank_account_id = '5b6f8a16-6d87-4598-aade-d92d8cf294ee', method = 'check', reference = '1866',
         notes = btrim(coalesce(notes, '') || ' | Bank details from bank line ' || c_b1866::text
                 || '; duplicate copy ' || c_void::text || ' voided (' || c_tag || ')')
   where id = c_keep;

  -- 2. record checks 1048 and 1128
  insert into public.contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, pay_date, method, reference, bank_account_id, gross, net_amount,
     payment_type, taxable_1099, status, source, entered_by, notes)
  select c_staff, c_vendor, x.llc_id, null, x.transaction_date, 'check', x.check_number, x.bank_account_id,
         abs(x.amount), abs(x.amount), 'contractor_payout', true, 'recorded', 'manual', 'System',
         'Check from the bank, payee per check image and leadership decision (' || c_tag || ') - bank line ' || x.id::text
    from public.bank_transaction x where x.id in (c_b1048, c_b1128);

  -- 3. code the three bank lines
  insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
  values
    (c_b1866, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c', c_cat, c_staff, 640.00,
     'Staff pay - payment ' || c_keep::text || ' - home #20 (' || c_tag || ')'),
    (c_b1048, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c', c_cat, c_staff, 46.36, 'Staff pay - census split - #21: 6 of 18 residents (2026-05-06) (' || c_tag || ')'),
    (c_b1048, 'e0c26237-b796-4fd8-8a3f-782647bca9ed', c_cat, c_staff, 46.36, 'Staff pay - census split - #22: 6 of 18 residents (2026-05-06) (' || c_tag || ')'),
    (c_b1048, '8c749002-251a-4a7c-8bf5-0f501f62dea8', c_cat, c_staff, 46.35, 'Staff pay - census split - #4: 6 of 18 residents (2026-05-06) (' || c_tag || ')'),
    (c_b1128, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61', c_cat, c_staff, 347.04, 'Staff pay - census split - #11: 5 of 10 residents (2026-05-06) (' || c_tag || ')'),
    (c_b1128, 'a07a6cff-9439-43a0-a963-086afda53c75', c_cat, c_staff, 347.03, 'Staff pay - census split - #30: 5 of 10 residents (2026-05-06) (' || c_tag || ')');
  for b in select unnest(array[c_b1866, c_b1048, c_b1128]) id loop
    v := public.code_transaction(b.id, null, null, null, false);
    if (v->>'success') is distinct from 'true' then raise exception 'code_transaction failed for %: %', b.id, v; end if;
  end loop;

  -- post-checks
  if (select count(*) from public.contractor_payment where notes like '%(' || c_tag || ')%' and status <> 'voided' and taxable_1099) <> 3
     or (select sum(net_amount) from public.contractor_payment where notes like '%(' || c_tag || ')%' and status <> 'voided') <> 1473.14
     or (select count(*) from public.bank_transaction where id in (c_b1866, c_b1048, c_b1128) and status = 'coded') <> 3 then
    raise exception 'post-check failed';
  end if;
  raise notice 'payouts DW: 1 duplicate voided, 1 stamped, 2 checks recorded ($833.14), 3 bank lines coded';
exception when others then
  raise warning 'payouts DW: stopped (%), nothing was kept', sqlerrm;
end
$d$;
