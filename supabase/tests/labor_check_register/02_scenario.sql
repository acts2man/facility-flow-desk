-- Labor checks from Check Register: every case, every row, every total.
-- Throwaway cluster only. Workers are W1..W8 (no real names).
\set ON_ERROR_STOP 1
\pset footer off

-- ids
\set acct  '''a0000000-0000-0000-0000-000000000001'''
\set pay   '''a0000000-0000-0000-0000-000000000002'''
\set cg    '''a0000000-0000-0000-0000-000000000003'''
\set fin   '''a0000000-0000-0000-0000-000000000004'''
\set bA    '''b0000000-0000-0000-0000-00000000000a'''
\set bB    '''b0000000-0000-0000-0000-00000000000b'''
\set fA    '''f0000000-0000-0000-0000-00000000000a'''
\set fB    '''f0000000-0000-0000-0000-00000000000b'''

insert into user_profile (id, email, department, is_active) values
  (:acct, 'acct@test', 'accounting', true),
  (:pay,  'pay@test',  'accounting', true),
  (:cg,   'cg@test',   null, true),
  (:fin,  'fin@test',  'accounting', true);
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('acct@test', 'accounting_manager', '[]'), ('pay@test', 'office_manager', '[]'), ('cg@test', 'caregiver', '[]'),
  ('fin@test', 'resident_services_coordinator', '[]');
insert into llc (llc_id, name) values ('LLC-A', 'Company A'), ('LLC-B', 'Company B');
insert into bank_account (id, llc_id, account_name) values (:bA, 'LLC-A', 'A checking'), (:bB, 'LLC-B', 'B checking');
insert into facility (id, name, llc_id) values (:fA, 'Home A', 'LLC-A'), (:fB, 'Home B', 'LLC-B');
insert into expense_category (name, code) values ('Contract Labor', '320');
insert into pay_period (period_start, period_end, lock_at, pay_date) values
  ('2026-11-28', '2026-12-11', now(), '2026-12-18'), ('2026-12-12', '2026-12-25', now(), '2026-12-31');

insert into staff (id, first_name, last_name, payment_method, pay_rate) values
  ('c0000000-0000-0000-0000-000000000001', 'W1', 'Worker', 'live_check', 150),
  ('c0000000-0000-0000-0000-000000000002', 'W2', 'Worker', 'live_check', null),
  ('c0000000-0000-0000-0000-000000000003', 'W3', 'Worker', 'live_check', 120),
  ('c0000000-0000-0000-0000-000000000004', 'W4', 'Worker', 'ach',        150),
  ('c0000000-0000-0000-0000-000000000005', 'W5', 'Worker', 'live_check', 100),
  ('c0000000-0000-0000-0000-000000000007', 'W7', 'Worker', 'live_check', 130),
  ('c0000000-0000-0000-0000-000000000008', 'W8', 'Worker', 'live_check', null),
  ('c0000000-0000-0000-0000-000000000009', 'W9', 'Worker', 'live_check', 100),
  ('c0000000-0000-0000-0000-000000000010', 'W10', 'Worker', 'live_check', 100);
-- W2 has a different rate at each home
insert into staff_role_assignment (staff_id, facility_id, staff_role, pay_rate) values
  ('c0000000-0000-0000-0000-000000000002', :fA, 'caregiver', 140),
  ('c0000000-0000-0000-0000-000000000002', :fB, 'caregiver', 160);
