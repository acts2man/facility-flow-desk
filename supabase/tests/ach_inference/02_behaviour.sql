-- Behavioural proof of 20260907120000_ach_enrollment_inferred_from_payment.sql
-- against a real PostgreSQL server. Not part of `npm test`; run with
-- scripts/verify-ach-inference-sql.sh, which builds a throwaway cluster.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

insert into llc (llc_id, name, dba_name) values
  ('LLC-0001','Abounding Peace LLC', null),
  ('LLC-0004','Diana Garcia (Sole Proprietor)','Golden Legacy Senior Care'),
  ('LLC-0009','Loving Legacy Senior Care LLC', null);
insert into staff (id, first_name, last_name, payment_method) values
  ('aaaaaaaa-0000-0000-0000-000000000001','Ratu Peceli','Bainitabua','live_check'),
  ('aaaaaaaa-0000-0000-0000-000000000002','Torika','Cowa','direct_deposit');

-- Ratu is pending at Abounding Peace and has nothing at Golden Legacy.
-- Torika is already active at Loving Legacy, by hand, with bank details.
insert into staff_llc_ach_enrollment (staff_id, llc_id, status, account_last4, payee_name_at_bank, submitted_on, notes) values
  ('aaaaaaaa-0000-0000-0000-000000000001','LLC-0001','pending','4765','ALITI WAQALALA (spouse) - Ratu is NOT on this account','2026-08-27','Submitted 08/27.'),
  ('aaaaaaaa-0000-0000-0000-000000000002','LLC-0009','active','5886',null,'2026-08-01','Confirmed by owner.');
update staff_llc_ach_enrollment set approved_on = '2026-08-05' where llc_id = 'LLC-0009';

\echo '--- 1. a live-check payment infers nothing'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','LLC-0004','2026-09-11','check','1042',500,'recorded','payments_ui');
select count(*) = 2 as "still two enrolment rows" from staff_llc_ach_enrollment;

\echo '--- 2. a backfilled ACH infers nothing'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','LLC-0004','2026-05-01','ach','OLD-1',500,'recorded','check_register_backfill');
select count(*) = 2 as "still two enrolment rows" from staff_llc_ach_enrollment;

\echo '--- 3. a live ACH from a company with NO row CREATES an active one, for that company only'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','LLC-0004','2026-09-11','ach','WF-091126-DG',620,'recorded','payments_ui');
select llc_id, status, approved_on::text, account_last4 is null as "no invented last4", payee_name_at_bank is null as "no invented payee",
       notes like '[ach-inferred payment=11111111-0000-0000-0000-000000000003 prior=none]%' as "marker",
       notes like '%WF-091126-DG%' as "names the reference", notes like '%Diana Garcia (Sole Proprietor)%' as "names the company"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' order by llc_id;
select status = 'pending' as "Abounding Peace row untouched" from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0001';
select payment_method = 'live_check' as "staff.payment_method unchanged" from staff where id='aaaaaaaa-0000-0000-0000-000000000001';

\echo '--- 4. a live ACH at a PENDING company promotes it; submitted_on and last4 survive'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','LLC-0001','2026-09-11','ach','WF-091126-AP',300,'recorded','batch');
select status, approved_on::text, submitted_on::text, account_last4, payee_name_at_bank,
       notes like '%prior=pending]%' as "prior recorded as pending"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0001';

\echo '--- 5. an already-ACTIVE row is left alone: no note, no timestamp'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000002','LLC-0009','2026-09-11','ach','WF-091126-LL',937,'recorded','payments_ui');
select status, approved_on::text, notes = 'Confirmed by owner.' as "note untouched", updated_at = created_at as "not re-stamped"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000002' and llc_id='LLC-0009';

\echo '--- 6. VOID of the inferring payment, nothing else behind it: created row -> inactive, approved_on withdrawn'
update contractor_payment set status='voided' where id='11111111-0000-0000-0000-000000000003';
select status, approved_on is null as "approved_on withdrawn", notes like '%Reverted on%' as "reversal noted", notes like '%Status back to inactive%' as "says inactive"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0004';
select count(*) = 3 as "row not deleted (sync trigger sees an UPDATE)" from staff_llc_ach_enrollment;

\echo '--- 7. VOID of the inferring payment at the promoted company: back to pending, submitted_on kept'
update contractor_payment set status='voided' where id='11111111-0000-0000-0000-000000000004';
select status, approved_on is null as "approved_on withdrawn", submitted_on::text, account_last4, notes like '%Status back to pending%' as "says pending"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0001';

\echo '--- 8. re-recording re-infers, and a SECOND live ACH keeps the enrolment through a void of the first'
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000001','LLC-0004','2026-09-11','ach','WF-091126-DG',620,'recorded','payments_ui');
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000007','aaaaaaaa-0000-0000-0000-000000000001','LLC-0004','2026-09-25','ach','WF-092526-DG',640,'recorded','payments_ui');
select status = 'active' as "active again", notes like '%prior=inactive]%' as "prior recorded as inactive"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0004';
update contractor_payment set status='voided' where id='11111111-0000-0000-0000-000000000006';
select status = 'active' as "still active", notes like '%enrolment kept active — 1 other ACH payment from Diana Garcia (Sole Proprietor) stands behind it%' as "void noted, kept"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000001' and llc_id='LLC-0004';

\echo '--- 9. voiding a hand-entered active enrolment''s payment touches nothing'
update contractor_payment set status='voided' where id='11111111-0000-0000-0000-000000000005';
select status = 'active' as "hand-entered row untouched", notes = 'Confirmed by owner.' as "note untouched"
  from staff_llc_ach_enrollment where staff_id='aaaaaaaa-0000-0000-0000-000000000002' and llc_id='LLC-0009';

\echo '--- 10. a dry run (insert rolled back) leaves no enrolment behind'
begin;
insert into contractor_payment (id, staff_id, llc_id, pay_date, method, reference, net_amount, status, source)
values ('11111111-0000-0000-0000-000000000008','aaaaaaaa-0000-0000-0000-000000000002','LLC-0004','2026-09-11','ach','DRY',1,'recorded','payments_ui');
select count(*) = 4 as "row exists inside the transaction" from staff_llc_ach_enrollment;
rollback;
select count(*) = 3 as "gone after rollback" from staff_llc_ach_enrollment;

\echo '--- 11. the migration is re-runnable'
\i supabase/migrations/20260907120000_ach_enrollment_inferred_from_payment.sql
select count(*) = 2 as "exactly two triggers of ours" from pg_trigger where tgrelid='contractor_payment'::regclass and tgname like 'trg_contractor_payment_%ach%';
