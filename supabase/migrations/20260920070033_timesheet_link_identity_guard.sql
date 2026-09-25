create or replace function public.enforce_timesheet_link_identity()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_staff uuid;
  v_fac   uuid;
  v_llc   text;
begin
  if TG_OP = 'UPDATE'
     and NEW.schedule_assignment_id is not distinct from OLD.schedule_assignment_id
     and NEW.staff_id               is not distinct from OLD.staff_id
     and NEW.facility_id            is not distinct from OLD.facility_id
     and NEW.llc_id                 is not distinct from OLD.llc_id then
    return NEW;
  end if;

  select sa.staff_id, sa.facility_id, f.llc_id
    into v_staff, v_fac, v_llc
    from schedule_assignment sa
    left join facility f on f.id = sa.facility_id
   where sa.id = NEW.schedule_assignment_id;

  if not found then return NEW; end if;

  if NEW.staff_id is distinct from v_staff then
    raise exception
      'timesheet_link staff_id % does not match schedule_assignment % (staff_id %)',
      NEW.staff_id, NEW.schedule_assignment_id, v_staff
      using errcode = 'check_violation',
            hint = 'A link''s staff_id must come from its own schedule_assignment row. If the shift was reassigned, issue a new link for the caregiver now on it.';
  end if;

  if NEW.facility_id is distinct from v_fac then
    raise exception
      'timesheet_link facility_id % does not match schedule_assignment % (facility_id %)',
      NEW.facility_id, NEW.schedule_assignment_id, v_fac
      using errcode = 'check_violation',
            hint = 'A link''s facility_id must come from its own schedule_assignment row.';
  end if;

  if v_llc is not null and NEW.llc_id is distinct from v_llc then
    raise exception
      'timesheet_link llc_id % does not match facility % (llc_id %)',
      NEW.llc_id, NEW.facility_id, v_llc
      using errcode = 'check_violation',
            hint = 'LLC is derived from Assignment -> Facility -> llc_id. See CLAUDE.md rule 3.';
  end if;

  return NEW;
end;
$$;

comment on function public.enforce_timesheet_link_identity() is
  'Refuses any timesheet_link whose staff_id, facility_id or llc_id disagrees with the schedule_assignment it references. Checks every INSERT; on UPDATE only when those columns (or schedule_assignment_id) are themselves changed, so revoking a stale link and stamping used_at both still work.';

drop trigger if exists trg_timesheet_link_identity on public.timesheet_link;
create trigger trg_timesheet_link_identity
  before insert or update on public.timesheet_link
  for each row
  execute function public.enforce_timesheet_link_identity();
