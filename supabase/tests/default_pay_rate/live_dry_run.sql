-- Live dry run for 20261104162900_default_pay_rate.sql — PART 1 of 3.
--
-- HOW TO RUN: ONE execute_sql call containing, in order:
--   this file, the migration file's full text, 01_rollback_test.sql.
-- One implicit transaction. 01 always ends in RAISE EXCEPTION, so the
-- migration, the fixtures and every temp table are rolled back; the report
-- comes back as the error text. Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname in ('get_missing_pay_rates','get_timecard_overlaps','payout_prep_window'); -- 0
--   select count(*) from staff where first_name = 'ZZDRYRUN';                                                         -- 0
--
-- Signed in as Troy (app_manager, payroll tier) so the gated functions answer.
select set_config('request.jwt.claim.sub', '41e48971-5109-4b7f-b81c-02177f6cf06a', true);
select set_config('request.jwt.claims', '{"sub":"41e48971-5109-4b7f-b81c-02177f6cf06a","role":"authenticated"}', true);

-- Payout Preview with the CURRENT (old) functions: current period + the two before it.
create temp table _pv_before on commit drop as
  select p.ps, p.pe, v.*
    from (values (date '2026-10-03', date '2026-10-16'),
                 (date '2026-10-17', date '2026-10-30'),
                 (date '2026-10-31', date '2026-11-13')) p(ps, pe)
    cross join lateral public.get_period_payout_preview(p.ps, p.pe) v;

-- Every (worker, home) rate and basis with the OLD helpers.
create temp table _old_rate on commit drop as
  select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
    from public.payout_rate_at_home() r
    join public.payout_rate_type_at_home() t using (staff_id, facility_id);

create temp table _staff_before on commit drop as
  select id, first_name || ' ' || last_name as worker, pay_rate, pay_rate_type from staff;
create temp table _sra_before on commit drop as
  select id, staff_id, facility_id, staff_role, pay_rate, pay_rate_type from staff_role_assignment;
