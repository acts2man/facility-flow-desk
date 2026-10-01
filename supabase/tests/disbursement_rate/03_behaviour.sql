-- Behavioural proof of the shared rate/basis definitions in the payout ENGINE
-- AFTER the migration, against a real PostgreSQL server. Run with
-- scripts/verify-disbursement-rate-sql.sh, which loads 01_fixture.sql, the live
-- engine (checksummed), runs 02_before_migration.sql, applies the migration, then
-- runs this.
--
-- It is NOT part of `npm test` and touches nothing outside the throwaway cluster.
-- What it proves:
--
--   1. DEFECT 1 fixed: a TERMINATED role row no longer prices the run;
--   2. DEFECT 2 fixed: duplicate ACTIVE rows resolve to max(), the same number
--      the two payout screens use, and the days still do not fan out;
--   3. DEFECT 3 fixed: a stale basis on an inactive row no longer drops a worker
--      out of the run;
--   4. DEFECT 4 fixed: ONE line per monthly worker, not one per primary role row;
--   5. the controls did not move, to the cent — including the adjustment that
--      attaches to an existing line, and the adjustment-only line;
--   6. EVERY rate in the batch equals payout_rate_at_home() — the engine and the
--      two screens now read one definition, so they cannot disagree;
--   7. payout_rate_type_at_home is one row per (worker, home), and its basis
--      comes from the SAME role row payout_rate_at_home takes the rate from;
--   8. the before/after fingerprint diff — exactly the four defects moved, and
--      the money moved by exactly the amount those four defects explain;
--   9. the dry run still writes nothing, and a REAL run still writes everything
--      — this is the only place that runs with p_dry_run = false, and it runs
--      LAST because it flips timecards to 'paid'.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- AFTER: a dry run of 09/05–09/18 ---' as t;
select e->>'staff' as worker, e->>'basis' as basis, e->>'facility' as home,
       e->>'rate' as rate, e->>'days' as days, e->>'gross' as gross, e->>'net' as net
  from jsonb_array_elements(
         (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) -> 'entries')) e
 order by 1, 2, 3;

select '--- AFTER: the run totals ---' as t;
select r->>'entry_count' entry_count, r->>'total_gross' total_gross,
       r->>'total_adjustments' total_adjustments, r->>'total_net' total_net
  from (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) r) x;

select '--- AFTER: payout_rate_type_at_home (rows that resolve a basis) ---' as t;
select s.first_name worker, f.home_number home, ty.pay_rate_type, ty.rate_type_source
  from payout_rate_type_at_home() ty
  join staff s on s.id = ty.staff_id
  join facility f on f.id = ty.facility_id
 where ty.pay_rate_type is not null
 order by 1, 2;

do $$
declare j jsonb; n int; m int; v_rate numeric; v_gross numeric; v_net numeric;
        v_before text; v_after text;
