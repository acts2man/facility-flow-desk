-- Behaviour of 20261013171758_transportation_rides_phase1.sql.
\set ON_ERROR_STOP on

create or replace function pg_temp.expect_refused(label text, stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when check_violation then
    raise notice 'ok: refused — %', label;
    return;
  end;
  raise exception 'FAIL: accepted but should be refused — %', label;
end $$;

create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'ok: %', label;
end $$;

-- Seeds reused existing vendors, created nothing new for the three named drivers.
select pg_temp.check('Gina reuses her vendor',
  (select vendor_id from transport_driver where driver_key = 'gina_walker') = '00000000-0000-0000-0000-00000000a001');
select pg_temp.check('Timoci reuses his staff-linked vendor',
  (select vendor_id from transport_driver where driver_key = 'timoci_nakalevu') = '00000000-0000-0000-0000-00000000a002');
select pg_temp.check('Compass links to the vendor with the tax id, not the empty duplicate',
  (select vendor_id from transport_driver where driver_key = 'compass') = '00000000-0000-0000-0000-00000000a006');
select pg_temp.check('no vendor created by the seed', (select count(*) from vendor) = 6);
select pg_temp.check('four drivers, rates seeded',
  (select count(*) from transport_driver) = 4
  and (select base_rate from transport_driver where driver_key = 'gina_walker') = 100
  and (select base_rate from transport_driver where driver_key = 'timoci_nakalevu') = 65
  and (select wheelchair_addon from transport_driver where driver_key = 'compass') = 25);
select pg_temp.check('W-9 backfilled from an uploaded W-9 only',
  (select w9_on_file from vendor where id = '00000000-0000-0000-0000-00000000a004')
  and not (select w9_on_file from vendor where id = '00000000-0000-0000-0000-00000000a001'));
select pg_temp.check('legacy MotiveCare row backfilled to motivecare/medical, excluded from payouts',
  (select who_pays = 'motivecare' and appointment_category = 'medical' and payout_status = 'excluded'
     from resident_transportation where id = '00000000-0000-0000-0000-0000000009a1'));

-- Pricing.
select pg_temp.check('calc: Gina 4h = 100', transport_ride_calc_total(100, null, false, 4, 25, 4, null) = 100);
select pg_temp.check('calc: 4.1h rounds up one half hour', transport_ride_calc_total(100, null, false, 4, 25, 4.1, null) = 125);
select pg_temp.check('calc: 5h = two half hours', transport_ride_calc_total(65, null, false, 4, 25, 5, null) = 115);
select pg_temp.check('calc: Compass wheelchair + 15 mileage', transport_ride_calc_total(150, 25, true, 4, 25, 3, 15) = 190);
select pg_temp.check('calc: no base -> null', transport_ride_calc_total(null, null, false, 4, 25, 6, 10) is null);

-- A Gina ride on Oct 5 (Ann at Oak) priced and LLC'd by the trigger; payer not set.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, total_hours,
  extra_mileage, extra_mileage_amount)
select '00000000-0000-0000-0000-0000000009b1', '00000000-0000-0000-0000-0000000002e1', '2026-10-05', 'medical',
       id, 4.5, true, 20 from transport_driver where driver_key = 'gina_walker';
