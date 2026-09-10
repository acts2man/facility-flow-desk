-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- The unsettled-day guard gets ONE definition, and it reads timecards too.
--
-- ── THE HOUSE RULE ──────────────────────────────────────────────────────────
-- Nobody is payable until every scheduled day of theirs at that company in
-- that period is settled. get_outstanding_payouts carries it as days_unsettled
-- (the Payments screen's "Not ready" chip, which disables Record payment) and
-- get_period_payout_preview carries it as open_days (the Confirmed badge and
-- the payout run's shortfall).
--
-- ── THE REPORT, AND WHAT THE DATABASE ACTUALLY SAYS ─────────────────────────
-- Reported: Jone Tunidau, 08/22–09/04, #11 Loving Legacy Senior Care II, with
-- 08/27 and 08/28 both carrying a timecard still at 'pending', read as Ready
-- and was paid; Rupeni Nakauciri, 08/22 and 08/31 with no timecard at all, was
-- blocked. The suspicion was that a pending row was passing the NOT EXISTS.
--
-- It was not. The live NOT EXISTS is
--
--     not exists (select 1 from timecard t
--                  where t.staff_id = sa.staff_id and t.facility_id = sa.facility_id
--                    and t.work_date = sa.service_date and t.status in ('approved','paid'))
--
-- and run against the live rows it returns days_unsettled = 2 for Jone
-- (08/27, 08/28 — the pending cards) and 2 for Rupeni (08/22, 08/31). The
-- keys match (same staff, same home, same date); the statuses are exactly
-- 'pending'. Both were nevertheless paid, 29 seconds apart on 09/09 at 18:52
-- and 18:53 PT, on the same auto-suggested check reference, with source
-- payments_ui. The record_contractor_payment RPC has no unsettled-day check of
-- its own, and two of the screens that open the same Record payment dialog —
-- the payout preview's per-row button (disabled only for a missing rate) and
-- the staff profile's button (never disabled) — never read days_unsettled or
-- open_days at all. The guard held in SQL; the payment did not go through the
-- one screen that enforces it. That gap is in the UI and the RPC and is
-- deliberately NOT patched here (the RPC is out of scope for this change).
--
-- Live timecard.status values on 2026-09-10: paid (2658), approved (173),
-- pending (6). The CHECK constraint also allows 'rejected'. Sides:
--   approved, paid          → settled
--   pending, rejected, NULL → unsettled (a rejected card reopens the caregiver's
--                              timesheet link for resubmission — it is open work)
--
-- ── WHAT DOES CHANGE ────────────────────────────────────────────────────────
-- 1. One definition. The two functions carried the same predicate as two
--    copies, kept in step by a comment. public.payout_unsettled_days(start,
--    end) now owns it; both functions read from it, so they cannot disagree
--    about the same worker.
--
-- 2. A timecard leg. The old test was driven by schedule rows only: it could
--    see a scheduled day with no card, or with a card that was not accepted,
--    but a card that is neither approved nor paid on a day with NO live
--    schedule row was invisible — the shift row removed after the fact (the
--    audit log shows shift_removed is routine), cancelled, or never created
--    for an admin-entered day. Such a card is exactly "money that later turns
--    up on a timecard", which is what the rule exists to stop. It now counts.
--    Zero such cards exist live today, so no current row changes its answer.
--
-- The preview keeps its "already passed" rule for scheduled days (a shift that
-- has not started yet is not overdue) and get_outstanding_payouts keeps
-- counting the whole period (a period is not payable until it is over) — both
-- as before. An open timecard counts in both, whatever its date.
--
-- No table changes. Signatures and return types are unchanged, so both
-- functions are CREATE OR REPLACEd in place and keep their ACLs; the grants
-- are restated anyway so the intent is on the page.
--
-- Proof: scripts/verify-payout-unsettled-sql.sh loads the two functions
-- verbatim from production (checksummed), shows the three-shape regression
-- already reads 2 on that text, applies this migration, and re-runs it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. payout_unsettled_days — the one definition of "not settled"
-- ---------------------------------------------------------------------------
-- One row per (worker, paying LLC, home, date) in [p_start, p_end] that is
-- not settled. Settled means an approved or paid timecard stands behind the
-- day at that home; anything else — no card, or a card in any other status —
-- is not. The paying LLC is the same expression every payout function uses:
-- the worker's override, else the home's LLC.
--
--   scheduled      a non-cancelled schedule row exists for the day
--   open_timecard  a timecard exists for the day that is neither approved
--                  nor paid
--
-- SECURITY INVOKER, no search_path override, tables schema-qualified: called
-- from the SECURITY DEFINER get_outstanding_payouts it runs as the definer,
-- called from the invoker-rights preview it runs as the caller — each exactly
-- as the inline copy it replaces did.
CREATE OR REPLACE FUNCTION public.payout_unsettled_days(p_start date, p_end date)
RETURNS TABLE (
  staff_id      uuid,
  llc_id        text,
  facility_id   uuid,
  service_date  date,
  scheduled     boolean,
  open_timecard boolean
)
LANGUAGE sql STABLE
AS $function$
WITH days AS (
  -- A scheduled shift with no approved/paid timecard behind it.
  SELECT sa.staff_id, sa.facility_id, sa.service_date,
         true AS scheduled, false AS open_timecard
    FROM public.schedule_assignment sa
   WHERE sa.staff_id IS NOT NULL
     AND sa.facility_id IS NOT NULL
     AND sa.service_date BETWEEN p_start AND p_end
     AND sa.status <> 'cancelled'
     AND NOT EXISTS (
           SELECT 1 FROM public.timecard t
            WHERE t.staff_id = sa.staff_id
              AND t.facility_id = sa.facility_id
              AND t.work_date = sa.service_date
              AND t.status IN ('approved','paid'))
  UNION ALL
  -- A timecard that exists and is neither approved nor paid, schedule row or
  -- not. COALESCE so a NULL status lands on the unsettled side.
  SELECT t.staff_id, t.facility_id, t.work_date,
         false AS scheduled, true AS open_timecard
    FROM public.timecard t
   WHERE t.staff_id IS NOT NULL
     AND t.facility_id IS NOT NULL
     AND t.work_date BETWEEN p_start AND p_end
     AND COALESCE(t.status, '') NOT IN ('approved','paid')
)
SELECT d.staff_id,
       COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
       d.facility_id,
       d.service_date,
       bool_or(d.scheduled)     AS scheduled,
       bool_or(d.open_timecard) AS open_timecard
  FROM days d
  JOIN public.facility f ON f.id  = d.facility_id
  JOIN public.staff st   ON st.id = d.staff_id
 GROUP BY d.staff_id, COALESCE(st.payout_llc_override, f.llc_id),
          d.facility_id, d.service_date;
$function$;

COMMENT ON FUNCTION public.payout_unsettled_days(date, date) IS
  'The one definition of an unsettled day, read by get_outstanding_payouts '
  '(days_unsettled) and get_period_payout_preview (open_days) so the two can '
  'never disagree. One row per (worker, paying LLC, home, date) in the range '
  'that is scheduled with no approved/paid timecard behind it, or that has a '
  'timecard in any status other than approved or paid — schedule row or not.';

-- Callable by everyone the two readers are callable by, or the preview would
-- fail for a caller the preview itself admits.
REVOKE EXECUTE ON FUNCTION public.payout_unsettled_days(date, date) FROM public;
GRANT EXECUTE ON FUNCTION public.payout_unsettled_days(date, date) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. get_outstanding_payouts — reads the shared definition
-- ---------------------------------------------------------------------------
-- The body is the live text, verbatim, with only the `unsettled` CTE replaced.
-- ⚠️ RATE RESOLUTION — READ BEFORE EDITING: staff_role_assignment has
-- duplicate active rows; the rate is aggregated to one row per (staff, home)
-- in rate_at_home BEFORE anything joins to it. Do not inline that join.

CREATE OR REPLACE FUNCTION public.get_outstanding_payouts(p_llc_id text DEFAULT NULL::text, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days numeric, rate numeric, gross numeric, unapplied_adjustments numeric, open_loan_installment numeric, est_net numeric, payment_method text, ach_status text, days_unsettled integer, worked_at text, unsettled_dates date[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH periods AS (
  SELECT pp.period_start, pp.period_end
    FROM pay_period pp
   WHERE pp.period_start >= DATE '2026-06-27'
     AND pp.period_start <= (now() AT TIME ZONE 'America/Los_Angeles')::date
),
rate_at_home AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM staff_role_assignment sra
   WHERE sra.status = 'active'
   GROUP BY sra.staff_id, sra.facility_id
),
tc AS (
  SELECT t.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         t.pay_days,
         COALESCE(NULLIF(btrim(f.display_name), ''), f.name) AS home,
         COALESCE(r.pay_rate, st.pay_rate) AS eff_rate
    FROM timecard t
    JOIN facility f  ON f.id  = t.facility_id
    JOIN staff st    ON st.id = t.staff_id
    JOIN periods p   ON t.work_date BETWEEN p.period_start AND p.period_end
    LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id
   WHERE t.status = 'approved'
     AND COALESCE(t.is_time_off, false) = false
     AND COALESCE(t.pay_code, 'regular') = 'regular'
),
earned AS (
  SELECT tc.staff_id, tc.llc_id, tc.period_start, tc.period_end,
         SUM(tc.pay_days)                                  AS days,
         SUM(tc.pay_days * tc.eff_rate)                    AS gross,
         count(DISTINCT tc.eff_rate)                       AS rate_variants,
         min(tc.eff_rate)                                  AS one_rate,
         string_agg(DISTINCT tc.home, ', ' ORDER BY tc.home) AS worked_at
    FROM tc
   GROUP BY tc.staff_id, tc.llc_id, tc.period_start, tc.period_end
),
adj AS (
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end,
         SUM(CASE WHEN a.adjustment_type = 'deduction'
                  THEN -abs(a.amount) ELSE abs(a.amount) END) AS amt
    FROM staff_payroll_adjustment a
    JOIN periods p ON p.period_start = a.period_start AND p.period_end = a.period_end
   WHERE NOT a.applied
   GROUP BY a.staff_id, a.llc_id, a.period_start, a.period_end
),
base AS (
  SELECT e.staff_id, e.llc_id, e.period_start, e.period_end FROM earned e
  UNION
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end FROM adj a
),
primary_llc AS (
  SELECT DISTINCT ON (b.staff_id, b.period_start)
         b.staff_id, b.period_start, b.period_end, b.llc_id
    FROM base b
    LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                      AND e.period_start = b.period_start
   ORDER BY b.staff_id, b.period_start, COALESCE(e.days, 0) DESC, b.llc_id
),
loan_open AS (
  SELECT l.id AS loan_id, l.staff_id, l.llc_id AS lending_llc,
         p.period_start, p.period_end, l.installment_amount
    FROM staff_loan l
    CROSS JOIN periods p
   WHERE l.status = 'active'
     AND l.balance_remaining > 0
     AND NOT EXISTS (SELECT 1 FROM staff_loan_installment i
                      WHERE i.loan_id = l.id
                        AND i.period_start = p.period_start
                        AND i.period_end = p.period_end)
),
loan AS (
  SELECT x.staff_id,
         COALESCE(m.llc_id, pr.llc_id) AS llc_id,
         x.period_start, x.period_end,
         SUM(x.installment_amount) AS amt
    FROM loan_open x
    LEFT JOIN base m        ON m.staff_id = x.staff_id AND m.llc_id = x.lending_llc
                           AND m.period_start = x.period_start
    LEFT JOIN primary_llc pr ON pr.staff_id = x.staff_id AND pr.period_start = x.period_start
   WHERE COALESCE(m.llc_id, pr.llc_id) IS NOT NULL
   GROUP BY x.staff_id, COALESCE(m.llc_id, pr.llc_id), x.period_start, x.period_end
),
-- THE "DO NOT PAY YET" SIGNAL. One definition, shared with
-- get_period_payout_preview: public.payout_unsettled_days. A day is unsettled
-- when it is scheduled with no approved/paid timecard behind it, OR when a
-- timecard exists for it that is neither approved nor paid -- whether or not a
-- schedule row still stands behind that card. Counted per (home, date) so a
-- two-slot day is one day. Not limited to days already passed: a period is not
-- payable until it is over.
unsettled AS (
  SELECT u.staff_id, u.llc_id, p.period_start, p.period_end,
         count(DISTINCT (u.facility_id, u.service_date))::int AS n,
         array_agg(DISTINCT u.service_date ORDER BY u.service_date) AS dates
    FROM periods p
    CROSS JOIN LATERAL public.payout_unsettled_days(p.period_start, p.period_end) u
   GROUP BY u.staff_id, u.llc_id, p.period_start, p.period_end
)
SELECT b.staff_id,
       btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS worker,
       b.llc_id,
       public.payout_llc_label(b.llc_id) AS llc_name,
       b.period_start,
       b.period_end,
       COALESCE(e.days, 0) AS days,
       CASE WHEN e.rate_variants = 1 THEN e.one_rate
            WHEN COALESCE(e.days, 0) > 0 THEN round(e.gross / e.days, 2) END AS rate,
       COALESCE(e.gross, 0) AS gross,
       COALESCE(a.amt, 0) AS unapplied_adjustments,
       COALESCE(l.amt, 0) AS open_loan_installment,
       COALESCE(e.gross, 0) + COALESCE(a.amt, 0) - COALESCE(l.amt, 0) AS est_net,
       st.payment_method,
       ach.status AS ach_status,
       COALESCE(u.n, 0) AS days_unsettled,
       e.worked_at,
       u.dates AS unsettled_dates
  FROM base b
  JOIN staff st ON st.id = b.staff_id
  LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                    AND e.period_start = b.period_start
  LEFT JOIN adj a    ON a.staff_id = b.staff_id AND a.llc_id = b.llc_id
                    AND a.period_start = b.period_start
  LEFT JOIN loan l   ON l.staff_id = b.staff_id AND l.llc_id = b.llc_id
                    AND l.period_start = b.period_start
  LEFT JOIN unsettled u ON u.staff_id = b.staff_id AND u.llc_id = b.llc_id
                       AND u.period_start = b.period_start
  LEFT JOIN staff_llc_ach_enrollment ach ON ach.staff_id = b.staff_id
                                        AND ach.llc_id = b.llc_id
 WHERE (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)
   AND (p_staff_id IS NULL OR b.staff_id = p_staff_id)
 ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;
$function$;

COMMENT ON FUNCTION public.get_outstanding_payouts(text, uuid) IS
  'Everything still owed to contractors, ALL-TIME rather than for one period: '
  'every (worker, paying LLC, pay period) back to 2026-06-27 with approved '
  'unpaid timecards or unapplied adjustments. days_unsettled is the do-not-pay-'
  'yet signal, read from payout_unsettled_days: scheduled days at that company '
  'in that period with no approved/paid timecard behind them, plus any timecard '
  'there that is neither approved nor paid. The pay rate is aggregated to one '
  'row per (staff, facility) BEFORE it is joined: staff_role_assignment has '
  'duplicate active rows and joining it directly fans out the day count. '
  'worked_at and unsettled_dates are appended after the columns the screen '
  'reads by name.';

REVOKE EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. get_period_payout_preview — reads the shared definition
-- ---------------------------------------------------------------------------
-- The body is the live text, verbatim, with only the `open_src` CTE replaced.
-- Day counting, day_source, loans, adjustments and the supplemental branch are
-- untouched, and so is every output column's name, type and position.

CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text, llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, supplemental_note text, adjustment_lines jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),
  ln_src as (
    select l.id lid, l.staff_id lsid, l.llc_id lllc,
           least(l.installment_amount, l.balance_remaining) amt
    from staff_loan l
    where l.status='active'
      and l.balance_remaining > 0
      and (l.first_period_start is null or l.first_period_start <= s)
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
  -- OPEN DAYS. The same definition get_outstanding_payouts counts
  -- days_unsettled from: public.payout_unsettled_days. A scheduled day only
  -- becomes open once it has passed (a shift that has not started yet is not
  -- overdue); a timecard that exists and is neither approved nor paid is open
  -- from the moment it exists, whatever its date.
  open_src as (
    select u.staff_id osid, u.llc_id opl, u.facility_id ofid, u.service_date od
    from public.payout_unsettled_days(s, e) u
    where u.open_timecard or u.service_date < v_today
  ),
  open_agg as (
    select x.osid, x.opl,
           count(distinct (x.ofid, x.od))::int as n,
           array_agg(distinct x.od order by x.od) as dates
    from open_src x
    group by x.osid, x.opl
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
         coalesce(adj.lines, '[]'::jsonb)
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl

  union all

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
         x.lines
  from supp x
  join staff st3 on st3.id = x.asid

  order by 2, 4, 18;
end $function$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. Day '
  'counting is unchanged: day_source still says whether a day came from an '
  'approved timecard or was projected from the schedule board. open_days / '
  'open_dates are what the Confirmed badge reads, from payout_unsettled_days — '
  'the same definition get_outstanding_payouts uses for days_unsettled, so the '
  'two screens cannot disagree: scheduled days that have already passed with no '
  'approved/paid timecard, plus any timecard neither approved nor paid. '
  'SUPPLEMENTAL rows: an unapplied adjustment this day-driven join cannot carry '
  'gets its own line at its OWN company with 0 days; a payout run cannot pay '
  'those lines, Record payment does, and the applied flag stops both paths '
  'paying it twice. adjustment_lines carries the individual adjustments behind '
  'every row''s total.';

GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
