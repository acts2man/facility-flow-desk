-- Close the open payout / pay-data functions: payroll tier only, and anon
-- loses EXECUTE.
--
-- Decision (Troy, 2026-10-12): anything that shows pay or creates payouts is
-- limited to public.can_run_payout()
-- (_has_functional_role(ARRAY['app_manager','executive_director','office_manager'])),
-- the same check #905 / #906 / #909 used.
--
-- Before (read from live 2026-10-12): none of the nine functions below had a
-- role check. With NO login (role anon) get_staff_payout_entries(uuid) returned
-- 99 rows with rate and net, and check_ach_enrollment_gaps(true) returned 7
-- rows. Seven of the nine had EXECUTE for PUBLIC and anon;
-- payout_rate_at_home had anon but not PUBLIC; check_unbacked_paid_timecards
-- had neither (authenticated only).
--
-- After: each function is its live text (pg_get_functiondef, md5 in
-- supabase/tests/close_payout_functions/00_live_*.sql) with ONE edit, listed in
-- supabase/tests/close_payout_functions/edits.json:
--
--   function                        kind              outside the tier
--   get_staff_payout_entries        sql, DEFINER      0 rows (outer WHERE)
--   get_staff_payment_history       sql, DEFINER      0 rows (outer WHERE)
--   payout_adjustment_lines         sql, invoker      '[]'   (WHERE)
--   payout_adjustment_lines_by_ids  sql, invoker      '[]'   (WHERE)
--   payout_rate_at_home             sql, invoker      0 rows (new WHERE)
--   get_payout_runs                 sql, invoker      0 rows (outer WHERE)
--   check_ach_enrollment_gaps       plpgsql, DEFINER  dry run: 0 rows;
--                                                     p_dry_run=false: 42501
--   check_unbacked_paid_timecards   plpgsql, DEFINER  dry run: 0 rows;
--                                                     p_dry_run=false: 42501
--   generate_disbursement_batch     plpgsql, invoker  42501 (writer)
--
-- Then REVOKE EXECUTE from PUBLIC and anon on all nine. authenticated,
-- service_role and postgres keep their explicit grants. Signatures, return
-- types, volatility, SECURITY DEFINER/INVOKER and search_path are unchanged.
--
-- Scheduled callers (cron.job, checked 2026-10-12):
--   * check-ach-enrollment-gaps-daily (jobid 14): check_ach_enrollment_gaps(false)
--   * check-unbacked-paid-timecards  (jobid 40): check_unbacked_paid_timecards(false, false)
-- Both run as postgres with no JWT, so auth.uid() is null and can_run_payout()
-- is false. The guard lets that caller through when auth.uid() is null AND
-- either the 'role' setting is service_role, or it is 'none' (no SET ROLE) and
-- session_user is postgres. Inside SECURITY DEFINER current_user is always the
-- owner (postgres), so current_user cannot tell a cron call from a PostgREST
-- one; the 'role' setting can (PostgREST runs SET LOCAL ROLE authenticated /
-- anon / service_role, cron does not). A signed-in request with no user (role
-- authenticated, no sub) does NOT get through. No other function changed here
-- has a cron, trigger or service-role caller.
--
-- Callers (checked 2026-10-12; full table in the PR body):
--   * get_staff_payout_entries: src/lib/payoutRunsData.js getStaffPayoutEntries
--     -> StaffPayoutRunsCard on /staff/:id, rendered only when showPayroll
--     (canAccessPayroll = the same three roles).
--   * get_staff_payment_history: src/pages/StaffDetail.jsx Payout History card,
--     query enabled only when showPayroll.
--   * payout_adjustment_lines: get_staff_payout_entries (above) and
--     get_payout_run_entries (DEFINER, raises unless can_run_payout()).
--   * payout_adjustment_lines_by_ids: get_staff_payment_history (above).
--   * payout_rate_at_home: generate_disbursement_batch, get_outstanding_payouts
--     (gated by #906), get_period_payout_preview (gated by #909). No client
--     call. schedulingData.js getStaffWithPayRate and staffDataHealth.js read
--     staff / staff_role_assignment directly, not this function.
--   * get_payout_runs: src/lib/payoutRunsData.js getPayoutRuns -> PayoutRunList
--     on /payout-runs (PAYROLL_PATHS).
--   * check_ach_enrollment_gaps: src/lib/achEnrollmentData.js fetchAchGaps
--     (always p_dry_run => true) -> /ach-setup page and AchSetupNavBadge, both
--     gated on platform role admin; all four live admins are in the tier. Plus
--     cron jobid 14.
--   * check_unbacked_paid_timecards: cron jobid 40 only. No client call.
--   * generate_disbursement_batch: payout_run_open (invoker, runs
--     assert_payout_run_access() first) -> /payout-runs. No client call.
--
-- Also (step 6): REVOKE EXECUTE from PUBLIC and anon, body unchanged, on six
-- SECURITY DEFINER functions with no role check whose only caller is pg_cron
-- (as postgres, the owner) and that no client, edge function, view, policy or
-- logged-out caller uses: check_mismatched_timesheet_links(boolean) [cron 48],
-- check_missing_timesheet_links() [cron 25], check_orphaned_timesheet_links()
-- [cron 20], check_pay_period_coverage() [cron 11], ensure_pay_periods(integer)
-- [cron 9] and drain_timesheet_link_dispatch() [cron 24]. authenticated and
-- service_role keep EXECUTE (not asked to change here).
--
-- Deliberately NOT changed: create_extra_days_payout, find_payee_matches,
-- get_adjustment_period_window (non-payroll roles use them), and every
-- function outside this list. See the PR body.
--
-- ─── ROLLBACK ──────────────────────────────────────────────────────────────
-- Run each supabase/tests/close_payout_functions/00_live_*.sql file (the live
-- definitions from before this migration, byte for byte, md5-checked by
-- scripts/verify-close-payout-functions-sql.sh), then:
--
-- GRANT EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.payout_rate_at_home() TO anon;
-- GRANT EXECUTE ON FUNCTION public.get_payout_runs(date, date) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.check_ach_enrollment_gaps(boolean) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.generate_disbursement_batch(date, date, text, boolean, boolean) TO PUBLIC, anon;
-- (check_unbacked_paid_timecards had no PUBLIC or anon grant before.)
-- GRANT EXECUTE ON FUNCTION public.check_mismatched_timesheet_links(boolean) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.check_missing_timesheet_links() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.check_orphaned_timesheet_links() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.check_pay_period_coverage() TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.ensure_pay_periods(integer) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.drain_timesheet_link_dispatch() TO PUBLIC, anon;

-- ── get_staff_payout_entries ──
CREATE OR REPLACE FUNCTION public.get_staff_payout_entries(p_staff_id uuid)
 RETURNS TABLE(entry_id uuid, batch_id uuid, batch_status text, period_start date, period_end date, llc_id text, llc_name text, facility_name text, days_worked numeric, rate numeric, gross_disbursement numeric, adjustments_total numeric, net_disbursement numeric, payment_method text, paid_date date, payment_reference text, payment_status text, vendor_id uuid, vendor_name text, adjustment_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with anchor as (
    select e2.id,
           row_number() over (
             partition by e2.batch_id, e2.staff_id, e2.llc_id
             order by (coalesce(e2.adjustments_total, 0) <> 0) desc,
                      e2.gross_disbursement desc nulls last,
                      e2.created_at) as rn
      from disbursement_entry e2
     where e2.staff_id = p_staff_id
  )
  select e.id, b.id, b.status, b.period_start, b.period_end,
         e.llc_id, coalesce(l.name, e.llc_id), f.name,
         e.days_worked, e.rate, e.gross_disbursement, e.adjustments_total, e.net_disbursement,
         e.payment_method, e.paid_date, e.payment_reference,
         coalesce(e.payment_status, 'pending'),
         v.id, v.name,
         case when an.rn = 1
              then public.payout_adjustment_lines(e.batch_id, e.staff_id, e.llc_id)
              else '[]'::jsonb end
  from disbursement_entry e
  join disbursement_batch b on b.id = e.batch_id
  join anchor an            on an.id = e.id
  left join llc l      on l.llc_id = e.llc_id
  left join facility f on f.id = e.facility_id
  left join vendor v   on v.staff_id = e.staff_id
  -- Payroll tier only; anyone else, and a call with no signed-in user, gets
  -- zero rows.
  where (select public.can_run_payout())
    and e.staff_id = p_staff_id
  order by b.period_end desc, b.period_start desc, e.created_at desc;
$function$;

-- ── get_staff_payment_history ──
CREATE OR REPLACE FUNCTION public.get_staff_payment_history(p_staff_id uuid)
 RETURNS TABLE(id uuid, pay_date date, period_start date, period_end date, llc_name text, facility_name text, method text, reference text, days numeric, rate numeric, gross numeric, adjustments_total numeric, loan_deduction numeric, net_amount numeric, payment_type text, taxable_1099 boolean, status text, source text, notes text, adjustment_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT cp.id, cp.pay_date, cp.period_start, cp.period_end,
         COALESCE(l.name, cp.llc_id), f.name, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source, cp.notes,
         public.payout_adjustment_lines_by_ids(cp.applied_adjustment_ids)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  LEFT JOIN facility f ON f.id = cp.facility_id
  -- Payroll tier only; anyone else, and a call with no signed-in user, gets
  -- zero rows.
  WHERE (SELECT public.can_run_payout())
    AND cp.staff_id = p_staff_id AND cp.status <> 'voided'
  ORDER BY cp.pay_date DESC, cp.created_at DESC;
$function$;

-- ── payout_adjustment_lines ──
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines(p_batch_id uuid, p_staff_id uuid, p_llc_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id',              a.id,
           'description',     a.description,
           'amount',          a.amount,
           'adjustment_type', a.adjustment_type,
           'service_date',    a.service_date,
           'period_start',    a.period_start,
           'period_end',      a.period_end,
           'days_count',      a.days_count)
         ORDER BY a.service_date NULLS LAST, a.created_at), '[]'::jsonb)
    FROM staff_payroll_adjustment a
   -- Payroll tier only; anyone else gets '[]'.
   WHERE (SELECT public.can_run_payout())
     AND a.applied_batch_id = p_batch_id
     AND a.staff_id = p_staff_id
     AND a.llc_id   = p_llc_id;
$function$;

-- ── payout_adjustment_lines_by_ids ──
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines_by_ids(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id',              a.id,
           'description',     a.description,
           'amount',          a.amount,
           'adjustment_type', a.adjustment_type,
           'service_date',    a.service_date,
           'period_start',    a.period_start,
           'period_end',      a.period_end,
           'days_count',      a.days_count)
         ORDER BY a.service_date NULLS LAST, a.created_at), '[]'::jsonb)
    FROM staff_payroll_adjustment a
   -- Payroll tier only; anyone else gets '[]'.
   WHERE (SELECT public.can_run_payout())
     AND a.id = ANY(COALESCE(p_ids, '{}'::uuid[]));
