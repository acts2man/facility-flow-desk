-- 1) Derive placement_type from the resident's facility.
create or replace function public.derive_resident_placement_type()
returns trigger
language plpgsql
as $$
declare
  v_facility_type text;
begin
  if NEW.assigned_facility_id is null then
    return NEW;
  end if;

  if NEW.placement_type = 'transferred' then
    return NEW;
  end if;

  -- Respect a value that is already set, unless the resident has moved facilities.
  if TG_OP = 'INSERT' and NEW.placement_type is not null then
    return NEW;
  end if;

  if TG_OP = 'UPDATE'
     and NEW.assigned_facility_id is not distinct from OLD.assigned_facility_id
     and NEW.placement_type is not null then
    return NEW;
  end if;

  select facility_type into v_facility_type
    from public.facility
   where id = NEW.assigned_facility_id;

  if v_facility_type = 'main' then
    NEW.placement_type := 'in_house';
  elsif v_facility_type = 'bed_lease' then
    NEW.placement_type := 'bed_lease';
  end if;
  -- 'room_and_board' and any unrecognized type: leave placement_type untouched.

  return NEW;
end;
$$;

drop trigger if exists aa_derive_resident_placement_type on public.resident;
create trigger aa_derive_resident_placement_type
  before insert or update of assigned_facility_id, placement_type
  on public.resident
  for each row
  execute function public.derive_resident_placement_type();

comment on function public.derive_resident_placement_type() is
  'Sets resident.placement_type from facility.facility_type (main -> in_house, bed_lease -> bed_lease). Skips room_and_board facilities and never overwrites a value that was set deliberately unless the resident changes facility.';

-- 2) Backfill existing nulls. room_and_board facilities are excluded by the filter.
update public.resident r
   set placement_type = 'in_house'
  from public.facility f
 where f.id = r.assigned_facility_id
   and f.facility_type = 'main'
   and r.placement_type is null;

update public.resident r
   set placement_type = 'bed_lease'
  from public.facility f
 where f.id = r.assigned_facility_id
   and f.facility_type = 'bed_lease'
   and r.placement_type is null;

NOTIFY pgrst, 'reload schema';
