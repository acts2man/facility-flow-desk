-- get_payout_runs exactly as pg_get_functiondef returned it from the live
-- database (ntkmjjfjlipdqxkykrtw) on 2026-09-07.
--
--   md5    1a0a6ef58e6a29862bf566df1791b80a
--   length 2891
--
-- The second half of 20260907130000_payout_preview_approved_days_only.sql
-- patches this text. Note `pv_agg`:
--
--     sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end)
--
-- day_source is ONE LABEL FOR THE WHOLE ROW, so a 'mixed' worker — some signed
-- days, some not — has EVERY day counted as unconfirmed. For
-- 2026-08-22–2026-09-04 this reads 56 where the truth is 12, over-stating by 44
-- already-signed days across five companies.
--
-- ⚠️ DO NOT "TIDY" THIS. It is evidence, not source.

CREATE OR REPLACE FUNCTION public.get_payout_runs(p_period_start date, p_period_end date)
 RETURNS TABLE(llc_id text, llc_name text, batch_id uuid, status text, entry_count integer, total_gross numeric, total_adjustments numeric, total_net numeric, entries_paid bigint, entries_total bigint, approved_at timestamp with time zone, approved_by_name text, closed_at timestamp with time zone, closed_by_name text, preview_workers bigint, preview_net numeric, unconfirmed_days numeric, unapproved_reports bigint, llc_unassigned_rows bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with pv as (select v.paying_llc, v.days, v.net_payout, v.day_source, v.llc_unassigned
              from get_period_payout_preview(p_period_start, p_period_end) v),
  pv_agg as (select pv.paying_llc llc, count(*) workers, sum(coalesce(pv.net_payout,0)) net,
             sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end) unconfirmed,
             count(*) filter (where pv.llc_unassigned) unassigned from pv group by pv.paying_llc),
  pending_tc as (select coalesce(st.payout_llc_override, f.llc_id) llc, count(*) n
                 from timecard t join facility f on f.id=t.facility_id join staff st on st.id=t.staff_id
                 where t.work_date between p_period_start and p_period_end and t.status='pending'
                   and coalesce(t.is_time_off,false)=false group by 1),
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
         coalesce(ptc.n,0), coalesce(pv_agg.unassigned,0)
  from pv_agg full outer join runs on runs.llc_id = pv_agg.llc
  left join llc l on l.llc_id = coalesce(pv_agg.llc, runs.llc_id)
  left join pending_tc ptc on ptc.llc = coalesce(pv_agg.llc, runs.llc_id)
  left join paid_counts pc on pc.batch_id = runs.id
  left join user_profile ua on ua.id = runs.approved_by
  left join user_profile uc on uc.id = runs.closed_by
  where coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;
$function$
;
