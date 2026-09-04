-- ============================================================================
-- What "Confirmed" means on the Payout Preview.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────
-- day_source answers "where did the days on THIS ROW come from?" — 'timecard'
-- when every counted day came from an approved timecard, 'schedule' when every
-- one was projected off the board, 'mixed' otherwise. The screen badges that
-- answer as Confirmed / Projected / Mixed.
--
-- It is the wrong question, in two opposite directions:
--
--   TOO NOISY. A pay period still in flight has days that have not happened
--   yet. Those days are on the schedule board, they cannot possibly have a
--   timecard, and they drag almost every row to 'mixed'. 454 of 524 days read
--   Mixed today. A badge that says "unconfirmed" about a shift three days in
--   the future is not telling the operator anything, and a screen that is amber
--   everywhere gets read as amber nowhere.
--
--   TOO QUIET. A day whose timecard exists but is still PENDING (or was
--   rejected) is in neither branch of the union: tc requires status =
--   'approved', and sched requires that no timecard row exists at all. The day
--   is dropped from the count entirely — so a worker with three approved days
--   and two pending ones shows three days and reads "Confirmed". The badge is
--   green precisely when two days are unsettled.
--
-- ── THE FIX ─────────────────────────────────────────────────────────────────
-- open_days counts what is actually open: a day this worker has SCHEDULED at a
-- home paid by this LLC, in this period, that has ALREADY PASSED and has no
-- approved or paid timecard behind it. open_dates names them.
--
-- Already passed is the load-bearing half. A caregiver cannot sign for a shift
-- she has not worked, so a future scheduled day is not "unconfirmed" — it is
-- simply not due. This is the same line /timesheets already draws when it
-- builds its chase list (api.isChaseable: ended, not cancelled, no timecard),
-- so the two screens now agree about what is outstanding.
--
-- Not-approved-or-paid is the other half, and it is what catches the pending
-- timecard the old rule dropped. It is the SAME test get_outstanding_payouts
-- uses for days_unsettled, so the Payments screen's "Not ready" chip and this
-- screen's badge cannot disagree about the same worker.
--
-- ⚠️ day_source IS UNCHANGED — name, position, values and meaning.
-- payout_run_state_machine's get_payout_runs reads it to total unconfirmed days
-- on a run, and redefining it underneath that would silently change a number on
-- another screen. open_days / open_dates are APPENDED after llc_unassigned, the
-- same convention the migration this one supersedes established. The badge
-- logic that consumes them lives in PayoutPreviewPanel.
--
-- Nothing else about this function moves: day COUNTING, the rn = 1 fallback,
-- the adjustment and loan attachment rules and llc_unassigned are all carried
-- over verbatim from 20260902130200.
--
-- ⚠️ CREATE OR REPLACE cannot change a return type, so the function is dropped
-- first. Dropping drops the ACL; the grant is re-issued at the bottom exactly
-- as it was.
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_period_payout_preview(date, date);