insert into vendor (id, name, staff_id) values
  ('d0000000-0000-0000-0000-000000000001', 'W1 Worker', 'c0000000-0000-0000-0000-000000000001'),
  ('d0000000-0000-0000-0000-000000000002', 'W2 Worker', 'c0000000-0000-0000-0000-000000000002'),
  ('d0000000-0000-0000-0000-000000000003', 'W3 Worker', 'c0000000-0000-0000-0000-000000000003'),
  ('d0000000-0000-0000-0000-000000000004', 'W4 Worker', 'c0000000-0000-0000-0000-000000000004'),
  ('d0000000-0000-0000-0000-000000000005', 'W5 Worker', 'c0000000-0000-0000-0000-000000000005'),
  ('d0000000-0000-0000-0000-000000000006', 'Plumbing vendor (not staff)', null),
  ('d0000000-0000-0000-0000-000000000007', 'W7 Worker', 'c0000000-0000-0000-0000-000000000007'),
  ('d0000000-0000-0000-0000-000000000008', 'W8 Worker', 'c0000000-0000-0000-0000-000000000008'),
  ('d0000000-0000-0000-0000-000000000009', 'W9 Worker', 'c0000000-0000-0000-0000-000000000009'),
  ('d0000000-0000-0000-0000-000000000010', 'W10 Worker', 'c0000000-0000-0000-0000-000000000010');

-- approved time reports, period 12/12-12/25
insert into timecard (staff_id, facility_id, work_date, status)
select s, f, d::date, 'approved' from (values
  ('c0000000-0000-0000-0000-000000000001'::uuid, :fA::uuid, 5),
  ('c0000000-0000-0000-0000-000000000003'::uuid, :fA::uuid, 6),
  ('c0000000-0000-0000-0000-000000000004'::uuid, :fA::uuid, 2),
  ('c0000000-0000-0000-0000-000000000005'::uuid, :fA::uuid, 2),
  ('c0000000-0000-0000-0000-000000000007'::uuid, :fA::uuid, 3),
  ('c0000000-0000-0000-0000-000000000008'::uuid, :fA::uuid, 2),
  ('c0000000-0000-0000-0000-000000000009'::uuid, :fA::uuid, 2),
  ('c0000000-0000-0000-0000-000000000010'::uuid, :fA::uuid, 2)) v(s, f, n),
  generate_series('2026-12-12'::date, '2026-12-12'::date + (n - 1), '1 day') d;
insert into timecard (staff_id, facility_id, work_date, status)
select 'c0000000-0000-0000-0000-000000000002', :fA, d::date, 'approved' from generate_series('2026-12-12'::date, '2026-12-15', '1 day') d;
insert into timecard (staff_id, facility_id, work_date, status)
select 'c0000000-0000-0000-0000-000000000002', :fB, d::date, 'approved' from generate_series('2026-12-16'::date, '2026-12-18', '1 day') d;
-- W1 one pending report (not paid now, stays for later)
insert into timecard (staff_id, facility_id, work_date, status) values ('c0000000-0000-0000-0000-000000000001', :fA, '2026-12-20', 'pending');

-- W1 +$50 bonus for this period; W2 advance $100/period lent by Company A
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id)
  values ('c0000000-0000-0000-0000-000000000001', '2026-12-12', '2026-12-25', 'bonus', 50, 'Holiday bonus', 'LLC-A');
insert into staff_loan (id, staff_id, original_principal, installment_amount, total_installments, balance_remaining, llc_id)
  values ('e0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002', 300, 100, 3, 300, 'LLC-A');
-- W5 sits in an open (draft) payout run
insert into disbursement_batch (id, period_start, period_end, status) values ('aa000000-0000-0000-0000-000000000001', '2026-12-12', '2026-12-25', 'draft');
insert into disbursement_entry (batch_id, staff_id, llc_id, net_disbursement) values ('aa000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000005', 'LLC-A', 200);
-- W7's check 7007 already cleared Company A's bank and was coded in Expense Coding
insert into bank_transaction (bank_account_id, llc_id, transaction_date, amount, direction, description, check_number, status)
  values (:bA, 'LLC-A', '2026-12-29', -390, 'debit', 'CHECK 7007', '7007', 'coded');

create function pg_temp.as_user(u uuid) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', u::text, false) $$;
create function pg_temp.lc(v uuid, b uuid, n text, amt numeric, dry boolean default false) returns jsonb language sql as
  $$ select public.record_labor_check(v, b, n, '2026-12-30', amt, '2026-12-12', '2026-12-25', dry) $$;
-- from here on every call is made the way the app makes it: as a signed-in login
set role authenticated;

