-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.schedule_assignment ADD COLUMN IF NOT EXISTS break_3_start time without time zone;
ALTER TABLE public.schedule_assignment ADD COLUMN IF NOT EXISTS break_3_end   time without time zone;

CREATE OR REPLACE FUNCTION public.recompute_staggered_breaks(p_facility_id uuid, p_service_date date)
 RETURNS void LANGUAGE plpgsql AS $fix$
declare
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_locked boolean;
begin
  if p_facility_id is null or p_service_date is null then return; end if;
  if p_service_date < v_today then return; end if;
  select exists (select 1 from public.pay_period pp
     where pp.period_start <= p_service_date and pp.period_end >= p_service_date
       and coalesce(pp.status,'open') <> 'open') into v_locked;
  if v_locked then return; end if;
  with grp as (
    select sa.id, count(*) over () as cnt,
           row_number() over (order by sa.slot, sa.id) as pos
      from public.schedule_assignment sa
     where sa.facility_id = p_facility_id and sa.service_date = p_service_date),
  calc as (select g.id, least(g.cnt,3) as bucket, ((g.pos-1) % least(g.cnt,3))+1 as pidx from grp g),
  win (bucket,pidx,b1s,b1e,b2s,b2e,b3s,b3e) as (values
      (1,1,time '09:00',time '10:00',time '13:00',time '14:00',time '17:00',time '18:00'),
      (2,1,time '08:30',time '09:30',time '13:00',time '14:00',time '17:00',time '18:00'),
      (2,2,time '09:30',time '10:30',time '14:00',time '15:00',time '18:00',time '19:00'),
      (3,1,time '07:30',time '08:30',time '12:00',time '13:00',time '16:00',time '17:00'),
      (3,2,time '08:30',time '09:30',time '13:00',time '14:00',time '17:00',time '18:00'),
      (3,3,time '09:30',time '10:30',time '14:00',time '15:00',time '18:00',time '19:00')),
  target as (select c.id,w.b1s,w.b1e,w.b2s,w.b2e,w.b3s,w.b3e from calc c
               join win w on w.bucket=c.bucket and w.pidx=c.pidx)
  update public.schedule_assignment sa
     set break_1_start=t.b1s, break_1_end=t.b1e, break_2_start=t.b2s,
         break_2_end=t.b2e, break_3_start=t.b3s, break_3_end=t.b3e
    from target t
   where sa.id=t.id
     and not exists (select 1 from public.timecard tc
        where tc.staff_id=sa.staff_id and tc.facility_id=sa.facility_id and tc.work_date=sa.service_date)
     and (sa.break_1_start is distinct from t.b1s or sa.break_1_end is distinct from t.b1e
       or sa.break_2_start is distinct from t.b2s or sa.break_2_end is distinct from t.b2e
       or sa.break_3_start is distinct from t.b3s or sa.break_3_end is distinct from t.b3e);
end; $fix$;

CREATE OR REPLACE FUNCTION public.tg_stagger_breaks() RETURNS trigger LANGUAGE plpgsql AS $fix$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if TG_OP = 'DELETE' then
    perform public.recompute_staggered_breaks(OLD.facility_id, OLD.service_date);
    return OLD;
  end if;
  perform public.recompute_staggered_breaks(NEW.facility_id, NEW.service_date);
  if TG_OP='UPDATE' and (NEW.facility_id is distinct from OLD.facility_id
     or NEW.service_date is distinct from OLD.service_date) then
    perform public.recompute_staggered_breaks(OLD.facility_id, OLD.service_date);
  end if;
  return NEW;
end; $fix$;

DROP TRIGGER IF EXISTS trg_stagger_breaks ON public.schedule_assignment;
CREATE TRIGGER trg_stagger_breaks AFTER INSERT OR UPDATE OR DELETE ON public.schedule_assignment
  FOR EACH ROW EXECUTE FUNCTION public.tg_stagger_breaks();
