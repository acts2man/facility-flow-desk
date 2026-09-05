-- ============================================================================
-- A scheduled day with no signed time report pays zero.
--
-- SHIPS DARK. The rule is behind app_config.payout_require_approved_timecard,
-- which does not exist yet and therefore reads OFF. With it off the dollars
-- this function returns are, by construction, byte-identical to what it
-- returned before this migration. See "THE FLAG" below for the proof.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────
-- The preview's day set is a union of two branches:
--
--     tc     approved, regular, non-time-off timecards in the period
--     sched  schedule_assignment rows with NO timecard AT ALL behind them
--
-- The second branch is the schedule board acting as a pay record. Nobody
-- confirmed the person was there; the board said they would be, so they get
-- paid. Measured read-only against production on 2026-09-05 for 08/22–09/04:
-- 481 day-rows came from an approved report and 41 came purely off the board,
-- worth $7,100.00. An inaccurate board does not raise an error here. It
-- produces a wrong payment, silently.
--
-- The sharper half is the case in BETWEEN. `sched` requires that no timecard
-- exists at all, so a timecard that DOES exist but is not approved — pending,
-- or rejected and never resubmitted — is excluded from `tc` AND switches off
-- the schedule fallback. The day is in neither branch. It pays ZERO, with no
-- row, no badge and no warning anywhere. 8 such day-rows sat in the 08/22–09/04
-- period on the day this was written. A worker can lose a day's pay and the
-- only trace is a number on a screen being smaller than it should be.
--
-- ── WHAT THIS DOES ──────────────────────────────────────────────────────────
-- Counts the two failure modes apart, on every row, always — and lets the flag
-- decide whether the first one still pays:
--
--     approved_days      days behind an approved time report
--     unconfirmed_days   scheduled, NO report at all  (the `sched` set exactly)
--     unapproved_days    a report EXISTS, pending or rejected
--
-- unconfirmed_days is defined with the same predicate as `sched`, not a
-- lookalike one, so "days the flag would stop paying" and "days reported as
-- unconfirmed" are the same set by construction rather than by agreement.
--
-- ── THE FLAG ────────────────────────────────────────────────────────────────
--     app_config.payout_require_approved_timecard   'on' | 'off'   default OFF
--
-- Absent, unreadable or anything other than an affirmative reads OFF, so the
-- fail-safe is today's behaviour rather than an unannounced payroll cut.
--
-- The flag is applied as a WEIGHT on the day row, never as a filter on the day
-- SET:
--
--     alldays := tc rows      weight 1
--             ∪  sched rows   weight (0 when the rule is on, else 1)
--
-- and `days` becomes count(*) FILTER (WHERE weight = 1). That distinction is
-- the whole safety argument:
--
--   * With the rule OFF every weight is 1, so `count(*) filter (where paid=1)`
--     is `count(*)` and every downstream number — gross, net, day_source,
--     ranked, primary_row, the loan and adjustment attachment, the supplemental
--     complement — is arithmetically the same expression it was before.
--   * With the rule ON the schedule rows are still THERE, just worth nothing.
--     Which (worker, LLC) GROUPS exist is therefore identical in both modes, so
--     turning the flag on cannot make a worker disappear from the screen, and
--     cannot move a loan or an adjustment onto a different company by changing
--     which rows `primary_row` and supp_src's `not exists` can see.
--
-- Filtering the rows out instead would have done both of those things.
--
-- ── THE THIRD BRANCH: WORKERS THIS FUNCTION CANNOT SEE ──────────────────────
-- The union above still cannot produce a row for somebody whose every day in
-- the period is an UNAPPROVED report: not in `tc` (not approved), not in
-- `sched` (a timecard exists). They have no row today and the weight trick does
-- not give them one, because there is no day row to weight.
--
-- They get a row of their own — worker, company, the homes and dates, 0 days,
-- and ZERO in every money column. Zero money is not a nicety: it is what makes
-- this branch safe. It cannot move a total, and it does not touch `ranked`,
-- `primary_row`, `ln`, `adj` or `supp`, so it cannot move an attachment either.
-- It exists so that "this person is being paid nothing" is something the screen
-- SAYS rather than something the reader has to notice.
--
-- ── WHAT IS DELIBERATELY UNTOUCHED ──────────────────────────────────────────
--   * The SUPPLEMENTAL branch, verbatim. A supplemental line is an adjustment
--     with no days behind it; it carries 0 approved, 0 unconfirmed and 0
--     unapproved days and none of this reaches it.
--   * open_days / open_dates. They answer a different question — a scheduled
--     day ALREADY PAST with no approved or paid timecard at that facility — and
--     the Confirmed badge and the Payments screen both read them.
--   * Every existing output column: same name, same type, same POSITION. The
--     six new ones are appended after adjustment_lines.
--   * generate_disbursement_batch, which builds a payout run from approved
--     timecards only and never reads this function. The run already pays what
--     this flag makes the preview say.
--
-- Approval rules, the resubmit flow, timesheet links, the dispatch queue, the
-- issuer, billing and staff loans are all out of scope and are not referenced.
-- ============================================================================