\echo
\echo '=== THE CHECKS-TO-CUT LIST for 12/12-12/25 (what the accountant sees: payee, company, amount) ==='
select pg_temp.as_user(:pay);
select v.worker, v.paying_llc, round(v.net_payout, 2) as amount
  from get_period_payout_preview('2026-12-12', '2026-12-25') v
 where v.payment_method = 'live_check' and not v.supplemental and coalesce(v.net_payout, 0) <> 0
 order by 2, 1;

\echo '=== (for review only, payroll tier) gross / advance / adjustments behind each list row ==='
select v.worker, v.paying_llc, v.days, v.gross, v.loan_deduction, v.adjustments, v.net_payout, v.rate_missing
  from get_period_payout_preview('2026-12-12', '2026-12-25') v order by 2, 1;

\echo
\echo '=== access ==='
select pg_temp.as_user(:acct);
select 'accountant can log' as who, can_log_labor_check() as allowed;
select 'accountant reading the preview with rates, signed in' as what, count(*) as rows from get_period_payout_preview('2026-12-12', '2026-12-25');
\echo 'accountant calls the internal core directly (must be refused):'
\set ON_ERROR_STOP 0
select _record_contractor_payment_core('c0000000-0000-0000-0000-000000000001', 'LLC-A', '2026-12-12', '2026-12-25', '2026-12-30', 'check', '1', null, 1);
select record_contractor_payment('c0000000-0000-0000-0000-000000000001', 'LLC-A', '2026-12-12', '2026-12-25', '2026-12-30', 'check', '1', null, 1);
select pg_temp.as_user(:cg);
select record_labor_check('d0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a', '1', '2026-12-30', 800, '2026-12-12', '2026-12-25', true);
select 'caregiver sees check register rows' as what, count(*) from check_register;
\set ON_ERROR_STOP 1

select pg_temp.as_user(:acct);
\echo
\echo '=== case 1: wrong amount (799.00 typed, list says 800.00) ==='
select pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bA, '1001', 799);
\echo '=== case 2: right amount, dry run (default) - nothing written ==='
select public.record_labor_check('d0000000-0000-0000-0000-000000000001', :bA, '1001', '2026-12-30', 800, '2026-12-12', '2026-12-25');
\echo 'the accountant cannot read the log table directly:'
\set ON_ERROR_STOP 0
select count(*) from labor_check_log;
\set ON_ERROR_STOP 1
reset role;
select 'rows after dry run' as what, (select count(*) from check_register) cr, (select count(*) from contractor_payment) cp, (select count(*) from labor_check_log) log;
set role authenticated;
\echo '=== case 3: W1 recorded for real ==='
create temp table ans as select pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bA, '1001', 800) as a;
select a as answer from ans;
\echo 'keys in the answer (no days, rate or gross):'
select string_agg(k, ', ' order by k) from ans, jsonb_object_keys(a) k;
\echo '=== case 4: the same check entered twice ==='
select pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bA, '1001', 800);
\echo '=== case 4b: same worker again under a new check number ==='
select pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bA, '1002', 800);
\echo '=== case 4c: W1 is off the checks-to-cut list now (the Payments screen offers nothing either) ==='
select pg_temp.as_user(:pay);
select count(*) as w1_rows_left from get_period_payout_preview('2026-12-12', '2026-12-25') v
 where v.out_staff_id = 'c0000000-0000-0000-0000-000000000001' and v.net_payout <> 0;
select pg_temp.as_user(:acct);

\echo '=== case 5: W2 owed by two companies (advance $100 lent by Company A) ==='
select pg_temp.lc('d0000000-0000-0000-0000-000000000002', :bA, '2001', 460) as company_a;
select pg_temp.lc('d0000000-0000-0000-0000-000000000002', :bB, '2001', 480) as company_b;
select 'W2 advance' as what, balance_remaining, installments_paid, status from staff_loan where id = 'e0000000-0000-0000-0000-000000000002';
select 'W2 installments' as what, period_start, period_end, amount from staff_loan_installment;

