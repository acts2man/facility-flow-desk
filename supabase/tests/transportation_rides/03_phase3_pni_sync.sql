-- Behaviour of 20261013194221_transportation_rides_phase3_pni_sync.sql:
-- a backbilled ride always has exactly one live PNI purchase that matches it,
-- every other payer has none, paid rides are locked, nothing touches invoices,
-- and get_pni_outstanding picks the charge up (needs_statement by created_at).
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
-- The live charge for a ride, or null.
create or replace function pg_temp.charge(rid uuid) returns public.pni_transaction language sql as $$
  select t.* from public.resident_transportation r join public.pni_transaction t on t.id = r.pni_transaction_id
   where r.id = rid and t.voided_at is null and t.deleted_at is null $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
-- 02 raised Gina to 120; put the seeded rate back.
update transport_driver set base_rate = 100 where driver_key = 'gina_walker';

-- A Gina DMV ride, 5 hours (100 + 2×25 = 150), payer not set → no charge.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, other_subtype, driver_id, total_hours)
select '00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000002e1', '2026-10-08', 'other', 'dmv', id, 5
  from transport_driver where driver_key = 'gina_walker';
select pg_temp.check('payer not set → no charge',
  (select pni_transaction_id is null and payout_status = 'payer_not_set' from resident_transportation where id = '00000000-0000-0000-0000-00000000d001'));

-- LLC pays → still no charge.
update resident_transportation set who_pays = 'llc' where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('LLC payer → no charge, payable', (select pni_transaction_id is null and payout_status = 'unpaid'
  from resident_transportation where id = '00000000-0000-0000-0000-00000000d001'));

-- Resident/RP backbill → one purchase on the resident's PNI, resident LLC, appointment date, description.
update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill'
 where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('backbill → PNI purchase created with the ride''s amount, date, LLC and description',
  (select c.txn_type = 'purchase' and c.amount = 150 and c.transaction_date = '2026-10-08'
          and c.llc_id = 'LLC-0009' and c.description = 'Transportation – DMV – Gina Walker'
          and c.created_by_email = 'rsc@example.com' and c.reimbursable
     from pg_temp.charge('00000000-0000-0000-0000-00000000d001') c));
select pg_temp.check('exactly one live PNI row for this ride', (select count(*) from pni_transaction
  where resident_id = '00000000-0000-0000-0000-0000000002e1' and description like 'Transportation – DMV%'
    and voided_at is null and deleted_at is null) = 1);
-- 02_behaviour left Ann one paid backbilled ride (99); count from here on is relative to it.
create temp table base_owed as select coalesce((select owed from get_pni_outstanding(0.01) where resident_id = '00000000-0000-0000-0000-0000000002e1'), 0) - 150 as v;

-- It is on the PNI outstanding report, owed 150, needing a statement.
select pg_temp.check('get_pni_outstanding shows the charge',
  (select owed = 150 + (select v from base_owed) and needs_statement from get_pni_outstanding()
    where resident_id = '00000000-0000-0000-0000-0000000002e1'));

-- Edit hours → charge updated in place (same row).
create temp table first_charge as select pni_transaction_id id from resident_transportation where id = '00000000-0000-0000-0000-00000000d001';
update resident_transportation set total_hours = 4 where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('edit → same charge updated to 100',
  (select c.id = (select id from first_charge) and c.amount = 100 from pg_temp.charge('00000000-0000-0000-0000-00000000d001') c));
update resident_transportation set override_total = 90, appointment_date = '2026-10-09' where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('override + date move the charge', (select amount = 90 and transaction_date = '2026-10-09'
  from pg_temp.charge('00000000-0000-0000-0000-00000000d001')));

-- needs_statement uses creation time: a statement made after the appointment
-- date but before a NEW ride is logged must still flag the new charge.
insert into pni_statement (resident_id, owed_amount, statement_date, status, transaction_ids, created_at)
select '00000000-0000-0000-0000-0000000002e1', 90, '2026-10-12', 'ready_to_send', array[pni_transaction_id], now()
  from resident_transportation where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('after a statement, nothing new → no flag',
  (select not needs_statement from get_pni_outstanding() where resident_id = '00000000-0000-0000-0000-0000000002e1'));
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select '00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000002e1', '2026-10-05', 'medical', id, 'resident_rp', 'backbill'
  from transport_driver where driver_key = 'timoci_nakalevu';
select pg_temp.check('ride dated BEFORE the statement but logged after → flagged',
  (select needs_statement and owed = 155 + (select v from base_owed) from get_pni_outstanding() where resident_id = '00000000-0000-0000-0000-0000000002e1'));

