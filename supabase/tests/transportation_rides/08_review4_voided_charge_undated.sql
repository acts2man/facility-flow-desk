-- Fourth independent review (2026-10-17), owner decisions:
--   V. A voided PNI charge counts as "no charge". A paid ride whose charge was
--      voided (or whose charge sits on a sent statement while the payee's name
--      changes) still takes a notes edit, and its payout can still be voided
--      from Payments and from the Check Register. The sync never creates a
--      replacement charge for a paid ride. The paid-ride charge-link lock is
--      otherwise unchanged.
--   D. A ride with no date can't be paid.
-- Every check is recorded and the full list printed, so a run before the
-- fixes shows each one failing. Runs after 07.
\set ON_ERROR_STOP on

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
-- NULL when the statement goes through, else the error.
create or replace function pg_temp.err(stmt text) returns text language plpgsql as $$
begin
  begin execute stmt; exception when others then return sqlstate || ' ' || sqlerrm; end;
  return null;
end $$;
create or replace function pg_temp.today() returns date language sql as $$
  select (now() at time zone 'America/Los_Angeles')::date $$;
create or replace function pg_temp.pay(ride uuid, ref text) returns jsonb language sql as $$
  select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001', array[ride], pg_temp.today(),
           (select ride_total from resident_transportation where id = ride), 'ach', ref, null, null, null, null, false) $$;
create or replace function pg_temp.charge(ride uuid) returns uuid language sql as $$
  select pni_transaction_id from resident_transportation where id = ride $$;
-- Charges for Ann created by the sync (description starts "Transportation").
create or replace function pg_temp.ride_charges() returns bigint language sql as $$
  select count(*) from pni_transaction
   where resident_id = '00000000-0000-0000-0000-0000000002e1' and description like 'Transportation%' $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);
update transport_driver set base_rate = 100, vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- Five backbilled rides for Ann (Elm, LLC-0002), each paid on its own payout.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', pg_temp.today() - v.ago, 'medical', d.id, 'resident_rp', 'backbill'
  from (values ('00000000-0000-0000-0000-0000000008b1', 1), ('00000000-0000-0000-0000-0000000008b2', 2),
               ('00000000-0000-0000-0000-0000000008b3', 3), ('00000000-0000-0000-0000-0000000008b4', 4),
               ('00000000-0000-0000-0000-0000000008b5', 5)) v(id, ago)
  join transport_driver d on d.driver_key = 'gina_walker';
create temp table p as
select v.id::uuid ride, pg_temp.pay(v.id::uuid, 'R4-' || v.k) j, pg_temp.charge(v.id::uuid) charge0
  from (values ('00000000-0000-0000-0000-0000000008b1', '1'), ('00000000-0000-0000-0000-0000000008b2', '2'),
               ('00000000-0000-0000-0000-0000000008b3', '3'), ('00000000-0000-0000-0000-0000000008b4', '4'),
               ('00000000-0000-0000-0000-0000000008b5', '5')) v(id, k);
select pg_temp.proof('setup: five backbilled rides, each paid, each with its charge',
  (select bool_and((j->>'ok')::boolean and charge0 is not null) and count(*) = 5 from p), (select string_agg(j->>'error', '; ') from p));
create temp table base as select pg_temp.ride_charges() n;

-- ── V1–V3: the charge is voided in the PNI ledger the normal way ──
select pni_transaction_void_or_delete(charge0, 'void', 'disputed', 'bookkeeper@x')
  from p where ride in ('00000000-0000-0000-0000-0000000008b1', '00000000-0000-0000-0000-0000000008b2');
select pg_temp.proof('V1 charge voided in the PNI ledger: a notes edit on the paid ride goes through',
  pg_temp.err($q$update resident_transportation set notes = 'v1' where id = '00000000-0000-0000-0000-0000000008b1'$q$) is null,
  pg_temp.err($q$update resident_transportation set notes = 'v1' where id = '00000000-0000-0000-0000-0000000008b1'$q$));
select pg_temp.proof('V1b and no replacement charge was created; the ride still points at its voided charge',
  pg_temp.ride_charges() = (select n from base)
  and pg_temp.charge('00000000-0000-0000-0000-0000000008b1') = (select charge0 from p where ride = '00000000-0000-0000-0000-0000000008b1'),
  format('charges before=%s after=%s', (select n from base), pg_temp.ride_charges()));
create temp table v2 as select pg_temp.err(format($q$update contractor_payment set status = 'voided' where id = %L$q$,
  (select j->>'contractor_payment_id' from p where ride = '00000000-0000-0000-0000-0000000008b1'))) e;
