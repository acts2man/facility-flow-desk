-- Transportation Payouts "Paid" tab: public.transport_payout_history()
-- (migration 20261117190500_transport_payout_history.sql).
--
-- What this proves:
--   * it works for the payout tier WITHOUT finance access (fixture: can_run_payout()
--     on, has_finance_access() false; the role `authenticated` has NO table grants,
--     which stands in for the finance-only contractor_payment / vendor tables);
--   * newest first; payee = the vendor (never the staff name); paying company; total;
--     recorded / voided;
--   * the rides come from the payout's OWN saved snapshot, so a VOIDED payout still
--     lists its rides even though their live link was cleared;
--   * a payout with no saved ride list says so (ride_list_recorded = false, no rides);
--   * refused (42501) for anyone with neither access, no anon grant;
--   * READ ONLY: STABLE, and nothing in the money tables changes by calling it.
--
-- Everything runs in one transaction that ends in ROLLBACK. Every check is recorded and
-- the full list printed. Runs after 11.
\set ON_ERROR_STOP on
begin;

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
create or replace function pg_temp.err(stmt text) returns text language plpgsql as $$
begin
  begin execute stmt; exception when others then return sqlerrm; end;
  return null;
end $$;
create or replace function pg_temp.pay(p_vendor uuid, ids uuid[], amt numeric, ref text, d date)
returns jsonb language sql as $$
  select record_transport_payout('LLC-0002', p_vendor, ids, d, amt, 'ach', ref, null, null, null, null, false)
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);

-- Timoci's staff row has a DIFFERENT name from his vendor: the payee must be the vendor.
insert into staff (id, first_name, last_name) values ('00000000-0000-0000-0000-00000000f001', 'Different', 'Staffname');
update transport_driver set base_rate = 80 where driver_key = 'timoci_nakalevu';
update transport_driver set base_rate = 100 where driver_key = 'gina_walker';

-- Ann (Elm, LLC-0002): H1 Timoci $80, H2 + H3 Gina $100 each.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, 'llc'
  from (values ('00000000-0000-0000-0000-00000000c101', '2026-10-12', 'timoci_nakalevu'),
               ('00000000-0000-0000-0000-00000000c102', '2026-10-13', 'gina_walker'),
               ('00000000-0000-0000-0000-00000000c103', '2026-10-14', 'gina_walker')) v(id, d, k)
  join transport_driver d on d.driver_key = v.k;

-- A: Timoci pays H1 (Oct 20). B: Gina pays H2+H3 (Oct 27), then B is VOIDED. C: Gina pays H2 again (Nov 3).
-- D: an older payout with no saved ride list (like the check-register backfill rows), Sep 1.
create temp table pa as select pg_temp.pay('00000000-0000-0000-0000-00000000a002', array['00000000-0000-0000-0000-00000000c101']::uuid[], 80, 'H-A', '2026-10-20') r;
create temp table pb as select pg_temp.pay('00000000-0000-0000-0000-00000000a001', array['00000000-0000-0000-0000-00000000c102', '00000000-0000-0000-0000-00000000c103']::uuid[], 200, 'H-B', '2026-10-27') r;
update contractor_payment set status = 'voided' where id = (select (r->>'contractor_payment_id')::uuid from pb);
create temp table pc as select pg_temp.pay('00000000-0000-0000-0000-00000000a001', array['00000000-0000-0000-0000-00000000c102']::uuid[], 100, 'H-C', '2026-11-03') r;
insert into contractor_payment (id, vendor_id, llc_id, pay_date, net_amount, gross, payment_type, status, source, period_start, period_end, reference)
  values ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-00000000a001', 'LLC-0002', '2026-09-01', 300, 300,
          'transportation', 'recorded', 'check_register_backfill', '2026-08-01', '2026-08-31', 'OLD-1');
-- A payout of ANOTHER kind must not appear.
insert into contractor_payment (id, vendor_id, llc_id, pay_date, net_amount, gross, payment_type, status, source)
  values ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-00000000a001', 'LLC-0002', '2026-11-10', 999, 999, 'contractor_payout', 'recorded', 'manual');

select pg_temp.proof('setup: A, B and C recorded',
  (select (r->>'ok')::boolean from pa) and (select (r->>'ok')::boolean from pb) and (select (r->>'ok')::boolean from pc));