$function$;

-- ── payout_rate_at_home ──
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id
 -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Every SQL caller (generate_disbursement_batch,
 -- get_outstanding_payouts, get_period_payout_preview) is already tier-only.
 WHERE (SELECT public.can_run_payout());
$function$;

-- ── get_payout_runs ──
CREATE OR REPLACE FUNCTION public.get_payout_runs(p_period_start date, p_period_end date)
 RETURNS TABLE(llc_id text, llc_name text, batch_id uuid, status text, entry_count integer, total_gross numeric, total_adjustments numeric, total_net numeric, entries_paid bigint, entries_total bigint, approved_at timestamp with time zone, approved_by_name text, closed_at timestamp with time zone, closed_by_name text, preview_workers bigint, preview_net numeric, unconfirmed_days numeric, unapproved_reports bigint, llc_unassigned_rows bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with pv as (select v.paying_llc, v.net_payout, v.llc_unassigned,
                     v.unconfirmed_days, v.unapproved_days
              from get_period_payout_preview(p_period_start, p_period_end) v),
  -- ⚠️ THE OLD EXPRESSION COUNTED EVERY DAY OF A PARTLY-UNCONFIRMED WORKER.
  --     sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end)
  -- day_source is one label for the whole row, so a 'mixed' row — 13 signed
  -- days and 1 unsigned — contributed all 14. On 2026-08-22-2026-09-04 that
  -- read 56 across 6 workers where the true figure is 12: Atelaite Peti alone
  -- counted 14 for 4 unconfirmed days. Both counts now come STRAIGHT off the
  -- preview's own per-row columns, so this screen and the payout preview
  -- cannot report the same period differently — by construction, not by two
  -- expressions happening to agree.
  pv_agg as (select pv.paying_llc llc, count(*) workers, sum(coalesce(pv.net_payout,0)) net,
             sum(coalesce(pv.unconfirmed_days,0)) unconfirmed,
             sum(coalesce(pv.unapproved_days,0)) unapproved,
             count(*) filter (where pv.llc_unassigned) unassigned from pv group by pv.paying_llc),
  runs as (select b.* from disbursement_batch b where b.period_start=p_period_start
           and b.period_end=p_period_end and b.status in ('draft','approved','paid','closed')),
  paid_counts as (select e.batch_id, count(*) filter (where coalesce(e.payment_status,'pending')<>'pending') paid_n,
                  count(*) total_n from disbursement_entry e join runs r on r.id=e.batch_id group by e.batch_id)
  select coalesce(pv_agg.llc, runs.llc_id), coalesce(l.name, coalesce(pv_agg.llc, runs.llc_id)),
         runs.id, runs.status, runs.entry_count, runs.total_gross, runs.total_adjustments, runs.total_net,
         coalesce(pc.paid_n,0), coalesce(pc.total_n,0), runs.approved_at,
         nullif(btrim(coalesce(ua.first_name,'')||' '||coalesce(ua.last_name,'')),''),
         runs.closed_at, nullif(btrim(coalesce(uc.first_name,'')||' '||coalesce(uc.last_name,'')),''),
         coalesce(pv_agg.workers,0), coalesce(pv_agg.net,0), coalesce(pv_agg.unconfirmed,0),
         coalesce(pv_agg.unapproved,0), coalesce(pv_agg.unassigned,0)
  from pv_agg full outer join runs on runs.llc_id = pv_agg.llc
  left join llc l on l.llc_id = coalesce(pv_agg.llc, runs.llc_id)
  -- (pending_tc and this join are gone: the unapproved count is pv_agg's now.
  --  It also counted only 'pending', never 'rejected', and ignored pay_code,
  --  so it disagreed with the preview on both. A worker whose WHOLE period is
  --  unapproved reports still reaches pv_agg — the preview emits a zero-money
  --  row for them rather than leaving them out.)
  left join paid_counts pc on pc.batch_id = runs.id
  left join user_profile ua on ua.id = runs.approved_by
  left join user_profile uc on uc.id = runs.closed_by
  -- Payroll tier only; anyone else, and a call with no signed-in user, gets
  -- zero rows (the run totals below come straight off disbursement_batch).
  where (select public.can_run_payout())
    and coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;
