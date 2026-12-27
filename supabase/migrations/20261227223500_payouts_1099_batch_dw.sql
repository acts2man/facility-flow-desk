-- 2026 payouts / 1099: one staff member's checks 1048 and 1128. Ids only,
-- no names. Re-running changes nothing. One DO block, all or nothing; on any
-- problem it raises a WARNING, keeps nothing, and never fails the deploy.
--
-- LLC-0004 check 1048 ($139.07, 5/06) and LLC-0009 check 1128 ($694.07,
-- 5/06) already have a CRM payment: the old disbursement backfill rows
-- 91020b34 (home #4, $139.01, period 3/21-4/03) and 56f7cd82 (home #30,
-- $694.01, period 4/04-4/17). Each check is the only bank debit near that
-- amount in its company, and check 1048's memo ends on 4/03. So no new
-- payment is recorded (that would count them twice on the 1099). The two
-- rows get the bank account, method check and the check number (as PR 1953
-- step 4 did); their amounts are left as recorded (the bank paid 6 cents
-- more on each, noted on the row). The two bank lines are coded
-- 320 Contract Labor to this staff member at the row's home.
do $d$
declare
  c_staff  constant uuid := '20d8a7d6-fc57-4409-8efc-cca5d5e77404';
  c_cat    constant uuid := '5913f091-1612-4dd0-ba88-05e26c54a7da';  -- 320 Contract Labor
  c_p1048  constant uuid := '91020b34-66cd-4e1b-a250-6b56f86909d5';
  c_p1128  constant uuid := '56f7cd82-8319-4c1a-9a7e-2087df9cfda8';
  c_b1048  constant uuid := 'c27107eb-8eb3-4abd-98d8-f7335ff2c24f';
  c_b1128  constant uuid := 'fd329600-457d-4e11-bb3a-8e03da6ef1bf';
  c_h4     constant uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  c_h30    constant uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  c_tag    constant text := 'payouts 1099 batch DW';
  b record; v jsonb; n int;
begin
  if exists (select 1 from public.contractor_payment where notes like '%(' || c_tag || ')%') then
    raise notice 'payouts DW: already applied, nothing changed'; return;
  end if;

  -- preconditions: the two backfill rows, exactly as planned
  select count(*) into n from public.contractor_payment
   where staff_id = c_staff and status = 'recorded' and source = 'disbursement_backfill'
     and bank_account_id is null and check_register_id is null and reference is null
     and ((id = c_p1048 and llc_id = 'LLC-0004' and facility_id = c_h4 and net_amount = 139.01
           and pay_date = '2026-04-10' and period_start = '2026-03-21' and period_end = '2026-04-03')
       or (id = c_p1128 and llc_id = 'LLC-0009' and facility_id = c_h30 and net_amount = 694.01
           and pay_date = '2026-04-24' and period_start = '2026-04-04' and period_end = '2026-04-17'));
  if n <> 2 then raise exception 'the two payments are not as planned (% of 2)', n; end if;

  -- preconditions: the two bank lines, untouched since the plan
  select count(*) into n from public.bank_transaction x
   where x.direction = 'debit' and x.status = 'pending_coding'
     and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = x.id)
     and not exists (select 1 from public.check_register r where r.matched_bank_transaction_id = x.id)
     and not exists (select 1 from public.contractor_payment p where p.notes like '%' || x.id::text || '%')
     and ((x.id = c_b1048 and x.llc_id = 'LLC-0004' and x.check_number = '1048' and abs(x.amount) = 139.07 and x.transaction_date = '2026-05-06'
           and x.bank_account_id = 'a8aaa20a-1d1b-4f03-9470-524bf3fa2751')
       or (x.id = c_b1128 and x.llc_id = 'LLC-0009' and x.check_number = '1128' and abs(x.amount) = 694.07 and x.transaction_date = '2026-05-06'
           and x.bank_account_id = 'be128ae5-a842-4c00-b14b-dd4c120e3e50'));
  if n <> 2 then raise exception 'the bank lines are not as planned (% of 2)', n; end if;

  -- 1. stamp the two rows with the check
  update public.contractor_payment
     set bank_account_id = 'a8aaa20a-1d1b-4f03-9470-524bf3fa2751', method = 'check', reference = '1048',
         notes = btrim(coalesce(notes, '') || ' | Paid by check 1048 (bank line ' || c_b1048::text
                 || ', $139.07; recorded amount kept) (' || c_tag || ')')
   where id = c_p1048;
  update public.contractor_payment
     set bank_account_id = 'be128ae5-a842-4c00-b14b-dd4c120e3e50', method = 'check', reference = '1128',
         notes = btrim(coalesce(notes, '') || ' | Paid by check 1128 (bank line ' || c_b1128::text
                 || ', $694.07; recorded amount kept) (' || c_tag || ')')
   where id = c_p1128;

  -- 2. code the two bank lines
  insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
  values
    (c_b1048, c_h4,  c_cat, c_staff, 139.07, 'Staff pay - payment ' || c_p1048::text || ' - home #4 (' || c_tag || ')'),
    (c_b1128, c_h30, c_cat, c_staff, 694.07, 'Staff pay - payment ' || c_p1128::text || ' - home #30 (' || c_tag || ')');
  for b in select unnest(array[c_b1048, c_b1128]) id loop
    v := public.code_transaction(b.id, null, null, null, false);
    if (v->>'success') is distinct from 'true' then raise exception 'code_transaction failed for %: %', b.id, v; end if;
  end loop;

  -- post-checks
  if (select count(*) from public.contractor_payment where notes like '%(' || c_tag || ')%' and status = 'recorded' and method = 'check') <> 2
     or (select count(*) from public.bank_transaction where id in (c_b1048, c_b1128) and status = 'coded') <> 2 then
    raise exception 'post-check failed';
  end if;
  raise notice 'payouts DW: 2 payments stamped with checks 1048 and 1128, 2 bank lines coded, no new payment';
exception when others then
  raise warning 'payouts DW: stopped (%), nothing was kept', sqlerrm;
end
$d$;
