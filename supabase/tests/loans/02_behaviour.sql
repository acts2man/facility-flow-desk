-- Behavioural proof of the loan rules, against a real PostgreSQL server.
--
-- The repo's vitest suite has no Postgres, so src/lib/__tests__/staffLoans.test.js
-- can only pin the CLAUSES in the migrations. This script executes them. Run it
-- with scripts/verify-loan-sql.sh, which starts a throwaway cluster, loads
-- 01_fixture.sql (the live table shapes the loan migrations touch), applies the
-- three new migrations and then runs this.
--
-- It is NOT part of `npm test` and touches nothing outside the throwaway
-- cluster. What it proves, in order:
--
--   1. an installment is deducted from the company that LENT the money, not the
--      one that gave the worker the most days;
--   2. a loan with no lending company falls back to the old behaviour and comes
--      back flagged, rather than vanishing;
--   3. changing the installment amount leaves every past period untouched;
--   4. an outside cash payment keeps the balance consistent;
--   5. a paused loan is skipped by the preview AND by the payout-run close;
--   plus the balance cap, first_period_start, the schedule, the write-off, the
--   event trail, the access refusal, and the void reopening a cleared loan.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

-- ── Fixture data ───────────────────────────────────────────────────────────
insert into llc (llc_id, name) values
  ('LLC-A','Legacy Senior Care LLC'), ('LLC-B','Vita Bella Senior Living LLC');
insert into facility (id, name, llc_id) values
  ('11111111-1111-1111-1111-111111111111','Legacy Lane Senior Living','LLC-A'),
  ('22222222-2222-2222-2222-222222222222','Vita Bella','LLC-B');
insert into staff (id, first_name, last_name, pay_rate, payment_method)
  values ('33333333-3333-3333-3333-333333333333','Pene','Rokovada',200,'direct_deposit');
insert into user_profile (id, first_name, last_name, role, is_active)
  values ('44444444-4444-4444-4444-444444444444','Troy','Johnson','admin',true);
insert into pay_period (period_start, period_end, pay_date) values
  ('2026-08-08','2026-08-21','2026-08-28'),
  ('2026-08-22','2026-09-04','2026-09-11'),
  ('2026-09-05','2026-09-18','2026-09-25'),
  ('2026-09-19','2026-10-02','2026-10-09');

-- Three days at Vita Bella, one at Legacy Lane: Vita Bella is the most-days LLC.
insert into timecard (staff_id, facility_id, work_date, status) values
  ('33333333-3333-3333-3333-333333333333','22222222-2222-2222-2222-222222222222','2026-08-10','approved'),
  ('33333333-3333-3333-3333-333333333333','22222222-2222-2222-2222-222222222222','2026-08-11','approved'),
  ('33333333-3333-3333-3333-333333333333','22222222-2222-2222-2222-222222222222','2026-08-12','approved'),
  ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','2026-08-13','approved');

select set_config('app.test_uid','44444444-4444-4444-4444-444444444444', false);

-- ── TEST 1 — an installment is deducted from the LENDING company ───────────
select '--- TEST 1: lending LLC, not most-days LLC ---' as t;
select staff_loan_create(
  '33333333-3333-3333-3333-333333333333','LLC-A', 1000, 500, 2,
  '2026-08-01','check','2185', null, null, 'Cash advance') ->> 'ok' as created;

select paying_llc, days, loan_deduction, net_payout, llc_unassigned
from get_period_payout_preview('2026-08-08','2026-08-21') order by paying_llc;

select attached_llc_id, amount, llc_unassigned
from get_period_loan_attachment('2026-08-08','2026-08-21');

-- ── TEST 2 — a loan with NO lending company keeps the old behaviour ────────
select '--- TEST 2: NULL llc_id falls back to the most-days row, flagged ---' as t;
update staff_loan set llc_id = null;
select paying_llc, loan_deduction, llc_unassigned
from get_period_payout_preview('2026-08-08','2026-08-21') order by paying_llc;
update staff_loan set llc_id = 'LLC-A';

-- ── TEST 5 — a PAUSED loan is skipped, and skipped at close ────────────────
select '--- TEST 5: paused loan is not offered and not recorded on close ---' as t;
select staff_loan_pause((select id from staff_loan), 'Worker on unpaid leave') ->> 'ok' as paused;
select coalesce(sum(loan_deduction),0) as deduction_while_paused
from get_period_payout_preview('2026-08-08','2026-08-21');

-- Build a closed-able run for Legacy Senior Care and close it while paused.
insert into disbursement_batch (id, period_start, period_end, llc_id, status)
  values ('55555555-5555-5555-5555-555555555555','2026-08-08','2026-08-21','LLC-A','paid');
insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, net_disbursement, payment_status)
  values ('55555555-5555-5555-5555-555555555555','33333333-3333-3333-3333-333333333333',
          '11111111-1111-1111-1111-111111111111','LLC-A', 200, 'sent');
select payout_run_close('55555555-5555-5555-5555-555555555555') ->> 'loan_installments_recorded'
  as installments_recorded_while_paused;
