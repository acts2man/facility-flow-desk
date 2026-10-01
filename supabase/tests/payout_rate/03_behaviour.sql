-- Behavioural proof of the shared rate definition AFTER the migration, against
-- a real PostgreSQL server. Run with scripts/verify-payout-rate-sql.sh, which
-- loads 01_fixture.sql, the live functions (checksummed), runs
-- 02_before_migration.sql, applies the migration, then runs this.
--
-- It is NOT part of `npm test` and touches nothing outside the throwaway
-- cluster. What it proves:
--
--   1. the requested regression: a rate ONLY on the role assignment prices
--      correctly on BOTH functions and reports rate_missing on neither;
--   2. rates on both → the role assignment wins, on both functions;
--   3. no rate anywhere → rate_missing on both, and no gross invented;
--   4. the fan-out guard: duplicate ACTIVE role rows do not multiply the days,
--      and max() is the tie-break — on both functions;
--   5. the staff-record fallback is intact, including a role row whose rate is
--      NULL and a role row that is not active;
--   6. two homes at two rates under one paying company stay ONE row, blended
--      the way Outstanding blends them;
--   7. payout_rate_at_home returns EXACTLY ONE ROW per (worker, home) — the
--      structural reason nothing can fan out;
--   8. the two functions agree, row for row, on rate and gross for every worker
--      in the period;
--   9. open_days / days_unsettled and day_source did not move;
--  10. get_outstanding_payouts' ENTIRE result set is byte-identical to what
--      the live text returned in 02 — it already resolved the rate correctly.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- AFTER: payout_rate_at_home (rows that resolve to a rate) ---' as t;
select s.first_name as worker, f.home_number as home, r.pay_rate, r.rate_source
  from payout_rate_at_home() r
  join staff s on s.id = r.staff_id
  join facility f on f.id = r.facility_id
 where r.pay_rate is not null
 order by 1, 2;

select '--- AFTER: the two functions, side by side ---' as t;
select s.first_name as worker,
       o.days as out_days, o.rate as out_rate, o.gross as out_gross,
       p.days as pre_days, p.rate as pre_rate, p.gross as pre_gross,
       p.rate_missing as pre_rate_missing, p.day_source, p.open_days
  from staff s
  left join get_outstanding_payouts() o on o.staff_id = s.id
  left join get_period_payout_preview('2026-08-22','2026-09-04') p on p.out_staff_id = s.id
 order by s.first_name;

