-- get_period_payout_preview returns rows only to the payroll tier, and anon
-- loses EXECUTE on it.
--
-- Decision (Troy): anything that shows pay rates is limited to
-- public.can_run_payout()
-- (_has_functional_role(ARRAY['app_manager','executive_director','office_manager'])),
-- the same check 20261012013412_outstanding_payouts_role_check put on
-- get_outstanding_payouts and 20261012010553_rls_staff_loan_advances put on the
-- loan reads.
--
-- Before (read from live 2026-10-12): get_period_payout_preview(date, date) is
-- LANGUAGE plpgsql, STABLE, SECURITY INVOKER (owner postgres),
-- SET search_path TO 'public', and has no role check. ACL:
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- A caregiver login got 58 rows (every worker's rate and gross) for
-- 2026-10-03..2026-10-16.
--
-- After:
--   1. The live body with ONE change: an early guard right after `begin`,
--      `if not (select public.can_run_payout()) then return; end if;`.
--      get_outstanding_payouts is LANGUAGE sql, so #906 put the check in its
--      outer WHERE. This function is plpgsql and its result is a UNION ALL of
--      three branches (paid rows, report-only rows, supplemental rows), so one
--      guard before `return query` covers all three. A caller outside the tier
--      gets zero rows, not an error. Signature, return columns, volatility,
--      SECURITY INVOKER, search_path and every other line are the live text.
--   2. REVOKE EXECUTE from PUBLIC and anon. authenticated, service_role and
--      postgres keep their explicit grants.
--      ACL after: {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--
-- Callers (checked 2026-10-12). All are invoker, so the guard sees the real
-- caller and they inherit it:
--   * src/lib/schedulingData.js getPayoutPreview(): /payout-preview
--     (PayoutPreviewPanel) and the /payout-runs draft view (PayoutRunDetail).
--     Both routes are in PAYROLL_PATHS (canViewPayRates).
--   * get_payout_runs (SQL, invoker): /payout-runs list and detail.
--   * get_period_loan_attachment (SQL, invoker): /payments record-payment dialog,
--     and payout_run_close (already behind assert_payout_run_access).
--   * payout_check_list (SQL, invoker): only the send-payout-check-list edge
--     function, which calls it with the SERVICE ROLE key, so auth.uid() is null
--     and it will now get zero rows. That function is NOT deployed and its cron
--     job 'payout-check-list-daily' is inactive and has never run, so nothing
--     live changes. Before it is ever turned on it has to call payout_check_list
--     with the operator's JWT, or get its own decision for the scheduled path.
--   * No view and no other cron job reads it. get_outstanding_payouts only
--     mentions it in comments.
--
-- ─── ROLLBACK ──────────────────────────────────────────────────────────────
-- Re-grant, then run the block below. It is the live definition from before
-- this migration, byte for byte (pg_get_functiondef md5
-- d1b81c2379508a472d8418186043623e). The same text, uncommented, is
-- supabase/tests/payout_preview_role/00_live_get_period_payout_preview.sql.
--
-- GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO PUBLIC, anon;
--
-- CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
--  RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text, llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, supplemental_note text, adjustment_lines jsonb, approved_days bigint, unconfirmed_days integer, unconfirmed_lines jsonb, unapproved_days integer, unapproved_lines jsonb, require_approved boolean)
--  LANGUAGE plpgsql
--  STABLE
--  SET search_path TO 'public'
-- AS $function$
-- declare s date; e date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
--   v_require boolean := coalesce(
--     (select lower(btrim(c.value)) in ('on','true','enforce','1','yes')
--        from app_config c
--       where c.key = 'payout_require_approved_timecard'),
--     false);
-- begin
--   if p_start is null then select period_start, period_end into s,e from get_pay_period(); else s:=p_start; e:=p_end; end if;
--   return query
--   with tc as (
--     select t.staff_id as sid, t.facility_id as fid, t.work_date as wd from timecard t
--     where t.work_date between s and e
--       and coalesce(t.is_time_off,false)=false
--       and t.status = 'approved'
--       and coalesce(t.pay_code,'regular') = 'regular'
--   ),
--   sched as (
--     select sa.staff_id as sid, sa.facility_id as fid, sa.service_date as wd
--     from schedule_assignment sa
--     where sa.service_date between s and e
--       and not exists (select 1 from timecard t2
--                       where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)
--   ),
--   alldays as (
--     select sid, fid, wd, 'timecard'::text src, 1 as paid from tc
--     union all select sid, fid, wd, 'schedule'::text src,
--                      case when v_require then 0 else 1 end from sched
--   ),
--   base as (
--     select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
--            coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src, a.paid,
--            er.pay_rate as r, st.payment_method as pm
--     from alldays a
--     join staff st on st.id = a.sid
--     join facility f on f.id = a.fid
--     -- THE PAY RATE, per day row and therefore per HOME: the same definition
--     -- get_outstanding_payouts reads, public.payout_rate_at_home. It returns
--     -- EXACTLY ONE ROW per (worker, home) -- the aggregation over the duplicate
--     -- active role-assignment rows, and the fallback to staff.pay_rate,
--     -- both happen in there -- so this join cannot fan out the day count.
--     left join public.payout_rate_at_home() er
--            on er.staff_id = a.sid and er.facility_id = a.fid
--   ),
--   agg as (
--     select b.sid, b.w, b.ak, b.pl, b.pm,
--            -- b.r is one number per (worker, HOME) now, not per worker, so it
--            -- cannot be a GROUP BY key: a worker with two homes under one paying
--            -- company would split into TWO rows -- the same fan-out in a
--            -- different disguise. These four carry the rate instead, and
--            -- `ranked` below turns them into the rate and the gross.
--            count(distinct b.r)                 as rate_variants,
--            min(b.r)                            as one_rate,
--            count(*) filter (where b.r is null) as rateless_rows,
--            sum(b.r) filter (where b.paid = 1)  as paid_rate_sum,
--            string_agg(distinct b.loc, ', ') loc,
--            count(*) filter (where b.paid = 1) d,
--            count(*) filter (where b.src = 'timecard') ad,
--            case when count(*) filter (where b.paid = 1) = 0 then 'schedule'
--                 when count(*) filter (where b.paid = 1 and b.src='timecard') = count(*) filter (where b.paid = 1) then 'timecard'
--                 when count(*) filter (where b.paid = 1 and b.src='schedule') = count(*) filter (where b.paid = 1) then 'schedule'
--                 else 'mixed' end as src
--     from base b group by b.sid, b.w, b.ak, b.pl, b.pm
--   ),
--   ranked as (
--     select a.*,
--            -- THE RATE. One rate in the row -> that rate, unrounded, which is
--            -- what a single staff-level number always produced. Several rates ->
--            -- the blended average over the paid days, exactly what
--            -- get_outstanding_payouts reports for the same worker.
--            case when a.rate_variants <= 1 then a.one_rate
--                 when a.d > 0 then round(a.paid_rate_sum / a.d, 2)
--                 else a.one_rate end as eff_rate,
--            -- THE GROSS. Any day row with no rate at all makes it NULL, as it
--            -- always has (d * NULL): a rate nobody entered must read as
--            -- "missing", never as money. Otherwise d * rate when the rate is
--            -- uniform -- the old expression, byte for byte -- else the sum
--            -- of the rates on the paid days.
--            case when a.rateless_rows > 0 then null::numeric
--                 when a.rate_variants <= 1 then (a.d * a.one_rate)::numeric
--                 else a.paid_rate_sum::numeric end as eff_gross,
--            row_number() over (partition by a.sid order by a.d desc, a.pl) rn
--       from agg a),
--   primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),
--   ln_src as (
--     select l.id lid, l.staff_id lsid, l.llc_id lllc,
--            least(l.installment_amount, l.balance_remaining) amt
--     from staff_loan l
--     where l.status='active'
--       and l.balance_remaining > 0
--       and (l.first_period_start is null or l.first_period_start <= s)
--       and not exists (select 1 from staff_loan_installment i
--                       where i.loan_id = l.id and i.period_start = s and i.period_end = e)
--   ),
--   ln_att as (
--     select x.lsid,
--            coalesce(m.pl, p.pl) as pl,
--            x.amt,
--            (x.lllc is null or m.pl is null) as unassigned
--     from ln_src x
--     left join ranked      m on m.sid = x.lsid and m.pl = x.lllc
--     left join primary_row p on p.sid = x.lsid
--   ),
--   ln as (
--     select a.lsid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
--     from ln_att a where a.pl is not null group by a.lsid, a.pl
--   ),
--   adj_src as (
--     select a2.id aid, a2.staff_id asid, a2.llc_id allc, a2.amount amt,
--            a2.adjustment_type atype, a2.description adesc, a2.service_date asvc,
--            a2.period_start aps, a2.period_end ape, a2.days_count adays,
--            a2.created_at acr
--     from staff_payroll_adjustment a2
--     where a2.period_start = s and a2.period_end = e and not a2.applied
--   ),
--   adj_att as (
--     select x.aid, x.asid, x.allc, x.amt, x.atype, x.adesc, x.asvc,
--            x.aps, x.ape, x.adays, x.acr,
--            coalesce(m.pl, p.pl) as pl,
--            (x.allc is null or m.pl is null) as unassigned
--     from adj_src x
--     left join ranked      m on m.sid = x.asid and m.pl = x.allc
--     left join primary_row p on p.sid = x.asid
--   ),
--   adj as (
--     select a.asid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned,
--            jsonb_agg(jsonb_build_object(
--              'id',              a.aid,
--              'description',     a.adesc,
--              'amount',          a.amt,
--              'adjustment_type', a.atype,
--              'service_date',    a.asvc,
--              'period_start',    a.aps,
--              'period_end',      a.ape,
--              'days_count',      a.adays,
--              'supplemental',    false)
--              order by a.asvc nulls last, a.acr) lines
--     from adj_att a where a.pl is not null group by a.asid, a.pl
--   ),
--   -- OPEN DAYS. The same definition get_outstanding_payouts counts
--   -- days_unsettled from: public.payout_unsettled_days. A scheduled day only
--   -- becomes open once it has passed (a shift that has not started yet is not
--   -- overdue); a timecard that exists and is neither approved nor paid is open
--   -- from the moment it exists, whatever its date.
--   open_src as (
--     select u.staff_id osid, u.llc_id opl, u.facility_id ofid, u.service_date od
--     from public.payout_unsettled_days(s, e) u
--     where u.open_timecard or u.service_date < v_today
--   ),
--   open_agg as (
--     select x.osid, x.opl,
--            count(distinct (x.ofid, x.od))::int as n,
--            array_agg(distinct x.od order by x.od) as dates
--     from open_src x
--     group by x.osid, x.opl
--   ),
--   -- ── UNCONFIRMED: scheduled, no time report AT ALL ────────────────────────
--   -- The SAME predicate as `sched` above, plus the same staff/facility joins
--   -- `base` makes — so this is exactly the set of day-rows the flag stops
--   -- paying, including the duplicates a split shift produces, because those are
--   -- paid twice today.
--   unconf_src as (
--     select sa.staff_id usid,
--            coalesce(st4.payout_llc_override, f4.llc_id) as upl,
--            f4.name uhome,
--            sa.service_date ud
--     from schedule_assignment sa
--     join facility f4 on f4.id = sa.facility_id
--     join staff st4 on st4.id = sa.staff_id
--     where sa.service_date between s and e
--       and not exists (select 1 from timecard t4
--                       where t4.staff_id = sa.staff_id and t4.work_date = sa.service_date)
--   ),
--   -- The COUNT is over the raw rows (that is the money); the LINES are over the
--   -- distinct (day, home) pairs, because naming the same shift twice in a
--   -- tooltip helps nobody.
--   unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x),
--   unconf as (
--     select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl
--   ),
--   unconf_l as (
--     select d.usid, d.upl,
--            jsonb_agg(jsonb_build_object('date', d.ud, 'home', d.uhome)
--                      order by d.ud, d.uhome) lines
--     from unconf_day d group by d.usid, d.upl
--   ),
--   -- ── UNAPPROVED: a time report EXISTS and is pending or rejected ──────────
--   -- Driven off the timecard, not the schedule board: a report filed for a day
--   -- nobody scheduled is stuck in exactly the same way and the board would not
--   -- show it. Restricted to what WOULD have been a paid day had it been approved
--   -- — regular, not time off — so the three counts read against each other
--   -- honestly. 'paid' and 'approved' are deliberately NOT here.
--   unappr_src as (
--     select t5.id utid,
--            t5.staff_id nsid,
--            coalesce(st5.payout_llc_override, f5.llc_id) as npl,
--            f5.name nhome,
--            t5.work_date nd,
--            t5.status nstat
--     from timecard t5
--     join facility f5 on f5.id = t5.facility_id
--     join staff st5 on st5.id = t5.staff_id
--     where t5.work_date between s and e
--       and t5.status in ('pending','rejected')
--       and coalesce(t5.is_time_off,false) = false
--       and coalesce(t5.pay_code,'regular') = 'regular'
--   ),
--   unappr as (
--     select x.nsid, x.npl, count(*)::int n,
--            jsonb_agg(jsonb_build_object('date', x.nd, 'home', x.nhome, 'status', x.nstat)
--                      order by x.nd, x.nhome) lines
--     from unappr_src x group by x.nsid, x.npl
--   ),
--   -- ── The (worker, company) pairs with NOTHING to attach a count to ────────
--   -- Every day of theirs is an unapproved report, so they are in neither branch
--   -- of the union and have no row at all. Zero in every money column: this
--   -- branch reports, it never pays, and it reads none of ranked's money CTEs.
--   -- Unconfirmed pairs are included for completeness but cannot arise — a
--   -- `sched` day always produces a ranked row, at weight 0 or 1.
--   orphan as (
--     select p.psid, p.ppl from (
--       select u.usid psid, u.upl ppl from unconf u
--       union select a.nsid, a.npl from unappr a
--     ) p
--     where p.ppl is not null
--       and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)
--   ),
--   supp_src as (
--     select a3.id aid, a3.staff_id asid, a3.llc_id allc, a3.amount amt,
--            a3.adjustment_type atype, a3.description adesc, a3.service_date asvc,
--            a3.period_start aps, a3.period_end ape, a3.days_count adays,
--            a3.created_at acr
--     from staff_payroll_adjustment a3
--     where not a3.applied
--       and a3.period_start <= e
--       and (a3.period_start < s
--            or a3.period_end <> e
--            or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id))
--   ),
--   supp as (
--     select x.asid, x.allc,
--            sum(x.amt) amt,
--            min(x.aps) ps, max(x.ape) pe,
--            count(distinct (x.aps, x.ape))::int nper,
--            jsonb_agg(jsonb_build_object(
--              'id',              x.aid,
--              'description',     x.adesc,
--              'amount',          x.amt,
--              'adjustment_type', x.atype,
--              'service_date',    x.asvc,
--              'period_start',    x.aps,
--              'period_end',      x.ape,
--              'days_count',      x.adays,
--              'supplemental',    true)
--              order by x.aps, x.asvc nulls last, x.acr) lines
--     from supp_src x
--     group by x.asid, x.allc
--   )
--
--   select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.eff_rate, r.eff_gross,
--          coalesce(ln.amt, 0),
--          coalesce(adj.amt, 0),
--          r.eff_gross - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
--          r.pm, (r.rateless_rows > 0), r.src,
--          (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false)),
--          coalesce(og.n, 0),
--          og.dates,
--          false,
--          null::text,
--          coalesce(adj.lines, '[]'::jsonb),
--          r.ad,
--          coalesce(uc.n, 0),
--          coalesce(ucl.lines, '[]'::jsonb),
--          coalesce(un.n, 0),
--          coalesce(un.lines, '[]'::jsonb),
--          v_require
--   from ranked r
--   left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
--   left join adj on adj.asid = r.sid and adj.pl = r.pl
--   left join open_agg og on og.osid = r.sid and og.opl = r.pl
--   left join unconf   uc  on uc.usid  = r.sid and uc.upl  = r.pl
--   left join unconf_l ucl on ucl.usid = r.sid and ucl.upl = r.pl
--   left join unappr   un  on un.nsid  = r.sid and un.npl  = r.pl
--
--   union all
--
--   -- The report-only row: a worker whose whole period is unapproved reports.
--   -- ZERO in every money column, which is what makes it safe — it cannot move a
--   -- subtotal, and it touches none of ranked, primary_row, ln, adj or supp, so
--   -- it cannot move an attachment either. It exists so that "this person is
--   -- being paid nothing" is something the screen SAYS rather than something the
--   -- reader has to notice.
--   select o.psid,
--          st6.first_name || ' ' || st6.last_name,
--          nullif(array_to_string(st6.aka_names, ', '), ''),
--          o.ppl,
--          null::text,
--          0::bigint,
--          null::numeric,
--          0::numeric,
--          0::numeric,
--          0::numeric,
--          0::numeric,
--          st6.payment_method,
--          false,
--          null::text,
--          false,
--          0,
--          null::date[],
--          false,
--          null::text,
--          '[]'::jsonb,
--          0::bigint,
--          coalesce(uc2.n, 0),
--          coalesce(ucl2.lines, '[]'::jsonb),
--          coalesce(un2.n, 0),
--          coalesce(un2.lines, '[]'::jsonb),
--          v_require
--   from orphan o
--   join staff st6 on st6.id = o.psid
--   left join unconf   uc2  on uc2.usid  = o.psid and uc2.upl  = o.ppl
--   left join unconf_l ucl2 on ucl2.usid = o.psid and ucl2.upl = o.ppl
--   left join unappr   un2  on un2.nsid  = o.psid and un2.npl  = o.ppl
--
--   union all
--
--   select x.asid,
--          st3.first_name || ' ' || st3.last_name,
--          nullif(array_to_string(st3.aka_names, ', '), ''),
--          x.allc,
--          null::text,
--          0::bigint,
--          null::numeric,
--          0::numeric,
--          0::numeric,
--          x.amt,
--          x.amt,
--          st3.payment_method,
--          false,
--          null::text,
--          false,
--          0,
--          null::date[],
--          true,
--          case when x.nper = 1
--            then 'Unapplied from the ' || to_char(x.ps, 'MM/DD') || '-' || to_char(x.pe, 'MM/DD/YYYY')
--                 || ' pay period. Not carried by this run - pay it as its own transaction.'
--            else 'Unapplied from ' || x.nper || ' earlier pay periods, ' || to_char(x.ps, 'MM/DD/YYYY')
--                 || ' onward. Not carried by this run - pay it as its own transaction.'
--          end,
--          x.lines,
--          0::bigint,
--          0,
--          '[]'::jsonb,
--          0,
--          '[]'::jsonb,
--          v_require
--   from supp x
--   join staff st3 on st3.id = x.asid
--
--   order by 2, 4, 18;
-- end $function$;

CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text, llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, supplemental_note text, adjustment_lines jsonb, approved_days bigint, unconfirmed_days integer, unconfirmed_lines jsonb, unapproved_days integer, unapproved_lines jsonb, require_approved boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_require boolean := coalesce(
    (select lower(btrim(c.value)) in ('on','true','enforce','1','yes')
       from app_config c
      where c.key = 'payout_require_approved_timecard'),
    false);
begin
  -- Payroll tier only (app_manager, executive_director, office_manager), the
  -- same check get_outstanding_payouts and the loan reads use. Anyone else,
  -- and a call with no signed-in user, gets zero rows.
  if not (select public.can_run_payout()) then
    return;
  end if;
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
    select sid, fid, wd, 'timecard'::text src, 1 as paid from tc
    union all select sid, fid, wd, 'schedule'::text src,
                     case when v_require then 0 else 1 end from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src, a.paid,
           er.pay_rate as r, st.payment_method as pm
    from alldays a
    join staff st on st.id = a.sid
    join facility f on f.id = a.fid
    -- THE PAY RATE, per day row and therefore per HOME: the same definition
    -- get_outstanding_payouts reads, public.payout_rate_at_home. It returns
    -- EXACTLY ONE ROW per (worker, home) -- the aggregation over the duplicate
    -- active role-assignment rows, and the fallback to staff.pay_rate,
    -- both happen in there -- so this join cannot fan out the day count.
    left join public.payout_rate_at_home() er
           on er.staff_id = a.sid and er.facility_id = a.fid
  ),
  agg as (
    select b.sid, b.w, b.ak, b.pl, b.pm,
           -- b.r is one number per (worker, HOME) now, not per worker, so it
           -- cannot be a GROUP BY key: a worker with two homes under one paying
           -- company would split into TWO rows -- the same fan-out in a
           -- different disguise. These four carry the rate instead, and
           -- `ranked` below turns them into the rate and the gross.
           count(distinct b.r)                 as rate_variants,
           min(b.r)                            as one_rate,
           count(*) filter (where b.r is null) as rateless_rows,
           sum(b.r) filter (where b.paid = 1)  as paid_rate_sum,
           string_agg(distinct b.loc, ', ') loc,
           count(*) filter (where b.paid = 1) d,
           count(*) filter (where b.src = 'timecard') ad,
           case when count(*) filter (where b.paid = 1) = 0 then 'schedule'
                when count(*) filter (where b.paid = 1 and b.src='timecard') = count(*) filter (where b.paid = 1) then 'timecard'
                when count(*) filter (where b.paid = 1 and b.src='schedule') = count(*) filter (where b.paid = 1) then 'schedule'
                else 'mixed' end as src
    from base b group by b.sid, b.w, b.ak, b.pl, b.pm
  ),
  ranked as (
    select a.*,
           -- THE RATE. One rate in the row -> that rate, unrounded, which is
           -- what a single staff-level number always produced. Several rates ->
           -- the blended average over the paid days, exactly what
           -- get_outstanding_payouts reports for the same worker.
           case when a.rate_variants <= 1 then a.one_rate
                when a.d > 0 then round(a.paid_rate_sum / a.d, 2)
                else a.one_rate end as eff_rate,
           -- THE GROSS. Any day row with no rate at all makes it NULL, as it
           -- always has (d * NULL): a rate nobody entered must read as
           -- "missing", never as money. Otherwise d * rate when the rate is
           -- uniform -- the old expression, byte for byte -- else the sum
           -- of the rates on the paid days.
           case when a.rateless_rows > 0 then null::numeric
                when a.rate_variants <= 1 then (a.d * a.one_rate)::numeric
                else a.paid_rate_sum::numeric end as eff_gross,
           row_number() over (partition by a.sid order by a.d desc, a.pl) rn
      from agg a),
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
  -- ── UNCONFIRMED: scheduled, no time report AT ALL ────────────────────────
  -- The SAME predicate as `sched` above, plus the same staff/facility joins
  -- `base` makes — so this is exactly the set of day-rows the flag stops
  -- paying, including the duplicates a split shift produces, because those are
  -- paid twice today.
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
  -- nobody scheduled is stuck in exactly the same way and the board would not
  -- show it. Restricted to what WOULD have been a paid day had it been approved
  -- — regular, not time off — so the three counts read against each other
  -- honestly. 'paid' and 'approved' are deliberately NOT here.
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
  -- branch reports, it never pays, and it reads none of ranked's money CTEs.
  -- Unconfirmed pairs are included for completeness but cannot arise — a
  -- `sched` day always produces a ranked row, at weight 0 or 1.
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

  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.eff_rate, r.eff_gross,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         r.eff_gross - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.rateless_rows > 0), r.src,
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

  -- The report-only row: a worker whose whole period is unapproved reports.
  -- ZERO in every money column, which is what makes it safe — it cannot move a
  -- subtotal, and it touches none of ranked, primary_row, ln, adj or supp, so
  -- it cannot move an attachment either. It exists so that "this person is
  -- being paid nothing" is something the screen SAYS rather than something the
  -- reader has to notice.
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

REVOKE EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) FROM PUBLIC, anon;