create function pg_temp.rep1(d text, o text, n text, tag text) returns text language plpgsql as $f$ begin if (length(d) - length(replace(d, o, ''))) / length(o) <> 1 then raise exception 'needle % not unique', tag; end if; return replace(d, o, n); end $f$;
do $apply$
declare d text;
begin
  d := pg_get_functiondef('public.payout_rate_at_home()'::regprocedure);
  d := pg_temp.rep1(d, $oqprah0$ -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Every SQL caller (generate_disbursement_batch,
 -- get_outstanding_payouts, get_period_payout_preview) is already tier-only.
 WHERE (SELECT public.can_run_payout());$oqprah0$, $nqprah0$ -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Every SQL caller (generate_disbursement_batch,
 -- get_outstanding_payouts, get_period_payout_preview) is already tier-only.
 --
 -- current_user = 'postgres' (added 2026-11-04): the SECURITY DEFINER
 -- functions that need a rate (create_extra_days_payout,
 -- check_orphaned_timesheet_links, check_ach_enrollment_gaps) run as their
 -- owner, postgres, and each does its own access check first. Before this they
 -- kept their own copies of the rate rule (staff.pay_rate alone, or a direct
 -- staff_role_assignment join) because this gate shut them out. A signed-in
 -- caller of this function is never postgres, so nobody new sees a rate.
 WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';$nqprah0$, 'prah0');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.payout_rate_at_home()'::regprocedure)) <> 'a314205a852e89c434f8d5444e3b508d' then raise exception 'md5 mismatch prah'; end if;
  d := pg_get_functiondef('public.payout_rate_type_at_home()'::regprocedure);
  d := pg_temp.rep1(d, $oqprtah0$   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL$oqprtah0$, $nqprtah0$   WHERE sra.status = 'active'
     -- Only a row that carries a RATE can carry the basis. A home row with no
     -- rate means "uses the default" (2026-11-04), so its basis must come from
     -- the default too, never from a leftover type on that row.
     AND sra.pay_rate IS NOT NULL
     AND sra.staff_id IS NOT NULL$nqprtah0$, 'prtah0');
  d := pg_temp.rep1(d, $oqprtah1$ -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Its one SQL caller, generate_disbursement_batch, already
 -- refuses anyone outside the tier.
 WHERE (SELECT public.can_run_payout());$oqprtah1$, $nqprtah1$ -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Its one SQL caller, generate_disbursement_batch, already
 -- refuses anyone outside the tier. current_user = 'postgres': see
 -- payout_rate_at_home (SECURITY DEFINER callers that check access first).
 WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';$nqprtah1$, 'prtah1');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.payout_rate_type_at_home()'::regprocedure)) <> '036f21e5104a1dfeeab4aac7cf64e0b4' then raise exception 'md5 mismatch prtah'; end if;
  d := pg_get_functiondef('public.create_extra_days_payout(uuid,text,numeric,text,date,date,text,date)'::regprocedure);
  d := pg_temp.rep1(d, $oqcedp0$  select coalesce(sra.pay_rate, s.pay_rate), f.id into v_rate, v_fac
    from staff s
    join schedule_assignment sa on sa.staff_id = s.id
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
    left join staff_role_assignment sra
           on sra.staff_id = s.id and sra.facility_id = f.id and sra.status = 'active'
   where s.id = p_staff_id order by sa.service_date desc limit 1;

  if v_rate is null then
    select coalesce(sra.pay_rate, s.pay_rate), sra.facility_id into v_rate, v_fac
      from staff s
      left join staff_role_assignment sra on sra.staff_id = s.id and sra.status = 'active'
      left join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where s.id = p_staff_id and f.id is not null limit 1;
  end if;$oqcedp0$, $nqcedp0$  -- THE RATE comes from public.payout_rate_at_home, the one definition every
  -- payout path reads (home rate first, then the person's default). This
  -- function used to resolve its own (coalesce over a direct role-row join,
  -- non-deterministic among duplicate rows). The HOME is picked exactly as
  -- before: the latest scheduled day at a home in this LLC, else a home in
  -- this LLC where they hold an active role. Now deterministic.
  select sa.facility_id into v_fac
    from schedule_assignment sa
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
   where sa.staff_id = p_staff_id
   order by sa.service_date desc, sa.facility_id limit 1;
  select r.pay_rate into v_rate
    from public.payout_rate_at_home() r
   where r.staff_id = p_staff_id and r.facility_id = v_fac;

  if v_rate is null then
    select sra.facility_id into v_fac
      from staff_role_assignment sra
      join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where sra.staff_id = p_staff_id and sra.status = 'active'
     order by sra.is_primary desc nulls last, sra.facility_id limit 1;
    select r.pay_rate into v_rate
      from public.payout_rate_at_home() r
     where r.staff_id = p_staff_id and r.facility_id = v_fac;
  end if;$nqcedp0$, 'cedp0');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.create_extra_days_payout(uuid,text,numeric,text,date,date,text,date)'::regprocedure)) <> '8983035eb9d79e019589cd807bf438c7' then raise exception 'md5 mismatch cedp'; end if;
  d := pg_get_functiondef('public.check_orphaned_timesheet_links()'::regprocedure);
  d := pg_temp.rep1(d, $oqcotl0$tl.used_at, coalesce(s.pay_rate,0) as rate$oqcotl0$, $nqcotl0$tl.used_at, coalesce(rr.pay_rate,0) as rate$nqcotl0$, 'cotl0');
  d := pg_temp.rep1(d, $oqcotl1$    join llc l on l.llc_id = coalesce(s.payout_llc_override, f.llc_id)
    where tl.used_at is not null$oqcotl1$, $nqcotl1$    join llc l on l.llc_id = coalesce(s.payout_llc_override, f.llc_id)
    -- The rate at the home on the link, from the one shared definition.
    left join public.payout_rate_at_home() rr
           on rr.staff_id = tl.staff_id and rr.facility_id = sa.facility_id
    where tl.used_at is not null$nqcotl1$, 'cotl1');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.check_orphaned_timesheet_links()'::regprocedure)) <> '83ba77f19ed3a53c9e4b5d803a114bf4' then raise exception 'md5 mismatch cotl'; end if;
  d := pg_get_functiondef('public.check_ach_enrollment_gaps(boolean)'::regprocedure);
  d := pg_temp.rep1(d, $oqcaeg0$  work as (
    select sa.staff_id sid, f.llc_id, sa.service_date wd
    from schedule_assignment sa join facility f on f.id=sa.facility_id
    where sa.service_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
    union
    select t.staff_id, f.llc_id, t.work_date
    from timecard t join facility f on f.id=t.facility_id
    where t.work_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
  ),$oqcaeg0$, $nqcaeg0$  work_home as (
    select sa.staff_id sid, f.llc_id, sa.service_date wd, f.id fid
    from schedule_assignment sa join facility f on f.id=sa.facility_id
    where sa.service_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
    union
    select t.staff_id, f.llc_id, t.work_date, f.id
    from timecard t join facility f on f.id=t.facility_id
    where t.work_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
  ),
  -- One row per (worker, LLC, day) exactly as before, so the day count is
  -- unchanged; the day's rate is the one shared definition at the home(s)
  -- worked that day (the highest, if a day touches two homes).
  work as (
    select w.sid, w.llc_id, w.wd, max(rr.pay_rate) as rate
    from work_home w
    left join public.payout_rate_at_home() rr on rr.staff_id = w.sid and rr.facility_id = w.fid
    group by w.sid, w.llc_id, w.wd
  ),$nqcaeg0$, 'caeg0');
  d := pg_temp.rep1(d, $oqcaeg1$count(*)::int as ndays, (count(*) * coalesce(s.pay_rate,0))::numeric as exposure,$oqcaeg1$, $nqcaeg1$count(*)::int as ndays, coalesce(sum(w.rate),0)::numeric as exposure,$nqcaeg1$, 'caeg1');
  d := pg_temp.rep1(d, $oqcaeg2$    group by 1,2, s.pay_rate
$oqcaeg2$, $nqcaeg2$    group by 1,2
$nqcaeg2$, 'caeg2');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.check_ach_enrollment_gaps(boolean)'::regprocedure)) <> '16cccce269f23509a7f96ffa1cc1a346' then raise exception 'md5 mismatch caeg'; end if;
  d := pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure);
  d := pg_temp.rep1(d, $oqgpp0$           t5.work_date nd,
           t5.status nstat
    from timecard t5$oqgpp0$, $nqgpp0$           t5.work_date nd,
           t5.status nstat,
           t5.rejection_note nrej,
           -- The SAME answer the timesheets screen shows as "Not on the board"
           -- / "Scheduled at another home" (src/lib/timecardBoardGuard.js is
           -- its twin): the database approval guard's own function.
           public.timecard_board_match(t5.staff_id, t5.facility_id, t5.work_date) nboard
    from timecard t5$nqgpp0$, 'gpp0');
  d := pg_temp.rep1(d, $oqgpp1$           jsonb_agg(jsonb_build_object('date', x.nd, 'home', x.nhome, 'status', x.nstat)
                     order by x.nd, x.nhome) lines$oqgpp1$, $nqgpp1$           -- Report-only fields (2026-11-04). None of them moves a count or an
           -- amount: every line here pays $0.00 either way.
           --   timecard_id     opens the card
           --   group           not_on_board | rejected | waiting
           --   reason          plain words for that group
           --   rejection_note  the reviewer's note on a rejected card
           jsonb_agg(jsonb_build_object(
             'date', x.nd, 'home', x.nhome, 'status', x.nstat,
             'timecard_id', x.utid,
             'board', x.nboard,
             'rejection_note', nullif(btrim(x.nrej), ''),
             'group', case when x.nboard in ('no_board','other_home') then 'not_on_board'
                           when x.nstat = 'rejected' then 'rejected'
                           else 'waiting' end,
             'reason', case when x.nboard = 'no_board' then 'Not on the board, cannot be approved'
                            when x.nboard = 'other_home' then 'Scheduled at another home, cannot be approved'
                            when x.nstat = 'rejected' then 'Rejected, needs the worker to resubmit or you to fix it'
                            else 'Waiting on approval' end)
                     order by x.nd, x.nhome) lines$nqgpp1$, 'gpp1');
  execute d;
  if md5((select prosrc from pg_proc where oid = 'public.get_period_payout_preview(date,date)'::regprocedure)) <> '3b0d83cece59b5b3416f558d706628fb' then raise exception 'md5 mismatch gpp'; end if;
