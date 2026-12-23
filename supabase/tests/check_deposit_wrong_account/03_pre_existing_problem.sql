-- Before the new migration: a check for LLC-B deposited into LLC-A's ...7959 and marked a problem by hand (the live case).
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
insert into public.accounting_payment (id, method, reference_number, llc_id, payment_date, amount, resident_id)
values ('00000000-0000-0000-0000-000000000101', 'check', '1439115', 'LLC-B', '2026-12-10', 2000.00, '00000000-0000-0000-0000-0000000000c1'),
       ('00000000-0000-0000-0000-000000000102', 'check', '1439115', 'LLC-B', '2026-12-10', 172.50, '00000000-0000-0000-0000-0000000000c1');
do $$
declare v_dep uuid; v_path text;
begin
  select deposit_id into v_dep from public.check_deposit_payment where payment_id = '00000000-0000-0000-0000-000000000101';
  v_path := v_dep::text || '/11111111-1111-1111-1111-111111111111.png';
  insert into storage.objects (bucket_id, name, owner) values ('check-deposit-receipts', v_path, '00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(v_dep, v_path, '7959', 2172.50, 'C1');
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', false);
  perform public.check_deposit_audit(array[v_dep], 'problem', 'Deposited to wrong acct, need to do ICT');
  if (select status from public.check_deposit where id = v_dep) <> 'problem' then raise exception 'pre: not a problem'; end if;
end $$;