CREATE FUNCTION public.get_period_payout_preview(
  p_start date DEFAULT NULL::date,
  p_end   date DEFAULT NULL::date
)
RETURNS TABLE(
  out_staff_id   uuid,
  worker         text,
  aka            text,
  paying_llc     text,
  worked_at      text,
  days           bigint,
  rate           numeric,
  gross          numeric,
  loan_deduction numeric,
  adjustments    numeric,
  net_payout     numeric,
  payment_method text,
  rate_missing   boolean,
  day_source     text,
  -- ADDED. Every column above is unchanged in name, type and order — the
  -- payroll screen reads them positionally in places. New columns go on the end.
  llc_unassigned boolean,
  -- ADDED HERE. Scheduled days at a home paid by this LLC, in this period, that
  -- have already passed and still have no approved or paid timecard. This — not
  -- day_source — is what the Confirmed badge is computed from.
  open_days      int,
  open_dates     date[]
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
-- Pacific, never a UTC slice: between ~4pm PT and midnight a UTC "today" is
-- tomorrow, which would call a shift that has not started yet overdue.
declare s date; e date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if p_start is null then select period_start, period_end into s,e from get_pay_period(); else s:=p_start; e:=p_end; end if;
  return query
  with tc as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd from timecard t
    where t.work_date between s and e
      and coalesce(t.is_time_off,false)=false
      and t.status = 'approved'
      and coalesce(t.pay_code,'regular') = 'regular'
  ),
  sched as (
    select sa.staff_id as sid, sa.facility_id as fid, sa.service_date as wd
    from schedule_assignment sa
    where sa.service_date between s and e
      and not exists (select 1 from timecard t2
                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)
  ),
  alldays as (
    select sid, fid, wd, 'timecard'::text src from tc
    union all select sid, fid, wd, 'schedule'::text src from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src,
           st.pay_rate as r, st.payment_method as pm
    from alldays a
    join staff st on st.id = a.sid
    join facility f on f.id = a.fid
  ),
  agg as (
    select b.sid, b.w, b.ak, b.pl, b.pm, b.r,
           string_agg(distinct b.loc, ', ') loc,
           count(*) d,
           case when count(*) filter (where b.src='timecard') = count(*) then 'timecard'
                when count(*) filter (where b.src='schedule') = count(*) then 'schedule'
                else 'mixed' end as src
    from base b group by b.sid, b.w, b.ak, b.pl, b.pm, b.r
  ),
  -- One row per (worker, paying LLC). rn = 1 is the LLC that gave this worker
  -- the most days — the ONLY thing rn is still used for is the fallback below.
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),

  -- ── LOAN INSTALLMENTS ─────────────────────────────────────────────────────
  -- Unchanged from before: an installment is only offered when this period's
  -- installment has NOT already been taken. (Added 2026-08-12 — previously this
  -- deducted on every run, so a top-up paid after the main payout tried to take
  -- the same installment twice and showed a negative net.)
  --
  -- NEW: it now lands on the LENDING LLC's row instead of rn = 1.
  ln_src as (
    select l.id lid, l.staff_id lsid, l.llc_id lllc, l.installment_amount amt
    from staff_loan l
    where l.status='active'
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = s and i.period_end = e)
  ),
  -- The attachment rule, applied per loan. Mirrored in
  -- get_period_loan_attachment() below, which the payout-run close reads so the
  -- installment it records lands where the preview said it would.
  ln_att as (
    select x.lsid,
           coalesce(m.pl, p.pl) as pl,
           x.amt,
           (x.lllc is null or m.pl is null) as unassigned
    from ln_src x
    left join ranked      m on m.sid = x.lsid and m.pl = x.lllc
    left join primary_row p on p.sid = x.lsid
  ),
  ln as (
    select a.lsid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
    from ln_att a where a.pl is not null group by a.lsid, a.pl
  ),

  -- ── PAYROLL ADJUSTMENTS ───────────────────────────────────────────────────
  -- Aggregated on (staff_id, llc_id) — this is the fix. Deductions are stored
  -- as negative amounts, so a plain sum is still the right signed total.
  adj_src as (
    select a2.staff_id asid, a2.llc_id allc, sum(a2.amount) amt
    from staff_payroll_adjustment a2
    where a2.period_start = s and a2.period_end = e and not a2.applied
    group by a2.staff_id, a2.llc_id
  ),
  adj_att as (
    select x.asid,
           coalesce(m.pl, p.pl) as pl,
           x.amt,
           (x.allc is null or m.pl is null) as unassigned
    from adj_src x
    left join ranked      m on m.sid = x.asid and m.pl = x.allc
    left join primary_row p on p.sid = x.asid
  ),
  adj as (
    select a.asid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
    from adj_att a where a.pl is not null group by a.asid, a.pl
  ),

  -- ── OPEN DAYS ─────────────────────────────────────────────────────────────
  -- Per (worker, paying LLC): scheduled days in this period, at a home this LLC
  -- pays for, that have already passed and are not settled.
  --
  -- Not settled means no timecard OR a timecard that is neither approved nor
  -- paid — the pending one the union above drops on the floor.
  --
  -- Already passed means service_date < today. A shift that has not happened
  -- cannot have a timecard and is not evidence of anything.
  --
  -- Cancelled shifts are excluded: nobody owes a document for work they were
  -- told not to do.
  --
  -- Counted per (home, date) so a two-slot day is one day.
  open_src as (
    select sa.staff_id osid,
           coalesce(st2.payout_llc_override, f2.llc_id) as opl,
           sa.facility_id ofid,
           sa.service_date od
    from schedule_assignment sa
    join facility f2 on f2.id = sa.facility_id
    join staff st2 on st2.id = sa.staff_id
    where sa.service_date between s and e
      and sa.service_date < v_today
      and sa.staff_id is not null
      and sa.status <> 'cancelled'
      and not exists (
        select 1 from timecard t3
         where t3.staff_id = sa.staff_id
           and t3.facility_id = sa.facility_id
           and t3.work_date = sa.service_date
           and t3.status in ('approved','paid'))
  ),
  open_agg as (
    select x.osid, x.opl,
           count(distinct (x.ofid, x.od))::int as n,
           array_agg(distinct x.od order by x.od) as dates
    from open_src x
    group by x.osid, x.opl
  )
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.r is null), r.src,
         (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false)),
         coalesce(og.n, 0),
         og.dates
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl
  order by r.w, r.pl;
end $function$;


COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned so the UI '
  'can mark it. Day counting is unchanged: day_source still says whether a day '
  'came from an approved timecard or was projected from the schedule board, and '
  'get_payout_runs still reads it. open_days / open_dates are what the Confirmed '
  'badge is computed from: scheduled days at a home this LLC pays for, in this '
  'period, that have ALREADY PASSED and have no approved or paid timecard. Same '
  'test get_outstanding_payouts uses for days_unsettled, so the two screens agree.';

-- The DROP above took the ACL with it. Restore exactly what was there.
GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