\echo '=== case 6: W3 paid first from the Payments screen, then the accountant tries ==='
select pg_temp.as_user(:pay);
select (record_contractor_payment('c0000000-0000-0000-0000-000000000003', 'LLC-A', '2026-12-12', '2026-12-25', '2026-12-30', 'check', '3001', :bA, 720, '{}', null, 0, 'contractor_payout', null, null, true, false))->>'ok' as payments_screen_ok;
select pg_temp.as_user(:acct);
select pg_temp.lc('d0000000-0000-0000-0000-000000000003', :bA, '3002', 720);

\echo '=== case 7: refusals ==='
select 'W4 set to ACH, check really cut (dry run)' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000004', :bA, '4001', 300, true)::text as result;
select 'vendor not staff' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000006', :bA, '6001', 300)->>'error' as error;
select 'W5 open payout run' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000005', :bA, '5001', 200)->>'error' as error;
select 'W7 check in bank feed' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000007', :bA, '7007', 390)->>'error' as error;
select 'W8 no pay rate' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000008', :bA, '8001', 0.01)->>'error' as error;
select 'W1 wrong bank (Company B)' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bB, '9001', 800)->>'error' as error;
reset role;
update staff set payment_method = null where id = 'c0000000-0000-0000-0000-000000000004';
set role authenticated;
select 'W4 no payment method (dry run)' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000004', :bA, '4002', 300, true)::text as result;
reset role;
update staff set payment_method = 'ach' where id = 'c0000000-0000-0000-0000-000000000004';
set role authenticated;
select 'W4 set to ACH, check 4001 logged for real' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000004', :bA, '4001', 300)->>'ok' as ok;
select 'W4 payment' as what, method, reference, net_amount, taxable_1099, status from contractor_payment where staff_id = 'c0000000-0000-0000-0000-000000000004';
select 'W4 time reports' as what, status, count(*) from timecard where staff_id = 'c0000000-0000-0000-0000-000000000004' group by status order by 2;
select pg_temp.as_user(:pay);
select count(*) as w4_rows_left_on_preview from get_period_payout_preview('2026-12-12', '2026-12-25') v
 where v.out_staff_id = 'c0000000-0000-0000-0000-000000000004' and v.net_payout <> 0;
select pg_temp.as_user(:acct);
select 'W4 again under check 4003' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000004', :bA, '4003', 300, true)->>'error' as error;
reset role;
update disbursement_entry set payment_status = 'sent' where staff_id = 'c0000000-0000-0000-0000-000000000005';
set role authenticated;
select 'W5 payout run entry sent' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000005', :bA, '5002', 200, true)->>'error' as error;
reset role;
update disbursement_entry set payment_status = 'returned' where staff_id = 'c0000000-0000-0000-0000-000000000005';
set role authenticated;
select 'W5 payout run entry returned' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000005', :bA, '5002', 200, true)->>'error' as error;
reset role;
update disbursement_entry set payment_status = null where staff_id = 'c0000000-0000-0000-0000-000000000005';
update disbursement_batch set status = 'exported' where id = 'aa000000-0000-0000-0000-000000000001';
set role authenticated;
select 'W5 legacy exported batch' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000005', :bA, '5002', 200, true)->>'error' as error;
reset role;
update disbursement_batch set status = 'draft' where id = 'aa000000-0000-0000-0000-000000000001';
update disbursement_entry set payment_status = 'pending' where staff_id = 'c0000000-0000-0000-0000-000000000005';
set role authenticated;
select 'W7 wrong bank (Company B), unpaid' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000007', :bB, '7009', 390, true)->>'error' as error;
select 'W7 under a new number' as c, pg_temp.lc('d0000000-0000-0000-0000-000000000007', :bA, '7008', 390)->>'ok' as ok;

\echo
\echo '=== case 8: void W1 in Check Register (accountant) ==='
update check_register set status = 'void', voided_at = now(), voided_reason = 'Check lost'
 where check_number = '1001' and bank_account_id = :bA;
