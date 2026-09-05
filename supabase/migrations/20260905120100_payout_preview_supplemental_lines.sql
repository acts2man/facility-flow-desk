-- ============================================================================
-- A stranded adjustment gets a line of its own on the payout preview.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────
-- get_period_payout_preview builds from DAYS WORKED and then LEFT JOINs
-- adjustments onto the rows those days produced:
--
--     ranked   := one row per (worker, paying LLC) with days in this period
--     adj      := unapplied adjustments where period_start = s and period_end = e
--     select ... from ranked r left join adj on adj.asid = r.sid and adj.pl = r.pl
--
-- Two kinds of money fall straight through that join and appear NOWHERE:
--
--   1. A worker with an adjustment and NO DAYS in the period. There is no
--      `ranked` row to attach to, `primary_row` is empty, and adj_att's
--      `where a.pl is not null` drops the row on the floor. A Lyft deduction
--      filed for somebody who did not work this fortnight is simply invisible.
--
--   2. An adjustment belonging to an EARLIER period. The join is pinned to
--      period_start = s AND period_end = e, so an adjustment added after a
--      period is settled — the late receipt, the bonus somebody forgot — shows
--      on no preview at all and sits unapplied forever.
--
-- Case 2 is the one the payout run and the preview actually DISAGREE about:
-- generate_disbursement_batch PASS 3 matches `a.period_start <= p_period_end`,
-- so the run DOES roll an older adjustment forward — but only onto an anchor
-- entry the worker already has. No days, no anchor, no payment. The preview
-- never showed it either way.
--
-- ── WHAT WAS ALREADY SOLVED, AND IS NOT REBUILT HERE ────────────────────────
-- get_outstanding_payouts (20260904120000) already surfaces this money on the
-- PAYMENTS screen: its `base` CTE is `earned UNION adj`, so a (worker, company,
-- period) with an adjustment and no days is a row there, with days 0 and
-- est_net = the adjustment. record_contractor_payment then pays it as its own
-- transaction with its own pay date and reference, marks exactly those
-- adjustment ids applied, and writes one contractor_payment row — so the 1099
-- year and the paying entity are already correct on that path. None of that is
-- touched, duplicated or re-derived here.
--
-- What was missing is the PAYOUT PREVIEW — the screen the office actually
-- drafts a fortnight's payroll on. Money that only exists on another tab is
-- money nobody remembers.
--
-- ── THE SUPPLEMENTAL LINE ───────────────────────────────────────────────────
-- One extra row per (worker, LLC) carrying unapplied adjustments this preview's
-- own join cannot consume:
--
--     worker · that adjustment's OWN llc · 0 days · no rate · the amount
--     · supplemental = true · a note naming the period it belongs to
--
-- The set is defined as the exact complement of what the existing join takes,
-- so nothing can be counted twice:
--
--     not applied
--     and period_start <= e                    -- never a pre-staged NEXT period
--     and (period_start < s                    -- an earlier period, or
--          or period_end <> e                  -- an odd window, or
--          or the worker has no row at all)    -- nothing to attach to
--
-- An adjustment with period_start = s, period_end = e and a row somewhere in
-- the period is untouched: adj_att still attaches it, still falls back to
-- rn = 1 when its own LLC has no row, and still sets llc_unassigned. That
-- behaviour is deliberately unchanged — it is what stops an amount vanishing,
-- and re-deciding it is not this migration's job.
--
-- A supplemental line does NOT get paid by a payout run: there is no
-- disbursement_entry for a worker with no days, and PASS 3 has no anchor to
-- fold it into. It pays through Record payment, as an adjustment-only payment
-- with its own date and reference — which is why the note says so out loud, and
-- why the screen passes NO pay period when it opens the dialog from one of
-- these rows. The applied flag is what keeps the two paths from paying it
-- twice: whichever settles it first marks it applied and the other stops
-- offering it.
--
-- ── adjustment_lines ────────────────────────────────────────────────────────
-- Every row — normal or supplemental — now carries the individual adjustments
-- behind its `adjustments` total, each with its service_date. A single signed
-- number cannot be checked by anybody; "Lyft/Uber ride 09/08 −$26.96" can.
--
-- ── WHAT DOES NOT MOVE ──────────────────────────────────────────────────────
-- DAY COUNTING is untouched, schedule-board fallback included. day_source,
-- open_days and open_dates are computed exactly as 20260904120100 computes
-- them. The loan attachment rule, the rn = 1 fallback, llc_unassigned and every
-- existing output column keep their name, type, position and meaning. The three
-- new columns are APPENDED, the convention this function has followed twice.
--
-- Two numbers on OTHER screens do move, and they move because they were wrong:
-- get_payout_runs counts preview_workers and sums preview_net off this
-- function, so an LLC that owes a stranded adjustment now shows one more worker
-- and a larger preview net. That is the money it owes. unconfirmed_days is
-- unaffected — a supplemental line has 0 days, so it contributes 0 to
-- `sum(case when day_source = 'timecard' then 0 else days end)` whatever its
-- (null) day_source.
--
-- ⚠️ CREATE OR REPLACE cannot change a return type, and a changed argument list
-- would make an OVERLOAD rather than a replacement. The function is DROPPED by
-- its exact signature first. Dropping takes the ACL with it; the grant at the
-- bottom restores exactly what was there.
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
  llc_unassigned boolean,
  open_days      int,
  open_dates     date[],
  -- ADDED. Everything above is unchanged in name, type and order — the payroll
  -- screen reads some of it positionally. New columns go on the end.
  --
  -- supplemental      true on a line that exists ONLY because of an unapplied
  --                   adjustment this preview's day-driven join cannot carry.
  --                   0 days, no rate, no gross, no loan.
  -- supplemental_note the sentence naming the period that money belongs to.
  --                   NULL on every ordinary row.
  -- adjustment_lines  the individual adjustments behind `adjustments`, each
  --                   with its service_date. '[]' when there are none.
  supplemental      boolean,
  supplemental_note text,
  adjustment_lines  jsonb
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
  -- Unchanged: an installment is only offered when this period's installment
  -- has NOT already been taken, and it lands on the LENDING LLC's row.
  ln_src as (
    select l.id lid, l.staff_id lsid, l.llc_id lllc, l.installment_amount amt
    from staff_loan l
    where l.status='active'
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = s and i.period_end = e)
  ),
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
  -- Attached on (staff_id, llc_id), falling back to rn = 1 with llc_unassigned
  -- set — unchanged. The only difference from 20260904120100 is that the rows
  -- are carried individually as far as the aggregate instead of being summed up
  -- front, so the detail can be returned alongside the total. Grouping the sum
  -- per (staff, llc) after the join is arithmetically identical to grouping it
  -- before: every row in a group shares one llc_id and therefore one
  -- attachment.
  adj_src as (
    select a2.id aid, a2.staff_id asid, a2.llc_id allc, a2.amount amt,
           a2.adjustment_type atype, a2.description adesc, a2.service_date asvc,
           a2.period_start aps, a2.period_end ape, a2.days_count adays,
           a2.created_at acr
    from staff_payroll_adjustment a2
    where a2.period_start = s and a2.period_end = e and not a2.applied
  ),
  adj_att as (
    select x.aid, x.asid, x.allc, x.amt, x.atype, x.adesc, x.asvc,
           x.aps, x.ape, x.adays, x.acr,
           coalesce(m.pl, p.pl) as pl,
           (x.allc is null or m.pl is null) as unassigned
    from adj_src x
    left join ranked      m on m.sid = x.asid and m.pl = x.allc
    left join primary_row p on p.sid = x.asid
  ),
  adj as (
    select a.asid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned,
           jsonb_agg(jsonb_build_object(
             'id',              a.aid,
             'description',     a.adesc,
             'amount',          a.amt,
             'adjustment_type', a.atype,
             'service_date',    a.asvc,
             'period_start',    a.aps,
             'period_end',      a.ape,
             'days_count',      a.adays,
             'supplemental',    false)
             order by a.asvc nulls last, a.acr) lines
    from adj_att a where a.pl is not null group by a.asid, a.pl
  ),

  -- ── OPEN DAYS ─────────────────────────────────────────────────────────────
  -- Per (worker, paying LLC): scheduled days in this period, at a home this LLC
  -- pays for, that have already passed and are not settled. Unchanged.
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
  ),

  -- ── SUPPLEMENTALS ─────────────────────────────────────────────────────────
  -- Exactly the unapplied adjustments adj_att above does NOT consume. The three
  -- disjuncts are the complement of `period_start = s and period_end = e and a
  -- row exists for this worker`, so no adjustment can be in both sets and none
  -- can be in neither.
  --
  -- period_start <= e keeps a pre-staged NEXT-period adjustment out: that money
  -- is deliberately held back and must not be dragged into this payout.
  supp_src as (
    select a3.id aid, a3.staff_id asid, a3.llc_id allc, a3.amount amt,
           a3.adjustment_type atype, a3.description adesc, a3.service_date asvc,
           a3.period_start aps, a3.period_end ape, a3.days_count adays,
           a3.created_at acr
    from staff_payroll_adjustment a3
    where not a3.applied
      and a3.period_start <= e
      and (a3.period_start < s
           or a3.period_end <> e
           or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id))
  ),
  supp as (
    select x.asid, x.allc,
           sum(x.amt) amt,
           min(x.aps) ps, max(x.ape) pe,
           count(distinct (x.aps, x.ape))::int nper,
           jsonb_agg(jsonb_build_object(
             'id',              x.aid,
             'description',     x.adesc,
             'amount',          x.amt,
             'adjustment_type', x.atype,
             'service_date',    x.asvc,
             'period_start',    x.aps,
             'period_end',      x.ape,
             'days_count',      x.adays,
             'supplemental',    true)
             order by x.aps, x.asvc nulls last, x.acr) lines
    from supp_src x
    group by x.asid, x.allc
  )

  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.r is null), r.src,
         (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false)),
         coalesce(og.n, 0),
         og.dates,
         false,
         null::text,
         coalesce(adj.lines, '[]'::jsonb)
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl

  union all

  -- The supplemental line. Its paying_llc is the adjustment's OWN llc_id, never
  -- a fallback — that is the whole reason it is a line of its own rather than
  -- money attached to whichever company happened to work this person most.
  --
  -- rate_missing is FALSE even though rate is null: there are no days to price,
  -- so "no pay rate set — cannot pay" would be a false alarm on a row that is
  -- perfectly payable. day_source is NULL for the same reason — no days, no
  -- source. get_payout_runs multiplies day_source against days, and days is 0.
  select x.asid,
         st3.first_name || ' ' || st3.last_name,
         nullif(array_to_string(st3.aka_names, ', '), ''),
         x.allc,
         null::text,
         0::bigint,
         null::numeric,
         0::numeric,
         0::numeric,
         x.amt,
         x.amt,
         st3.payment_method,
         false,
         null::text,
         false,
         0,
         null::date[],
         true,
         case when x.nper = 1
           then 'Unapplied from the ' || to_char(x.ps, 'MM/DD') || '–' || to_char(x.pe, 'MM/DD/YYYY')
                || ' pay period. Not carried by this run — pay it as its own transaction.'
           else 'Unapplied from ' || x.nper || ' earlier pay periods, ' || to_char(x.ps, 'MM/DD/YYYY')
                || ' onward. Not carried by this run — pay it as its own transaction.'
         end,
         x.lines
  from supp x
  join staff st3 on st3.id = x.asid

  -- By output position, because a UNION cannot be ordered by a branch's own
  -- aliases: worker, then paying company, then ordinary rows before their
  -- supplementals.
  order by 2, 4, 18;
end $function$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. Day '
  'counting is unchanged: day_source still says whether a day came from an '
  'approved timecard or was projected from the schedule board, and open_days / '
  'open_dates are what the Confirmed badge reads. SUPPLEMENTAL rows are the '
  'addition: an unapplied adjustment this day-driven join cannot carry — one '
  'belonging to an earlier period, or one for a worker with no days at all — '
  'gets its own line at its OWN company with 0 days, and supplemental_note '
  'names the period it came from. A payout run cannot pay those lines (no days, '
  'no entry, no anchor); Record payment does, as an adjustment-only payment with '
  'its own date and reference, and the applied flag stops both paths paying it '
  'twice. adjustment_lines carries the individual adjustments behind every row''s '
  'total, each with its service_date.';

-- The DROP above took the ACL with it. Restore exactly what was there.
GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
