-- Behaviour of 20261017115309_transportation_payouts_phase4.sql: pay periods,
-- Record Payment (vendor-direct, 240 vs 960 allocation lines per home, ledger
-- + register rows, rides marked paid), its refusals, void releasing rides,
-- and the reserve planner counting transportation once.
\set ON_ERROR_STOP on

create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'ok: %', label;
end $$;
create or replace function pg_temp.refused(label text, res jsonb, pattern text) returns void language plpgsql as $$
begin
  if coalesce((res->>'ok')::boolean, true) or coalesce(res->>'error', '') !~* pattern then
    raise exception 'FAIL: % — got %', label, res;
  end if;
  raise notice 'ok: refused — % (%)', label, res->>'error';
end $$;

-- ── pay periods ──
select pg_temp.check('period: 1st-15th → opens 16th, paid 20th',
  (select row(period_start, period_end, available_on, pay_on)::text from transport_payout_period('2026-10-15'))
  = row('2026-10-01'::date, '2026-10-15'::date, '2026-10-16'::date, '2026-10-20'::date)::text);
select pg_temp.check('period: 16th-end → opens 1st next month, paid 5th',
  (select row(period_start, period_end, available_on, pay_on)::text from transport_payout_period('2026-10-16'))
  = row('2026-10-16'::date, '2026-10-31'::date, '2026-11-01'::date, '2026-11-05'::date)::text);
select pg_temp.check('period: Feb leap year end',
  (select row(period_start, period_end, available_on, pay_on)::text from transport_payout_period('2028-02-29'))
  = row('2028-02-16'::date, '2028-02-29'::date, '2028-03-01'::date, '2028-03-05'::date)::text);
select pg_temp.check('period: Dec 31 rolls into next year',
  (select row(period_start, period_end, available_on, pay_on)::text from transport_payout_period('2026-12-31'))
  = row('2026-12-16'::date, '2026-12-31'::date, '2027-01-01'::date, '2027-01-05'::date)::text);

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
update transport_driver set base_rate = 100 where driver_key = 'gina_walker';

-- Ann is at Elm (LLC-0002) from Oct 11. Rides: P1 LLC pays, P2 backbilled, P3 Timoci, P4 no payer.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, v.who, v.how
  from (values ('00000000-0000-0000-0000-00000000e001', '2026-10-12', 'gina_walker', 'llc', null),
               ('00000000-0000-0000-0000-00000000e002', '2026-10-13', 'gina_walker', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000e003', '2026-10-14', 'timoci_nakalevu', 'llc', null),
               ('00000000-0000-0000-0000-00000000e004', '2026-10-14', 'gina_walker', null, null)) v(id, d, k, who, how)
  join transport_driver d on d.driver_key = v.k;

create temp table snap_counts as select (select count(*) from check_register) cr, (select count(*) from contractor_payment) cp;

-- Gate.
do $$ begin
  begin
    perform record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
      array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'ach', 'T1', null, null, null, null, false);
  exception when insufficient_privilege then raise notice 'ok: refused — not in the payout tier'; return;
  end;
  raise exception 'FAIL: payout recorded without can_run_payout()';
end $$;
select set_config('test.can_run_payout', 'on', false);

-- Dry run: 240 line for the LLC ride and 960 line (with resident) for the backbilled one, both at Elm; nothing written.
create temp table dry as select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002']::uuid[],
  '2026-10-20', 200, 'ach', 'ACH-1', null, '2026-10-01', '2026-10-15', null, true) r;
select pg_temp.check('dry run ok: $200, 2 rides, bank account defaulted to the LLC''s only one',
  (select (r->>'ok')::boolean and (r->>'amount')::numeric = 200 and (r->>'ride_count')::int = 2
          and r->>'bank_account_id' = '00000000-0000-0000-0000-00000000b001' from dry));