select 'W1 payment' as what, status, net_amount from contractor_payment where reference = '1001';
select 'W1 time reports' as what, status, count(*) from timecard where staff_id = 'c0000000-0000-0000-0000-000000000001' group by status order by 2;
select 'W1 bonus applied' as what, applied from staff_payroll_adjustment where staff_id = 'c0000000-0000-0000-0000-000000000001';
\echo 'un-void refused:'
\set ON_ERROR_STOP 0
update check_register set status = 'outstanding' where check_number = '1001' and bank_account_id = :bA;
\set ON_ERROR_STOP 1
\echo 'W1 re-logged under check 1003:'
select pg_temp.lc('d0000000-0000-0000-0000-000000000001', :bA, '1003', 800)->>'ok' as ok;

select pg_temp.as_user(:pay);
-- (the bank match is made by the bank feed, as the owner)
reset role;
\echo '=== case 9: protection on a logged check ==='
update check_register set status = 'cleared', matched_at = now() where check_number = '2001' and bank_account_id = :bA;
set role authenticated;
select pg_temp.as_user(:acct);
\set ON_ERROR_STOP 0
update check_register set status = 'void', voided_reason = 'x' where check_number = '2001' and bank_account_id = :bA;
update check_register set amount = 1 where check_number = '2001' and bank_account_id = :bB;
update check_register set vendor_id = 'd0000000-0000-0000-0000-000000000006' where check_number = '2001' and bank_account_id = :bB;
delete from check_register where check_number = '2001' and bank_account_id = :bB;
\set ON_ERROR_STOP 1
update check_register set memo = 'memo edits are fine' where check_number = '2001' and bank_account_id = :bB;

\echo '=== case 10: payroll voids W2 (Company B) from the Payments screen ==='
select pg_temp.as_user(:pay);
reset role;
select id as w2b from contractor_payment where reference = '2001' and llc_id = 'LLC-B' \gset
set role authenticated;
select void_contractor_payment(:'w2b', 'Wrong amount', false);
reset role;
select 'W2 B check' as what, status from check_register where check_number = '2001' and bank_account_id = :bB;
set role authenticated;
select pg_temp.as_user(:acct);
\echo 'W2 Company B re-logged after the void, under check 2002:'
select pg_temp.lc('d0000000-0000-0000-0000-000000000002', :bB, '2002', 480)->>'ok' as ok;
select 'W2 time reports at Home B' as what, status, count(*) from timecard where staff_id = 'c0000000-0000-0000-0000-000000000002' and facility_id = :fB group by status;
select 'W2 advance (A, untouched)' as what, balance_remaining from staff_loan where id = 'e0000000-0000-0000-0000-000000000002';