select count(*) as installment_rows_after_paused_close from staff_loan_installment;

-- ── Resume, then close a run: the installment lands and links to the run ───
select '--- Resume + close: installment recorded, linked to the run ---' as t;
select staff_loan_resume((select id from staff_loan), 'Back at work') ->> 'ok' as resumed;
insert into disbursement_batch (id, period_start, period_end, llc_id, status)
  values ('66666666-6666-6666-6666-666666666666','2026-08-22','2026-09-04','LLC-A','paid');
insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, net_disbursement, payment_status)
  values ('66666666-6666-6666-6666-666666666666','33333333-3333-3333-3333-333333333333',
          '11111111-1111-1111-1111-111111111111','LLC-A', 200, 'sent');
-- The 08/22-09/04 period has no timecards, so the preview has no row for the
-- worker and the attachment falls through; give it a day so the run is real.
insert into timecard (staff_id, facility_id, work_date, status)
  values ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','2026-08-25','approved');
select payout_run_close('66666666-6666-6666-6666-666666666666') ->> 'loan_installments_recorded'
  as installments_recorded;
select i.amount, i.period_start, i.period_end, i.batch_id is not null as linked_to_run
  from staff_loan_installment i;
select installments_paid, balance_remaining, status from staff_loan;

-- ── TEST 3 — changing the installment does not touch past periods ──────────
select '--- TEST 3: installment change is future-only ---' as t;
select staff_loan_set_installment((select id from staff_loan), 250, 'Worker asked for smaller bites')
  ->> 'ok' as changed;
select i.period_start, i.period_end, i.amount as past_installment_unchanged
  from staff_loan_installment i;
select installment_amount, balance_remaining from staff_loan;
select from_value, to_value, reason from staff_loan_event where event_type='installment_changed';

-- ── TEST 4 — an outside cash payment keeps the balance consistent ──────────
select '--- TEST 4: outside cash payment ---' as t;
select staff_loan_record_cash_payment((select id from staff_loan), 100, '2026-09-04','cash', null,
       'Handed over at the home') as result;
select original_principal, installments_paid, balance_remaining, status from staff_loan;
select expected_balance, balance_remaining, balance_matches, counter_matches,
       installment_rows, installments_sum, cash_payments_sum
  from get_staff_loans_detail('33333333-3333-3333-3333-333333333333');

-- ── The last installment never takes more than is owed ─────────────────────
select '--- Cap: last deduction is the balance, not the full installment ---' as t;
-- The attachment only offers an installment where the worker actually has a
-- payout row that period, so give them a day in it first.
insert into timecard (staff_id, facility_id, work_date, status)
  values ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','2026-09-08','approved');
-- balance is 400, installment is 250 -> next takes 250, then 150.
select amount as capped_offer from get_period_loan_attachment('2026-09-05','2026-09-18');
update staff_loan set installment_amount = 500;
select amount as capped_to_balance from get_period_loan_attachment('2026-09-05','2026-09-18');
update staff_loan set installment_amount = 250;

-- ── first_period_start is honoured ─────────────────────────────────────────
select '--- first_period_start defers the deduction ---' as t;
update staff_loan set first_period_start='2026-09-19', first_period_end='2026-10-02';
select coalesce(sum(amount),0) as offered_before_first_period
  from get_period_loan_attachment('2026-09-05','2026-09-18');
update staff_loan set first_period_start=null, first_period_end=null;

-- ── The schedule ───────────────────────────────────────────────────────────
select '--- Repayment schedule ---' as t;
select seq, row_kind, event_date, period_start, period_end, scheduled, deducted,
       counted, balance_after, batch_llc_name
  from get_loan_schedule((select id from staff_loan)) order by seq;

-- ── Write off ──────────────────────────────────────────────────────────────
select '--- Write off ---' as t;
select staff_loan_write_off((select id from staff_loan), 'Worker left the state; not collectable')
  as result;
select status, balance_remaining, written_off_amount from staff_loan;
select coalesce(sum(amount),0) as offered_after_write_off
  from get_period_loan_attachment('2026-09-05','2026-09-18');

select '--- Event trail ---' as t;
select event_type, actor_name, amount, from_value, to_value from get_loan_events((select id from staff_loan))
 order by occurred_at;

-- Somebody without finance access is refused outright, not partially written.
select '--- Refusals ---' as t;
select set_config('app.finance','false', false);
do $$
begin
  perform staff_loan_pause((select id from staff_loan limit 1), 'should not happen');
  raise exception 'FAILED: a caller without finance access was allowed to pause a loan';
exception
  when sqlstate '42501' then
    raise notice 'refused, as it should be: %', sqlerrm;
end $$;
select set_config('app.finance','true', false);
\set ON_ERROR_STOP on
set client_min_messages = warning;
insert into staff (id, first_name, last_name) values
  ('77777777-7777-7777-7777-777777777777','Sera','Nakalevu') on conflict do nothing;
insert into staff_loan (id, staff_id, llc_id, original_principal, installment_amount,
                        total_installments, installments_paid, balance_remaining, status)