end $apply$;

-- ── 4. Payout-prep warnings (report only) ───────────────────────────────────
-- The window every payout-prep warning covers: from the earliest pay period
-- that has not reached its pay day yet (or the current period, if earlier)
-- through the end of the NEXT period. On 2026-11-04 that is 10/17 (pays
-- 11/06) .. 11/27.
CREATE OR REPLACE FUNCTION public.payout_prep_window(OUT window_start date, OUT window_end date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH t AS (SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date AS d),
  cur AS (
    SELECT pp.period_start, pp.period_end FROM pay_period pp, t
     WHERE t.d BETWEEN pp.period_start AND pp.period_end
     ORDER BY pp.period_start LIMIT 1),
  unpaid AS (SELECT min(pp.period_start) AS s FROM pay_period pp, t WHERE pp.pay_date >= t.d),
  nxt AS (
    SELECT pp.period_end FROM pay_period pp, cur
     WHERE pp.period_start > cur.period_end
     ORDER BY pp.period_start LIMIT 1)
  SELECT least((SELECT period_start FROM cur), (SELECT s FROM unpaid)),
         coalesce((SELECT period_end FROM nxt), (SELECT period_end FROM cur));
$function$;

-- Every (person, home) with a timecard (pending / approved / paid, regular,
-- not time off) or a scheduled day in the window, where the one rate
-- definition resolves to nothing. Payroll tier only; anyone else gets zero rows.
CREATE OR REPLACE FUNCTION public.get_missing_pay_rates(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(staff_id uuid, worker text, facility_id uuid, home text, days integer, timecard_days integer, scheduled_days integer, first_date date, last_date date, message text, window_start date, window_end date)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date;
begin
  if not (select public.can_run_payout()) then
    return;
  end if;
  select coalesce(p_from, w.window_start), coalesce(p_to, w.window_end)
    into s, e from public.payout_prep_window() w;
  return query
  with d as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd, 'timecard'::text as src
      from timecard t
     where t.work_date between s and e
       and t.status in ('pending','approved','paid')
       and coalesce(t.is_time_off, false) = false
       and coalesce(t.pay_code, 'regular') = 'regular'
    union
    -- Every board row, as get_period_payout_preview counts them.
    select sa.staff_id, sa.facility_id, sa.service_date, 'schedule'::text
      from schedule_assignment sa
     where sa.service_date between s and e
       and sa.staff_id is not null
  ),
  g as (
    select d.sid, d.fid,
           count(distinct d.wd)::int as n,
           (count(distinct d.wd) filter (where d.src = 'timecard'))::int as ntc,
           (count(distinct d.wd) filter (where d.src = 'schedule'))::int as nsch,
           min(d.wd) as d1, max(d.wd) as d2
      from d
     group by d.sid, d.fid
  )
  select g.sid,
         btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, '')),
         g.fid, f.name, g.n, g.ntc, g.nsch, g.d1, g.d2,
         btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, ''))
           || ' has no pay rate at ' || f.name,
         s, e
    from g
    join staff st on st.id = g.sid
    join facility f on f.id = g.fid
    left join public.payout_rate_at_home() r on r.staff_id = g.sid and r.facility_id = g.fid
   where r.pay_rate is null
   order by 2, 4;