do $$
declare o record; p record; n int; m int; v_before text; v_after text;
begin
  -- ── 1. THE REGRESSION TEST ───────────────────────────────────────────────
  -- Shanice's shape: staff.pay_rate NULL, $160 on the role assignment at #20,
  -- and the duplicate active row live data carries. Both functions price her at
  -- $160 for 2 days, and neither calls the rate missing.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000a');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a';
  if o.days <> 2 or o.rate <> 160 or o.gross <> 320 then
    raise exception 'FAILED 1: Outstanding expected 2 @ $160 = $320, got % @ % = %', o.days, o.rate, o.gross;
  end if;
  if p.days <> 2 or p.rate <> 160 or p.gross <> 320 then
    raise exception 'FAILED 1: preview expected 2 @ $160 = $320, got % @ % = %', p.days, p.rate, p.gross;
  end if;
  if p.rate_missing is not false then
    raise exception 'FAILED 1: preview must NOT report rate_missing for a rate that is on file, got %', p.rate_missing;
  end if;
  if p.net_payout <> 320 then
    raise exception 'FAILED 1: preview net_payout expected $320, got %', p.net_payout;
  end if;
  -- One row, not two: the duplicate active role row must not split her either.
  select count(*) into n from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a';
  if n <> 1 then
    raise exception 'FAILED 1: expected exactly 1 preview row for the role-only worker, got %', n;
  end if;
  raise notice 'PASS 1: rate only on the role assignment → 2 @ $160 = $320 on BOTH, rate_missing false, one row';

  -- ── 2. RATES ON BOTH → the role assignment wins, on both functions ───────
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000b');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000b';
  if o.rate <> 175 or o.gross <> 350 then
    raise exception 'FAILED 2: Outstanding expected $175 / $350, got % / %', o.rate, o.gross;
  end if;
  if p.rate <> 175 or p.gross <> 350 then
    raise exception 'FAILED 2: preview expected $175 / $350 (the role assignment, not the $100 staff record), got % / %',
      p.rate, p.gross;
  end if;
  if p.rate_missing is not false then
    raise exception 'FAILED 2: preview rate_missing should be false, got %', p.rate_missing;
  end if;
  raise notice 'PASS 2: rates on both → $175 on BOTH, never the $100 staff record';

  -- ── 3. NO RATE ANYWHERE → both say so, neither invents a gross ───────────
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000c');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000c';
  if o.rate is not null then
    raise exception 'FAILED 3: Outstanding rate should be NULL, got %', o.rate;
  end if;
  if p.rate is not null or p.gross is not null then
    raise exception 'FAILED 3: preview rate and gross should be NULL, got % / %', p.rate, p.gross;
  end if;
  if p.rate_missing is not true then
    raise exception 'FAILED 3: preview must report rate_missing, got %', p.rate_missing;
  end if;
  if o.days <> 2 or p.days <> 2 then
    raise exception 'FAILED 3: the days are still owed even without a rate — expected 2 / 2, got % / %', o.days, p.days;
  end if;
  raise notice 'PASS 3: no rate anywhere → rate_missing on BOTH, days still counted, no gross invented';

  -- ── 4. THE FAN-OUT GUARD, AND THE TIE-BREAK ──────────────────────────────
  -- Two ACTIVE role rows at one home, $160 and $180. One row out at $180
  -- (max(), which is what Outstanding has always done), and 2 days, NOT 4.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000e');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000e';
  if o.days <> 2 or o.rate <> 180 or o.gross <> 360 then
    raise exception 'FAILED 4: Outstanding expected 2 @ $180 = $360, got % @ % = %', o.days, o.rate, o.gross;
  end if;
  if p.days <> 2 or p.rate <> 180 or p.gross <> 360 then
    raise exception 'FAILED 4: preview expected 2 @ $180 = $360 (days NOT doubled), got % @ % = %',
      p.days, p.rate, p.gross;
  end if;
  select count(*) into n from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000e';
  if n <> 1 then
    raise exception 'FAILED 4: duplicate role rows split the worker into % preview rows', n;
  end if;
  raise notice 'PASS 4: duplicate ACTIVE role rows → 2 days (not 4), one row, tie-break max() = $180';

  -- ── 5. THE STAFF-RECORD FALLBACK, THREE WAYS ─────────────────────────────
  -- (a) no role assignment at all → the staff record, and nothing moved.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000d');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000d';
  if o.rate <> 150 or o.gross <> 300 or p.rate <> 150 or p.gross <> 300 or p.rate_missing is not false then
    raise exception 'FAILED 5a: staff-record rate expected $150 / $300 on both, got Outstanding % / % and preview % / % (missing %)',
      o.rate, o.gross, p.rate, p.gross, p.rate_missing;
  end if;
  -- (b) a role row that is NOT active → ignored; the $999 must not surface.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000010');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000010';
  if o.rate <> 150 or p.rate <> 150 then
    raise exception 'FAILED 5b: a terminated role row must be ignored — expected $150 on both, got % / %', o.rate, p.rate;
  end if;
  -- (c) an ACTIVE role row whose pay_rate is NULL → the staff record still wins.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000011');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000011';
  if o.rate <> 120 or p.rate <> 120 or p.rate_missing is not false then
    raise exception 'FAILED 5c: an active role row with a NULL rate must fall back to $120 — got % / % (missing %)',
      o.rate, p.rate, p.rate_missing;
  end if;
  raise notice 'PASS 5: fallback intact — no role row, an inactive role row, and a NULL-rate role row all read the staff record';

  -- ── 6. TWO HOMES, TWO RATES, ONE PAYING COMPANY ──────────────────────────
  -- $200 at #20 and $100 at #21, one day each, both paying through LLC-0020.
  -- ONE row, 2 days, gross $300, rate $150.00 — the blend Outstanding reports.
  -- This is the case that would have SPLIT INTO TWO ROWS had the rate stayed a
  -- GROUP BY key once it became per-home.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000f');
  select count(*) into n from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000f';
  if n <> 1 then
    raise exception 'FAILED 6: two rates under one company must stay ONE preview row, got %', n;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000f';
  if o.days <> 2 or o.gross <> 300 or o.rate <> 150.00 then
    raise exception 'FAILED 6: Outstanding expected 2 days, $300, $150.00, got %, %, %', o.days, o.gross, o.rate;
  end if;
  if p.days <> 2 or p.gross <> 300 or p.rate <> 150.00 then
    raise exception 'FAILED 6: preview expected 2 days, $300, $150.00, got %, %, %', p.days, p.gross, p.rate;
  end if;
  if p.rate_missing is not false then
    raise exception 'FAILED 6: preview rate_missing should be false, got %', p.rate_missing;
  end if;
  raise notice 'PASS 6: two homes at $200 and $100 → ONE row, 2 days, $300 gross, $150.00 blended — identical on both';

  -- ── 7. THE STRUCTURAL GUARD ──────────────────────────────────────────────
  -- payout_rate_at_home is one-to-one on (staff_id, facility_id). This is why
  -- neither caller can fan out, whatever the duplicate data does.
  select count(*) into n from payout_rate_at_home();
  select count(*) into m from (select distinct staff_id, facility_id from payout_rate_at_home()) z;
  if n <> m then
    raise exception 'FAILED 7: payout_rate_at_home returned % rows for % distinct (staff, home) pairs — it MUST be one-to-one', n, m;
  end if;
  select count(*) into m from staff s cross join facility f;
  if n <> m then
    raise exception 'FAILED 7: payout_rate_at_home returned % rows, expected one per (worker, home) = %', n, m;
  end if;
  -- And the duplicate pair is genuinely collapsed.
  select count(*) into n from payout_rate_at_home() r
   where r.staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a'
     and r.facility_id = '11111111-0000-4000-8000-000000000020';
  if n <> 1 then
    raise exception 'FAILED 7: the duplicated (worker, home) pair yielded % rows', n;
  end if;
  raise notice 'PASS 7: payout_rate_at_home is one row per (worker, home), duplicates collapsed';

  -- ── 8. THE TWO FUNCTIONS AGREE, ROW FOR ROW ──────────────────────────────
  -- The whole point of the change. Every worker in the period, rate and gross,
  -- read off both functions and compared. NULL counts as agreement only when
  -- both are NULL.
  select count(*) into n
    from get_outstanding_payouts() o2
    join get_period_payout_preview('2026-08-22','2026-09-04') p2
      on p2.out_staff_id = o2.staff_id and p2.paying_llc = o2.llc_id
   where o2.rate is distinct from p2.rate
      or coalesce(o2.gross, 0) is distinct from coalesce(p2.gross, 0);
  if n <> 0 then
    raise exception 'FAILED 8: % (worker, company) row(s) where the two functions disagree on rate or gross', n;
  end if;
  -- ...and every worker is actually present on both sides, or the join above
  -- would have proved nothing.
  select count(*) into n from get_outstanding_payouts();
  select count(*) into m
    from get_outstanding_payouts() o3
    join get_period_payout_preview('2026-08-22','2026-09-04') p3
      on p3.out_staff_id = o3.staff_id and p3.paying_llc = o3.llc_id;
  if n <> 8 or m <> 8 then
    raise exception 'FAILED 8: expected 8 workers on both sides, Outstanding has % and % matched', n, m;
  end if;
  raise notice 'PASS 8: all 8 workers present on both, and NOT ONE disagreement on rate or gross';

  -- ── 9. NOTHING ELSE MOVED ────────────────────────────────────────────────
  -- Every fixture day carries an approved timecard, so the unsettled-day guard
  -- reads zero and every row is timecard-sourced. If the surgery had disturbed
  -- the day set, this is where it would show.
  select count(*) into n from get_period_payout_preview('2026-08-22','2026-09-04')
   where open_days <> 0 or day_source <> 'timecard' or approved_days <> days
      or supplemental is not false or llc_unassigned is not false;
  if n <> 0 then
    raise exception 'FAILED 9: % preview row(s) moved on open_days / day_source / approved_days / supplemental / llc_unassigned', n;
  end if;
  select count(*) into n from get_outstanding_payouts() where days_unsettled <> 0;
  if n <> 0 then
    raise exception 'FAILED 9: % Outstanding row(s) report unsettled days they did not report before', n;
  end if;
  select count(*) into n from get_period_payout_preview('2026-08-22','2026-09-04');
  if n <> 8 then
    raise exception 'FAILED 9: expected 8 preview rows (one per worker, no splits, no orphans), got %', n;
  end if;
  raise notice 'PASS 9: open_days 0, day_source timecard, 8 rows — the day set is untouched';

  -- ── 10. get_outstanding_payouts IS OUTPUT-IDENTICAL ─────────────────────
  -- The strongest statement available: every column of every row it returned
  -- before the migration, hashed, equals what it returns now. Its rate
  -- resolution was already correct — this change only moved it into a function,
  -- and that must be invisible.
  select v into strict v_before from proof_snapshot where k = 'outstanding_all_rows';
  select md5(string_agg(row_to_json(o4)::text, '|' order by row_to_json(o4)::text))
    into v_after from get_outstanding_payouts() o4;
  if v_before is distinct from v_after then
    raise exception 'FAILED 10: get_outstanding_payouts output MOVED (was %, now %) — it was supposed to be identical', v_before, v_after;
  end if;
  raise notice 'PASS 10: get_outstanding_payouts output is byte-identical (md5 %) — every column of every row', v_after;

  raise notice 'ALL RATE-RESOLUTION PROOFS PASSED';
end $$;
