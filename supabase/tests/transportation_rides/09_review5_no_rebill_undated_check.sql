-- Fifth review (2026-10-17), owner decisions:
--   N. A voided, removed or waived (written-off) PNI charge counts as "no
--      charge" on a paid ride, and stays that way after its payout is voided:
--      notes edits, payout voids, restores and re-payments work, the driver's
--      payout and payout log stay, and the resident is never billed again for
--      that ride. The paid-ride charge-link lock is otherwise unchanged, and a
--      ride that was never paid keeps the Phase 3 behaviour.
--   D. Paying a ride with no date is refused by a table CHECK, so it holds
--      even when no trigger runs.
-- Every check is recorded and the full list printed, so a run before the
-- fixes shows each one failing. Runs after 08.
\set ON_ERROR_STOP on

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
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
-- Live (not voided, not removed) charges for Ann created by the sync.
create or replace function pg_temp.live_charges() returns bigint language sql as $$
  select count(*) from pni_transaction
   where resident_id = '00000000-0000-0000-0000-0000000002e1' and description like 'Transportation%'
     and voided_at is null and deleted_at is null $$;
create or replace function pg_temp.all_charges() returns bigint language sql as $$
  select count(*) from pni_transaction
   where resident_id = '00000000-0000-0000-0000-0000000002e1' and description like 'Transportation%' $$;
create or replace function pg_temp.void_payment(ride uuid) returns text language sql as $$
  select pg_temp.err(format($q$update contractor_payment set status = 'voided' where id = %L$q$,
    (select contractor_payment_id from resident_transportation where id = ride))) $$;
create or replace function pg_temp.void_check(ride uuid) returns text language sql as $$
  select pg_temp.err(format($q$update check_register set status = 'void' where id = %L$q$,
    (select cp.check_register_id from contractor_payment cp
       join resident_transportation r on r.contractor_payment_id = cp.id where r.id = ride))) $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);
update transport_driver set base_rate = 100, vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- Four backbilled rides for Ann (Elm, LLC-0002; Oct 11–15), each paid on its own payout, plus one never paid.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', date '2026-10-05' + v.ago, 'medical', d.id, 'resident_rp', 'backbill'
  from (values ('00000000-0000-0000-0000-0000000a5c01', 6), ('00000000-0000-0000-0000-0000000a5c02', 7),
               ('00000000-0000-0000-0000-0000000a5c03', 8), ('00000000-0000-0000-0000-0000000a5c04', 9),
               ('00000000-0000-0000-0000-0000000a5c05', 10)) v(id, ago)
  join transport_driver d on d.driver_key = 'gina_walker';
create temp table p as
select v.id::uuid ride, pg_temp.pay(v.id::uuid, 'R5-' || v.k) j, pg_temp.charge(v.id::uuid) charge0
  from (values ('00000000-0000-0000-0000-0000000a5c01', '1'), ('00000000-0000-0000-0000-0000000a5c02', '2'),
               ('00000000-0000-0000-0000-0000000a5c03', '3'), ('00000000-0000-0000-0000-0000000a5c04', '4')) v(id, k);
select pg_temp.proof('setup: four backbilled rides, each paid, each with its charge',
  (select bool_and((j->>'ok')::boolean and charge0 is not null) and count(*) = 4 from p), (select string_agg(j->>'error', '; ') from p));
-- Each check compares against a count taken just before it, so one check's
-- failure doesn't carry into the next.
create temp table n0 (n bigint);
create or replace function pg_temp.mark() returns void language sql as $$
  delete from n0; insert into n0 select pg_temp.all_charges() $$;

-- PNI ledger actions on the paid rides' charges, the way the PNI tab does them.
select pni_transaction_void_or_delete(charge0, 'void', 'disputed', 'bookkeeper@x')
  from p where ride in ('00000000-0000-0000-0000-0000000a5c01', '00000000-0000-0000-0000-0000000a5c02');
select pni_transaction_void_or_delete(charge0, 'delete', null, 'bookkeeper@x')
  from p where ride = '00000000-0000-0000-0000-0000000a5c03';
update pni_transaction set reimbursable = false, written_off_at = now()            -- "Write off" (waive)
 where id = (select charge0 from p where ride = '00000000-0000-0000-0000-0000000a5c04');