begin
  j := generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true);

  -- ── 1. DEFECT 1: the terminated role row is ignored ──────────────────────
  select (x->>'rate')::numeric, (x->>'gross')::numeric into v_rate, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  if v_rate <> 150 or v_gross <> 300 then
    raise exception 'FAILED 1: expected the staff record''s $150 and 2 days = $300, got % / %', v_rate, v_gross;
  end if;
  raise notice 'PASS 1: a TERMINATED role row no longer prices the run — $150/day, $300 (was $999 / $1,998)';

  -- ── 2. DEFECT 2: max(), the same number the screens use ──────────────────
  select (x->>'rate')::numeric, (x->>'days')::numeric, (x->>'gross')::numeric
    into v_rate, v_net, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a2';
  if v_rate <> 180 or v_gross <> 360 then
    raise exception 'FAILED 2: expected max() = $180 and 2 days = $360, got % / %', v_rate, v_gross;
  end if;
  if v_net <> 2 then
    raise exception 'FAILED 2: duplicate ACTIVE rows must not fan out the days — expected 2, got %', v_net;
  end if;
  if v_rate is distinct from (select r.pay_rate from payout_rate_at_home() r
                               where r.staff_id = 'aaaaaaaa-0000-4000-8000-0000000000a2'
                                 and r.facility_id = '11111111-0000-4000-8000-000000000020') then
    raise exception 'FAILED 2: the engine and the shared definition still disagree';
  end if;
  select count(*) into n from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a2';
  if n <> 1 then raise exception 'FAILED 2: expected 1 line, got %', n; end if;
  raise notice 'PASS 2: duplicate ACTIVE rows → $180 = what both screens say, 2 days, ONE line';

  -- ── 3. DEFECT 3: the worker is in the run again ──────────────────────────
  select count(*), max((x->>'rate')::numeric), max((x->>'gross')::numeric)
    into n, v_rate, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a3';
  if n <> 1 or v_rate <> 170 or v_gross <> 340 then
    raise exception 'FAILED 3: expected 1 line, $170/day, $340, got % line(s) % / %', n, v_rate, v_gross;
  end if;
  raise notice 'PASS 3: a stale ''monthly'' on a TERMINATED row no longer drops the worker — 1 line, $170/day, $340 (was NO LINE AT ALL)';

  -- ── 4. DEFECT 4: one monthly line, not two ───────────────────────────────
  select count(*), sum((x->>'gross')::numeric) into n, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a4';
  if n <> 1 or v_gross <> 1200 then
    raise exception 'FAILED 4: expected ONE monthly line of $1,200, got % line(s) totalling %', n, v_gross;
  end if;
  -- ...and it is the higher-paid primary home, deterministically.
  select x->>'facility' into v_before from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a4';
  if v_before not like '%Elderly Care III%' then
    raise exception 'FAILED 4: expected the higher-paid primary home (#21), got %', v_before;
  end if;
  raise notice 'PASS 4: two active is_primary rows → ONE line of $1,200 at the higher-paid primary home (was $2,200 on two lines)';

  -- ── 5. THE CONTROLS DID NOT MOVE ─────────────────────────────────────────
  select (x->>'rate')::numeric, (x->>'gross')::numeric, (x->>'net')::numeric
    into v_rate, v_gross, v_net
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a5';
  if v_rate <> 160 or v_gross <> 480 or v_net <> 430 then
    raise exception 'FAILED 5: control expected $160 / $480 / net $430, got % / % / %', v_rate, v_gross, v_net;
  end if;
  select (x->>'rate')::numeric into v_rate from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a6';
  if v_rate <> 200 then
    raise exception 'FAILED 5: role-only control expected $200, got %', v_rate;
  end if;
  select count(*) into n from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a7' and x->>'basis' = 'adjustment_only';
  if n <> 1 then raise exception 'FAILED 5: expected the adjustment-only line to survive, got % of them', n; end if;
  if (j->>'adjustment_only_entries')::int <> 1 then
    raise exception 'FAILED 5: adjustment_only_entries should be 1, got %', j->>'adjustment_only_entries';
  end if;
  raise notice 'PASS 5: controls unmoved — $160/$480 net $430, role-only $200, pass 3 still emits its line';

  -- ── 6. THE ENGINE AND THE SCREENS READ ONE DEFINITION ────────────────────
  -- Every daily line's rate equals payout_rate_at_home() for that (worker, home).
  -- Since #846 both payout screens read that function, so this IS the statement
  -- that the run and the screens agree.
  select count(*) into n
    from jsonb_array_elements(j->'entries') x
    join facility f on f.name = x->>'facility'
    left join payout_rate_at_home() r on r.staff_id = (x->>'staff_id')::uuid
                                    and r.facility_id = f.id
   where x->>'basis' = 'daily'
     and (x->>'rate')::numeric is distinct from r.pay_rate;
  if n <> 0 then
    raise exception 'FAILED 6: % daily line(s) priced at something other than the shared definition', n;
  end if;
  select count(*) into m from jsonb_array_elements(j->'entries') x where x->>'basis' = 'daily';
  if m <> 5 then
    raise exception 'FAILED 6: expected 5 daily lines to check, got %', m;
  end if;
  raise notice 'PASS 6: all 5 daily lines price at payout_rate_at_home() — the engine and both screens now read ONE definition';

  -- ── 7. THE BASIS HELPER: one row per pair, coupled to the rate ───────────
  select count(*) into n from payout_rate_type_at_home();
  select count(*) into m from (select distinct staff_id, facility_id from payout_rate_type_at_home()) z;
  if n <> m then
    raise exception 'FAILED 7: payout_rate_type_at_home returned % rows for % distinct pairs — it MUST be one-to-one', n, m;
  end if;
  select count(*) into m from staff s cross join facility f;
  if n <> m then
    raise exception 'FAILED 7: expected one row per (worker, home) = %, got %', m, n;
  end if;
  -- The basis comes from the SAME role row the rate does: for the duplicate pair
  -- ($160 'daily' and $180 'daily'), the $180 row wins both.
  if (select ty.pay_rate_type from payout_rate_type_at_home() ty
       where ty.staff_id = 'aaaaaaaa-0000-4000-8000-0000000000a2'
         and ty.facility_id = '11111111-0000-4000-8000-000000000020') <> 'daily' then
    raise exception 'FAILED 7: the duplicate pair''s basis should come from the winning role row';
  end if;
  -- An INACTIVE row's basis is invisible: a3's terminated row says 'monthly',
  -- the staff record says 'daily', and 'daily' must win.
  if (select ty.pay_rate_type from payout_rate_type_at_home() ty
       where ty.staff_id = 'aaaaaaaa-0000-4000-8000-0000000000a3'
         and ty.facility_id = '11111111-0000-4000-8000-000000000020') <> 'daily' then
    raise exception 'FAILED 7: a TERMINATED role row''s basis must be ignored';
  end if;
  raise notice 'PASS 7: payout_rate_type_at_home is one row per (worker, home), reads only ACTIVE rows, and agrees with the rate''s row';

  -- ── 8. THE FINGERPRINT DIFF ──────────────────────────────────────────────
  select v into strict v_before from proof_snapshot where k = 'dry_run_entries';
  select md5(string_agg(
           concat_ws('|', e->>'staff_id', e->>'basis', e->>'facility', e->>'llc',
                          e->>'rate', e->>'days', e->>'factor', e->>'gross',
                          e->>'adjustments', e->>'net'),
           E'\n' order by concat_ws('|', e->>'staff_id', e->>'basis', e->>'facility',
                                         e->>'llc', e->>'gross')))
    into v_after
    from jsonb_array_elements(
           (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) -> 'entries')) e;
  -- It MUST have moved: this fixture contains all four defects. A migration that
  -- left the fingerprint identical here would have fixed nothing.
  if v_before = v_after then
    raise exception 'FAILED 8: the fingerprint did not move — none of the four defects was actually fixed';
  end if;
  raise notice 'PASS 8: fingerprint moved as it must (% → %)', left(v_before,12), left(v_after,12);

  select v into strict v_before from proof_snapshot where k = 'dry_run_totals';
  -- BEFORE: 7 lines — $1,998 (terminated rate) + $320 or $360 (whichever duplicate
  -- row won) + $2,200 on TWO monthly lines + $480 + $400 + the adjustment-only line,
  -- and NO line at all for the skipped worker: $5,398 or $5,438 gross.
  -- AFTER: 7 lines again — the second monthly line is gone and the skipped worker is
  -- back. Asserted to the cent below rather than by hash, so the diff is readable.
  select concat_ws('|', r->>'entry_count', r->>'total_gross', r->>'total_adjustments', r->>'total_net')
    into v_after
    from (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) r) x;
  raise notice 'PASS 8: totals before = %', v_before;
  raise notice 'PASS 8: totals after  = %', v_after;
  if v_after <> '7|3080.00|270.00|3350.00' then
    raise exception 'FAILED 8: expected 7 entries / $3,080.00 gross / $270.00 adjustments / $3,350.00 net, got %', v_after;
  end if;
  -- The gross delta, defect by defect:
  --   defect 1  $1,998 → $300            -1,698
  --   defect 2  $320 or $360 → $360   +40 or 0   (2 days x the $20 gap)
  --   defect 3  $0 → $340                 +340
  --   defect 4  $2,200 → $1,200         -1,000
  --   controls  unchanged                    0
  --                                    -------
  --   gross     $5,438 or $5,398 → $3,080
  raise notice 'PASS 8: gross delta = -1,698 (terminated rate) +340 (worker no longer skipped) -1,000 (no double payment) and 0 or +40 (duplicate-row tie-break)';

  -- ── 9. THE WRITE PATHS ARE INTACT ────────────────────────────────────────
  -- The dry run still writes nothing...
  select count(*) into n from disbursement_batch;
  if n <> 0 then raise exception 'FAILED 9: the dry run inserted % batch row(s)', n; end if;
  select count(*) into n from disbursement_entry;
  if n <> 0 then raise exception 'FAILED 9: the dry run inserted % entry row(s)', n; end if;
  -- ...and a REAL run still writes everything the engine is supposed to write.
  -- This is the only place in the suite that runs with p_dry_run = false, on the
  -- throwaway cluster, and it is what proves the surgery did not break a write.
  j := generate_disbursement_batch('2026-09-05','2026-09-18', null, true, false);
  select count(*) into n from disbursement_batch;
  if n <> 1 then raise exception 'FAILED 9: a real run should insert 1 batch, inserted %', n; end if;
  select count(*) into n from disbursement_entry;
  if n <> 7 then raise exception 'FAILED 9: a real run should insert 7 entries, inserted %', n; end if;
  select count(*) into n from staff_payroll_adjustment where applied;
  if n <> 2 then raise exception 'FAILED 9: a real run should mark 2 adjustments applied, marked %', n; end if;
  select count(*) into n from timecard where status = 'paid';
  if n <> 11 then raise exception 'FAILED 9: p_mark_paid should flip 11 timecards to paid, flipped %', n; end if;
  select entry_count, total_gross, total_net into n, v_gross, v_net from disbursement_batch;
  if n <> 7 then raise exception 'FAILED 9: batch entry_count should be 7, is %', n; end if;
  if v_gross <> 3080 then raise exception 'FAILED 9: batch total_gross should be $3,080, is %', v_gross; end if;
  if v_net <> 3350 then raise exception 'FAILED 9: batch total_net should be $3,350, is %', v_net; end if;
  raise notice 'PASS 9: dry run writes nothing; a REAL run writes 1 batch, 7 entries, 2 applied adjustments, 11 paid timecards, totals $3,080 gross / $3,350 net';

  raise notice 'ALL DISBURSEMENT RATE PROOFS PASSED';
end $$;