select pg_temp.check('dry run: one 240 line (no resident) and one 960 line (Ann), both at Elm, $100 each',
  (select count(*) = 2
          and count(*) filter (where (a->>'expense_category_id')::uuid = (select id from expense_category where code = '240')
                                 and a->>'resident_id' is null and (a->>'amount')::numeric = 100) = 1
          and count(*) filter (where (a->>'expense_category_id')::uuid = (select id from expense_category where code = '960')
                                 and a->>'resident_id' = '00000000-0000-0000-0000-0000000002e1' and (a->>'amount')::numeric = 100) = 1
          and bool_and(a->>'facility_id' = '00000000-0000-0000-0000-0000000000f2')
     from dry, jsonb_array_elements(r->'allocations') a));
select pg_temp.check('dry run wrote nothing', (select cr = (select count(*) from check_register) and cp = (select count(*) from contractor_payment) from snap_counts)
  and (select count(*) from resident_transportation where id::text like '00000000-0000-0000-0000-00000000e00%' and payout_status = 'paid') = 0);
select pg_temp.check('dry run warns: no W-9 on file for Gina',
  (select r->'warnings' ? 'No W-9 on file for Gina Walker.' from dry));

-- Refusals.
select pg_temp.refused('amount differs from the rides', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 90, 'ach', 'X', null, null, null, null, false), 'must equal');
select pg_temp.refused('a ride for another driver', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e003']::uuid[], '2026-10-20', 65, 'ach', 'X', null, null, null, null, false), 'different driver');
select pg_temp.refused('a ride with no payer', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e004']::uuid[], '2026-10-20', 100, 'ach', 'X', null, null, null, null, false), 'payer is not set');
select pg_temp.refused('wrong LLC', record_transport_payout('LLC-0001', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'ach', 'X', null, null, null, null, false), 'different LLC');
select pg_temp.refused('check without a number', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'check', '  ', null, null, null, null, false), 'check number');
select pg_temp.refused('cash is not a transport method', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'cash', 'X', null, null, null, null, false), 'check, ACH or Zelle');
select pg_temp.refused('bank account of another LLC', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'ach', 'X', '00000000-0000-0000-0000-00000000b002', null, null, null, false), 'does not belong');

-- Record it for real (check #5001).
create temp table paid as select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002']::uuid[],
  '2026-10-20', 200, 'check', '5001', null, '2026-10-01', '2026-10-15', null, false) r;
select pg_temp.check('payment recorded', (select (r->>'ok')::boolean and r->>'reference' = '5001' from paid));
select pg_temp.check('check_register: contractor check for Gina, LLC-0002, $200, 240 header, 2 lines, outstanding',
  (select cr.check_type = 'contractor' and cr.vendor_id = '00000000-0000-0000-0000-00000000a001' and cr.llc_id = 'LLC-0002'
          and cr.amount = 200 and cr.check_date = '2026-10-20' and cr.method = 'live_check' and cr.status = 'outstanding'
          and cr.category_id = (select id from expense_category where code = '240')
          and jsonb_array_length(cr.allocations) = 2 and cr.bank_account_id = '00000000-0000-0000-0000-00000000b001'
     from check_register cr where cr.id = (select (r->>'check_register_id')::uuid from paid)));
select pg_temp.check('contractor_payment: transportation, 1099, linked to the check, single home, no staff',
  (select cp.payment_type = 'transportation' and cp.taxable_1099 and cp.net_amount = 200 and cp.method = 'check'
          and cp.check_register_id = (select (r->>'check_register_id')::uuid from paid) and cp.staff_id is null
          and cp.facility_id = '00000000-0000-0000-0000-0000000000f2' and cp.period_start = '2026-10-12' and cp.period_end = '2026-10-13' and cp.source = 'payments_ui'
     from contractor_payment cp where cp.id = (select (r->>'contractor_payment_id')::uuid from paid)));