-- ── N1–N3: voided charge, payout voided from Payments, then edits ──
create temp table n1 as select pg_temp.void_payment('00000000-0000-0000-0000-0000000a5c01') e;
select pg_temp.proof('N1 voided charge: the payout voids from Payments; the voided payout stays in the payout log',
  (select e is null from n1)
  and (select status = 'voided' and transport_ride_ids is not null from contractor_payment
        where id = (select (j->>'contractor_payment_id')::uuid from p where ride = '00000000-0000-0000-0000-0000000a5c01')),
  (select e from n1));
select pg_temp.mark();
create temp table n2 as select pg_temp.err($q$update resident_transportation set notes = 'after void' where id = '00000000-0000-0000-0000-0000000a5c01'$q$) e;
select pg_temp.proof('N2 then a notes edit goes through and does NOT bill the resident again',
  (select e is null from n2) and pg_temp.all_charges() = (select n from n0)
  and pg_temp.charge('00000000-0000-0000-0000-0000000a5c01') = (select charge0 from p where ride = '00000000-0000-0000-0000-0000000a5c01'),
  format('err=%s charges before=%s after=%s', (select e from n2), (select n from n0), pg_temp.all_charges()));
select pg_temp.mark();
create temp table n3 as select pg_temp.err($q$update resident_transportation set override_total = 140 where id = '00000000-0000-0000-0000-0000000a5c01'$q$) e;
select pg_temp.proof('N3 and an amount change on it does NOT bill the resident again either',
  (select e is null from n3) and pg_temp.all_charges() = (select n from n0),
  format('err=%s charges before=%s after=%s', (select e from n3), (select n from n0), pg_temp.all_charges()));
update resident_transportation set override_total = null where id = '00000000-0000-0000-0000-0000000a5c01';

-- ── N4–N5: voided charge, payout voided from the Check Register, then restored ──
select pg_temp.mark();
create temp table n4 as select pg_temp.void_check('00000000-0000-0000-0000-0000000a5c02') e;
create temp table n4b as select pg_temp.err($q$update resident_transportation set notes = 'after cr void' where id = '00000000-0000-0000-0000-0000000a5c02'$q$) e;
select pg_temp.proof('N4 voided charge: the payout voids from the Check Register; a notes edit after it does NOT re-bill',
  (select e is null from n4) and (select e is null from n4b) and pg_temp.all_charges() = (select n from n0),
  format('void=%s edit=%s charges before=%s after=%s', (select e from n4), (select e from n4b), (select n from n0), pg_temp.all_charges()));
select pg_temp.mark();
create temp table n5 as select pg_temp.err(format($q$update check_register set status = 'outstanding' where id = %L$q$,
  (select j->>'check_register_id' from p where ride = '00000000-0000-0000-0000-0000000a5c02'))) e;
select pg_temp.proof('N5 restoring that check re-marks the ride paid (same payout) with no new charge',
  (select e is null from n5)
  and (select contractor_payment_id = (select (j->>'contractor_payment_id')::uuid from p where ride = '00000000-0000-0000-0000-0000000a5c02')
         from resident_transportation where id = '00000000-0000-0000-0000-0000000a5c02')
  and pg_temp.all_charges() = (select n from n0),
  format('err=%s charges before=%s after=%s', (select e from n5), (select n from n0), pg_temp.all_charges()));

-- ── N6: removed (soft-deleted) charge ──
select pg_temp.mark();
create temp table n6a as select pg_temp.err($q$update resident_transportation set notes = 'paid, charge removed' where id = '00000000-0000-0000-0000-0000000a5c03'$q$) e;
create temp table n6b as select pg_temp.void_payment('00000000-0000-0000-0000-0000000a5c03') e;
create temp table n6c as select pg_temp.err($q$update resident_transportation set notes = 'after void' where id = '00000000-0000-0000-0000-0000000a5c03'$q$) e;
select pg_temp.proof('N6 removed charge: notes edit, payout void, notes edit after it all work and nothing re-bills',
  (select e is null from n6a) and (select e is null from n6b) and (select e is null from n6c)
  and pg_temp.all_charges() = (select n from n0),
  format('edit=%s void=%s edit2=%s charges before=%s after=%s', (select e from n6a), (select e from n6b), (select e from n6c),
         (select n from n0), pg_temp.all_charges()));