-- The flag itself. Seeded OFF, explicitly, so the row is visible in app_config
-- and can be flipped without anybody having to know the key by heart.
INSERT INTO app_config (key, value)
VALUES ('payout_require_approved_timecard', 'off')
ON CONFLICT (key) DO NOTHING;

-- CREATE OR REPLACE cannot change a function's return type, and the return type
-- gains six columns. Drop by exact signature and recreate.
DROP FUNCTION IF EXISTS public.get_period_payout_preview(date, date);

CREATE FUNCTION public.get_period_payout_preview(
  p_start date DEFAULT NULL,
  p_end   date DEFAULT NULL
)
RETURNS TABLE(
  -- ── EXISTING COLUMNS — name, type and POSITION are load-bearing ──────────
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
  supplemental      boolean,
  supplemental_note text,
  adjustment_lines  jsonb,
  -- ── APPENDED ─────────────────────────────────────────────────────────────
  approved_days     bigint,
  unconfirmed_days  int,
  unconfirmed_lines jsonb,
  unapproved_days   int,
  unapproved_lines  jsonb,
  require_approved  boolean
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
declare
  s date;
  e date;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  -- The rule, read once. Anything that is not an affirmative — the row absent,
  -- a blank, a typo, RLS hiding it — is OFF, which is today's behaviour.
  v_require boolean := coalesce(
    (select lower(btrim(c.value)) in ('on','true','enforce','1','yes')
       from app_config c
      where c.key = 'payout_require_approved_timecard'),
    false);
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
  -- The flag is a WEIGHT, never a filter. Both branches keep every row they had;
  -- a schedule row is simply worth 0 days when the rule is on. Group membership
  -- is therefore identical in both modes — see the header.
  alldays as (
    select sid, fid, wd, 'timecard'::text src, 1 as paid from tc
    union all select sid, fid, wd, 'schedule'::text src,
                     case when v_require then 0 else 1 end from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src, a.paid,
           st.pay_rate as r, st.payment_method as pm
    from alldays a
    join staff st on st.id = a.sid
    join facility f on f.id = a.fid
  ),
  agg as (
    select b.sid, b.w, b.ak, b.pl, b.pm, b.r,
           string_agg(distinct b.loc, ', ') loc,
           count(*) filter (where b.paid = 1) d,
           -- Days behind an approved report. Counted straight off the `tc`
           -- branch, never derived as `days - unconfirmed`: the moment those
           -- two are subtracted, a discrepancy between them stops being
           -- visible and starts being absorbed.
           count(*) filter (where b.src = 'timecard') ad,
           -- Sourced off the days that COUNT. With the rule off every row is
           -- paid, so the first branch is unreachable and the remaining three
           -- are the original expression, unchanged. With the rule on, a row
           -- left with no paid days is a projection and says so.
           case when count(*) filter (where b.paid = 1) = 0 then 'schedule'
                when count(*) filter (where b.paid = 1 and b.src='timecard') = count(*) filter (where b.paid = 1) then 'timecard'
                when count(*) filter (where b.paid = 1 and b.src='schedule') = count(*) filter (where b.paid = 1) then 'schedule'
                else 'mixed' end as src
    from base b group by b.sid, b.w, b.ak, b.pl, b.pm, b.r
  ),
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),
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

  -- ── UNCONFIRMED: scheduled, no time report AT ALL ────────────────────────
  -- Same predicate as `sched`, plus the same staff/facility joins `base` makes,
  -- so this is exactly the set of day-rows the flag stops paying — including
  -- the duplicates a split shift produces, because those are paid twice today.
  unconf_src as (
    select sa.staff_id usid,
           coalesce(st4.payout_llc_override, f4.llc_id) as upl,
           f4.name uhome,
           sa.service_date ud
    from schedule_assignment sa
    join facility f4 on f4.id = sa.facility_id
    join staff st4 on st4.id = sa.staff_id
    where sa.service_date between s and e
      and not exists (select 1 from timecard t4
                      where t4.staff_id = sa.staff_id and t4.work_date = sa.service_date)
  ),
  -- The COUNT is over the raw rows (that is the money); the LINES are over the
  -- distinct (day, home) pairs, because naming the same shift twice in a
  -- tooltip helps nobody.
  unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x),
  unconf as (
    select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl
  ),
  unconf_l as (
    select d.usid, d.upl,
           jsonb_agg(jsonb_build_object('date', d.ud, 'home', d.uhome)
                     order by d.ud, d.uhome) lines
    from unconf_day d group by d.usid, d.upl
  ),

  -- ── UNAPPROVED: a time report EXISTS and is pending or rejected ──────────
  -- Driven off the timecard, not the schedule board: a report filed for a day
  -- nobody scheduled is stuck in exactly the same way, and the board would not
  -- show it. Restricted to what WOULD have been a paid day had it been
  -- approved — regular, not time off — so the three counts read against each
  -- other honestly.
  unappr_src as (
    select t5.id utid,
           t5.staff_id nsid,
           coalesce(st5.payout_llc_override, f5.llc_id) as npl,
           f5.name nhome,
           t5.work_date nd,
           t5.status nstat
    from timecard t5
    join facility f5 on f5.id = t5.facility_id
    join staff st5 on st5.id = t5.staff_id
    where t5.work_date between s and e
      and t5.status in ('pending','rejected')
      and coalesce(t5.is_time_off,false) = false
      and coalesce(t5.pay_code,'regular') = 'regular'
  ),
  unappr as (
    select x.nsid, x.npl, count(*)::int n,
           jsonb_agg(jsonb_build_object('date', x.nd, 'home', x.nhome, 'status', x.nstat)
                     order by x.nd, x.nhome) lines
    from unappr_src x group by x.nsid, x.npl
  ),

  -- ── The (worker, company) pairs with NOTHING to attach a count to ────────
  -- Every day of theirs is an unapproved report, so they are in neither branch
  -- of the union and have no row at all. Zero in every money column: this
  -- branch reports, it never pays. Unconfirmed pairs are included for
  -- completeness but cannot arise — a `sched` day always produces a `ranked`
  -- row, at weight 0 or 1.
  orphan as (
    select p.psid, p.ppl from (
      select u.usid psid, u.upl ppl from unconf u
      union select a.nsid, a.npl from unappr a
    ) p
    where p.ppl is not null
      and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)
  ),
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
         coalesce(adj.lines, '[]'::jsonb),
         r.ad,
         coalesce(uc.n, 0),
         coalesce(ucl.lines, '[]'::jsonb),
         coalesce(un.n, 0),
         coalesce(un.lines, '[]'::jsonb),
         v_require
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl
  left join unconf   uc  on uc.usid  = r.sid and uc.upl  = r.pl
  left join unconf_l ucl on ucl.usid = r.sid and ucl.upl = r.pl
  left join unappr   un  on un.nsid  = r.sid and un.npl  = r.pl

  union all

  -- The report-only row. Zero money, so it cannot move a subtotal; it exists so
  -- a worker being paid nothing is stated rather than merely absent.
  select o.psid,
         st6.first_name || ' ' || st6.last_name,
         nullif(array_to_string(st6.aka_names, ', '), ''),
         o.ppl,
         null::text,
         0::bigint,
         null::numeric,
         0::numeric,
         0::numeric,
         0::numeric,
         0::numeric,
         st6.payment_method,
         false,
         null::text,
         false,
         0,
         null::date[],
         false,
         null::text,
         '[]'::jsonb,
         0::bigint,
         coalesce(uc2.n, 0),
         coalesce(ucl2.lines, '[]'::jsonb),
         coalesce(un2.n, 0),
         coalesce(un2.lines, '[]'::jsonb),
         v_require
  from orphan o
  join staff st6 on st6.id = o.psid
  left join unconf   uc2  on uc2.usid  = o.psid and uc2.upl  = o.ppl
  left join unconf_l ucl2 on ucl2.usid = o.psid and ucl2.upl = o.ppl
  left join unappr   un2  on un2.nsid  = o.psid and un2.npl  = o.ppl

  union all

  -- The SUPPLEMENTAL branch, unchanged. A supplemental line is money with no
  -- days behind it; all three day counts are zero and none of this reaches it.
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
           then 'Unapplied from the ' || to_char(x.ps, 'MM/DD') || '-' || to_char(x.pe, 'MM/DD/YYYY')
                || ' pay period. Not carried by this run - pay it as its own transaction.'
           else 'Unapplied from ' || x.nper || ' earlier pay periods, ' || to_char(x.ps, 'MM/DD/YYYY')
                || ' onward. Not carried by this run - pay it as its own transaction.'
         end,
         x.lines,
         0::bigint,
         0,
         '[]'::jsonb,
         0,
         '[]'::jsonb,
         v_require
  from supp x
  join staff st3 on st3.id = x.asid

  order by 2, 4, 18;
end $function$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. '
  'DAY CONFIRMATION: approved_days counts days behind an approved time report, '
  'unconfirmed_days counts scheduled days with NO report at all, and '
  'unapproved_days counts time reports that exist but are pending or rejected — '
  'each with lines naming the home and the date. '
  'app_config.payout_require_approved_timecard (default off) decides whether an '
  'unconfirmed day still pays: OFF is the historical behaviour, where the '
  'schedule board acts as the pay record; ON gives it zero days and zero '
  'dollars. The flag is returned as require_approved so a screen never has to '
  'read it separately and disagree. day_source, open_days and open_dates are '
  'unchanged. SUPPLEMENTAL rows — an unapplied adjustment from an earlier '
  'period, or for a worker with no days — carry zero in all three day counts. '
  'A row with 0 days and 0 in every money column is a worker whose whole period '
  'is unapproved reports: it reports, it never pays.';

-- The DROP above took the ACL with it. Restore exactly what was there.
GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
