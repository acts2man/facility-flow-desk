-- Behavioural proof of the unsettled-day guard AFTER the migration, against a
-- real PostgreSQL server. Run with scripts/verify-payout-unsettled-sql.sh,
-- which loads 01_fixture.sql, the live functions (checksummed), runs
-- 02_before_migration.sql, applies the migration, then runs this.
--
-- It is NOT part of `npm test` and touches nothing outside the throwaway
-- cluster. What it proves:
--
--   1. the requested regression: approved + pending + no-timecard at one home
--      in one period → days_unsettled = 2, the row is not selectable for
--      payment (the Payments screen's isReady is days_unsettled === 0), and
--      the preview's open_days says the same;
--   2. every status lands on the right side: approved/paid settle, pending /
--      rejected / NULL do not;
--   3. the new timecard leg: a pending card whose schedule row is gone or
--      cancelled now counts;
--   4. the two functions agree, row for row, on every worker in the period;
--   5. an open day at another company does not block this company's row;
--   6. the rate fan-out guard still holds (duplicate role rows, 1 day, $160).
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- AFTER: payout_unsettled_days(08/22–09/04) ---' as t;
select s.first_name, u.llc_id, u.service_date, u.scheduled, u.open_timecard
from payout_unsettled_days('2026-08-22','2026-09-04') u join staff s on s.id = u.staff_id
order by 1, 3;

select '--- AFTER: get_outstanding_payouts ---' as t;
select worker, llc_id, period_start, days, rate, gross, days_unsettled, unsettled_dates,
       (days_unsettled = 0) as selectable_for_payment
from get_outstanding_payouts() order by worker, llc_id;

select '--- AFTER: get_period_payout_preview(08/22–09/04) ---' as t;
select worker, paying_llc, days, day_source, open_days, open_dates
from get_period_payout_preview('2026-08-22','2026-09-04') order by worker, paying_llc;

do $$
declare r record; p record; n int;
begin
  -- 1. THE REGRESSION TEST. Jone: approved (settled), pending (unsettled),
  --    none (unsettled) → 2, and not selectable.
  select * into r from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000001');
  if r.days_unsettled <> 2 or r.unsettled_dates <> array['2026-08-27','2026-08-28']::date[] then
    raise exception 'FAILED: Jone expected days_unsettled 2 {08/27,08/28}, got % %', r.days_unsettled, r.unsettled_dates;
  end if;
  if not (r.days_unsettled > 0) then
    raise exception 'FAILED: Jone must not be selectable for payment';
  end if;
  -- 6. rate fan-out guard: two active role rows, still 1 day at $160.
  if r.days <> 1 or r.rate <> 160 or r.gross <> 160 then
    raise exception 'FAILED: Jone expected 1 day @ $160 = $160, got % @ % = %', r.days, r.rate, r.gross;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  if p.open_days <> 2 or p.open_dates <> array['2026-08-27','2026-08-28']::date[] then
    raise exception 'FAILED: Jone preview expected open_days 2 {08/27,08/28}, got % %', p.open_days, p.open_dates;
  end if;
  raise notice 'PASS 1: approved + pending + none → days_unsettled = 2, open_days = 2, not selectable';

  -- 2 + 3. Rupeni: rejected, NULL-status, and the two pending cards with no
  --        live schedule row → 4. Approved 08/23 is settled and owed.
  select * into r from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000002');
  if r.days_unsettled <> 4
     or r.unsettled_dates <> array['2026-08-29','2026-08-30','2026-08-31','2026-09-01']::date[] then
    raise exception 'FAILED: Rupeni expected 4 unsettled {08/29,08/30,08/31,09/01}, got % %', r.days_unsettled, r.unsettled_dates;
  end if;
  if r.days <> 1 then
    raise exception 'FAILED: Rupeni expected 1 approved day owed, got %', r.days;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000002';
  if p.open_days <> 4
     or p.open_dates <> array['2026-08-29','2026-08-30','2026-08-31','2026-09-01']::date[] then
    raise exception 'FAILED: Rupeni preview expected open_days 4, got % %', p.open_days, p.open_dates;
  end if;
  raise notice 'PASS 2: rejected and NULL-status cards are unsettled; approved and paid are settled';
  raise notice 'PASS 3: a pending card with no live schedule row (removed or cancelled) now counts';

  -- 5. Clean: settled at LLC-0009 (selectable); the #6 day is LLC-0007's.
  select * into r from get_outstanding_payouts('LLC-0009', 'aaaaaaaa-0000-4000-8000-000000000003');
  if r.days_unsettled <> 0 or r.unsettled_dates is not null then
    raise exception 'FAILED: Clean at LLC-0009 expected 0 unsettled, got % %', r.days_unsettled, r.unsettled_dates;
  end if;
  select count(*) into n from get_outstanding_payouts('LLC-0007', 'aaaaaaaa-0000-4000-8000-000000000003');
  if n <> 0 then
    raise exception 'FAILED: Clean owes nothing at LLC-0007, expected no row, got %', n;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000003' and paying_llc = 'LLC-0007';
  if p.open_days <> 1 or p.open_dates <> array['2026-08-26']::date[] then
    raise exception 'FAILED: Clean preview at LLC-0007 expected open_days 1 {08/26}, got % %', p.open_days, p.open_dates;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000003' and paying_llc = 'LLC-0009';
  if p.open_days <> 0 then
    raise exception 'FAILED: Clean preview at LLC-0009 expected open_days 0, got %', p.open_days;
  end if;
  raise notice 'PASS 5: an open day at another paying company does not block this company''s row';

  -- 4. The two functions agree on every (worker, company) in the period.
  select count(*) into n
    from get_outstanding_payouts() o
    join get_period_payout_preview('2026-08-22','2026-09-04') pv
      on pv.out_staff_id = o.staff_id and pv.paying_llc = o.llc_id and not pv.supplemental
   where o.period_start = '2026-08-22'
     and (pv.open_days <> o.days_unsettled
          or coalesce(pv.open_dates, '{}') <> coalesce(o.unsettled_dates, '{}'));
  if n <> 0 then
    raise exception 'FAILED: get_outstanding_payouts and get_period_payout_preview disagree on % row(s)', n;
  end if;
  select count(*) into n
    from get_outstanding_payouts() o
    left join get_period_payout_preview('2026-08-22','2026-09-04') pv
      on pv.out_staff_id = o.staff_id and pv.paying_llc = o.llc_id and not pv.supplemental
   where o.period_start = '2026-08-22' and pv.out_staff_id is null;
  if n <> 0 then
    raise exception 'FAILED: % outstanding row(s) have no preview row to compare against', n;
  end if;
  raise notice 'PASS 4: days_unsettled = open_days and unsettled_dates = open_dates for every row';
end $$;

select 'ALL PASSED' as result;
