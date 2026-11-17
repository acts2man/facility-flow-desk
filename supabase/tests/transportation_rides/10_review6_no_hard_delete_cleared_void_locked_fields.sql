-- Sixth review (2026-10-17), owner decisions:
--   H. A PNI charge linked to a transportation ride can't be hard-deleted
--      (paid or unpaid ride, live or voided charge). Void or write off only.
--      The sync never creates a new charge for a ride whose charge was voided,
--      written off or removed — paid or never paid, also after the payer is
--      switched away and back.
--   C. A ride payout's check or payment can't be voided once the check has
--      cleared the bank or is matched to a bank line.
--   F. A ride payout's facility_id, period_start, period_end, method and
--      reference can't be edited, and its check only takes the statuses live
--      uses (outstanding, cleared, void).
-- Every check is recorded and the full list printed, so a run before the
-- fixes shows each one failing. Runs after 09.
\set ON_ERROR_STOP on

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
create or replace function pg_temp.err(stmt text) returns text language plpgsql as $$
begin
  begin execute stmt; exception when others then return sqlstate || ' ' || sqlerrm; end;
  return null;
end $$;
create or replace function pg_temp.pay(ride uuid, ref text) returns jsonb language sql as $$
  select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001', array[ride], date '2026-10-16',
           (select ride_total from resident_transportation where id = ride), 'check', ref, null, null, null, null, false) $$;
create or replace function pg_temp.charge(ride uuid) returns uuid language sql as $$
  select pni_transaction_id from resident_transportation where id = ride $$;
create or replace function pg_temp.cp(ride uuid) returns uuid language sql as $$
  select contractor_payment_id from resident_transportation where id = ride $$;
create or replace function pg_temp.cr(ride uuid) returns uuid language sql as $$
  select check_register_id from contractor_payment where id = pg_temp.cp(ride) $$;
-- Live (not voided, not removed) charges for Ann created by the sync.
create or replace function pg_temp.live_charges() returns bigint language sql as $$
  select count(*) from pni_transaction
   where resident_id = '00000000-0000-0000-0000-0000000002e1' and description like 'Transportation%'
     and voided_at is null and deleted_at is null $$;
create temp table n0 (n bigint);
create or replace function pg_temp.mark() returns void language sql as $$
  delete from n0; insert into n0 select pg_temp.live_charges() $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);