\echo '=== case 11: what the review found (each must be refused) ==='
select pg_temp.as_user(:pay);
\echo '11a: payroll records W1 again from the Payments screen after the accountant logged check 1003:'
select record_contractor_payment('c0000000-0000-0000-0000-000000000001', 'LLC-A', '2026-12-12', '2026-12-25', '2026-12-30', 'ach', 'X1', :bA, 0, '{}', null, 0, 'contractor_payout', null, null, true, false) as payments_screen;
select pg_temp.as_user(:acct);
\set ON_ERROR_STOP 0
\echo '11b: accountant edits the payment row behind check 1003 directly:'
update contractor_payment set net_amount = 1, taxable_1099 = false where reference = '1003';
\echo '11c: accountant writes a payout check (type contractor) straight into Check Register:'
insert into check_register (check_number, bank_account_id, llc_id, vendor_id, amount, check_date, check_type)
  values ('9100', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000009', 200, '2026-12-30', 'contractor');
\echo '11d: a plain check coded 320 Contract Labor to a payee who is not a worker:'
insert into check_register (check_number, bank_account_id, llc_id, vendor_id, amount, check_date, category_id)
  values ('9101', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000006', 50, '2026-12-30', (select id from expense_category where code = '320'));
\echo '11d (allocation form):'
insert into check_register (check_number, bank_account_id, llc_id, vendor_id, amount, check_date, allocations)
  values ('9102', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000006', 50, '2026-12-30',
          jsonb_build_array(jsonb_build_object('expense_category_id', (select id from expense_category where code = '320'), 'amount', 50)));
\echo '11g: accountant inserts a payment row directly:'
insert into contractor_payment (staff_id, llc_id, pay_date, method, net_amount, period_start, period_end)
  values ('c0000000-0000-0000-0000-000000000009', 'LLC-A', '2026-12-30', 'check', 200, '2026-12-12', '2026-12-25');
\echo '11h: accountant writes a plain check coded 320 to a worker (skips the list match):'
insert into check_register (check_number, bank_account_id, llc_id, vendor_id, amount, check_date, category_id)
  values ('9104', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000009', 10, '2026-12-30', (select id from expense_category where code = '320'));
\echo '11i: accountant recodes logged check 1003 away from 320:'
update check_register set category_id = null, allocations = '[]' where check_number = '1003' and bank_account_id = :bA;
\echo '11e: a finance login that may not log payouts voids check 1003:'
select pg_temp.as_user(:fin);
update check_register set status = 'void', voided_reason = 'x' where check_number = '1003' and bank_account_id = :bA;
\set ON_ERROR_STOP 1
select pg_temp.as_user(:acct);
select 'W1 payment 1003 after 11a-11e' as what, status, net_amount, taxable_1099 from contractor_payment where reference = '1003';
\echo '11f: payroll (Leadership override) may still write a plain 320 check to a worker (rolled back):'
select pg_temp.as_user(:pay);
begin;
insert into check_register (check_number, bank_account_id, llc_id, vendor_id, amount, check_date, category_id)
  values ('9103', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000009', 10, '2026-12-30', (select id from expense_category where code = '320'));
select 'allowed' as result;
rollback;
\echo '11j: an older check already coded 320 to a non-worker can still have its memo edited (rolled back):'
reset role;
insert into check_register (id, check_number, bank_account_id, llc_id, vendor_id, amount, check_date, category_id)
  values ('cc000000-0000-0000-0000-000000000001', '9200', :bA, 'LLC-A', 'd0000000-0000-0000-0000-000000000006', 25, '2026-10-23', (select id from expense_category where code = '320'));
set role authenticated;
select pg_temp.as_user(:acct);
update check_register set memo = 'edited', allocations = null where id = 'cc000000-0000-0000-0000-000000000001';
select 'older 320 check memo edit' as what, memo from check_register where id = 'cc000000-0000-0000-0000-000000000001';
reset role;
delete from check_register where id = 'cc000000-0000-0000-0000-000000000001';
set role authenticated;

reset role;
\echo
\echo '=== EVERY ROW: check_register ==='
select cr.check_number, cr.llc_id, v.name as payee, cr.amount, cr.check_type, cr.status, ec.code as category, cr.memo
  from check_register cr left join vendor v on v.id = cr.vendor_id left join expense_category ec on ec.id = cr.category_id
 order by cr.created_at, cr.check_number;
\echo '=== EVERY ROW: contractor_payment ==='
select cp.reference, cp.llc_id, v.name as payee, cp.gross, cp.adjustments_total, cp.loan_deduction, cp.net_amount, cp.taxable_1099, cp.status, cp.source
  from contractor_payment cp left join vendor v on v.id = cp.vendor_id order by cp.created_at, cp.reference;
\echo '=== EVERY ROW: labor_check_log ==='
select cr.check_number, l.llc_id, l.period_start, l.period_end, l.amount from labor_check_log l join check_register cr on cr.id = l.check_register_id order by l.created_at;
\echo '=== TOTALS: 1099 amount per payee (non-voided, taxable; net + advance recovered) ==='
select v.name as payee, sum(cp.net_amount + cp.loan_deduction) as amount_1099, count(*) as payments
  from contractor_payment cp join vendor v on v.id = cp.vendor_id
 where cp.status <> 'voided' and cp.taxable_1099 group by v.name order by 1;
select 'all non-void checks' as what, sum(amount) from check_register where status <> 'void';