$function$;

-- ── check_ach_enrollment_gaps ──
CREATE OR REPLACE FUNCTION public.check_ach_enrollment_gaps(p_dry_run boolean DEFAULT true)
 RETURNS TABLE(staff_id uuid, llc_id text, llc_name text, worker text, contact_email text, contact_phone text, days integer, exposure numeric, gap text, note text, account_last4 text, payday date, setup_by date, days_left integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare r record; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  -- Payroll tier only (can_run_payout), plus the two callers that have no
  -- signed-in user: the daily pg_cron job check-ach-enrollment-gaps-daily
  -- (runs as postgres, no SET ROLE, no JWT) and a service-role call. Inside
  -- SECURITY DEFINER current_user is always the owner, so the caller is read
  -- from the 'role' setting, which SET ROLE sets and a definer call leaves
  -- alone. Anyone else: a dry run gets zero rows; p_dry_run => false writes
  -- system_alert, so it is refused.
  if not (select public.can_run_payout())
     and not (auth.uid() is null
              and (current_setting('role') = 'service_role'
                   or (current_setting('role') = 'none' and session_user = 'postgres'))) then
    if not p_dry_run then
      raise exception 'Not authorized to run the ACH enrollment check' using errcode = '42501';
    end if;
    return;
  end if;
  drop table if exists _gaps;
  create temp table _gaps on commit drop as
  with horizon as (
    select p.period_start, p.period_end, p.pay_date from pay_period p
    where p.period_end >= v_today and p.period_start <= v_today + 21
  ),
  work as (
    select sa.staff_id sid, f.llc_id, sa.service_date wd
    from schedule_assignment sa join facility f on f.id=sa.facility_id
    where sa.service_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
    union
    select t.staff_id, f.llc_id, t.work_date
    from timecard t join facility f on f.id=t.facility_id
    where t.work_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
  ),
  agg as (
    select w.sid, coalesce(s.payout_llc_override, w.llc_id) as llc,
           count(*)::int as ndays, (count(*) * coalesce(s.pay_rate,0))::numeric as exposure,
           max(w.wd) as last_day
    from work w join staff s on s.id=w.sid
    where s.status='active'
      and coalesce(s.notes,'') not ilike '%LIVE CHECK ONLY by owner decision%'
    group by 1,2, s.pay_rate
  ),
  dated as (
    select a.*, (select min(h.pay_date) from horizon h
                 where a.last_day between h.period_start and h.period_end) as payday
    from agg a
  )
  select d.sid, d.llc, d.ndays, d.exposure, d.last_day, d.payday,
         coalesce(l.dba_name, l.name) as llc_name,
         s.first_name||' '||s.last_name as worker,
         s.contact_email, s.contact_phone,
         e.status as enroll_status,
         e.submitted_on,
         (select max(x.account_last4) from staff_llc_ach_enrollment x where x.staff_id=d.sid) as known_last4,
         -- has the person been submitted at the bank ANYWHERE, even without a last-4 recorded?
         exists (select 1 from staff_llc_ach_enrollment x
                 where x.staff_id=d.sid and x.status in ('pending','active')) as submitted_somewhere,
         (select max(g)::date from generate_series(d.payday - 14, d.payday - 1, '1 day') g
          where extract(dow from g) between 1 and 5
            and (select count(*) from generate_series(g, d.payday - 1, '1 day') g2
                 where extract(dow from g2) between 1 and 5) >= 3) as setup_by
  from dated d
  join staff s on s.id=d.sid
  join llc l on l.llc_id=d.llc
  left join staff_llc_ach_enrollment e on e.staff_id=d.sid and e.llc_id=d.llc
  where e.status is distinct from 'active'
    and not exists (
      select 1 from timecard tc join facility f2 on f2.id=tc.facility_id
      join staff s3 on s3.id=d.sid
      where tc.staff_id=d.sid and tc.notes ilike '%ACH%'
        and coalesce(s3.payout_llc_override, f2.llc_id) = d.llc);

  if not p_dry_run then
    for r in select * from _gaps loop
      insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, escalation_status)
      values ('ach_enrollment_gap','banking',
        case when r.exposure >= 1000 then 'critical' else 'warning' end,
        array['executive_director'], 'ach_gap:'||r.sid::text||':'||r.llc,
        r.worker||' needs an ACH payee set up at '||r.llc_name,
        r.ndays||' day(s), about $'||to_char(r.exposure,'FM999999.00')||'. '||
        case when r.enroll_status = 'pending'
               then 'Already submitted at the bank'||coalesce(' on '||to_char(r.submitted_on,'Mon DD'),'')||
                    ' - waiting on approval. Nothing to do but confirm it clears.'
             when r.known_last4 is not null
               then 'Account ...'||r.known_last4||' is already approved at another company, so this is just adding the payee.'
             when r.submitted_somewhere
               then 'They have supplied banking details and been submitted elsewhere - just add the payee here.'
             else 'No bank account on file anywhere - collect their banking details first.' end||
        ' Payday is '||to_char(r.payday,'Mon DD')||'. Submit to the bank by '||
        to_char(r.setup_by,'Mon DD')||' ('||(r.setup_by - v_today)||' day(s) from today) or they get a live check.',
        '/ach-setup', now(), 'staff','none')
      on conflict do nothing;
    end loop;
    update system_alert a set resolved_at=now(), resolved_by='system',
      resolved_notes='ACH enrollment is now active at this company.', updated_at=now()
    where a.context_key like 'ach_gap:%' and a.resolved_at is null
      and not exists (select 1 from _gaps g where 'ach_gap:'||g.sid::text||':'||g.llc = a.context_key);
  end if;

  return query select g.sid, g.llc, g.llc_name, g.worker, g.contact_email, g.contact_phone,
                      g.ndays, g.exposure,
                      coalesce(g.enroll_status,'not set up'),
                      case when g.enroll_status = 'pending'
                             then 'Submitted to the bank'||coalesce(' '||to_char(g.submitted_on,'Mon DD'),'')||' - awaiting approval'
                           when g.known_last4 is not null
                             then 'has ...'||g.known_last4||' elsewhere - just add the payee'
                           when g.submitted_somewhere
                             then 'banking details supplied - just add the payee here'
                           else 'NO ACCOUNT ANYWHERE - chase banking details' end,
                      g.known_last4, g.payday, g.setup_by, (g.setup_by - v_today)::int
               from _gaps g order by g.exposure desc;
