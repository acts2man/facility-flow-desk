-- 2026 payout import: hold the 1,585 "paid with no payment record" timecards for verification instead of alerting.
--
-- Leadership decision 2026-12-18: the 2026 payouts will be imported (starting the week of Dec 21). Until then the
-- timecards stay marked paid, the alerts stop, and when the payouts are imported each held group is checked and any
-- difference is flagged.
--
-- Read-only facts from live 2026-12-18: v_unbacked_paid_timecard = 1,585 timecards in 198 staff/company/pay-period
-- groups, pay periods 2026-06-27 to 2026-08-21; 198 open 'paid_without_payment_record' alerts, none linked to a task.
-- check_unbacked_paid_timecards() live body md5 ffd55e830d9f7381727d88e42ac9d182 (= 20261012133157).
--
-- What changes (no timecard, payment or billing row is written):
--   1. payout_import_hold: one row per group, with the exact timecard ids (snapshot), the estimate shown in the alert,
--      status awaiting_import / matched / amount_differs / still_unpaid, and review_by 2027-03-31. RLS on; only the
--      payroll tier (can_run_payout()) can read it; nobody signed in can write it.
--   2. check_unbacked_paid_timecards(): the live body plus ONE condition: a timecard held awaiting import (until its
--      review_by date) is left out. A held timecard after review_by alerts again exactly as before.
--   3. payout_import_hold_reconcile(p_dry_run default true, p_final default false): for each held group whose timecards
--      all now carry a payment (or were sent back to approved), compares the linked payments' gross with the estimate:
--      within $1 -> matched; otherwise amount_differs and one alert 'payout_import_discrepancy'. With p_final, a group
--      still unpaid becomes still_unpaid with the same alert. Run it after each import batch, and p_final once the
--      2026 import is finished.
--   4. Seeds the 198 groups and resolves their 198 open alerts with a note saying why.
-- Rollback: supabase/rollbacks/20261218142500_rollback_payout_import_hold.sql

create table if not exists public.payout_import_hold (
  id              uuid primary key default gen_random_uuid(),
  staff_id        uuid not null,
  llc_id          text not null,
  period_start    date not null,
  period_end      date,
  timecard_ids    uuid[] not null,
  timecard_count  integer not null,
  estimated       numeric,
  status          text not null default 'awaiting_import'
                  check (status in ('awaiting_import','matched','amount_differs','still_unpaid')),
  review_by       date not null default date '2027-03-31',
  imported_gross  numeric,
  checked_at      timestamptz,
  note            text,
  created_at      timestamptz not null default now(),
  unique (staff_id, llc_id, period_start)
);

alter table public.payout_import_hold enable row level security;
revoke all on table public.payout_import_hold from public, anon, authenticated;
grant select on table public.payout_import_hold to authenticated;
drop policy if exists payout_import_hold_select_payroll on public.payout_import_hold;
create policy payout_import_hold_select_payroll on public.payout_import_hold
  for select to authenticated using ((select public.can_run_payout()));
create index if not exists payout_import_hold_timecards_gin on public.payout_import_hold using gin (timecard_ids);

comment on table public.payout_import_hold is
  'Timecards marked paid with no payment record, held for verification by the 2026 payout import (Leadership 2026-12-18). Read by check_unbacked_paid_timecards and payout_import_hold_reconcile.';

CREATE OR REPLACE FUNCTION public.check_unbacked_paid_timecards(p_dry_run boolean DEFAULT true, p_promote_warnings boolean DEFAULT false)
 RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days_count integer, days numeric, rate numeric, estimated numeric, marked_paid_on date, severity text, age_days integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
     WHERE NOT EXISTS (SELECT 1 FROM public.payout_import_hold h
                        WHERE h.status = 'awaiting_import'
                          AND h.review_by >= v_today
                          AND v.timecard_id = ANY (h.timecard_ids))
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

revoke all on function public.check_unbacked_paid_timecards(boolean, boolean) from public, anon;

create or replace function public.payout_import_hold_reconcile(p_dry_run boolean default true, p_final boolean default false)
returns table(hold_id uuid, staff_id uuid, llc_id text, period_start date, estimated numeric,
              imported_gross numeric, still_unpaid integer, new_status text)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
#variable_conflict use_column
declare
  r record;
