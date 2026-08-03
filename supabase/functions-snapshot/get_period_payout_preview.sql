CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text)
 LANGUAGE plpgsql
 STABLE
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
    and not exists (
      select 1 from timecard t2
       where t2.staff_id = sa.staff_id
         and t2.work_date = sa.service_date
    )
  ),
  alldays as (
    select sid, fid, wd, 'timecard'::text src from tc
    union all select sid, fid, wd, 'schedule'::text src from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names,', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl,
           'H'||f.home_number||' ('||f.llc_id||')' as loc, a.wd,
           coalesce(sra.pay_rate, st.pay_rate) as r,
           coalesce(st.payment_method,'(unset)') pm, a.src
    from alldays a
    join staff st on st.id=a.sid
    join facility f on f.id=a.fid
    left join staff_role_assignment sra on sra.staff_id=st.id and sra.facility_id=f.id
  ),
  agg as (
    select sid, w, ak, pl, pm, string_agg(distinct loc, ', ') loc,
           count(distinct wd) d, max(r) r,
           case when bool_or(src='timecard') and bool_or(src='schedule') then 'mixed'
                when bool_or(src='timecard') then 'timecard' else 'schedule' end as src
    from base group by sid, w, ak, pl, pm
  ),
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  ln as (select l.staff_id lsid, sum(l.installment_amount) amt from staff_loan l where l.status='active' group by l.staff_id),
  adj as (select a2.staff_id asid, sum(a2.amount) amt from staff_payroll_adjustment a2
          where a2.period_start=s and a2.period_end=e and not a2.applied group by a2.staff_id)
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         case when r.rn=1 then coalesce(ln.amt,0) else 0 end,
         case when r.rn=1 then coalesce(adj.amt,0) else 0 end,
         (r.d*r.r) - (case when r.rn=1 then coalesce(ln.amt,0) else 0 end)
                   + (case when r.rn=1 then coalesce(adj.amt,0) else 0 end),
         r.pm, (r.r is null), r.src
  from ranked r left join ln on ln.lsid=r.sid left join adj on adj.asid=r.sid
  order by r.w, r.pl;
end $function$