end; $function$;

-- ── check_unbacked_paid_timecards ──
CREATE OR REPLACE FUNCTION public.check_unbacked_paid_timecards(p_dry_run boolean DEFAULT true, p_promote_warnings boolean DEFAULT false)
 RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days_count integer, days numeric, rate numeric, estimated numeric, marked_paid_on date, severity text, age_days integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  r       record;
  v_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
BEGIN
  -- Payroll tier only (can_run_payout), plus the two callers that have no
  -- signed-in user: the daily pg_cron job check-unbacked-paid-timecards
  -- (runs as postgres, no SET ROLE, no JWT) and a service-role call. Inside
  -- SECURITY DEFINER current_user is always the owner, so the caller is read
  -- from the 'role' setting, which SET ROLE sets and a definer call leaves
  -- alone. Anyone else: a dry run gets zero rows; p_dry_run => false writes
  -- system_alert, so it is refused.
  IF NOT (SELECT public.can_run_payout())
     AND NOT (auth.uid() IS NULL
              AND (current_setting('role') = 'service_role'
                   OR (current_setting('role') = 'none' AND session_user = 'postgres'))) THEN
    IF NOT p_dry_run THEN
      RAISE EXCEPTION 'Not authorized to run the unbacked paid timecard check' USING ERRCODE = '42501';
    END IF;
    RETURN;
  END IF;
  DROP TABLE IF EXISTS _unbacked;
  CREATE TEMP TABLE _unbacked ON COMMIT DROP AS
  WITH grp AS (
    SELECT v.staff_id, max(v.worker) AS worker, v.llc_id, max(v.llc_name) AS llc_name,
           v.period_start, v.period_end,
           count(*)::int AS days_count,
           sum(v.pay_days) AS days,
           max(v.rate) AS rate,
           round(sum(v.pay_days * v.rate), 2) AS estimated,
           max(v.updated_at AT TIME ZONE 'America/Los_Angeles')::date AS marked_paid_on
      FROM public.v_unbacked_paid_timecard v
     GROUP BY v.staff_id, v.llc_id, v.period_start, v.period_end
  )
  SELECT g.*,
         (v_today - g.period_end)::int AS age_days,
         CASE WHEN g.estimated > 2000 OR g.period_end < v_today - 30
              THEN 'critical' ELSE 'warning' END AS severity
    FROM grp g;

  IF NOT p_dry_run THEN
    FOR r IN SELECT * FROM _unbacked LOOP
      INSERT INTO system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, source_entity_id,
        llc_id, escalation_status, promotable)
      VALUES ('paid_without_payment_record', 'workforce',
        r.severity,
        ARRAY['executive_director','accounting_manager'],
        'unbacked_paid:' || r.staff_id::text || ':' || r.llc_id || ':' || r.period_start::text,
        r.worker || ' shows ' || r.days_count || ' paid day(s) at ' || r.llc_name
          || ' with no payment on record',
        'Pay period ' || to_char(r.period_start, 'Mon DD') || ' - ' || to_char(r.period_end, 'Mon DD YYYY')
          || '. ' || r.days_count || ' day(s)'
          || COALESCE(' at $' || to_char(r.rate, 'FM999999.00') || '/day', '')
          || ', about $' || to_char(COALESCE(r.estimated, 0), 'FM999999.00') || '. '
          || 'The days were flipped to paid on ' || to_char(r.marked_paid_on, 'Mon DD YYYY')
          || ', but no contractor payment was ever recorded against them, so '
          || r.worker || ' is not showing as owed on any screen. '
          || 'Find the payment in the bank statement and record it on the Payments screen, '
          || 'or send the days back to approved if no payment was made.',
        '/payments?tab=unreconciled', now(), 'staff', r.staff_id::text,
        r.llc_id, 'none',
        (r.severity = 'critical' OR p_promote_warnings))
      ON CONFLICT DO NOTHING;
    END LOOP;

    UPDATE system_alert a
       SET resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Every day in this group now has a payment on record, or was reverted to approved.',
           updated_at = now()
     WHERE a.context_key LIKE 'unbacked_paid:%'
       AND a.resolved_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM _unbacked g
          WHERE 'unbacked_paid:' || g.staff_id::text || ':' || g.llc_id || ':' || g.period_start::text
                = a.context_key);
  END IF;

  RETURN QUERY
    SELECT g.staff_id, g.worker, g.llc_id, g.llc_name, g.period_start, g.period_end,
           g.days_count, g.days, g.rate, g.estimated, g.marked_paid_on, g.severity, g.age_days
      FROM _unbacked g
     ORDER BY g.estimated DESC, g.worker;
