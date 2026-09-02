-- LLC-correct adjustments and loan installments in the payout preview.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────
-- get_period_payout_preview computed per-worker adjustment and loan totals
-- keyed on staff_id ALONE:
--
--     adj as (select a2.staff_id asid, sum(a2.amount) amt ... group by a2.staff_id)
--     ...
--     case when r.rn=1 then coalesce(adj.amt,0) else 0 end
--
-- rn = 1 is whichever LLC gave that worker the most days in the period. So the
-- whole amount was attached to that LLC no matter which LLC it belonged to.
-- staff_payroll_adjustment.llc_id is populated on all 25 rows and was simply
-- ignored. Loans had no llc_id column at all (added in the migration
-- immediately before this one).
--
-- Result: a Golden Residence bonus was paid out of Vita Bella, and Legacy
-- Senior Care's advance was repaid out of whichever company worked that
-- caregiver most. Wrong per entity, and wrong on the 1099.
--
-- ── THE RULE, STATED ONCE ───────────────────────────────────────────────────
-- Adjustments and loan installments now aggregate on (staff_id, llc_id) and
-- attach to the row for THAT llc.
--
--   1. The money has an llc_id AND the worker has a row at that LLC this
--      period  →  it attaches there. This is the fix.
--   2. The money has NO llc_id (every existing staff_loan)  →  it attaches to
--      the rn = 1 row, exactly as before, and the row is flagged
--      llc_unassigned so the UI can mark it.
--   3. The money has an llc_id but the worker has NO row at that LLC this
--      period  →  it also falls back to rn = 1 and is flagged. This case is not
--      the fix's target, but the alternative is for the amount to VANISH from
--      the payout, and nothing may silently disappear from what a contractor is
--      owed. (generate_disbursement_batch handles the same case by creating an
--      adjustment-only line; the preview has no line to create, so it falls
--      back and says so.)
--
-- llc_unassigned therefore means: "this row is carrying adjustment or loan
-- money that could not be placed at its own LLC." It is not a data error on the
-- row itself.
--
-- Day counting is UNCHANGED. Whether a scheduled-but-unconfirmed day should
-- generate a payout at all is a separate decision and is deliberately not
-- touched here.
--
-- ⚠️ CREATE OR REPLACE cannot change a function's return type, and a changed
-- argument list would make an OVERLOAD rather than a replacement. The old
-- signature is therefore DROPPED explicitly first. Dropping also drops the
-- ACL, so the grant is re-issued at the bottom of this file.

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
  llc_unassigned boolean
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
declare s date; e date;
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
  )
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.r is null), r.src,
         (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false))
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  order by r.w, r.pl;
end $function$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned so the UI '
  'can mark it. Day counting is unchanged: day_source says whether a day came '
  'from an approved timecard or was projected from the schedule board.';

-- The DROP above took the ACL with it. Restore exactly what was there.
GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- get_period_loan_attachment — which LLC each loan installment belongs to
-- ---------------------------------------------------------------------------
-- The payout-run close records a staff_loan_installment row for every loan
-- deducted in the run, and it must record it against the SAME LLC the preview
-- charged. Rather than restate the ranking, this reads the preview's own output
-- and re-derives only the two-line attachment rule from it — so the day
-- counting and the rn = 1 ordering cannot drift between the two.
CREATE OR REPLACE FUNCTION public.get_period_loan_attachment(p_start date, p_end date)
RETURNS TABLE (
  loan_id          uuid,
  staff_id         uuid,
  attached_llc_id  text,
  amount           numeric,
  llc_unassigned   boolean
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  with pv as (
    select v.out_staff_id sid, v.paying_llc pl, v.days d
    from get_period_payout_preview(p_start, p_end) v
  ),
  -- rn = 1: most days, ties broken by LLC code. Same ordering the preview uses.
  primary_row as (
    select distinct on (x.sid) x.sid, x.pl from pv x order by x.sid, x.d desc, x.pl
  ),
  src as (
    select l.id, l.staff_id, l.llc_id, l.installment_amount
    from staff_loan l
    where l.status = 'active'
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = p_start and i.period_end = p_end)
  )
  select x.id, x.staff_id, coalesce(m.pl, p.pl), x.installment_amount,
         (x.llc_id is null or m.pl is null)
  from src x
  left join pv          m on m.sid = x.staff_id and m.pl = x.llc_id
  left join primary_row p on p.sid = x.staff_id
  where coalesce(m.pl, p.pl) is not null;
$$;

COMMENT ON FUNCTION public.get_period_loan_attachment(date, date) IS
  'Per-loan view of what get_period_payout_preview.loan_deduction aggregates: '
  'which LLC each active loan''s installment is charged to for this period, and '
  'whether it got there by fallback. Read by the payout-run close so the '
  'installment it records matches what the preview charged.';

GRANT EXECUTE ON FUNCTION public.get_period_loan_attachment(date, date) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
