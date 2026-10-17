-- get_payout_runs VERBATIM from production (pg_get_functiondef, read
-- 2026-10-12, md5 6ff7dd4e924cf67bc3a101444c624a3f). Loaded and md5-checked by
-- scripts/verify-close-payout-functions-sql.sh. Do not edit.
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
  where coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;
$function$;