-- Statement sent → a later change voids the charge and creates a new one.
update pni_statement set sent_at = now(), status = 'sent' where resident_id = '00000000-0000-0000-0000-0000000002e1';
update resident_transportation set override_total = 95 where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('change after a SENT statement → old charge voided, new one created',
  (select voided_at is not null from pni_transaction where id = (select id from first_charge))
  and (select c.id <> (select id from first_charge) and c.amount = 95 from pg_temp.charge('00000000-0000-0000-0000-00000000d001') c));

-- Payer changes away from backbill → charge removed.
update resident_transportation set resident_pay_method = 'pays_company_directly' where id = '00000000-0000-0000-0000-00000000d002';
select pg_temp.check('pays company directly → charge deleted, ride excluded from payouts',
  (select pni_transaction_id is null and payout_status = 'excluded' from resident_transportation where id = '00000000-0000-0000-0000-00000000d002')
  and (select count(*) from pni_transaction where description like '%Timoci%' and deleted_at is not null) = 1);
update resident_transportation set who_pays = 'motivecare', resident_pay_method = null where id = '00000000-0000-0000-0000-00000000d002';
select pg_temp.check('MotiveCare → no charge, excluded',
  (select pni_transaction_id is null and payout_status = 'excluded' from resident_transportation where id = '00000000-0000-0000-0000-00000000d002'));

-- Cancel → charge removed; un-cancel → recreated.
update resident_transportation set status = 'cancelled' where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('cancelled → charge removed', (select pni_transaction_id is null from resident_transportation where id = '00000000-0000-0000-0000-00000000d001'));
update resident_transportation set status = 'completed' where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('un-cancelled → charge back', (select amount = 95 from pg_temp.charge('00000000-0000-0000-0000-00000000d001')));

-- Written-off charge is left alone on edit.
update pni_transaction set reimbursable = false, written_off_at = now()
 where id = (select pni_transaction_id from resident_transportation where id = '00000000-0000-0000-0000-00000000d001');
update resident_transportation set override_total = 120 where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('written-off charge not changed', (select amount = 95 and written_off_at is not null from pg_temp.charge('00000000-0000-0000-0000-00000000d001')));
update pni_transaction set reimbursable = true, written_off_at = null
 where id = (select pni_transaction_id from resident_transportation where id = '00000000-0000-0000-0000-00000000d001');

-- Resident with no LLC → refused with a clear error, nothing written.
select pg_temp.expect_refused('backbill for a resident with no LLC', $q$
  insert into resident_transportation (resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
  select '00000000-0000-0000-0000-0000000002e3', '2026-10-05', 'medical', id, 'resident_rp', 'backbill'
    from transport_driver where driver_key = 'gina_walker' $q$);

-- Paid ride is locked; deleting it is refused.
insert into contractor_payment (id, vendor_id, llc_id, net_amount) values
  ('00000000-0000-0000-0000-0000000007d1', '00000000-0000-0000-0000-00000000a001', 'LLC-0002', 120);
-- Linking a payment is reserved to the payout functions (Phase 4 guard);
-- open its flag the way they do.
select set_config('app.transport_payout_link', 'on', false);
update resident_transportation set contractor_payment_id = '00000000-0000-0000-0000-0000000007d1' where id = '00000000-0000-0000-0000-00000000d001';
select set_config('app.transport_payout_link', 'off', false);
select pg_temp.expect_refused('paid ride: change payer', $q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-00000000d001'$q$);
select pg_temp.expect_refused('paid ride: change amount', $q$update resident_transportation set override_total = 10 where id = '00000000-0000-0000-0000-00000000d001'$q$);
select pg_temp.expect_refused('paid ride: cancel', $q$update resident_transportation set status = 'cancelled' where id = '00000000-0000-0000-0000-00000000d001'$q$);
select pg_temp.expect_refused('paid ride: delete', $q$delete from resident_transportation where id = '00000000-0000-0000-0000-00000000d001'$q$);
update resident_transportation set notes = 'note ok' where id = '00000000-0000-0000-0000-00000000d001';
select pg_temp.check('paid ride: notes still editable', true);

-- Deleting an unpaid backbilled ride removes its charge.
update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-00000000d002';
create temp table d2 as select pni_transaction_id id from resident_transportation where id = '00000000-0000-0000-0000-00000000d002';
delete from resident_transportation where id = '00000000-0000-0000-0000-00000000d002';
select pg_temp.check('deleting the ride removes its charge',
  (select deleted_at is not null or voided_at is not null from pni_transaction where id = (select id from d2)));

-- Clients cannot call the sync function directly.
select pg_temp.check('trigger function not executable by clients',
  not has_function_privilege('authenticated', 'public.transport_ride_pni_sync()', 'execute'));
select pg_temp.check('get_pni_outstanding still authenticated-only',
  has_function_privilege('authenticated', 'public.get_pni_outstanding(numeric)', 'execute')
  and not has_function_privilege('anon', 'public.get_pni_outstanding(numeric)', 'execute'));

\echo 'transportation rides phase 3: all checks passed'
