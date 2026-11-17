-- Paid-ride lock covers every price input and the resident (owner decision
-- 2026-10-17, after an independent review). Before the fix, any signed-in
-- user could change calculated_total (or move the ride to another resident) on
-- a paid ride, and the backbilled PNI charge followed the new amount.
-- Runs after 03.
\set ON_ERROR_STOP on

create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'ok: %', label;
end $$;
create or replace function pg_temp.expect_refused(label text, stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when check_violation then raise notice 'ok: refused — %', label; return; end;
  raise exception 'FAIL: accepted but should be refused — %', label;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
update transport_driver set base_rate = 100 where driver_key = 'gina_walker';

-- A backbilled Gina ride for Ann ($100, PNI charge), then paid.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select '00000000-0000-0000-0000-00000000e3b1', '00000000-0000-0000-0000-0000000002e1', '2026-10-09', 'medical', id, 'resident_rp', 'backbill'
  from transport_driver where driver_key = 'gina_walker';
insert into contractor_payment (id, vendor_id, llc_id, net_amount) values
  ('00000000-0000-0000-0000-0000000007e1', '00000000-0000-0000-0000-00000000a001', 'LLC-0009', 100);
-- Once #924 is on main only the payout functions may link a ride; open its
-- flag the way they do (a no-op setting before that).
select set_config('app.transport_payout_link', 'on', false);
update resident_transportation set contractor_payment_id = '00000000-0000-0000-0000-0000000007e1'
 where id = '00000000-0000-0000-0000-00000000e3b1';
select set_config('app.transport_payout_link', 'off', false);
create temp table before_lock as
  select r.ride_total, r.resident_id, t.id charge_id, t.amount charge_amount, t.resident_id charge_resident
    from resident_transportation r join pni_transaction t on t.id = r.pni_transaction_id
   where r.id = '00000000-0000-0000-0000-00000000e3b1';
select pg_temp.check('setup: paid backbilled ride, $100, charge $100 on Ann',
  (select ride_total = 100 and charge_amount = 100 and charge_resident = '00000000-0000-0000-0000-0000000002e1' from before_lock)
  and (select payout_status = 'paid' from resident_transportation where id = '00000000-0000-0000-0000-00000000e3b1'));

select pg_temp.expect_refused('paid ride: calculated_total (the reviewer''s 999)',
  $q$update resident_transportation set calculated_total = 999 where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: move to another resident',
  $q$update resident_transportation set resident_id = '00000000-0000-0000-0000-0000000002e2' where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: extra mileage on',
  $q$update resident_transportation set extra_mileage = true, extra_mileage_amount = 40 where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: total hours',
  $q$update resident_transportation set total_hours = 9 where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: wheelchair',
  $q$update resident_transportation set wheelchair = true where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: rate snapshot',
  $q$update resident_transportation set rate_snapshot = '{"base_rate": 500}'::jsonb where id = '00000000-0000-0000-0000-00000000e3b1'$q$);
select pg_temp.expect_refused('paid ride: unlink + change amount in one statement',
  $q$update resident_transportation set contractor_payment_id = null, calculated_total = 999 where id = '00000000-0000-0000-0000-00000000e3b1'$q$);

select pg_temp.check('nothing moved: ride $100 on Ann, same charge $100 on Ann, still paid',
  (select r.ride_total = b.ride_total and r.resident_id = b.resident_id and r.pni_transaction_id = b.charge_id
          and t.amount = b.charge_amount and t.resident_id = b.charge_resident and r.payout_status = 'paid'
     from resident_transportation r join before_lock b on true join pni_transaction t on t.id = r.pni_transaction_id
    where r.id = '00000000-0000-0000-0000-00000000e3b1'));

update resident_transportation set notes = 'paid ride note', destination_phone = '916-555-0100'
 where id = '00000000-0000-0000-0000-00000000e3b1';
select pg_temp.check('paid ride: notes and destination still editable',
  (select notes = 'paid ride note' from resident_transportation where id = '00000000-0000-0000-0000-00000000e3b1'));

-- Unpaid rides are not affected.
select set_config('app.transport_payout_link', 'on', false);
update resident_transportation set contractor_payment_id = null where id = '00000000-0000-0000-0000-00000000e3b1';
select set_config('app.transport_payout_link', 'off', false);
update resident_transportation set calculated_total = 120 where id = '00000000-0000-0000-0000-00000000e3b1';
select pg_temp.check('unpaid ride: amount editable, charge follows',
  (select r.ride_total = 120 and t.amount = 120
     from resident_transportation r join pni_transaction t on t.id = r.pni_transaction_id
    where r.id = '00000000-0000-0000-0000-00000000e3b1'));

\echo 'transportation rides paid-ride price lock: all checks passed'
