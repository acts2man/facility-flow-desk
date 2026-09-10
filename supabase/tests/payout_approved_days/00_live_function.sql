-- get_period_payout_preview exactly as pg_get_functiondef returned it from the
-- live database (ntkmjjfjlipdqxkykrtw) on 2026-09-10.
--
--   md5    274d425c13ee375548fac4377c10131b
--   length 8230
--
-- RE-CAPTURED. The 2026-09-07 copy (95f5041ea76ef020d7b9c961e19a3ca1, 8362
-- chars) is superseded: 20260910130000_unsettled_day_guard_shared_definition
-- replaced the inline open_src CTE with a call to the shared
-- public.payout_unsettled_days(s, e). That CTE is the ONLY difference between
-- the two — 132 bytes — and none of the migration's eight needles touches it,
-- so all eight still match exactly once.
--
-- This is the text 20260910221710_payout_preview_approved_days_only.sql patches.
-- It is copied in verbatim so a throwaway cluster patches the same bytes
-- production has: if a needle in that migration were transcribed wrongly, its
-- match-count assertion would RAISE here first, which is the point of writing
-- the harness this way round.
--
-- Applying that migration's eight substitutions to this text yields a 14,047
-- character definition and removes exactly nine lines — every one of them a
-- line the migration means to rewrite. It touches no loan line, no supplemental
-- line, not the ORDER BY, and not the open-days delegation.
--
-- ⚠️ DO NOT "TIDY" THIS. It is evidence, not source.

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
end $function$
;