END;
$function$;

-- ── generate_disbursement_batch ──
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_batch_id uuid; rec record; arec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric; v_fac uuid;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  v_seq int := 0; v_entry_id uuid;
  v_adj_sum numeric; v_adj_ids uuid[]; v_adj_lines jsonb;
  v_adj_total numeric := 0; v_applied int := 0; v_adj_only int := 0;
begin
  -- Payroll tier only. p_dry_run => false creates disbursement_batch and
  -- disbursement_entry rows, applies adjustments and (p_mark_paid) marks
  -- timecards paid; even a dry run lists every worker's rate and gross. So
  -- anyone else, and a call with no signed-in user, is refused. Its one SQL
  -- caller, payout_run_open, already runs assert_payout_run_access() first.
  if not (select public.can_run_payout()) then
    raise exception 'Not authorized to build payout runs' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  for rec in
    -- THE RATE AND ITS BASIS, from the shared definitions:
    -- public.payout_rate_at_home (the one #846 gave both payout screens) and
    -- public.payout_rate_type_at_home. Each returns EXACTLY ONE ROW per
    -- (worker, home): active rows only, aggregated before anything joins to
    -- them, falling back to the staff record. So these joins cannot fan out
    -- the day count, cannot read a TERMINATED role row, and cannot disagree
    -- with the screens that authorise this run.
    --
    -- Hoisted out of the loop on purpose. This used to be a per-iteration
    -- lookup; a set-returning helper called once per iteration would be work
    -- squared, so the days are aggregated first and the rate joined once.
    with worked as (
      select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days
      from timecard t
      where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'
        and t.work_date between p_period_start and p_period_end
      group by t.staff_id, t.facility_id
    )
    select w.staff_id, w.facility_id, w.days,
           r.pay_rate       as eff_rate,
           ty.pay_rate_type as eff_type,
           s.first_name||' '||s.last_name as eff_name
    from worked w
    left join staff s on s.id = w.staff_id
    left join public.payout_rate_at_home() r
           on r.staff_id = w.staff_id and r.facility_id = w.facility_id
    left join public.payout_rate_type_at_home() ty
           on ty.staff_id = w.staff_id and ty.facility_id = w.facility_id
    order by w.staff_id, w.facility_id
  loop
    v_rate := rec.eff_rate; v_type := rec.eff_type; v_name := rec.eff_name;

    if coalesce(v_type,'daily') <> 'daily' then continue; end if;

    select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name, 'daily', v_rate, rec.days, v_gross, 0, v_gross)
      returning id into v_entry_id;
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  for rec in
    -- ONE ROW PER WORKER, not one per primary role row. The direct join this
    -- replaces produced a loop iteration -- and therefore a disbursement_entry
    -- -- for EVERY matching row, so two active is_primary rows for one worker
    -- PAID THEM TWICE. Aggregated first, exactly like the rate: the primary
    -- home is the highest-paid active primary role row, ties broken by
    -- facility_id so the choice is deterministic.
    with primary_home as (
      select sra.staff_id,
             (array_agg(sra.facility_id
                        order by sra.pay_rate desc nulls last, sra.facility_id))[1] as facility_id
        from staff_role_assignment sra
       where sra.is_primary and sra.status='active' and sra.staff_id is not null
       group by sra.staff_id
    )
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           ph.facility_id, r.pay_rate as rate
    from staff s
    join primary_home ph on ph.staff_id = s.id
    left join public.payout_rate_at_home() r
           on r.staff_id = s.id and r.facility_id = ph.facility_id
    left join public.payout_rate_type_at_home() ty
           on ty.staff_id = s.id and ty.facility_id = ph.facility_id
    where s.status='active' and ty.pay_rate_type = 'monthly'
    order by s.id
  loop
    select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_factor := case rec.pay_frequency when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0
                  when 'one_time' then 1 else 1 end;
    v_gross := round(coalesce(rec.rate,0) * v_factor, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name, 'monthly', rec.rate, null, v_gross, 0, v_gross)
      returning id into v_entry_id;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',rec.name,'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  -- ── PASS 3: ADJUSTMENT-ONLY LINES ─────────────────────────────────────────
  -- Passes 1 and 2 build a payment line only from APPROVED WORK. An adjustment
  -- then attaches to an existing line. So a caregiver with money owed to them at
  -- an LLC where they logged no approved days in this period had that money
  -- silently dropped: no line to attach to, the adjustment stayed unapplied, and
  -- it rolled forward forever. That is exactly the case an Extra Days Payout
  -- creates ("take the weekend, we'll pay you") — the person did not work, which
  -- is the entire point.
  --
  -- POSITIVE SUMS ONLY, deliberately. Money owed TO a contractor can always be
  -- paid on a zero-work line. Money owed BY them cannot be collected from a check
  -- that does not exist, so a net-negative orphan is left unapplied to roll
  -- forward to a period where they actually earn something. Those are reported
  -- under 'unpayable_deductions' rather than disappearing.
  for rec in
    select a.staff_id, a.llc_id, sum(a.amount) as adj_sum
      from staff_payroll_adjustment a
     where a.applied = false
       and a.period_start <= p_period_end
       and (p_llc_id is null or a.llc_id = p_llc_id)
       and not exists (
             select 1 from jsonb_to_recordset(v_entries) as r(staff_id uuid, llc text)
              where r.staff_id = a.staff_id and r.llc = a.llc_id)
     group by a.staff_id, a.llc_id
    having sum(a.amount) > 0
  loop
    select s.first_name||' '||s.last_name into v_name from staff s where s.id = rec.staff_id;

    -- Show it against a real home in that LLC so the line is readable on the
    -- payout screens: their own assigned home if it belongs to this LLC, else
    -- the home they hold a role at, else any active home of the LLC.
    select f.id, f.name into v_fac, v_facname
      from facility f
     where f.llc_id = rec.llc_id and coalesce(f.status,'active') = 'active'
     order by (f.id = (select assigned_facility_id from staff where id = rec.staff_id)) desc,
              (exists (select 1 from staff_role_assignment sra
                        where sra.staff_id = rec.staff_id and sra.facility_id = f.id
                          and sra.status = 'active')) desc,
              f.home_number
     limit 1;

    v_count := v_count + 1; v_adj_only := v_adj_only + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, v_fac, rec.llc_id, v_name, 'adjustment_only', null, 0, 0, 0, 0)
      returning id into v_entry_id;
    end if;

    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',rec.llc_id,
      'basis','adjustment_only','rate',null,'days',0,'gross',0,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',0);
  end loop;

  for arec in
    select distinct on (r.staff_id, r.llc)
           r.seq, r.staff_id, r.llc, r.entry_id, r.gross
      from jsonb_to_recordset(v_entries)
        as r(seq int, entry_id uuid, staff_id uuid, llc text, gross numeric)
     where r.llc is not null and r.staff_id is not null
     order by r.staff_id, r.llc, r.gross desc, r.seq
  loop
    select coalesce(sum(a.amount), 0),
           coalesce(array_agg(a.id order by a.created_at, a.id), '{}'::uuid[]),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'type', a.adjustment_type, 'amount', a.amount,
             'description', a.description, 'period_start', a.period_start,
             'period_end', a.period_end, 'taxable_1099', a.taxable_1099
           ) order by a.created_at, a.id), '[]'::jsonb)
      into v_adj_sum, v_adj_ids, v_adj_lines
      from staff_payroll_adjustment a
     where a.applied = false
       and a.staff_id = arec.staff_id
       and a.llc_id   = arec.llc
       and a.period_start <= p_period_end;

    if coalesce(array_length(v_adj_ids, 1), 0) = 0 then continue; end if;

    v_adj_total := v_adj_total + v_adj_sum;

    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustments'], to_jsonb(round(v_adj_sum, 2)));
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustment_lines'], v_adj_lines);
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'net'], to_jsonb(round(arec.gross + v_adj_sum, 2)));

    if not p_dry_run then
      update disbursement_entry
         set adjustments_total = round(v_adj_sum, 2),
             net_disbursement  = round(gross_disbursement + v_adj_sum, 2)
       where id = arec.entry_id;

      update staff_payroll_adjustment
         set applied = true, applied_at = now(), applied_batch_id = v_batch_id
       where id = any(v_adj_ids) and applied = false;

      v_applied := v_applied + coalesce(array_length(v_adj_ids, 1), 0);
    end if;
  end loop;

  if not p_dry_run then
    update disbursement_batch
       set total_gross = v_total, total_adjustments = round(v_adj_total, 2),
           total_net = round(v_total + v_adj_total, 2), entry_count = v_count
     where id = v_batch_id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,
    'adjustment_only_entries',v_adj_only,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments_applied',v_applied,
    'negative_net_entries',(
      select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff,'llc',x.llc,'gross',x.gross,'net',x.net)), '[]'::jsonb)
        from jsonb_to_recordset(v_entries) as x(staff text, llc text, gross numeric, net numeric)
       where x.net < 0),
    'unpayable_deductions',(
      select coalesce(jsonb_agg(jsonb_build_object(
               'staff', s.first_name||' '||s.last_name, 'llc', d.llc_id, 'amount', round(d.adj_sum,2),
               'note','no earnings at this LLC this period - rolls forward')), '[]'::jsonb)
        from (select a.staff_id, a.llc_id, sum(a.amount) as adj_sum
                from staff_payroll_adjustment a
               where a.applied = false and a.period_start <= p_period_end
                 and (p_llc_id is null or a.llc_id = p_llc_id)
                 and not exists (
                       select 1 from jsonb_to_recordset(v_entries) as r(staff_id uuid, llc text)
                        where r.staff_id = a.staff_id and r.llc = a.llc_id)
               group by a.staff_id, a.llc_id having sum(a.amount) <= 0) d
        join staff s on s.id = d.staff_id),
    'entries',v_entries);
end; $function$;

REVOKE EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.payout_rate_at_home() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_payout_runs(date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_ach_enrollment_gaps(boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.generate_disbursement_batch(date, date, text, boolean, boolean) FROM PUBLIC, anon;

-- Cron-only definers (step 6): body unchanged, anon and PUBLIC lose EXECUTE.
REVOKE EXECUTE ON FUNCTION public.check_mismatched_timesheet_links(boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_missing_timesheet_links() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_orphaned_timesheet_links() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_pay_period_coverage() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.ensure_pay_periods(integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.drain_timesheet_link_dispatch() FROM PUBLIC, anon;
