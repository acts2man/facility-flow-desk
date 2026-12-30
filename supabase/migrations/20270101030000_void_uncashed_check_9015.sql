-- 2026 payouts / 1099: void one uncashed check and the two payment rows that
-- count it on the payee's 1099. Ids only, no names. Re-running changes
-- nothing. One DO block, all or nothing; on any problem it raises a WARNING,
-- keeps nothing, and never fails the deploy.
--
-- Check 9015 ($1,040.00, LLC-0003, dated 2026-06-05) was never picked up
-- (per leadership decision: the payee left the country). It never cleared the
-- bank: it is still outstanding, has no bank match, and no $1,040.00 debit
-- exists on LLC-0003's accounts after 2026-05-28.
--
-- The same pay is recorded twice on the payee's 1099:
--   16c19764  check register backfill, check 9015, pay date 2026-06-05
--   332ec9b5  disbursement backfill, 6.5 days x $160 = $1,040.00,
--             period 2026-05-16..2026-05-26, pay date 2026-06-02
-- The pay period 2026-05-16..05-29 is paid 2026-06-05 (pay_period), so both
-- rows are that one pay; the same payee's March pay was entered the same two
-- ways and the pay batch copy was voided (payouts 1099 dupe pairs).
-- Since the check was never cashed, both rows are voided: the payee's 2026
-- 1099 drops by $2,080.00. The pay is still owed; a note on the staff record
-- says so. No time card is changed (the payee has none).
do $d$
declare
  c_tag constant text := 'uncashed check 9015';
  c_chk constant uuid := '71eb7a33-0627-481d-a287-52528a6a6cb4';
  c_p1  constant uuid := '16c19764-1711-4eb0-a0f3-ab93f544cf72';
  c_p2  constant uuid := '332ec9b5-5b9f-4bd6-9ba6-78df067988b3';
  c_stf constant uuid := 'd5b86f82-146c-447d-bea2-a6fb54145852';
  c_why constant text := 'Never cashed: the payee did not pick up check 9015 and left the country (per leadership decision). Pay still owed. (' || c_tag || ')';
  n int;
begin
  if exists (select 1 from public.check_register where id = c_chk and voided_reason like '%(' || c_tag || ')%') then
    raise notice 'uncashed check 9015: already applied, nothing changed'; return;
  end if;

  -- preconditions
  select count(*) into n from public.check_register
   where id = c_chk and status = 'outstanding' and matched_bank_transaction_id is null
     and voided_at is null and amount = 1040.00 and check_number = '9015' and llc_id = 'LLC-0003'
     and check_date = '2026-06-05';
  if n <> 1 then raise exception 'check is not as planned'; end if;

  select count(*) into n from public.contractor_payment
   where status = 'recorded' and staff_id = c_stf and net_amount = 1040.00
     and coalesce(loan_deduction, 0) = 0 and taxable_1099
     and coalesce(cardinality(covered_timecard_ids), 0) = 0
     and coalesce(cardinality(applied_adjustment_ids), 0) = 0
     and ((id = c_p1 and source = 'check_register_backfill' and check_register_id = c_chk)
       or (id = c_p2 and source = 'disbursement_backfill' and check_register_id is null));
  if n <> 2 then raise exception 'payment rows are not as planned (% of 2)', n; end if;

  if exists (select 1 from public.timecard where contractor_payment_id in (c_p1, c_p2))
     or exists (select 1 from public.disbursement_entry where contractor_payment_id in (c_p1, c_p2))
     or exists (select 1 from public.transaction_allocation a
                 where a.notes like '%' || c_p1::text || '%' or a.notes like '%' || c_p2::text || '%'
                    or a.notes like '%' || c_chk::text || '%')
  then
    raise exception 'a row is linked to something';
  end if;

  if exists (select 1 from public.bank_transaction b
             where b.llc_id = 'LLC-0003' and b.direction = 'debit' and abs(b.amount) = 1040.00
               and b.transaction_date >= '2026-05-28')
  then
    raise exception 'a matching bank debit exists; the check may have been cashed';
  end if;

  if exists (select 1 from public.staff where id = c_stf and notes like '%(' || c_tag || ')%') then
    raise exception 'staff note already present';
  end if;

  -- 1. void the check (its trigger also voids the check copy of the payment)
  update public.check_register
     set status = 'void', voided_at = now(), voided_reason = c_why
   where id = c_chk;

  -- 2. void both payment rows (the check copy may already be voided by step 1)
  update public.contractor_payment
     set status = 'voided',
         notes = btrim(coalesce(notes, '') || ' | Voided: ' || c_why)
   where id in (c_p1, c_p2) and status <> 'voided';
  update public.contractor_payment
     set notes = btrim(coalesce(notes, '') || ' | Voided: ' || c_why)
   where id = c_p1 and notes not like '%(' || c_tag || ')%';

  -- 3. note on the staff record
  update public.staff
     set notes = btrim(coalesce(notes || E'\n', '')
                 || 'Pay owed, never collected: $1,040.00 for 6.5 days at home #9, 2026-05-16 to 2026-05-26 '
                 || '(pay date 2026-06-05). Check 9015 was never picked up and was voided; nothing was paid. ('
                 || c_tag || ')')
   where id = c_stf;

  -- post-checks
  select count(*) into n from public.check_register where id = c_chk and status = 'void' and voided_at is not null;
  if n <> 1 then raise exception 'post-check check failed'; end if;
  select count(*) into n from public.contractor_payment
   where id in (c_p1, c_p2) and status = 'voided' and notes like '%(' || c_tag || ')%';
  if n <> 2 then raise exception 'post-check payments failed (%)', n; end if;
  select count(*) into n from public.staff where id = c_stf and notes like '%(' || c_tag || ')%';
  if n <> 1 then raise exception 'post-check staff note failed'; end if;
  raise notice 'uncashed check 9015: check voided, 2 payment rows voided ($2,080.00 off the 1099), staff note added';
exception when others then
  raise warning 'uncashed check 9015: stopped (%), nothing was kept', sqlerrm;
end
$d$;