values ('88888888-8888-8888-8888-888888888888','77777777-7777-7777-7777-777777777777','LLC-A',
        2500, 500, 5, 5, 0, 'paid');
insert into staff_loan_installment (id, loan_id, staff_id, period_start, period_end, amount)
values ('99999999-9999-9999-9999-999999999999','88888888-8888-8888-8888-888888888888',
        '77777777-7777-7777-7777-777777777777','2026-08-22','2026-09-04', 500);
insert into contractor_payment (id, status, net_amount, loan_id, loan_installment_id)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','recorded', 1200,
        '88888888-8888-8888-8888-888888888888','99999999-9999-9999-9999-999999999999');

select '--- before the void ---' as t;
select status, balance_remaining, installments_paid from staff_loan
 where id='88888888-8888-8888-8888-888888888888';

select void_contractor_payment('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Wrong check', false)
       ->> 'loan_amount_restored' as restored;

select '--- after the void: the debt is collectable again ---' as t;
select status, balance_remaining, installments_paid from staff_loan
 where id='88888888-8888-8888-8888-888888888888';

-- A written-off loan is NOT reopened by an unrelated void.
update staff_loan set status='written_off', balance_remaining=0, written_off_amount=500
  where id='88888888-8888-8888-8888-888888888888';
insert into staff_loan_installment (id, loan_id, staff_id, period_start, period_end, amount)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','88888888-8888-8888-8888-888888888888',
        '77777777-7777-7777-7777-777777777777','2026-09-05','2026-09-18', 500);
insert into contractor_payment (id, status, net_amount, loan_id, loan_installment_id)
values ('cccccccc-cccc-cccc-cccc-cccccccccccc','recorded', 900,
        '88888888-8888-8888-8888-888888888888','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
select void_contractor_payment('cccccccc-cccc-cccc-cccc-cccccccccccc','Reissue', false) ->> 'ok' as ok;
select '--- a written-off loan stays written off ---' as t;
select status, balance_remaining from staff_loan where id='88888888-8888-8888-8888-888888888888';

-- ── TEST 6 — a supplemental row must not duplicate the loan attachment ─────
-- #749 added a UNION ALL branch to get_period_payout_preview emitting one
-- "supplemental" row per (worker, LLC) for unapplied adjustments the day-driven
-- join cannot carry. get_period_loan_attachment reads the preview and joins a
-- loan to it on (staff_id, llc_id) — and matched the supplemental row too, so a
-- worker with both a real row and a supplemental row at the same company had
-- their loan returned TWICE. Reproduced against production on 2026-09-05:
-- Isikeli Tuikenatabua's $200 installment came back as two $200 rows.
select '--- TEST 6: supplemental rows do not duplicate the attachment ---' as t;

insert into staff (id, first_name, last_name, pay_rate, payment_method)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd','Torika','Cowa',180,'direct_deposit');
-- Days at Legacy Lane, which Legacy Senior Care pays for in this fixture.
insert into timecard (staff_id, facility_id, work_date, status) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111','2026-09-08','approved'),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111','2026-09-09','approved');
-- An unapplied adjustment from an EARLIER period at the SAME company: this is
-- exactly what the supplemental branch emits a second row for.
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd','2026-08-22','2026-09-04','bonus', 100.00,'Missed transport','LLC-A', false);
insert into staff_loan (staff_id, llc_id, original_principal, installment_amount,
                        total_installments, installments_paid, balance_remaining, status)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd','LLC-A', 1000, 200, 5, 0, 1000, 'active');

select 'preview rows for this worker' as what, paying_llc, days, loan_deduction, adjustments, supplemental
  from get_period_payout_preview('2026-09-05','2026-09-18')
 where out_staff_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
 order by supplemental;

-- MUST be exactly one row. Two would mean the close loops twice on one loan.
select count(*) as attachment_rows_must_be_1, min(attached_llc_id) as llc, min(amount) as amount
  from get_period_loan_attachment('2026-09-05','2026-09-18')
 where staff_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

do $$
declare n int;
begin
  select count(*) into n from get_period_loan_attachment('2026-09-05','2026-09-18')
   where staff_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  if n <> 1 then
    raise exception 'FAILED: the attachment returned % rows for one loan', n;
  end if;
  raise notice 'attachment returned exactly one row for the loan';
end $$;

-- ── The supplemental feature itself must still work after the patch ────────
select '--- The supplemental branch survived the patch ---' as t;
select supplemental, adjustments, left(supplemental_note, 48) as note,
       jsonb_array_length(adjustment_lines) as lines
  from get_period_payout_preview('2026-09-05','2026-09-18')
 where out_staff_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd' and supplemental;

do $$
declare n int; amt numeric;
begin
  select count(*), sum(adjustments) into n, amt
    from get_period_payout_preview('2026-09-05','2026-09-18') where supplemental;
  if n < 1 then raise exception 'FAILED: the supplemental branch stopped emitting rows'; end if;
  raise notice 'supplemental branch still emits % row(s) totalling %', n, amt;
end $$;