begin
  -- Same gate as check_unbacked_paid_timecards: payroll tier, or no login (pg_cron / postgres / service role).
  if not (select public.can_run_payout())
     and not (auth.uid() is null
              and (current_setting('role') = 'service_role'
                   or (current_setting('role') = 'none' and session_user = 'postgres'))) then
    raise exception 'Not authorized to reconcile the payout import hold' using errcode = '42501';
  end if;

  for r in
    select h.*,
           (select count(*)::int from public.timecard t
             where t.id = any (h.timecard_ids) and t.status = 'paid' and t.contractor_payment_id is null) as unpaid,
           (select coalesce(sum(coalesce(cp.gross, cp.net_amount)), 0) from public.contractor_payment cp
             where coalesce(cp.status, '') <> 'voided'
               and cp.id in (select t.contractor_payment_id from public.timecard t
                              where t.id = any (h.timecard_ids) and t.contractor_payment_id is not null)) as gross
      from public.payout_import_hold h
     where h.status = 'awaiting_import'
     order by h.period_start, h.staff_id
  loop
    if r.unpaid > 0 and not p_final then
      continue;  -- not imported yet
    end if;

    hold_id := r.id; staff_id := r.staff_id; llc_id := r.llc_id; period_start := r.period_start;
    estimated := r.estimated; imported_gross := r.gross; still_unpaid := r.unpaid;
    new_status := case when r.unpaid > 0 then 'still_unpaid'
                       when abs(r.gross - coalesce(r.estimated, 0)) <= 1 then 'matched'
                       else 'amount_differs' end;

    if not p_dry_run then
      update public.payout_import_hold h
         set status = new_status, imported_gross = r.gross, checked_at = now(),
             note = case new_status
                      when 'matched' then 'Imported payments match the estimate.'
                      when 'amount_differs' then 'Imported payments total $' || to_char(r.gross, 'FM999999990.00')
                           || ', estimate was $' || to_char(coalesce(r.estimated, 0), 'FM999999990.00') || '.'
                      else r.unpaid || ' timecard(s) still have no payment after the 2026 payout import.' end
       where h.id = r.id;

      if new_status <> 'matched' then
        insert into public.system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at, source_entity_type, source_entity_id,
          llc_id, escalation_status, promotable)
        select 'payout_import_discrepancy', 'workforce', 'warning',
               array['executive_director','accounting_manager'],
               'payout_import:' || r.id::text,
               btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, ''))
                 || case when new_status = 'still_unpaid' then ': paid days still have no payment after the payout import'
                         else ': imported payout differs from the paid days' end,
               'Pay period ' || to_char(r.period_start, 'Mon DD') || ' - ' || to_char(r.period_end, 'Mon DD YYYY') || '. '
                 || r.timecard_count || ' day(s) marked paid, estimate $' || to_char(coalesce(r.estimated, 0), 'FM999999990.00')
                 || ', imported payments $' || to_char(r.gross, 'FM999999990.00')
                 || case when r.unpaid > 0 then ', ' || r.unpaid || ' day(s) with no payment' else '' end
                 || '. Check the bank record and correct the payment or the days.',
               '/payments?tab=unreconciled', now(), 'staff', r.staff_id::text,
               r.llc_id, 'none', false
          from public.staff s where s.id = r.staff_id
        on conflict do nothing;
      end if;
    end if;
    return next;
  end loop;
end $fn$;

revoke all on function public.payout_import_hold_reconcile(boolean, boolean) from public, anon;
grant execute on function public.payout_import_hold_reconcile(boolean, boolean) to authenticated, service_role;

-- Seed: the 198 groups the check reported on 2026-12-18 (pay periods 2026-06-27 to 2026-08-21). Later pay periods are
-- NOT held: a new unbacked timecard still alerts.
insert into public.payout_import_hold (staff_id, llc_id, period_start, period_end, timecard_ids, timecard_count, estimated, note)
select v.staff_id, v.llc_id, v.period_start, max(v.period_end),
       array_agg(v.timecard_id order by v.work_date), count(*)::int,
       round(sum(v.pay_days * v.rate), 2),
       'Marked paid, waiting for the 2026 payout import to verify (Leadership 2026-12-18).'
  from public.v_unbacked_paid_timecard v
 where v.period_start >= date '2026-01-01' and v.period_end <= date '2026-08-31'
 group by v.staff_id, v.llc_id, v.period_start
on conflict (staff_id, llc_id, period_start) do nothing;

update public.system_alert a
   set resolved_at = now(), resolved_by = 'system',
       resolved_notes = 'Held for the 2026 payout import (Leadership decision): the days stay marked paid and are checked when the payouts are imported. Any difference raises a payout_import_discrepancy alert.',
       updated_at = now()
 where a.alert_type = 'paid_without_payment_record'
   and a.resolved_at is null
   and exists (select 1 from public.payout_import_hold h
                where h.status = 'awaiting_import'
                  and a.context_key = 'unbacked_paid:' || h.staff_id::text || ':' || h.llc_id || ':' || h.period_start::text);