select pg_temp.proof('setup: voiding B freed H3 (its live link is cleared) - the snapshot is the only record of it',
  (select payout_status = 'unpaid' and contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-00000000c103'));

create temp table before_counts as select
  (select count(*) from contractor_payment) cp, (select count(*) from check_register) cr,
  (select count(*) from resident_transportation where payout_status = 'paid') paid_rides,
  (select coalesce(sum(net_amount), 0) from contractor_payment) cp_sum,
  (select count(*) from pni_transaction) pni;

select pg_temp.proof('setup: payout tier on, finance access off', public.can_run_payout() and not public.has_finance_access());
select pg_temp.proof('the function is STABLE and SECURITY DEFINER (read-only by construction)',
  (select provolatile = 's' and prosecdef from pg_proc where proname = 'transport_payout_history' and pronamespace = 'public'::regnamespace));

-- ── the read, as a payout-tier user with NO finance access ──
do $$
declare v_all jsonb; v_two jsonb; v_direct_denied boolean; v_vendor_denied boolean;
begin
  set local role authenticated;
  select jsonb_agg(to_jsonb(h) order by o) into v_all from public.transport_payout_history() with ordinality as h(payout_id, pay_date, status, payee_name, paying_llc_id, paying_llc_name, method, reference, net_amount, period_start, period_end, source, ride_list_recorded, ride_count, rides, o);
  select jsonb_agg(h.reference order by o) into v_two from public.transport_payout_history(2) with ordinality as h(payout_id, pay_date, status, payee_name, paying_llc_id, paying_llc_name, method, reference, net_amount, period_start, period_end, source, ride_list_recorded, ride_count, rides, o);
  begin perform 1 from public.contractor_payment limit 1; v_direct_denied := false;
  exception when insufficient_privilege then v_direct_denied := true; end;
  begin perform 1 from public.vendor limit 1; v_vendor_denied := false;
  exception when insufficient_privilege then v_vendor_denied := true; end;
  reset role;
  perform set_config('test.hist', v_all::text, false);
  perform set_config('test.hist2', v_two::text, false);
  perform pg_temp.proof('payout tier, no finance access: a direct read of contractor_payment / vendor is refused (why a plain read would show an empty tab)',
    v_direct_denied and v_vendor_denied);
end $$;

-- Earlier suites in the shared test database leave their own payouts behind, so the
-- whole list is checked for ORDER only, and everything else on THIS test's four payouts.
create temp table hist_all as
  select (e.value->>'payout_id')::uuid as payout_id, (e.value->>'reference') as reference, (e.value->>'pay_date')::date as pay_date,
         e.ordinality as pos, e.value as j
    from jsonb_array_elements(current_setting('test.hist')::jsonb) with ordinality e(value, ordinality);
create temp table hist as
  select * from hist_all
   where payout_id in ((select (r->>'contractor_payment_id')::uuid from pa), (select (r->>'contractor_payment_id')::uuid from pb),
                       (select (r->>'contractor_payment_id')::uuid from pc), '00000000-0000-0000-0000-00000000d001');

select pg_temp.proof('the same user gets the history: this test''s 4 transportation payouts are all there',
  (select count(*) = 4 from hist));
select pg_temp.proof('the other payment type (contractor_payout) is left out',
  (select count(*) = 0 from hist_all where payout_id = '00000000-0000-0000-0000-00000000d002'));
select pg_temp.proof('every row returned is a transportation payout',
  (select count(*) = (select count(*) from contractor_payment where payment_type = 'transportation') from hist_all));
select pg_temp.proof('newest first overall: pay dates never go up as you move down the list',
  (select coalesce(bool_and(pay_date <= prev), true) from (select pay_date, lag(pay_date) over (order by pos) as prev from hist_all) x where prev is not null));
select pg_temp.proof('newest first for this test''s payouts: C (Nov 3), B (Oct 27), A (Oct 20), D (Sep 1)',
  (select string_agg(reference, ',' order by pos) = 'H-C,H-B,H-A,OLD-1' from hist),
  (select string_agg(reference, ',' order by pos) from hist));
select pg_temp.proof('payee is the VENDOR, never the staff name: Timoci''s payout reads "Timoci Nakalevu", not "Different Staffname"',
  (select j->>'payee_name' = 'Timoci Nakalevu' from hist where reference = 'H-A')
  and (select bool_and(j->>'payee_name' = 'Gina Walker') from hist where reference in ('H-B', 'H-C', 'OLD-1')));
select pg_temp.proof('paying company and name',
  (select bool_and(j->>'paying_llc_id' = 'LLC-0002' and j->>'paying_llc_name' = 'Elm LLC') from hist));
select pg_temp.proof('totals and dates',
  (select (j->>'net_amount')::numeric = 80 and j->>'pay_date' = '2026-10-20' from hist where reference = 'H-A')
  and (select (j->>'net_amount')::numeric = 200 and j->>'pay_date' = '2026-10-27' from hist where reference = 'H-B')
  and (select (j->>'net_amount')::numeric = 100 and j->>'pay_date' = '2026-11-03' from hist where reference = 'H-C')
  and (select (j->>'net_amount')::numeric = 300 and j->>'pay_date' = '2026-09-01' from hist where reference = 'OLD-1'));
select pg_temp.proof('status: B is voided, the rest are recorded',
  (select j->>'status' = 'voided' from hist where reference = 'H-B')
  and (select bool_and(j->>'status' = 'recorded') from hist where reference <> 'H-B'));

-- the rides, from the payout's own snapshot
select pg_temp.proof('A lists its one ride: Oct 12, resident Ann Moved, cost company Elm LLC, $80',
  (select jsonb_array_length(j->'rides') = 1
      and j->'rides'->0->>'appointment_date' = '2026-10-12' and j->'rides'->0->>'resident_name' = 'Ann Moved'
      and j->'rides'->0->>'cost_llc_id' = 'LLC-0002' and j->'rides'->0->>'cost_llc_name' = 'Elm LLC'
      and (j->'rides'->0->>'amount')::numeric = 80
      and (j->>'ride_list_recorded')::boolean and (j->>'ride_count')::int = 1
     from hist where reference = 'H-A'));
select pg_temp.proof('VOIDED B still lists both its rides (Oct 13 and Oct 14, $100 each) from its saved snapshot, oldest ride first',
  (select jsonb_array_length(j->'rides') = 2
      and j->'rides'->0->>'appointment_date' = '2026-10-13' and j->'rides'->1->>'appointment_date' = '2026-10-14'
      and (j->'rides'->0->>'amount')::numeric = 100 and (j->'rides'->1->>'amount')::numeric = 100
      and (j->>'ride_list_recorded')::boolean
     from hist where reference = 'H-B'));
select pg_temp.proof('C (the re-payment of Oct 13) lists just that ride; B and C both name it, B as voided',
  (select jsonb_array_length(j->'rides') = 1 and j->'rides'->0->>'appointment_date' = '2026-10-13' from hist where reference = 'H-C'));
select pg_temp.proof('the old payout with no saved ride list: ride_list_recorded = false, no rides',
  (select not (j->>'ride_list_recorded')::boolean and (j->>'ride_count')::int = 0 and j->'rides' = '[]'::jsonb from hist where reference = 'OLD-1'));
select pg_temp.proof('p_limit works: 2 returns exactly the two newest of the full list',
  (select jsonb_array_length(current_setting('test.hist2')::jsonb) = 2
      and current_setting('test.hist2')::jsonb = (select jsonb_agg(reference order by pos) from hist_all where pos <= 2)));

-- ── access: neither payout tier nor finance → refused; anon has no grant ──
select set_config('test.can_run_payout', 'off', false);
select pg_temp.proof('a user with neither payout nor finance access is refused (42501)',
  pg_temp.err($q$select * from public.transport_payout_history()$q$) ilike '%not authorized%');
select set_config('test.can_run_payout', 'on', false);
select pg_temp.proof('not granted to anon, granted to authenticated',
  not has_function_privilege('anon', 'public.transport_payout_history(int)', 'execute')
  and has_function_privilege('authenticated', 'public.transport_payout_history(int)', 'execute'));

-- ── read only: calling it changed nothing ──
select pg_temp.proof('nothing written: payments, checks, paid rides, money totals and PNI charges are exactly as before the reads',
  (select b.cp = (select count(*) from contractor_payment)
      and b.cr = (select count(*) from check_register)
      and b.paid_rides = (select count(*) from resident_transportation where payout_status = 'paid')
      and b.cp_sum = (select coalesce(sum(net_amount), 0) from contractor_payment)
      and b.pni = (select count(*) from pni_transaction)
     from before_counts b));
-- ...and the existing void / restore still works exactly as before (restore B's check is refused here: H2 was paid again by C)
select pg_temp.proof('void/restore untouched: B can not be restored because C paid its ride again (refused, nothing changed)',
  pg_temp.err(format($q$update contractor_payment set status = 'recorded' where id = %L$q$, (select (r->>'contractor_payment_id')::uuid from pb))) is not null
  and (select status = 'voided' from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from pb)));

\o
select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 160) as detail from proof_result order by n;
do $$
declare v_total int; v_ok int;
begin
  select count(*), count(*) filter (where ok) into v_total, v_ok from proof_result;
  if v_ok <> v_total then
    raise exception 'payout-history proofs: % of % FAILED', v_total - v_ok, v_total;
  end if;
  raise notice 'payout-history proofs: %/% passed', v_ok, v_total;
end $$;
rollback;
\echo 'transportation rides payout history (Paid tab): all checks passed'
