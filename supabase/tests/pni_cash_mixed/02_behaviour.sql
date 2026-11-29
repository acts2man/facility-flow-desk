-- Executed on an ephemeral PostgreSQL instance, not the live CRM.
do $test$
declare
  v integer;
  v_total numeric(12,2);
  v_a numeric(12,2);
  v_b numeric(12,2);
  v_failed boolean := false;
begin
  -- Ordinary PNI still posts with no cash-allocation recipients.
  insert into public.pni_transaction(id,llc_id,txn_type,amount,cash_not_deposited)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','LLC-SYNTH','deposit',50,false);
  select count(*) into v from public.payment_allocation
    where pni_transaction_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  if v <> 0 then raise exception 'ordinary PNI gained an unexpected cash split'; end if;

  -- A cashed, unbanked PNI carve receives the full allocation, not a
  -- deposit-match record. It retains LLC ownership and check-group metadata.
  insert into public.pni_transaction(id,llc_id,txn_type,amount,
    cash_not_deposited,cash_taken_by,cash_disposition,check_group_id)
    values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','LLC-SYNTH','deposit',50,
      true,'Synthetic custodian','1099','cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  select count(*),coalesce(sum(amount),0) into v,v_total
    from public.payment_allocation
    where pni_transaction_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  if v <> 2 or v_total <> 50 then
    raise exception 'retained PNI allocation mismatch: % rows totaling %',v,v_total;
  end if;
  select amount into v_a from public.payment_allocation
    where pni_transaction_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      and recipient_name='Synthetic A';
  select amount into v_b from public.payment_allocation
    where pni_transaction_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      and recipient_name='Synthetic B';
  if v_a <> 25 or v_b <> 25 then
    raise exception 'PNI split changed recipient allocation: % %',v_a,v_b;
  end if;
  if not exists(select 1 from public.pni_transaction
      where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      and llc_id='LLC-SYNTH' and bank_transaction_id is null
      and check_group_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc') then
    raise exception 'cash custody lost LLC ownership, check group or nonbank status';
  end if;

  -- Penny conservation and deterministic tie-breaking.
  insert into public.pni_transaction(id,llc_id,txn_type,amount,cash_not_deposited)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','LLC-SYNTH','deposit',0.03,true);
  select coalesce(sum(amount),0) into v_total from public.payment_allocation
    where pni_transaction_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  select amount into v_a from public.payment_allocation
    where pni_transaction_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
      and recipient_name='Synthetic A';
  select amount into v_b from public.payment_allocation
    where pni_transaction_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
      and recipient_name='Synthetic B';
  if v_total <> 0.03 or v_a <> 0.02 or v_b <> 0.01 then
    raise exception 'PNI split loses pennies or tie order: total %, A %, B %',v_total,v_a,v_b;
  end if;

  -- Turning the flag off must remove only automatic allocation rows.
  update public.pni_transaction set cash_not_deposited=false
    where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  select count(*) into v from public.payment_allocation
    where pni_transaction_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  if v <> 0 then raise exception 'flag-off left automatic cash allocations'; end if;

  -- Purchase cannot create an incoming cash allocation.
  insert into public.pni_transaction(id,llc_id,txn_type,amount,cash_not_deposited)
    values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','LLC-SYNTH','purchase',30,true);
  select count(*) into v from public.payment_allocation
    where pni_transaction_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  if v <> 0 then raise exception 'PNI purchase created cash-deposit allocation'; end if;

  -- Invalid percentages raise and roll back the attempted insert atomically.
  update public.cash_allocation_rule set pct=40
    where recipient_name='Synthetic B';
  begin
    insert into public.pni_transaction(id,llc_id,txn_type,amount,cash_not_deposited)
      values ('ffffffff-ffff-4fff-8fff-ffffffffffff','LLC-SYNTH','deposit',40,true);
  exception when others then
    if SQLERRM not like '%must be exactly 100%' then
      raise exception 'unexpected rollback error: %',SQLERRM;
    end if;
    v_failed := true;
  end;
  if not v_failed then raise exception 'invalid cash rules did not abort posting'; end if;
  if exists(select 1 from public.pni_transaction
      where id='ffffffff-ffff-4fff-8fff-ffffffffffff')
    or exists(select 1 from public.payment_allocation
      where pni_transaction_id='ffffffff-ffff-4fff-8fff-ffffffffffff') then
    raise exception 'failed PNI posting left partial transaction/allocation';
  end if;
  raise notice 'PASS: synthetic PNI cash split, bank exclusion, cents, flag-off and rollback';
end $test$;
