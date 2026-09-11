-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS do_not_rehire boolean NOT NULL DEFAULT false;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS do_not_rehire_reason text;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS do_not_rehire_by uuid;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS do_not_rehire_at timestamptz;

UPDATE public.staff SET do_not_rehire = false WHERE do_not_rehire IS NULL;

CREATE INDEX IF NOT EXISTS idx_staff_do_not_rehire
  ON public.staff (id) WHERE do_not_rehire = true;

CREATE OR REPLACE FUNCTION public.block_schedule_for_do_not_rehire()
 RETURNS trigger
 LANGUAGE plpgsql
AS $fix$
declare
  v_flagged   boolean;
  v_name      text;
  v_reschedule boolean;
begin
  if NEW.staff_id is null then
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    v_reschedule :=
         (NEW.staff_id    is distinct from OLD.staff_id)
      or (NEW.service_date is distinct from OLD.service_date)
      or (NEW.facility_id  is distinct from OLD.facility_id)
      or (NEW.slot         is distinct from OLD.slot);
    if not v_reschedule then
      return NEW;
    end if;
  end if;

  select s.do_not_rehire, nullif(trim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')), '')
    into v_flagged, v_name
    from public.staff s
   where s.id = NEW.staff_id;

  if coalesce(v_flagged, false) = true then
    raise exception
      'DO NOT REHIRE: % (staff %) is permanently flagged and cannot be scheduled. Clear the DO NOT REHIRE flag on their staff profile first.',
      coalesce(v_name, 'This staff member'), NEW.staff_id
      using errcode = 'check_violation';
  end if;

  return NEW;
end;
$fix$;

drop trigger if exists trg_block_schedule_do_not_rehire on public.schedule_assignment;
CREATE TRIGGER trg_block_schedule_do_not_rehire
  BEFORE INSERT OR UPDATE ON public.schedule_assignment
  FOR EACH ROW EXECUTE FUNCTION public.block_schedule_for_do_not_rehire();

CREATE OR REPLACE FUNCTION public.block_reactivate_do_not_rehire()
 RETURNS trigger
 LANGUAGE plpgsql
AS $fix$
declare
  v_name text;
begin
  if coalesce(OLD.do_not_rehire, false) = true
     and coalesce(NEW.do_not_rehire, false) = true
     and (NEW.status is distinct from OLD.status)
     and coalesce(NEW.status, '') not in ('inactive', 'terminated') then
    v_name := nullif(trim(coalesce(OLD.first_name,'') || ' ' || coalesce(OLD.last_name,'')), '');
    raise exception
      'DO NOT REHIRE: % (staff %) is permanently flagged and cannot be reactivated. Clear the DO NOT REHIRE flag first.',
      coalesce(v_name, 'This staff member'), OLD.id
      using errcode = 'check_violation';
  end if;
  return NEW;
end;
$fix$;

drop trigger if exists trg_block_reactivate_do_not_rehire on public.staff;
CREATE TRIGGER trg_block_reactivate_do_not_rehire
  BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.block_reactivate_do_not_rehire();