end $function$;

-- Two timecards of the same person at DIFFERENT homes whose clock ranges
-- overlap. Statuses approved / pending / paid, not time off. A card touches
-- the window when its work_date is in it. Report only: nothing is changed.
CREATE OR REPLACE FUNCTION public.get_timecard_overlaps(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(staff_id uuid, worker text, timecard_id uuid, work_date date, home text, status text, clock_in timestamp with time zone, clock_out timestamp with time zone, other_timecard_id uuid, other_work_date date, other_home text, other_status text, other_clock_in timestamp with time zone, other_clock_out timestamp with time zone, overlap_minutes integer, message text, window_start date, window_end date)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date;
begin
  if not (select public.can_run_payout()) then
    return;
  end if;
  select coalesce(p_from, w.window_start), coalesce(p_to, w.window_end)
    into s, e from public.payout_prep_window() w;
  return query
  with c as (
    select t.id, t.staff_id as sid, t.facility_id as fid, t.work_date as wd, t.status as st,
           t.clock_in as ci, t.clock_out as co, f.name as fname
      from timecard t
      join facility f on f.id = t.facility_id
     where t.status in ('approved','pending','paid')
       and coalesce(t.is_time_off, false) = false
       and t.clock_in is not null and t.clock_out is not null
       and t.clock_out > t.clock_in
       and t.work_date between s - 2 and e + 2
  ),
  p as (
    select a.*, b.id as bid, b.fid as bfid, b.wd as bwd, b.st as bst, b.ci as bci, b.co as bco,
           b.fname as bfname
      from c a
      join c b on b.sid = a.sid
              and b.fid <> a.fid
              and (a.ci, a.id) < (b.ci, b.id)
              and a.ci < b.co and b.ci < a.co
     where a.wd between s and e or b.wd between s and e
  ),
  fmt as (
    select p.*,
           btrim(coalesce(stf.first_name, '') || ' ' || coalesce(stf.last_name, '')) as wname,
           (extract(epoch from (least(p.co, p.bco) - greatest(p.ci, p.bci))) / 60)::int as mins
      from p join staff stf on stf.id = p.sid
  )
  select x.sid, x.wname, x.id, x.wd, x.fname, x.st, x.ci, x.co,
         x.bid, x.bwd, x.bfname, x.bst, x.bci, x.bco, x.mins,
         x.wname || ' has overlapping timecards at two homes: '
           || x.fname || ' (' || x.st || ', '
           || to_char(x.ci at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ' to '
           || to_char(x.co at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ') and '
           || x.bfname || ' (' || x.bst || ', '
           || to_char(x.bci at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ' to '
           || to_char(x.bco at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ').',
         s, e
    from fmt x
   order by x.wname, x.ci;
end $function$;

REVOKE ALL ON FUNCTION public.payout_prep_window() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_missing_pay_rates(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_timecard_overlaps(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payout_prep_window() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_missing_pay_rates(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_timecard_overlaps(date, date) TO authenticated, service_role;

-- ── 5. Data: defaults for active caregivers, home rows -> "uses default" ────
DO $data$
declare
  v_conf text; v_bad text; v_before int; v_after int;
  n_rate int; n_type int; n_rows int; n_gained int;
begin
  -- Every (worker, home) as it resolves BEFORE the data change, through the
  -- definition every payout path reads.
  create temp table _dpr_before on commit drop as
    select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
      from public.payout_rate_at_home() r
      join public.payout_rate_type_at_home() t
        on t.staff_id = r.staff_id and t.facility_id = r.facility_id;
  select count(*) into v_before from _dpr_before;
  if v_before = 0 then
    raise exception 'default pay rate migration: the rate helper returned no rows (not running as postgres?) - nothing applied';
  end if;

  create temp table _dpr_cg on commit drop as
    select s.id as staff_id, s.first_name || ' ' || s.last_name as worker,
           s.pay_rate as s_rate, s.pay_rate_type as s_type,
           array_agg(distinct sra.pay_rate) filter (where sra.pay_rate is not null) as rates,
           array_agg(distinct sra.pay_rate_type) filter (where sra.pay_rate_type is not null) as types
      from staff s
      join staff_role_assignment sra
        on sra.staff_id = s.id and sra.status = 'active'
       and sra.staff_role = 'caregiver' and sra.facility_id is not null
     where s.status = 'active'
     group by s.id, s.first_name, s.last_name, s.pay_rate, s.pay_rate_type;

  select string_agg(format('%s (%s): default %s/%s, home rates %s, types %s',
                           worker, staff_id, coalesce(s_rate::text, 'blank'), coalesce(s_type, 'blank'),
                           coalesce(rates::text, '{}'), coalesce(types::text, '{}')), '; ' order by worker)
    into v_conf
    from _dpr_cg
   where coalesce(cardinality(rates), 0) > 1
      or coalesce(cardinality(types), 0) > 1
      or (s_rate is not null and rates is not null and s_rate <> rates[1])
      or (s_type is not null and types is not null and s_type <> types[1]);
  if v_conf is not null then
    raise exception 'default pay rate migration STOPPED - nothing applied. Conflicting rates: %', v_conf;
  end if;

  -- a. Fill a blank default (rate and/or basis) from the identical home rows.
  update staff s
     set pay_rate      = coalesce(s.pay_rate, c.rates[1]),
         pay_rate_type = coalesce(s.pay_rate_type, case when coalesce(s.pay_rate, c.rates[1]) is not null then c.types[1] end)
    from _dpr_cg c
   where c.staff_id = s.id
     and ((s.pay_rate is null and c.rates is not null)
          or (s.pay_rate_type is null and c.types is not null and coalesce(s.pay_rate, c.rates[1]) is not null));
  select count(*) filter (where s_rate is null and rates is not null),
         count(*) filter (where s_type is null and types is not null and coalesce(s_rate, rates[1]) is not null)
    into n_rate, n_type from _dpr_cg;

  -- b. A caregiver home row equal to the default now "uses the default".
  update staff_role_assignment sra
     set pay_rate = null, pay_rate_type = null
    from staff s
   where s.id = sra.staff_id
     and s.status = 'active'
     and sra.status = 'active'
     and sra.staff_role = 'caregiver'
     and sra.pay_rate is not null
     and sra.pay_rate = s.pay_rate
     and (sra.pay_rate_type is null or sra.pay_rate_type = s.pay_rate_type)
     and not exists (
       select 1 from staff_role_assignment o
        where o.staff_id = sra.staff_id and o.facility_id = sra.facility_id
          and o.status = 'active' and o.id <> sra.id and o.pay_rate is not null
          and (o.staff_role <> 'caregiver' or o.pay_rate <> s.pay_rate));
  get diagnostics n_rows = row_count;

  -- d. Nothing that resolved before may resolve differently now. A NULL basis
  -- and 'daily' are the same thing to every payout path (coalesce(.., 'daily')).
  create temp table _dpr_after on commit drop as
    select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
      from public.payout_rate_at_home() r
      join public.payout_rate_type_at_home() t
        on t.staff_id = r.staff_id and t.facility_id = r.facility_id;
  select count(*) into v_after from _dpr_after;
  select string_agg(format('%s @ %s: %s/%s -> %s/%s', b.staff_id, b.facility_id,
                           b.pay_rate, coalesce(b.pay_rate_type, 'blank'),
                           a.pay_rate, coalesce(a.pay_rate_type, 'blank')), '; ')
    into v_bad
    from _dpr_before b
    left join _dpr_after a on a.staff_id = b.staff_id and a.facility_id = b.facility_id
   where b.pay_rate is not null
     and (a.pay_rate is distinct from b.pay_rate
          or coalesce(a.pay_rate_type, 'daily') <> coalesce(b.pay_rate_type, 'daily'));
  if v_bad is not null or v_after <> v_before then
    raise exception 'default pay rate migration STOPPED - nothing applied. A resolved rate would change (% before, % after): %',
      v_before, v_after, coalesce(v_bad, 'row count changed');
  end if;
  select count(*) into n_gained
    from _dpr_before b join _dpr_after a on a.staff_id = b.staff_id and a.facility_id = b.facility_id
   where b.pay_rate is null and a.pay_rate is not null;

  raise notice 'default pay rate migration: % defaults set, % default bases filled, % home rows now use the default, % (worker, home) pairs gained a rate, 0 resolved rates changed',
    n_rate, n_type, n_rows, n_gained;
end $data$;
do $chk$ begin
  if md5((select prosrc from pg_proc where oid = 'public.payout_prep_window()'::regprocedure)) <> '48864622e5b079ac26b25daabb64c829' then raise exception 'md5 mismatch payout_prep_window'; end if;
  if md5((select prosrc from pg_proc where oid = 'public.get_missing_pay_rates(date,date)'::regprocedure)) <> 'ccb7ad78cefcac693d73f5fb4b827f8a' then raise exception 'md5 mismatch get_missing_pay_rates'; end if;
  if md5((select prosrc from pg_proc where oid = 'public.get_timecard_overlaps(date,date)'::regprocedure)) <> 'd9430ed297fd3f2492b5951623af3c95' then raise exception 'md5 mismatch get_timecard_overlaps'; end if;
end $chk$;
-- Live dry run for 20261104162900_default_pay_rate.sql — PART 3 of 3.
-- Runs after 00_before.sql and the migration text, in the same call. ALWAYS
-- ends in RAISE EXCEPTION: everything is rolled back; the report is the error.
do $dry$
declare
  out text := '';
  r record;
  f1 uuid; f2 uuid; f1n text; f2n text;
  tb uuid := gen_random_uuid(); tc uuid := gen_random_uuid(); td uuid := gen_random_uuid();
  d1 date := date '2026-11-02';
  n int;
  v numeric; v2 numeric;
begin
  -- ── (a) Payout Preview before vs after, per worker row ───────────────────
  create temp table _pv_after on commit drop as
    select p.ps, p.pe, v.*
      from (values (date '2026-10-03', date '2026-10-16'),
                   (date '2026-10-17', date '2026-10-30'),
                   (date '2026-10-31', date '2026-11-13')) p(ps, pe)
      cross join lateral public.get_period_payout_preview(p.ps, p.pe) v;

  out := out || E'\nMD5 new fns: ' || (select string_agg(proname || '=' || md5(prosrc), ' ' order by proname) from pg_proc where proname in ('payout_prep_window','get_missing_pay_rates','get_timecard_overlaps'));
  out := out || E'\n(a) PREVIEW ROWS before/after: '
    || (select count(*) from _pv_before) || ' / ' || (select count(*) from _pv_after);
  for r in
    select b.ps, b.pe, b.out_staff_id, b.worker, b.paying_llc, b.supplemental,
           count(*) over () as n
      from _pv_before b
     group by 1,2,3,4,5,6 having count(*) > 1
  loop out := out || E'\n  NOTE duplicate key ' || r.worker; end loop;
  out := out || E'\n(a) per-period totals (rows | days | gross | net | rate_missing rows) before -> after:';
  for r in
    select x.ps, x.pe,
           count(*) filter (where x.k = 'b') rb, count(*) filter (where x.k = 'a') ra,
           sum(x.days) filter (where x.k = 'b') db, sum(x.days) filter (where x.k = 'a') da,
           sum(x.gross) filter (where x.k = 'b') gb, sum(x.gross) filter (where x.k = 'a') ga,
           sum(x.net_payout) filter (where x.k = 'b') nb, sum(x.net_payout) filter (where x.k = 'a') na,
           count(*) filter (where x.k = 'b' and x.rate_missing) mb, count(*) filter (where x.k = 'a' and x.rate_missing) ma
      from (select 'b' k, * from _pv_before union all select 'a', * from _pv_after) x
     group by x.ps, x.pe order by x.ps
  loop
    out := out || format(E'\n  %s..%s  %s->%s | %s->%s | %s->%s | %s->%s | %s->%s',
      r.ps, r.pe, r.rb, r.ra, r.db, r.da, r.gb, r.ga, r.nb, r.na, r.mb, r.ma);
  end loop;
  n := 0;
  out := out || E'\n(a) rows whose days/rate/gross/net/loan/adjustments/rate_missing changed:';
  for r in
    select coalesce(b.ps, a.ps) ps, coalesce(b.worker, a.worker) w, coalesce(b.paying_llc, a.paying_llc) llc,
           b.days bd, a.days ad, b.rate br, a.rate ar, b.gross bg, a.gross ag, b.net_payout bn, a.net_payout an,
           b.rate_missing bm, a.rate_missing am
      from _pv_before b
      full join _pv_after a
        on a.ps = b.ps and a.out_staff_id = b.out_staff_id
       and a.paying_llc is not distinct from b.paying_llc and a.supplemental = b.supplemental
     where b.out_staff_id is null or a.out_staff_id is null
        or (b.days, b.rate, b.gross, b.net_payout, b.loan_deduction, b.adjustments, b.rate_missing)
           is distinct from (a.days, a.rate, a.gross, a.net_payout, a.loan_deduction, a.adjustments, a.rate_missing)
     order by 1, 2
  loop
    n := n + 1;
    out := out || format(E'\n  %s %s [%s] days %s->%s rate %s->%s gross %s->%s net %s->%s missing %s->%s',
      r.ps, r.w, r.llc, r.bd, r.ad, r.br, r.ar, r.bg, r.ag, r.bn, r.an, r.bm, r.am);
  end loop;
  out := out || E'\n  changed rows: ' || n;

  -- ── Rate resolution: OLD helpers vs NEW, every (worker, home) ─────────────
  create temp table _new_rate on commit drop as
    select rh.staff_id, rh.facility_id, rh.pay_rate, th.pay_rate_type
      from public.payout_rate_at_home() rh
      join public.payout_rate_type_at_home() th using (staff_id, facility_id);
  out := out || E'\n\nRESOLVER pairs old/new: ' || (select count(*) from _old_rate) || ' / ' || (select count(*) from _new_rate)
    || E'\n  pairs that HAD a rate and changed rate or basis (daily=blank): '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is not null and (o.pay_rate is distinct from x.pay_rate
           or coalesce(o.pay_rate_type,'daily') <> coalesce(x.pay_rate_type,'daily')))
    || E'\n  pairs that had a basis change blank -> daily only: '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is not distinct from x.pay_rate and o.pay_rate_type is distinct from x.pay_rate_type)
    || E'\n  pairs with NO rate before that gain one (every home, worked or not): '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is null and x.pay_rate is not null);
  out := out || E'\n  ...of those, homes the person has a timecard or board day at, 2026-10-03..2026-11-27:';
  for r in
    select sb.worker, f.name home, x.pay_rate, x.pay_rate_type
      from _old_rate o join _new_rate x using (staff_id, facility_id)
      join _staff_before sb on sb.id = o.staff_id
      join facility f on f.id = o.facility_id
     where o.pay_rate is null and x.pay_rate is not null
       and (exists (select 1 from timecard t where t.staff_id = o.staff_id and t.facility_id = o.facility_id
                     and t.work_date between '2026-10-03' and '2026-11-27')
            or exists (select 1 from schedule_assignment sa where sa.staff_id = o.staff_id and sa.facility_id = o.facility_id
                     and sa.service_date between '2026-10-03' and '2026-11-27'))
     order by 1, 2
  loop out := out || format(E'\n    %s @ %s -> %s/%s', r.worker, r.home, r.pay_rate, r.pay_rate_type); end loop;

  -- ── Every staff row and role row the data step changed ────────────────────
  out := out || E'\n\nSTAFF DEFAULTS CHANGED:';
  for r in select b.worker, b.id, b.pay_rate br, b.pay_rate_type bt, s.pay_rate ar, s.pay_rate_type at
             from _staff_before b join staff s on s.id = b.id
            where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type) order by 1
  loop out := out || format(E'\n  %s (%s): %s/%s -> %s/%s', r.worker, r.id,
         coalesce(r.br::text,'blank'), coalesce(r.bt,'blank'), r.ar, r.at); end loop;
  select count(*) into n from _sra_before b join staff_role_assignment s on s.id = b.id
   where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type);
  out := out || E'\nHOME ROWS -> "uses default": ' || n
    || ' (non-caregiver rows changed: ' || (select count(*) from _sra_before b join staff_role_assignment s on s.id = b.id
         where b.staff_role <> 'caregiver' and (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type)) || ')';
  for r in select sb.worker, string_agg(f.name || ' ' || b.pay_rate || '/' || coalesce(b.pay_rate_type,'blank'), '; ' order by f.name) homes, count(*) c
             from _sra_before b join staff_role_assignment s on s.id = b.id
             join _staff_before sb on sb.id = b.staff_id join facility f on f.id = b.facility_id
            where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type)
            group by sb.worker order by 1
  loop out := out || format(E'\n  %s (%s): %s', r.worker, r.c, r.homes); end loop;
  out := out || E'\nHOME ROWS KEPT AS OVERRIDES (active caregiver, active staff, rate <> default):';
  for r in select sb.worker, f.name home, s.pay_rate, st.pay_rate def
             from staff_role_assignment s join staff st on st.id = s.staff_id and st.status = 'active'
             join _staff_before sb on sb.id = s.staff_id join facility f on f.id = s.facility_id
            where s.status = 'active' and s.staff_role = 'caregiver' and s.pay_rate is not null order by 1, 2
  loop out := out || format(E'\n  %s @ %s: %s (default %s)', r.worker, r.home, r.pay_rate, coalesce(r.def::text,'blank')); end loop;

  -- Named people.
  out := out || E'\n\nHope Brown default: ' || (select coalesce(pay_rate::text,'blank') || '/' || coalesce(pay_rate_type,'blank') from staff where id = '182f6a37-d093-4426-9232-abc7b7eea856')
    || ', home rows with a rate left: ' || (select count(*) from staff_role_assignment where staff_id = '182f6a37-d093-4426-9232-abc7b7eea856' and status = 'active' and pay_rate is not null);
  for r in select f.name, x.pay_rate from _new_rate x join facility f on f.id = x.facility_id
            where x.staff_id = '8afd0654-9209-43ff-bc49-9f058ef9187b' and (f.name like '#2 %' or f.name like '#23 %') order by 1
  loop out := out || format(E'\nAliti Tove @ %s: %s', r.name, coalesce(r.pay_rate::text,'NO RATE')); end loop;

  -- ── (b)(c)(d) fixtures: three test caregivers, two homes in different LLCs
  select id, name into f1, f1n from facility where name like '#2 Love and Serenity II%' limit 1;
  select id, name into f2, f2n from facility where name like '#23 %' and llc_id is distinct from (select llc_id from facility where id = f1) limit 1;
  out := out || format(E'\n\nFIXTURE homes: %s / %s (LLC %s / %s)', f1n, f2n,
    (select llc_id from facility where id = f1), (select llc_id from facility where id = f2));
  insert into staff (id, first_name, last_name, status, role, pay_rate, pay_rate_type) values
    (tb, 'ZZDRYRUN', 'DefaultOnly',  'active', 'caregiver', 175, 'daily'),
    (tc, 'ZZDRYRUN', 'NoRate',       'active', 'caregiver', null, null),
    (td, 'ZZDRYRUN', 'HomeOverride', 'active', 'caregiver', 160, 'daily');
  -- tb: a role row at f1 that uses the default, NO row at f2.
  insert into staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status, pay_rate, pay_rate_type)
    values (tb, f1, 'caregiver', true, 'active', null, null),
           (td, f1, 'caregiver', true, 'active', 200, 'daily');
  -- Slots 8-10 (chk_slot is 1-10; (facility, date, slot) is unique; real shifts on 11/02 use 1-3).
  insert into schedule_assignment (staff_id, facility_id, service_date, slot, shift_start, shift_end, status)
    select x.sid, x.fid, d1, x.slot, (d1 + time '07:00') at time zone 'America/Los_Angeles',
           (d1 + 1 + time '06:59') at time zone 'America/Los_Angeles', 'scheduled'
      from (values (tb, f2, 8::smallint), (tc, f2, 9::smallint), (td, f1, 9::smallint), (td, f2, 10::smallint)) x(sid, fid, slot);

  select pay_rate into v from public.payout_rate_at_home() where staff_id = tb and facility_id = f2;
  out := out || E'\n(b) default 175, no row at ' || f2n || ': helper rate there = ' || coalesce(v::text,'NULL');
  for r in select paying_llc, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = tb
  loop out := out || format(E'\n    preview row [%s]: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.days, r.rate, r.gross, r.rate_missing); end loop;

  select pay_rate into v from public.payout_rate_at_home() where staff_id = tc and facility_id = f2;
  out := out || E'\n(c) no default, no row: helper rate at ' || f2n || ' = ' || coalesce(v::text,'NULL');
  for r in select paying_llc, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = tc
  loop out := out || format(E'\n    preview row [%s]: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.days, r.rate, r.gross, r.rate_missing); end loop;
  for r in select * from public.get_missing_pay_rates() where staff_id = tc
  loop out := out || format(E'\n    warning: "%s" (%s day(s), %s..%s)', r.message, r.days, r.first_date, r.last_date); end loop;

  select pay_rate into v from public.payout_rate_at_home() where staff_id = td and facility_id = f1;
  select pay_rate into v2 from public.payout_rate_at_home() where staff_id = td and facility_id = f2;
  out := out || format(E'\n(d) default 160, override 200 at %s: helper %s = %s, %s = %s', f1n, f1n, v, f2n, v2);
  for r in select paying_llc, worked_at, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = td order by 1
  loop out := out || format(E'\n    preview row [%s] %s: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.worked_at, r.days, r.rate, r.gross, r.rate_missing); end loop;
  -- (d') raise td's default: the override must hold, the other home must follow.
  update staff set pay_rate = 170 where id = td;
  select pay_rate into v from public.payout_rate_at_home() where staff_id = td and facility_id = f1;
  select pay_rate into v2 from public.payout_rate_at_home() where staff_id = td and facility_id = f2;
  out := out || format(E'\n(d'') default raised to 170: %s = %s, %s = %s', f1n, v, f2n, v2);

  -- ── C. No-pay-rate warning, default window ────────────────────────────────
  out := out || E'\n\nC. get_missing_pay_rates() window ' || (select window_start || '..' || window_end from public.payout_prep_window()) || ':';
  for r in select * from public.get_missing_pay_rates() where staff_id not in (tb, tc, td)
  loop out := out || format(E'\n  %s (%s day(s): %s timecard, %s board; %s..%s)', r.message, r.days, r.timecard_days, r.scheduled_days, r.first_date, r.last_date); end loop;

  -- ── E. Overlaps ───────────────────────────────────────────────────────────
  out := out || E'\n\nE. get_timecard_overlaps() default window:';
  for r in select * from public.get_timecard_overlaps()
  loop out := out || format(E'\n  [%s %s / %s %s, %s min] %s', r.timecard_id, r.work_date, r.other_timecard_id, r.other_work_date, r.overlap_minutes, r.message); end loop;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20')
   where staff_id = '20d8a7d6-fc57-4409-8efc-cca5d5e77404'
     and '5b4683ad-3f3d-4a29-95c0-95dba9e295d7' in (timecard_id, other_timecard_id)
     and 'b1239712-be07-41e8-867f-96766d65b2c3' in (timecard_id, other_timecard_id);
  out := out || E'\nE test: Donnovan 10/17 #4 + #30 pair listed: ' || n;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20')
   where '594d56d6-dc55-45a8-9ecc-a8b01a610f19' in (timecard_id, other_timecard_id);
  out := out || E'\nE test: pairs involving Donnovan 10/16 #4 card: ' || n;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20') where staff_id = '20d8a7d6-fc57-4409-8efc-cca5d5e77404';
  out := out || E'\nE test: all Donnovan pairs 10/14..10/20: ' || n;

  -- ── D. Yellow-box lines, 10/17..10/30 and current ─────────────────────────
  out := out || E'\n\nD. unapproved lines:';
  for r in select p.worker, l
             from (select * from _pv_after where ps in ('2026-10-17','2026-10-31')) p,
                  jsonb_array_elements(p.unapproved_lines) l
            order by l->>'group', l->>'date'
  loop out := out || format(E'\n  [%s] %s %s %s %s · %s%s · tc %s', r.l->>'group', r.worker, r.l->>'date', r.l->>'home', r.l->>'status',
         r.l->>'reason', coalesce(' · note: ' || (r.l->>'rejection_note'), ''), r.l->>'timecard_id'); end loop;
  out := out || E'\nunapproved_days total 10/17 period before/after: '
    || (select sum(unapproved_days) from _pv_before where ps = '2026-10-17') || ' / '
    || (select sum(unapproved_days) from _pv_after where ps = '2026-10-17');

  -- ── Non-caregiver rows for the record (not touched) ───────────────────────
  out := out || E'\n\nNON-CAREGIVER active rows (active staff), untouched:';
  for r in select sra.staff_role, count(*) c, count(*) filter (where sra.pay_rate is null) nul,
                  count(*) filter (where sra.pay_rate is not null and sra.pay_rate is distinct from s.pay_rate) diff
             from staff_role_assignment sra join staff s on s.id = sra.staff_id and s.status = 'active'
            where sra.status = 'active' and sra.staff_role <> 'caregiver' group by 1 order by 1
  loop out := out || format(E'\n  %s: %s rows, %s blank, %s differ from the default', r.staff_role, r.c, r.nul, r.diff); end loop;

  raise exception 'DRY RUN (rolled back)%', out;
end $dry$;