select pg_temp.check('ride: total 145, LLC-0001 from the Oct 5 placement, vendor Gina, payer_not_set',
  (select calculated_total = 145 and ride_total = 145 and llc_id = 'LLC-0001'
          and vendor_id = '00000000-0000-0000-0000-00000000a001' and payout_status = 'payer_not_set'
     from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1'));

-- Ride on Oct 12 → Elm's LLC. Resident with no placement → resident.llc_id.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id)
select '00000000-0000-0000-0000-0000000009b2', '00000000-0000-0000-0000-0000000002e1', '2026-10-12', 'medical', id
  from transport_driver where driver_key = 'timoci_nakalevu';
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id)
select '00000000-0000-0000-0000-0000000009b3', '00000000-0000-0000-0000-0000000002e2', '2026-10-12', 'medical', id
  from transport_driver where driver_key = 'timoci_nakalevu';
select pg_temp.check('LLC follows the placement on the appointment date',
  (select llc_id from resident_transportation where id = '00000000-0000-0000-0000-0000000009b2') = 'LLC-0002');
select pg_temp.check('LLC falls back to resident.llc_id',
  (select llc_id from resident_transportation where id = '00000000-0000-0000-0000-0000000009b3') = 'LLC-0007');

-- Editing a rate does not reprice a logged ride; editing the ride's hours does.
update transport_driver set base_rate = 120 where driver_key = 'gina_walker';
update resident_transportation set notes = 'touched' where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('rate change leaves logged ride alone',
  (select calculated_total from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 145);
update resident_transportation set total_hours = 4 where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('editing the ride reprices at current rate (120 + 20)',
  (select calculated_total from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 140);
update resident_transportation set override_total = 99 where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('override wins in ride_total',
  (select ride_total = 99 and calculated_total = 140 from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1'));

-- Payer states.
update resident_transportation set who_pays = 'llc' where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('LLC → unpaid', (select payout_status from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 'unpaid');
update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'pays_company_directly' where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('RP direct → excluded', (select payout_status from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 'excluded');
update resident_transportation set resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-0000000009b1';
select pg_temp.check('RP backbill → unpaid', (select payout_status from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 'unpaid');
insert into contractor_payment (id, vendor_id, llc_id, net_amount) values
  ('00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-00000000a001', 'LLC-0001', 99);
-- Linking a payment is reserved to the payout functions (Phase 4 guard);
-- open its flag the way they do.
select set_config('app.transport_payout_link', 'on', false);
update resident_transportation set contractor_payment_id = '00000000-0000-0000-0000-0000000007c1' where id = '00000000-0000-0000-0000-0000000009b1';
select set_config('app.transport_payout_link', 'off', false);
select pg_temp.check('linked payment → paid', (select payout_status from resident_transportation where id = '00000000-0000-0000-0000-0000000009b1') = 'paid');

select pg_temp.expect_refused('resident_rp without the second answer',
  $q$update resident_transportation set resident_pay_method = null where id = '00000000-0000-0000-0000-0000000009b1'$q$);
select pg_temp.expect_refused('pay method on an LLC ride',
  $q$update resident_transportation set who_pays = 'llc' where id = '00000000-0000-0000-0000-0000000009b1'$q$);
select pg_temp.expect_refused('unknown payer',
  $q$update resident_transportation set who_pays = 'nobody', resident_pay_method = null where id = '00000000-0000-0000-0000-0000000009b2'$q$);
select pg_temp.expect_refused('Other category without subtype',
  $q$update resident_transportation set appointment_category = 'other' where id = '00000000-0000-0000-0000-0000000009b2'$q$);
select pg_temp.expect_refused('subtype Other without text',
  $q$update resident_transportation set appointment_category = 'other', other_subtype = 'other' where id = '00000000-0000-0000-0000-0000000009b2'$q$);
select pg_temp.expect_refused('extra mileage ticked without amount',
  $q$update resident_transportation set extra_mileage = true where id = '00000000-0000-0000-0000-0000000009b2'$q$);
select pg_temp.expect_refused('LLC-paid ride with no driver',
  $q$insert into resident_transportation (resident_id, appointment_date, who_pays) values ('00000000-0000-0000-0000-0000000002e1', '2026-10-01', 'llc')$q$);
update resident_transportation set appointment_category = 'other', other_subtype = 'dmv' where id = '00000000-0000-0000-0000-0000000009b2';
select pg_temp.check('Other / DMV accepted', true);

-- Write-in drivers: an existing vendor is reused; a new name creates one vendor, once.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id,
  driver_other_name, driver_other_rate, total_hours)
select '00000000-0000-0000-0000-0000000009c1', '00000000-0000-0000-0000-0000000002e1', '2026-10-12', 'medical', id,
       '  bob   driver ', 80, 5 from transport_driver where driver_key = 'other';
select pg_temp.check('write-in matched existing vendor, priced 80 + 2 half hours',
  (select vendor_id = '00000000-0000-0000-0000-00000000a005' and calculated_total = 130 and driver_other_name = 'bob driver'
     from resident_transportation where id = '00000000-0000-0000-0000-0000000009c1'));
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, driver_other_name, driver_other_rate)
select '00000000-0000-0000-0000-0000000009c2', '00000000-0000-0000-0000-0000000002e1', '2026-10-12', 'medical', id, 'Sam New', 70
  from transport_driver where driver_key = 'other';
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, driver_other_name, driver_other_rate)
select '00000000-0000-0000-0000-0000000009c3', '00000000-0000-0000-0000-0000000002e1', '2026-10-13', 'medical', id, 'SAM NEW', 70
  from transport_driver where driver_key = 'other';
select pg_temp.check('new write-in created exactly one vendor, reused on the second ride',
  (select count(*) from vendor where lower(display_name) = 'sam new') = 1
  and (select count(distinct vendor_id) from resident_transportation where id in
       ('00000000-0000-0000-0000-0000000009c2', '00000000-0000-0000-0000-0000000009c3')) = 1);
do $$ begin
  begin
    insert into resident_transportation (resident_id, appointment_date, driver_id)
    select '00000000-0000-0000-0000-0000000002e1', '2026-10-12', id from transport_driver where driver_key = 'other';
  exception when check_violation then raise notice 'ok: refused — write-in with no name'; return;
  end;
  raise exception 'FAIL: write-in with no name accepted';
end $$;

-- Switching a write-in ride to a named driver drops the write-in fields.
update resident_transportation set driver_id = (select id from transport_driver where driver_key = 'compass'),
  wheelchair = true where id = '00000000-0000-0000-0000-0000000009c2';
select pg_temp.check('switch to Compass: vendor Compass, write-in cleared, 150 + 25',
  (select vendor_id = '00000000-0000-0000-0000-00000000a006' and driver_other_name is null and calculated_total = 175
     from resident_transportation where id = '00000000-0000-0000-0000-0000000009c2'));

select pg_temp.check('anon has no grant on transport_driver',
  not has_table_privilege('anon', 'public.transport_driver', 'select'));
select pg_temp.check('clients cannot call the vendor creator',
  not has_function_privilege('authenticated', 'public.transport_find_or_create_vendor(text, text)', 'execute'));

\echo 'transportation rides phase 1: all checks passed'

-- 20261013193728: dentist + PCP address columns exist, nullable, existing rows untouched.
select pg_temp.check('resident dentist / PCP address columns added, existing rows null',
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'resident'
     and column_name in ('pcp_address', 'dentist_name', 'dentist_address', 'dentist_phone', 'dentist_notes')
     and is_nullable = 'YES') = 5
  and not exists (select 1 from resident where coalesce(pcp_address, dentist_name, dentist_address, dentist_phone, dentist_notes) is not null)
  and (select llc_id from resident where id = '00000000-0000-0000-0000-0000000002e1') = 'LLC-0009');
select pg_temp.check('ride destination snapshot columns exist',
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'resident_transportation'
     and column_name in ('destination_address', 'destination_phone')) = 2);
\echo 'transportation rides phase 1 + dentist: all checks passed'
