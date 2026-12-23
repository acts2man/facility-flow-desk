-- Behaviour checks for 20261219170500_outside_placements.sql. Prints PASS / FAIL lines. Local throwaway cluster only.
\set ON_ERROR_STOP 1
-- current_date in Pacific time, like the functions (otherwise the checks fail between 4 PM and midnight PT).
set timezone = 'America/Los_Angeles';
create or replace function pg_temp.ok(c boolean, label text) returns void language plpgsql as $$
begin raise notice '% %', case when c then 'PASS' else 'FAIL' end, label; end $$;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u, false); end $$;
create or replace function pg_temp.errcode_of(sql text) returns text language plpgsql as $$
begin execute sql; return 'none'; exception when others then return sqlstate; end $$;
grant execute on all functions in schema pg_temp to authenticated;

-- ids
\set acct '00000000-0000-0000-0000-00000000000a'
\set place '00000000-0000-0000-0000-00000000000b'
\set care '00000000-0000-0000-0000-00000000000c'
\set backup '00000000-0000-0000-0000-00000000000d'
\set gone '00000000-0000-0000-0000-00000000000e'

set role authenticated;

select pg_temp.as_user(:'care');
select pg_temp.ok(pg_temp.errcode_of('select public.outside_placement_overview()') = '42501', 'caregiver refused overview');
select pg_temp.ok(pg_temp.errcode_of('select * from public.outside_placement_partner') = '42501', 'direct table read refused');
select pg_temp.as_user(:'gone');
select pg_temp.ok(pg_temp.errcode_of('select public.outside_placement_overview()') = '42501', 'inactive login refused');
select pg_temp.as_user(:'backup');
select pg_temp.ok(pg_temp.errcode_of('select public.outside_placement_overview()') = 'none', 'backup placement role can view');
select pg_temp.ok(not public.can_manage_outside_placement_money(), 'backup placement role has no money rights');

select pg_temp.as_user(:'place');
select public.outside_placement_partner_save('{"name":"Rai Angels","address_line":"5600 John Runge St","city":"Sacramento","zip":"95835","phone":"916-555-0100","contact_name":"B Rai"}'::jsonb) as p1 \gset
select pg_temp.ok(pg_temp.errcode_of($$select public.outside_placement_partner_save('{"name":" rai angels "}'::jsonb)$$) = '23505', 'duplicate partner name refused');

select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Jacques Gray","move_in_date":"%s","monthly_rate":"8500","fee_plan":"split_70_30"}'::jsonb, false)$$, :'p1', current_date)) = '22023', 'placement refused before the contract is signed');
select public.outside_placement_contract_set(:'p1', 'sent', null, null, 'PANDADOC-REF');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_contract_set('%s','signed', current_date, 'other/contract/11111111-1111-1111-1111-111111111111.pdf')$$, :'p1')) = '22023', 'contract file outside the partner folder refused');
select public.outside_placement_contract_set(:'p1', 'signed', current_date - 3, :'p1' || '/contract/11111111-1111-1111-1111-111111111111.pdf', null);

-- dry run writes nothing
select public.outside_placement_create(jsonb_build_object('partner_id', :'p1', 'resident_name', 'Jacques Gray',
  'move_in_date', current_date - 5, 'monthly_rate', 8500, 'fee_plan', 'split_70_30'), true) as dry \gset
select pg_temp.ok((:'dry'::jsonb -> 'bills' -> 0 ->> 'amount')::numeric = 5950 and (:'dry'::jsonb -> 'bills' -> 1 ->> 'amount')::numeric = 2550, '70/30 preview amounts 5950 / 2550');
reset role;
select pg_temp.ok((select count(*) from public.outside_placement) = 0, 'dry run wrote nothing');
set role authenticated;

select (public.outside_placement_create(jsonb_build_object('partner_id', :'p1', 'resident_name', 'Jacques Gray',
  'move_in_date', current_date - 5, 'monthly_rate', 8500, 'fee_plan', 'split_70_30'), false) ->> 'id') as pl1 \gset
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create(jsonb_build_object('partner_id','%s','resident_name','jacques gray','move_in_date', current_date - 5,'monthly_rate',8500,'fee_plan','split_70_30'), false)$$, :'p1')) = '23505', 'same placement twice refused');
reset role;
select pg_temp.ok((select count(*) from public.outside_placement_bill where placement_id = :'pl1') = 2, 'two bills created at once');
select pg_temp.ok((select bool_and(due_date = current_date - 5 + case installment_no when 1 then 30 else 60 end
                              and late_after = current_date - 5 + case installment_no when 1 then 40 else 70 end)
                   from public.outside_placement_bill where placement_id = :'pl1'), 'due day 30/60, late after 40/70 from move-in');