update transport_driver set base_rate = 100, vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- Ann (Elm, LLC-0002). b6c1–b6c9 backbilled, b6d1–b6d4 LLC-paid.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', date '2026-10-16', 'medical', d.id, v.w, v.m
  from (values ('00000000-0000-0000-0000-00000000b6c1', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c2', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c3', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c4', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c5', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c6', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c7', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c8', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6c9', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-00000000b6d1', 'llc', null),
               ('00000000-0000-0000-0000-00000000b6d2', 'llc', null),
               ('00000000-0000-0000-0000-00000000b6d3', 'llc', null),
               ('00000000-0000-0000-0000-00000000b6d4', 'llc', null)) v(id, w, m)
  join transport_driver d on d.driver_key = 'gina_walker';

-- ── H1–H6: no hard delete of a ride's charge ──
create temp table h1 as select pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-00000000b6c1'))) e;
select pg_temp.proof('H1 unpaid ride, live charge: hard DELETE of the charge is refused (23514) and the charge stays',
  (select e like '23514%' from h1) and exists (select 1 from pni_transaction where id = pg_temp.charge('00000000-0000-0000-0000-00000000b6c1')),
  (select coalesce(e, 'went through') from h1));

select pni_transaction_void_or_delete(pg_temp.charge('00000000-0000-0000-0000-00000000b6c2'), 'void', 'disputed', 'bookkeeper@x');
create temp table h2 as select pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-00000000b6c2'))) e;
select pg_temp.proof('H2 unpaid ride, voided charge: hard DELETE is refused (23514)',
  (select e like '23514%' from h2), (select coalesce(e, 'went through') from h2));

insert into pni_statement (resident_id, owed_amount, status, transaction_ids, sent_at)
  values ('00000000-0000-0000-0000-0000000002e1', 100, 'sent', array[pg_temp.charge('00000000-0000-0000-0000-00000000b6c3')], now());
select pg_temp.mark();
create temp table h3 as select pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-00000000b6c3'))) e;
create temp table h3b as select pg_temp.err($q$update resident_transportation set notes = 'after delete attempt' where id = '00000000-0000-0000-0000-00000000b6c3'$q$) e;
select pg_temp.proof('H3 unpaid ride, charge on a SENT statement: hard DELETE is refused and the next edit bills nothing new',
  (select e like '23514%' from h3) and (select e is null from h3b) and pg_temp.live_charges() = (select n from n0),
  format('delete=%s edit=%s live before=%s after=%s', (select coalesce(e, 'went through') from h3), (select e from h3b), (select n from n0), pg_temp.live_charges()));

select pg_temp.proof('H4 setup: pay ride b6c4', (pg_temp.pay('00000000-0000-0000-0000-00000000b6c4', 'R6-H4')->>'ok')::boolean);
create temp table h4 as select pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-00000000b6c4'))) e;
select pg_temp.proof('H4 paid ride, live charge: hard DELETE is refused (23514)',
  (select e like '23514%' from h4), (select coalesce(e, 'went through') from h4));

select pni_transaction_void_or_delete(pg_temp.charge('00000000-0000-0000-0000-00000000b6c4'), 'void', 'disputed', 'bookkeeper@x');
update contractor_payment set status = 'voided' where id = pg_temp.cp('00000000-0000-0000-0000-00000000b6c4');
select pg_temp.mark();
create temp table h5 as select pg_temp.err(format($q$delete from pni_transaction where id = %L$q$, pg_temp.charge('00000000-0000-0000-0000-00000000b6c4'))) e;
create temp table h5b as select pg_temp.err($q$update resident_transportation set notes = 'after delete attempt' where id = '00000000-0000-0000-0000-00000000b6c4'$q$) e;
select pg_temp.proof('H5 ride paid then payout voided, voided charge: hard DELETE is refused and the next edit bills nothing new',
  (select e like '23514%' from h5) and (select e is null from h5b) and pg_temp.live_charges() = (select n from n0),
  format('delete=%s edit=%s live before=%s after=%s', (select coalesce(e, 'went through') from h5), (select e from h5b), (select n from n0), pg_temp.live_charges()));

insert into pni_transaction (id, resident_id, llc_id, txn_type, amount, transaction_date, description)
  values ('00000000-0000-0000-0000-00000000b6e1', '00000000-0000-0000-0000-0000000002e1', 'LLC-0002', 'deposit', 50, '2026-10-16', 'cash deposit');
select pg_temp.proof('H6 a PNI row no ride points at (e.g. a deposit) can still be deleted',
  pg_temp.err($q$delete from pni_transaction where id = '00000000-0000-0000-0000-00000000b6e1'$q$) is null);

-- ── S1–S4: the sync never re-creates a voided / removed / written-off charge ──
select pni_transaction_void_or_delete(pg_temp.charge('00000000-0000-0000-0000-00000000b6c8'), 'void', 'disputed', 'bookkeeper@x');
select pg_temp.mark();
create temp table s1 as select pg_temp.err($q$update resident_transportation set override_total = 125 where id = '00000000-0000-0000-0000-00000000b6c8'$q$) e;
select pg_temp.proof('S1 never-paid ride, voided charge: an amount change bills nothing new',
  (select e is null from s1) and pg_temp.live_charges() = (select n from n0),
  format('err=%s live before=%s after=%s', (select e from s1), (select n from n0), pg_temp.live_charges()));

select pni_transaction_void_or_delete(pg_temp.charge('00000000-0000-0000-0000-00000000b6c5'), 'delete', null, 'bookkeeper@x');
select pg_temp.mark();
create temp table s2 as select pg_temp.err($q$update resident_transportation set override_total = 125 where id = '00000000-0000-0000-0000-00000000b6c5'$q$) e;
select pg_temp.proof('S2 never-paid ride, removed (soft-deleted) charge: an amount change bills nothing new',
  (select e is null from s2) and pg_temp.live_charges() = (select n from n0),
  format('err=%s live before=%s after=%s', (select e from s2), (select n from n0), pg_temp.live_charges()));

update pni_transaction set reimbursable = false, written_off_at = now()
 where id = pg_temp.charge('00000000-0000-0000-0000-00000000b6c6');
select pg_temp.mark();
create temp table s3a as select pg_temp.err($q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-00000000b6c6'$q$) e;
create temp table s3b as select pg_temp.err($q$update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-00000000b6c6'$q$) e;
select pg_temp.proof('S3 never-paid ride, written-off charge: payer switched away and back bills nothing new; the charge stays written off',
  (select e is null from s3a) and (select e is null from s3b) and pg_temp.live_charges() = (select n from n0)
  and (select written_off_at is not null and voided_at is null and deleted_at is null from pni_transaction
        where id = pg_temp.charge('00000000-0000-0000-0000-00000000b6c6')),
  format('away=%s back=%s live before=%s after=%s', (select e from s3a), (select e from s3b), (select n from n0), pg_temp.live_charges()));

select pni_transaction_void_or_delete(pg_temp.charge('00000000-0000-0000-0000-00000000b6c9'), 'void', 'disputed', 'bookkeeper@x');
select pg_temp.mark();
create temp table s4a as select pg_temp.err($q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-00000000b6c9'$q$) e;
create temp table s4b as select pg_temp.err($q$update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-00000000b6c9'$q$) e;
select pg_temp.proof('S4 never-paid ride, voided charge: payer switched away and back bills nothing new',
  (select e is null from s4a) and (select e is null from s4b) and pg_temp.live_charges() = (select n from n0),
  format('away=%s back=%s live before=%s after=%s', (select e from s4a), (select e from s4b), (select n from n0), pg_temp.live_charges()));

-- What must NOT change.
select pg_temp.mark();
create temp table s5a as select pg_temp.err($q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-00000000b6c7'$q$) e;
create temp table s5b as select pg_temp.err($q$update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-00000000b6c7'$q$) e;
select pg_temp.proof('S5 unchanged: a LIVE charge removed by switching the payer away is billed again when the payer is switched back',
  (select e is null from s5a) and (select e is null from s5b) and pg_temp.live_charges() = (select n from n0),
  format('away=%s back=%s live before=%s after=%s', (select e from s5a), (select e from s5b), (select n from n0), pg_temp.live_charges()));
insert into pni_statement (resident_id, owed_amount, status, transaction_ids, sent_at)
  values ('00000000-0000-0000-0000-0000000002e1', 100, 'sent', array[pg_temp.charge('00000000-0000-0000-0000-00000000b6c7')], now());
create temp table s6 as select pg_temp.charge('00000000-0000-0000-0000-00000000b6c7') old_charge,
  pg_temp.err($q$update resident_transportation set override_total = 130 where id = '00000000-0000-0000-0000-00000000b6c7'$q$) e;
select pg_temp.proof('S6 unchanged: a live charge on a sent statement is still voided and replaced by the sync when the ride changes',
  (select e is null from s6)
  and (select voided_at is not null from pni_transaction where id = (select old_charge from s6))
  and (select voided_at is null and amount = 130 from pni_transaction where id = pg_temp.charge('00000000-0000-0000-0000-00000000b6c7')),
  (select e from s6));

-- ── C1–C6: no void once the check cleared / is matched ──
select pg_temp.proof('C setup: pay b6d1, b6d2, b6d3',
  (pg_temp.pay('00000000-0000-0000-0000-00000000b6d1', 'R6-C1')->>'ok')::boolean
  and (pg_temp.pay('00000000-0000-0000-0000-00000000b6d2', 'R6-C2')->>'ok')::boolean
  and (pg_temp.pay('00000000-0000-0000-0000-00000000b6d3', 'R6-C3')->>'ok')::boolean);
update check_register set status = 'cleared', matched_bank_transaction_id = '00000000-0000-0000-0000-00000000bb01',
       matched_at = now(), matched_by = 'bankrec@x'
 where id = pg_temp.cr('00000000-0000-0000-0000-00000000b6d1');
create temp table c1 as select pg_temp.err(format($q$update check_register set status = 'void', voided_at = now(), voided_reason = 'x' where id = %L$q$,
  pg_temp.cr('00000000-0000-0000-0000-00000000b6d1'))) e;
select pg_temp.proof('C1 cleared + matched ride check: voiding it on the Check Register is refused (23514) and the ride stays paid',
  (select e like '23514%' from c1) and pg_temp.cp('00000000-0000-0000-0000-00000000b6d1') is not null
  and (select status = 'cleared' from check_register where id = pg_temp.cr('00000000-0000-0000-0000-00000000b6d1')),
  (select coalesce(e, 'went through') from c1));
create temp table c2 as select pg_temp.err(format($q$update contractor_payment set status = 'voided' where id = %L$q$,
  pg_temp.cp('00000000-0000-0000-0000-00000000b6d1'))) e;
select pg_temp.proof('C2 same ride: voiding its PAYMENT directly is refused (23514) and the ride stays paid',
  (select e like '23514%' from c2) and pg_temp.cp('00000000-0000-0000-0000-00000000b6d1') is not null,
  (select coalesce(e, 'went through') from c2));
select pg_temp.proof('C3 the refusal says what to do instead (record a correction / undo the bank match first)',
  (select e ilike '%bank%' and e ilike '%instead%' from c1) and (select e ilike '%bank%' and e ilike '%instead%' from c2),
  (select coalesce(e, 'went through') from c1));
update check_register set status = 'cleared' where id = pg_temp.cr('00000000-0000-0000-0000-00000000b6d2');
create temp table c4 as select pg_temp.err(format($q$update contractor_payment set status = 'voided' where id = %L$q$,
  pg_temp.cp('00000000-0000-0000-0000-00000000b6d2'))) e;
select pg_temp.proof('C4 cleared but not matched ride check: voiding the payment is still refused (23514)',
  (select e like '23514%' from c4), (select coalesce(e, 'went through') from c4));
update check_register set matched_bank_transaction_id = '00000000-0000-0000-0000-00000000bb03', matched_at = now()
 where id = pg_temp.cr('00000000-0000-0000-0000-00000000b6d3');
create temp table c5 as select pg_temp.err(format($q$update check_register set status = 'void', voided_reason = 'x' where id = %L$q$,
  pg_temp.cr('00000000-0000-0000-0000-00000000b6d3'))) e;
select pg_temp.proof('C5 matched to a bank line but still marked outstanding: voiding is refused (23514)',
  (select e like '23514%' from c5), (select coalesce(e, 'went through') from c5));
select pg_temp.proof('C6 unchanged: an outstanding, unmatched ride check still voids and releases its ride',
  (pg_temp.pay('00000000-0000-0000-0000-00000000b6d4', 'R6-C6')->>'ok')::boolean
  and pg_temp.err(format($q$update check_register set status = 'void', voided_reason = 'x' where id = %L$q$, pg_temp.cr('00000000-0000-0000-0000-00000000b6d4'))) is null
  and pg_temp.cp('00000000-0000-0000-0000-00000000b6d4') is null);
insert into check_register (id, check_number, bank_account_id, llc_id, vendor_id, amount, check_date, status, check_type, matched_at)
  values ('00000000-0000-0000-0000-00000000b6f1', 'HAND-1', '00000000-0000-0000-0000-00000000b001', 'LLC-0002',
          '00000000-0000-0000-0000-00000000a001', 75, '2026-10-16', 'cleared', 'payment', now());
select pg_temp.proof('C7 unchanged: a cleared check that paid no rides can still be voided (rule is for ride payouts only)',
  pg_temp.err($q$update check_register set status = 'void' where id = '00000000-0000-0000-0000-00000000b6f1'$q$) is null);

-- ── F1–F8: locked payout fields, valid check statuses ──
create temp table f as
select v.k, pg_temp.err(format(v.q, pg_temp.cp('00000000-0000-0000-0000-00000000b6d1'))) e
  from (values ('facility_id', $q$update contractor_payment set facility_id = '00000000-0000-0000-0000-0000000000f1' where id = %L$q$),
               ('period_start', $q$update contractor_payment set period_start = '2020-01-01' where id = %L$q$),
               ('period_end', $q$update contractor_payment set period_end = '2030-01-01' where id = %L$q$),
               ('method', $q$update contractor_payment set method = 'cash' where id = %L$q$),
               ('reference', $q$update contractor_payment set reference = 'ZZZ' where id = %L$q$)) v(k, q);
select pg_temp.proof('F1 ride payout: editing facility_id is refused (23514)', (select e like '23514%' from f where k = 'facility_id'), (select coalesce(e, 'went through') from f where k = 'facility_id'));
select pg_temp.proof('F2 ride payout: editing period_start is refused (23514)', (select e like '23514%' from f where k = 'period_start'), (select coalesce(e, 'went through') from f where k = 'period_start'));
select pg_temp.proof('F3 ride payout: editing period_end is refused (23514)', (select e like '23514%' from f where k = 'period_end'), (select coalesce(e, 'went through') from f where k = 'period_end'));
select pg_temp.proof('F4 ride payout: editing method is refused (23514)', (select e like '23514%' from f where k = 'method'), (select coalesce(e, 'went through') from f where k = 'method'));
select pg_temp.proof('F5 ride payout: editing reference is refused (23514)', (select e like '23514%' from f where k = 'reference'), (select coalesce(e, 'went through') from f where k = 'reference'));
select pg_temp.proof('F6 voided ride payout: editing facility_id is refused too (23514)',
  pg_temp.err(format($q$update contractor_payment set facility_id = '00000000-0000-0000-0000-0000000000f1' where id = %L$q$,
    (select id from contractor_payment where reference = 'R6-C6'))) like '23514%');
select pg_temp.proof('F7 unchanged: notes on a ride payout can still be edited',
  pg_temp.err(format($q$update contractor_payment set notes = coalesce(notes, '') || ' x' where id = %L$q$, pg_temp.cp('00000000-0000-0000-0000-00000000b6d1'))) is null);
select pg_temp.proof('F8 ride check: a status outside outstanding / cleared / void is refused (23514)',
  pg_temp.err(format($q$update check_register set status = 'whatever' where id = %L$q$, pg_temp.cr('00000000-0000-0000-0000-00000000b6d2'))) like '23514%');
create temp table f10 as select (pg_temp.pay('00000000-0000-0000-0000-00000000b6d4', 'R6-F10')->>'ok')::boolean ok;
select pg_temp.proof('F9 unchanged: a ride check can still move outstanding -> cleared (bank rec)',
  (select ok from f10)
  and pg_temp.err(format($q$update check_register set status = 'cleared' where id = %L$q$, pg_temp.cr('00000000-0000-0000-0000-00000000b6d4'))) is null);

-- ── T1: TRUNCATE is a hard delete too ──
create temp table t1 as select pg_temp.err('truncate pni_transaction cascade') e;
select pg_temp.proof('T1 TRUNCATE of pni_transaction is refused (23514) while any ride points at a charge',
  (select e like '23514%' from t1) and exists (select 1 from pni_transaction),
  (select coalesce(e, 'went through') from t1));

select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 200) as detail
  from proof_result order by n;
select format('review-6 proofs: %s/%s passed', count(*) filter (where ok), count(*)) from proof_result;
do $$ begin
  if exists (select 1 from proof_result where not ok) then
    raise exception 'review-6 proofs: % failed', (select count(*) from proof_result where not ok);
  end if;
end $$;
\echo 'transportation rides review-6 (no hard delete of a ride charge, no void after clearing, locked payout fields): all checks passed'