-- ── N7: waived (written-off) charge ──
select pg_temp.mark();
create temp table n7a as select pg_temp.err($q$update resident_transportation set notes = 'paid, waived' where id = '00000000-0000-0000-0000-0000000a5c04'$q$) e;
create temp table n7b as select pg_temp.void_check('00000000-0000-0000-0000-0000000a5c04') e;
create temp table n7c as select pg_temp.err($q$update resident_transportation set notes = 'after void' where id = '00000000-0000-0000-0000-0000000a5c04'$q$) e;
select pg_temp.proof('N7 waived charge: notes edit, payout void, notes edit after it work; charge stays waived, no new one',
  (select e is null from n7a) and (select e is null from n7b) and (select e is null from n7c)
  and pg_temp.all_charges() = (select n from n0)
  and (select reimbursable = false and written_off_at is not null and voided_at is null from pni_transaction
        where id = (select charge0 from p where ride = '00000000-0000-0000-0000-0000000a5c04')),
  format('edit=%s void=%s edit2=%s', (select e from n7a), (select e from n7b), (select e from n7c)));

-- ── N8: paying the voided-charge ride again ──
select pg_temp.mark();
create temp table n8 as select pg_temp.pay('00000000-0000-0000-0000-0000000a5c01', 'R5-1b') j;
select pg_temp.proof('N8 the ride whose payout was voided can be paid again, still with no new charge',
  (select (j->>'ok')::boolean from n8) and pg_temp.all_charges() = (select n from n0), (select j::text from n8));

-- ── N9–N10: what must NOT change ──
select pg_temp.proof('N9 paid ride: clearing its (voided) charge link is still refused',
  pg_temp.err($q$update resident_transportation set pni_transaction_id = null where id = '00000000-0000-0000-0000-0000000a5c01'$q$) is not null);
update pni_transaction set voided_at = now(), voided_by = 'bookkeeper@x', void_reason = 'test'
 where id = pg_temp.charge('00000000-0000-0000-0000-0000000a5c05');
create temp table n10 as select pg_temp.err($q$update resident_transportation set override_total = 130 where id = '00000000-0000-0000-0000-0000000a5c05'$q$) e;
-- Flipped in the sixth review (owner decision 2026-10-17): a ride that was
-- never paid no longer gets a new charge after its charge was voided either.
select pg_temp.proof('N10 a ride that was NEVER paid: an amount change after its charge was voided bills nothing new (sixth review)',
  (select e is null from n10)
  and (select t.voided_at is not null from resident_transportation r join pni_transaction t on t.id = r.pni_transaction_id
        where r.id = '00000000-0000-0000-0000-0000000a5c05')
  and not exists (select 1 from pni_transaction t
                   where t.resident_id = '00000000-0000-0000-0000-0000000002e1' and t.amount = 130
                     and t.voided_at is null and t.deleted_at is null and t.description like 'Transportation%'),
  (select e from n10));

-- ── D3–D4: the undated-ride CHECK ──
select pg_temp.proof('D3 the table carries resident_transportation_paid_needs_date_check',
  exists (select 1 from pg_constraint where conname = 'resident_transportation_paid_needs_date_check'
                                        and conrelid = 'public.resident_transportation'::regclass));
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select '00000000-0000-0000-0000-0000000a5d01', '00000000-0000-0000-0000-0000000002e1', null, 'medical', d.id, 'llc'
  from transport_driver d where d.driver_key = 'gina_walker';
-- replica mode skips every ordinary trigger: only the table's own CHECKs run.
set session_replication_role = replica;
create temp table d4 as select pg_temp.err(format($q$update resident_transportation set contractor_payment_id = %L where id = '00000000-0000-0000-0000-0000000a5d01'$q$,
  (select j->>'contractor_payment_id' from n8))) e;
set session_replication_role = origin;
select pg_temp.proof('D4 with no trigger running, linking an undated ride to a payment is still refused (23514)',
  (select e like '23514%' from d4), (select coalesce(e, 'went through') from d4));
create temp table d5 as select pg_temp.pay('00000000-0000-0000-0000-0000000a5d01', 'R5-D1') j;
select pg_temp.proof('D5 Record Payment still refuses the undated ride and writes nothing',
  (select (j->>'ok')::boolean = false from d5) and not exists (select 1 from check_register where check_number = 'R5-D1'),
  (select j::text from d5));

select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 200) as detail
  from proof_result order by n;
select format('review-5 proofs: %s/%s passed', count(*) filter (where ok), count(*)) from proof_result;
do $$ begin
  if exists (select 1 from proof_result where not ok) then
    raise exception 'review-5 proofs: % failed', (select count(*) from proof_result where not ok);
  end if;
end $$;
\echo 'transportation rides review-5 (no re-bill after a voided/waived charge, undated-ride CHECK): all checks passed'
