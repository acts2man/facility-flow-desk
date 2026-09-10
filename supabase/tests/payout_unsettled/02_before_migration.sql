-- What the LIVE functions (00_live_functions.sql, checksummed against
-- production) say about the fixture, BEFORE the migration is applied.
--
-- This is the diagnosis, executed: the reported three-shape case — approved,
-- pending, no timecard, one home, one period — already reads
-- days_unsettled = 2 / open_days = 2 on the text production runs. A pending
-- card was never passing the NOT EXISTS. What the old test could not see is
-- the pair at the bottom: a card that is not approved or paid on a day whose
-- schedule row is gone or cancelled.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- BEFORE: get_outstanding_payouts ---' as t;
select worker, llc_id, period_start, days, gross, days_unsettled, unsettled_dates
from get_outstanding_payouts() order by worker, llc_id;

select '--- BEFORE: get_period_payout_preview(08/22–09/04) ---' as t;
select worker, paying_llc, days, day_source, open_days, open_dates
from get_period_payout_preview('2026-08-22','2026-09-04') order by worker, paying_llc;

do $$
declare r record; p record;
begin
  -- JONE: approved + pending + none → 2 unsettled, on the live text.
  select * into r from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000001');
  if r.days_unsettled <> 2 or r.unsettled_dates <> array['2026-08-27','2026-08-28']::date[] then
    raise exception 'FAILED (live): Jone expected 2 unsettled {08/27,08/28}, got % %', r.days_unsettled, r.unsettled_dates;
  end if;
  if r.days <> 1 or r.gross <> 160 then
    raise exception 'FAILED (live): Jone expected 1 approved day / $160 owed, got % / %', r.days, r.gross;
  end if;
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  if p.open_days <> 2 or p.open_dates <> array['2026-08-27','2026-08-28']::date[] then
    raise exception 'FAILED (live): Jone preview expected open_days 2 {08/27,08/28}, got % %', p.open_days, p.open_dates;
  end if;
  raise notice 'live text: Jone (approved, pending, none) → days_unsettled = 2, open_days = 2. The pending card was already counted.';

  -- RUPENI on the live text: the rejected card and the NULL-status card count
  -- (their schedule rows stand); the pending cards with no live schedule row
  -- do NOT — that is the gap.
  select * into r from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-000000000002');
  if r.days_unsettled <> 2 or r.unsettled_dates <> array['2026-08-29','2026-09-01']::date[] then
    raise exception 'FAILED (live): Rupeni expected 2 unsettled {08/29,09/01} on the old test, got % %', r.days_unsettled, r.unsettled_dates;
  end if;
  raise notice 'live text: Rupeni → 2 unsettled; the pending cards on 08/30 (no schedule row) and 08/31 (cancelled row) are invisible to the old test.';

  -- CLEAN: payable at LLC-0009; the open #6 day belongs to LLC-0007.
  select * into r from get_outstanding_payouts('LLC-0009', 'aaaaaaaa-0000-4000-8000-000000000003');
  if r.days_unsettled <> 0 then
    raise exception 'FAILED (live): Clean at LLC-0009 expected 0 unsettled, got %', r.days_unsettled;
  end if;
end $$;
