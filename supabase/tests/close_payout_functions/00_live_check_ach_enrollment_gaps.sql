-- check_ach_enrollment_gaps VERBATIM from production (pg_get_functiondef, read
-- 2026-10-12, md5 9b69ab0447554d3c2ff6640f5e29986b). Loaded and md5-checked by
-- scripts/verify-close-payout-functions-sql.sh. Do not edit.
CREATE OR REPLACE FUNCTION public.check_ach_enrollment_gaps(p_dry_run boolean DEFAULT true)
 RETURNS TABLE(staff_id uuid, llc_id text, llc_name text, worker text, contact_email text, contact_phone text, days integer, exposure numeric, gap text, note text, account_last4 text, payday date, setup_by date, days_left integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare r record; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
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