select pg_temp.proof('V2 charge voided: the payout voids from Payments (payment row), check goes void, ride unpaid',
  (select e is null from v2)
  and (select status = 'void' from check_register where id = (select (j->>'check_register_id')::uuid from p where ride = '00000000-0000-0000-0000-0000000008b1'))
  and (select contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-0000000008b1'),
  (select e from v2));
create temp table v3 as select pg_temp.err(format($q$update check_register set status = 'void' where id = %L$q$,
  (select j->>'check_register_id' from p where ride = '00000000-0000-0000-0000-0000000008b2'))) e;
select pg_temp.proof('V3 charge voided: the payout voids from the Check Register, payment goes void, ride unpaid',
  (select e is null from v3)
  and (select status = 'voided' from contractor_payment where id = (select (j->>'contractor_payment_id')::uuid from p where ride = '00000000-0000-0000-0000-0000000008b2'))
  and (select contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-0000000008b2'),
  (select e from v3));
select pg_temp.proof('V3b voiding those two payouts created no replacement charge',
  pg_temp.ride_charges() = (select n from base), format('charges before=%s after=%s', (select n from base), pg_temp.ride_charges()));

-- ── V4–V6: charge on a SENT statement, then the payee's name changes ──
insert into pni_statement (resident_id, owed_amount, status, transaction_ids, sent_at)
select '00000000-0000-0000-0000-0000000002e1', 100, 'sent', array[charge0], now()
  from p where ride in ('00000000-0000-0000-0000-0000000008b3', '00000000-0000-0000-0000-0000000008b4');
update vendor set display_name = 'Gina Walker-Smith' where id = '00000000-0000-0000-0000-00000000a001';
select pg_temp.proof('V4 sent statement + payee renamed: a notes edit on the paid ride goes through',
  pg_temp.err($q$update resident_transportation set notes = 'v4' where id = '00000000-0000-0000-0000-0000000008b3'$q$) is null,
  pg_temp.err($q$update resident_transportation set notes = 'v4' where id = '00000000-0000-0000-0000-0000000008b3'$q$));
create temp table v5 as select pg_temp.err(format($q$update contractor_payment set status = 'voided' where id = %L$q$,
  (select j->>'contractor_payment_id' from p where ride = '00000000-0000-0000-0000-0000000008b3'))) e;
select pg_temp.proof('V5 sent statement + payee renamed: the payout voids from Payments', (select e is null from v5), (select e from v5));
create temp table v6 as select pg_temp.err(format($q$update check_register set status = 'void' where id = %L$q$,
  (select j->>'check_register_id' from p where ride = '00000000-0000-0000-0000-0000000008b4'))) e;
select pg_temp.proof('V6 sent statement + payee renamed: the payout voids from the Check Register', (select e is null from v6), (select e from v6));
select pg_temp.proof('V6b the charges on the sent statement were not replaced (same charge, still live, no new one)',
  pg_temp.ride_charges() = (select n from base)
  and (select bool_and(pg_temp.charge(ride) = charge0) from p where ride in ('00000000-0000-0000-0000-0000000008b3', '00000000-0000-0000-0000-0000000008b4'))
  and not exists (select 1 from pni_transaction t join p on t.id = p.charge0
                   where p.ride in ('00000000-0000-0000-0000-0000000008b3', '00000000-0000-0000-0000-0000000008b4') and t.voided_at is not null),
  format('charges before=%s after=%s', (select n from base), pg_temp.ride_charges()));
update vendor set display_name = 'Gina Walker' where id = '00000000-0000-0000-0000-00000000a001';

-- ── V7–V9: the paid-ride charge-link lock is unchanged (ride 8b5 is still paid) ──
select pg_temp.proof('V7 paid ride: clearing its charge link is still refused',
  pg_temp.err($q$update resident_transportation set pni_transaction_id = null where id = '00000000-0000-0000-0000-0000000008b5'$q$) is not null);
select pg_temp.proof('V8 paid ride: pointing its charge link at another charge is still refused',
  pg_temp.err($q$update resident_transportation set pni_transaction_id = '00000000-0000-0000-0000-0000000007b3' where id = '00000000-0000-0000-0000-0000000008b5'$q$) is not null);
select pg_temp.proof('V9 paid ride: deleting its charge row is still refused',
  pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-0000000008b5'))) is not null);
-- Fifth review: a ride paid earlier (payout since voided) whose charge was
-- voided stays "no charge": an amount change doesn't re-bill the resident.
-- (Before the fifth review this check expected a new live charge.) A ride
-- that was never paid keeps the Phase 3 behaviour: 09 N10.
create temp table v10 as select pg_temp.err($q$update resident_transportation set override_total = 140 where id = '00000000-0000-0000-0000-0000000008b1'$q$) e;
select pg_temp.proof('V10 ride paid earlier (payout voided) with a voided charge: an amount change does NOT re-bill the resident',
  (select e is null from v10) and pg_temp.ride_charges() = (select n from base)
  and pg_temp.charge('00000000-0000-0000-0000-0000000008b1') = (select charge0 from p where ride = '00000000-0000-0000-0000-0000000008b1'),
  format('err=%s charges before=%s after=%s', (select e from v10), (select n from base), pg_temp.ride_charges()));

-- ── D: a ride with no date ──
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select '00000000-0000-0000-0000-0000000008d1', '00000000-0000-0000-0000-0000000002e1', null, 'medical', d.id, 'llc'
  from transport_driver d where d.driver_key = 'gina_walker';
create temp table d1 as select pg_temp.pay('00000000-0000-0000-0000-0000000008d1', 'R4-D1') j;
select pg_temp.proof('D1 a ride with no date can''t be paid', (select (j->>'ok')::boolean = false from d1), (select j::text from d1));
select pg_temp.proof('D1b and nothing was written (no check, no payment, ride unpaid)',
  not exists (select 1 from check_register where check_number = 'R4-D1')
  and (select contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-0000000008d1'));
select set_config('app.transport_payout_link', 'on', false);
select pg_temp.proof('D2 even with the payout link open, an undated ride can''t be linked to a payment',
  pg_temp.err(format($q$update resident_transportation set contractor_payment_id = %L where id = '00000000-0000-0000-0000-0000000008d1'$q$,
    (select j->>'contractor_payment_id' from p where ride = '00000000-0000-0000-0000-0000000008b5'))) is not null);
select set_config('app.transport_payout_link', 'off', false);

select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 200) as detail
  from proof_result order by n;
select format('review-4 proofs: %s/%s passed', count(*) filter (where ok), count(*)) from proof_result;
do $$ begin
  if exists (select 1 from proof_result where not ok) then
    raise exception 'review-4 proofs: % failed', (select count(*) from proof_result where not ok);
  end if;
end $$;
\echo 'transportation rides review-4 (voided charge on a paid ride, undated rides): all checks passed'