select pg_temp.ok((select bool_and(number ~ '^SSP-\d{4}-\d{4}$') from public.outside_placement_bill), 'bill numbers SSP-YYYY-NNNN');
select id as b1 from public.outside_placement_bill where placement_id = :'pl1' and installment_no = 1 \gset
select id as b2 from public.outside_placement_bill where placement_id = :'pl1' and installment_no = 2 \gset
set role authenticated;

-- hospice cents
select (public.outside_placement_create(jsonb_build_object('partner_id', :'p1', 'resident_name', 'Hospice Person',
  'move_in_date', current_date - 1, 'monthly_rate', 10000.01, 'fee_plan', 'hospice'), false) ->> 'id') as pl2 \gset
reset role;
select pg_temp.ok((select string_agg(amount::text, '/' order by installment_no) from public.outside_placement_bill where placement_id = :'pl2') = '3000.00/5000.01/2000.00', 'hospice 30/50/20, cents land on the last bill');
select pg_temp.ok((select sum(amount) from public.outside_placement_bill where placement_id = :'pl2') = 10000.01, 'hospice bills add up to the fee');
set role authenticated;

-- money rights
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_payment_record('%s', 100, current_date, 'check', '123', null, false)$$, :'b1')) = '42501', 'placement agent cannot record a payment');
select pg_temp.as_user(:'acct');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_payment_record('%s', 6000, current_date, 'check', '123', null, false)$$, :'b1')) = '22023', 'over-balance payment refused');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_payment_record('%s', 100, current_date, 'check', null, null, false)$$, :'b1')) = '22023', 'check needs a check number');
select public.outside_placement_payment_record(:'b1', 1000, current_date, 'check', '1001', null, true) as d2 \gset
reset role;
select pg_temp.ok((select count(*) from public.outside_placement_payment) = 0, 'payment dry run wrote nothing');
set role authenticated;
select (public.outside_placement_payment_record(:'b1', 1000, current_date, 'check', '1001', null, false) ->> 'id') as pay1 \gset
reset role;
select pg_temp.ok((select balance = 4950 and status = 'open' and amount_paid = 1000 from public.outside_placement_bill where id = :'b1'), 'partial payment: balance 4950, still open');
set role authenticated;
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_replan('%s', current_date, 8500, 8500, 'pay_in_full', 'x', false)$$, :'pl1')) = '22023', 're-plan refused once paid');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_cancel('%s', 'x')$$, :'pl1')) = '22023', 'cancel refused once paid');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_bill_void('%s', 'x')$$, :'b1')) = '22023', 'bill with a payment cannot be voided');
select public.outside_placement_payment_void(:'pay1', 'wrong amount');
reset role;
select pg_temp.ok((select balance = 5950 and status = 'open' from public.outside_placement_bill where id = :'b1'), 'void payment puts the balance back');
set role authenticated;
select (public.outside_placement_payment_record(:'b1', 1000, current_date, 'zelle', null, null, false) ->> 'id') as pay2 \gset

-- early departure: owes 30% of 8500 = 2550; 1000 paid -> new bill 1550; bill 1 closed at 1000; bill 2 void
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_early_departure('%s', current_date + 1, 'x', false)$$, :'pl1')) = '22023', 'departure in the future refused');
select public.outside_placement_early_departure(:'pl1', current_date - 2, 'Passed away', true) as ed \gset
select pg_temp.ok((:'ed'::jsonb ->> 'new_bill')::numeric = 1550, 'early departure preview: new bill 1550');
select public.outside_placement_early_departure(:'pl1', current_date - 2, 'Passed away', false);
reset role;
select pg_temp.ok((select status = 'paid' and amount = 1000 from public.outside_placement_bill where id = :'b1'), 'part-paid bill closed at what was paid');
select pg_temp.ok((select status = 'void' from public.outside_placement_bill where id = :'b2'), 'unpaid 30% bill voided');
select pg_temp.ok((select count(*) = 1 and min(amount) = 1550 from public.outside_placement_bill where placement_id = :'pl1' and status = 'open'), 'one early-departure bill for 1550');
select pg_temp.ok((select status = 'early_departure' from public.outside_placement where id = :'pl1'), 'placement marked early departure');
select pg_temp.ok((select sum(amount) filter (where status <> 'void') = 2550 from public.outside_placement_bill where placement_id = :'pl1'), 'facility owes 30% in total');
select pg_temp.ok((select early_departure_overpaid = 0 from public.outside_placement where id = :'pl1'), 'nothing overpaid recorded');
set role authenticated;
select pg_temp.as_user(:'acct');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_payment_void('%s', 'bounced')$$, :'pay2')) = '22023', 'payment counted in an early departure cannot be voided');
select pg_temp.as_user(:'place');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create(jsonb_build_object('partner_id', '%s', 'resident_name', 'Cheap Fee', 'move_in_date', current_date, 'monthly_rate', 9000, 'fee_amount', 1, 'fee_plan', 'pay_in_full'), true)$$, :'p1')) = '42501', 'placement agent cannot set a fee below the monthly rate');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_contract_set('%s', 'clear')$$, :'p1')) = '42501', 'placement agent cannot remove a signed contract');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_payment_record('%s', 0.001, current_date, 'cash', null, null, true)$$, :'b1')) in ('42501', '22023'), 'sub-cent payment refused in words');
select pg_temp.as_user(:'acct');
reset role;