select pg_temp.check('both rides paid; backbilled ride still has its PNI charge',
  (select bool_and(payout_status = 'paid') from resident_transportation where id in
     ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002'))
  and (select pni_transaction_id is not null from resident_transportation where id = '00000000-0000-0000-0000-00000000e002'));
select pg_temp.refused('paying the same rides twice', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001']::uuid[], '2026-10-20', 100, 'ach', 'Y', null, null, null, null, false), 'already paid');

-- Timoci (staff-linked vendor) via ACH: staff_id carried onto the ledger.
select pg_temp.check('staff-linked vendor: payment recorded',
  (select (record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a002',
     array['00000000-0000-0000-0000-00000000e003']::uuid[], '2026-10-20', 65, 'ach', '', null, null, null, null, false)->>'ok')::boolean));
select pg_temp.check('staff-linked vendor: ledger row carries staff_id, ACH with no reference gets a placeholder',
  (select staff_id = '00000000-0000-0000-0000-00000000f001' and reference like 'NOREF-%'
         from contractor_payment where vendor_id = '00000000-0000-0000-0000-00000000a002' and payment_type = 'transportation'));

-- Same check number on the same account is refused.
update resident_transportation set who_pays = 'llc' where id = '00000000-0000-0000-0000-00000000e004';
select pg_temp.refused('duplicate check number', record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e004']::uuid[], '2026-10-20', 100, 'check', '5001', null, null, null, null, false), 'already recorded');

-- A ride with no home in the LLC can't be put on a home's books.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select '00000000-0000-0000-0000-00000000e005', '00000000-0000-0000-0000-0000000002e2', '2026-10-12', 'medical', id, 'llc'
  from transport_driver where driver_key = 'gina_walker';
insert into bank_account (llc_id, account_name) values ('LLC-0007', 'Ned LLC');
select pg_temp.refused('no home for the resident in that LLC', record_transport_payout('LLC-0007', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e005']::uuid[], '2026-10-20', 100, 'ach', 'Z', null, null, null, null, false), 'No home');

-- Void on the CHECK REGISTER (not a Payout Run check): the transportation
-- cascade voids the ledger row, which releases both rides.
update check_register set status = 'void', voided_reason = 'test' where id = (select (r->>'check_register_id')::uuid from paid);
select pg_temp.check('void releases the rides back to unpaid (PNI charge untouched)',
  (select status = 'voided' from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from paid))
  and (select bool_and(payout_status = 'unpaid' and contractor_payment_id is null) from resident_transportation where id in
     ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002'))
  and (select pni_transaction_id is not null from resident_transportation where id = '00000000-0000-0000-0000-00000000e002'));

-- Reserve planner: transportation no longer in the payroll component.
select pg_temp.check('get_reserve_targets payroll counts contractor_payout only',
  position($q$cp.payment_type = 'contractor_payout'$q$ in pg_get_functiondef('public.get_reserve_targets(date,integer)'::regprocedure)) > 0
  and position($q$'contractor_payout','transportation'$q$ in pg_get_functiondef('public.get_reserve_targets(date,integer)'::regprocedure)) = 0);
select pg_temp.check('get_reserve_targets still runs', (select get_reserve_targets() ? 'llcs'));

select pg_temp.check('clients cannot call the release trigger function',
  not has_function_privilege('authenticated', 'public.tg_contractor_payment_release_transport_rides()', 'execute'));
select pg_temp.check('anon cannot record payouts',
  not has_function_privilege('anon', 'public.record_transport_payout(text,uuid,uuid[],date,numeric,text,text,uuid,date,date,text,boolean)', 'execute'));

-- A non-transportation Payments-UI check voided on the register is left as before.
insert into check_register (id, check_number, llc_id, amount, check_date, check_type) values
  ('00000000-0000-0000-0000-00000000c0c0', 'OTHER-1', 'LLC-0002', 50, '2026-10-20', 'contractor');
insert into contractor_payment (id, llc_id, net_amount, payment_type, check_register_id, status) values
  ('00000000-0000-0000-0000-00000000c0c1', 'LLC-0002', 50, 'contractor_payout', '00000000-0000-0000-0000-00000000c0c0', 'recorded');
update check_register set status = 'void' where id = '00000000-0000-0000-0000-00000000c0c0';
select pg_temp.check('non-transportation ledger row untouched by the new cascade',
  (select status = 'recorded' from contractor_payment where id = '00000000-0000-0000-0000-00000000c0c1'));

\echo 'transportation rides phase 4: all checks passed'
