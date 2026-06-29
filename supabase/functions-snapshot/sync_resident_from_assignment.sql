CREATE OR REPLACE FUNCTION public.sync_resident_from_assignment(p_resident_id text, p_bed_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_facility_id uuid;
  v_room_id     uuid;
  v_llc_id      text;
begin
  if coalesce(p_resident_id,'') = '' or coalesce(p_bed_id,'') = '' then
    raise exception 'sync_resident_from_assignment requires resident_id and bed_id';
  end if;

  select f.id, r.id, f.llc_id
    into v_facility_id, v_room_id, v_llc_id
  from public.bed b
  join public.room r     on r.id = b.room_id
  join public.facility f on f.id = r.facility_id
  where b.id = p_bed_id::uuid;

  if v_facility_id is null then
    raise exception 'sync_resident_from_assignment: no facility resolved for bed %', p_bed_id;
  end if;

  update public.resident
     set assigned_facility_id = v_facility_id,
         assigned_room_id     = v_room_id,
         assigned_bed_id      = p_bed_id::uuid,
         llc_id               = v_llc_id,
         updated_at           = now()
   where id = p_resident_id::uuid;

  if not found then
    raise exception 'sync_resident_from_assignment: resident % not found', p_resident_id;
  end if;

  return jsonb_build_object(
    'status','synced',
    'resident_id', p_resident_id,
    'assigned_facility_id', v_facility_id,
    'assigned_room_id', v_room_id,
    'assigned_bed_id', p_bed_id,
    'llc_id', v_llc_id
  );
end;
$function$