-- late sweep
set role authenticated;
select pg_temp.as_user(:'place');
select (public.outside_placement_create(jsonb_build_object('partner_id', :'p1', 'resident_name', 'Late Payer',
  'move_in_date', current_date - 50, 'monthly_rate', 6000, 'fee_plan', 'pay_in_full'), false) ->> 'id') as pl3 \gset
select pg_temp.ok(pg_temp.errcode_of('select * from public.outside_placement_late_sweep(false)') = '42501', 'placement agent cannot run the sweep');
reset role;
select id as b3 from public.outside_placement_bill where placement_id = :'pl3' \gset
select set_config('request.jwt.claim.sub', '', false) as cleared \gset
select pg_temp.ok((select count(*) from public.outside_placement_late_sweep(true) where action = 'create') = 1, 'sweep dry run finds one late bill');
select pg_temp.ok((select count(*) from public.task) = 0, 'sweep dry run wrote no task');
select count(*) from public.outside_placement_late_sweep(false);
select count(*) from public.outside_placement_late_sweep(false);
select pg_temp.ok((select count(*) from public.task where source_entity_id = :'b3') = 1, 'one task per late bill, re-run adds none');
select pg_temp.ok((select assigned_to = :'acct'::uuid and reviewer_id = :'acct'::uuid and department = 'accounting' from public.task where source_entity_id = :'b3'), 'task goes to the active accountant');
set role authenticated;
select pg_temp.as_user(:'acct');
select public.outside_placement_payment_record(:'b3', 6000, current_date, 'ach', 'ACH1', null, false);
reset role;
select pg_temp.ok((select status = 'approved' from public.task where source_entity_id = :'b3'), 'paying the bill closes the late task');
select pg_temp.ok((select count(*) from public.outside_placement_late_sweep(true)) = 0, 'nothing left to do');

-- cancel and replan on unpaid placement
set role authenticated;
select public.outside_placement_replan(:'pl2', current_date - 1, 9000, 9000, 'pay_in_full', 'rate corrected', false);
reset role;
select pg_temp.ok((select count(*) filter (where status = 'open') = 1 and count(*) filter (where status = 'void') = 3 from public.outside_placement_bill where placement_id = :'pl2'), 're-plan voids old bills, makes new ones');
set role authenticated;
select public.outside_placement_cancel(:'pl2', 'family chose another home');
reset role;
select pg_temp.ok((select status = 'cancelled' from public.outside_placement where id = :'pl2') and (select bool_and(status = 'void') from public.outside_placement_bill where placement_id = :'pl2'), 'cancel voids every bill');

-- history append-only, bucket private, no client grant
select pg_temp.ok(pg_temp.errcode_of('delete from public.outside_placement_event') = '42501', 'history cannot be deleted');
select pg_temp.ok((select public = false from storage.buckets where id = 'outside-placement-docs'), 'bucket is private');
select pg_temp.ok(not has_table_privilege('authenticated', 'public.outside_placement_bill', 'select')
              and not has_table_privilege('anon', 'public.outside_placement_payment', 'insert'), 'no table grant to clients');
select pg_temp.ok(not has_function_privilege('anon', 'public.outside_placement_overview()', 'execute'), 'anon cannot call the overview');
select pg_temp.ok((select count(*) from public.outside_placement_event) >= 10, 'actions are logged');
