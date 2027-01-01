-- Fixture for the convert_to_resident() source_lead_id fix
-- (20261030180617_convert_to_resident_source_lead.sql).
-- Adds the columns convert_to_resident() touches, then creates the function
-- exactly as it was live before the fix (copied from
-- supabase/functions-snapshot/convert_to_resident.sql at 92252f5).
alter table public.resident add column if not exists gender text;
alter table public.resident add column if not exists move_in_date date;
alter table public.resident add column if not exists resident_match_key text;
alter table public.resident add column if not exists assigned_room_id uuid;
alter table public.resident add column if not exists assigned_bed_id uuid;
alter table public.lead add column if not exists gender text;
alter table public.lead add column if not exists converted_at timestamptz;
alter table public.lead add column if not exists stage_entered_at timestamptz;
alter table public.facility add column if not exists llc_id text;
alter table public.bed add column if not exists bed_label text;
alter table public.bed add column if not exists status text;

CREATE OR REPLACE FUNCTION public.convert_to_resident(p_lead_id uuid, p_bed_id uuid, p_move_in_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run         date := (now() at time zone 'America/Los_Angeles')::date;
  v_move_in     date := coalesce(p_move_in_date, v_run);
  ld            lead%rowtype;
  v_fac         uuid; v_room uuid; v_llc text; v_bed_label text;
  v_reuse       boolean := false;
  v_resident_id uuid; v_assignment_id uuid;
  v_match_key   text; v_action text;
begin
  select * into ld from lead where id = p_lead_id;
  if not found then return jsonb_build_object('ok',false,'error','lead not found'); end if;

  if ld.date_of_birth is null then
    return jsonb_build_object('ok',false,'error','lead has no date_of_birth — required to create a resident');
  end if;

  -- bed -> room -> facility -> llc
  select rm.facility_id, rm.id, f.llc_id, b.bed_label
    into v_fac, v_room, v_llc, v_bed_label
  from bed b
  join room rm on b.room_id = rm.id
  join facility f on rm.facility_id = f.id
  where b.id = p_bed_id;
  if not found then return jsonb_build_object('ok',false,'error','bed not found'); end if;

  -- bed must be vacant (no active assignment)
  if exists (select 1 from assignment where bed_id = p_bed_id and status = 'active') then
    return jsonb_build_object('ok',false,'error','bed is already occupied');
  end if;

  -- reuse the resident if this lead was already converted
  if ld.converted_resident_id is not null
     and exists (select 1 from resident where id = ld.converted_resident_id) then
    v_reuse := true;
    v_resident_id := ld.converted_resident_id;
    if exists (select 1 from assignment where resident_id = v_resident_id and status = 'active') then
      return jsonb_build_object('ok',false,'error','lead already converted and placed (resident has an active assignment)');
    end if;
  end if;

  v_action    := case when v_reuse then 'reuse_existing_resident' else 'create_resident' end;
  v_match_key := lower(trim(ld.first_name))||'|'||lower(trim(ld.last_name))||'|'||coalesce(ld.date_of_birth::text,'');

  -- DRY RUN
  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,
      'lead', ld.first_name||' '||ld.last_name, 'action', v_action,
      'facility_id', v_fac, 'room_id', v_room, 'bed_id', p_bed_id, 'bed_label', v_bed_label,
      'llc_id', v_llc, 'move_in_date', v_move_in, 'lead_status_after','placed');
  end if;

  -- REAL RUN
  if v_reuse then
    update resident set
      status='active', move_in_date=v_move_in,
      assigned_facility_id=v_fac, llc_id=v_llc, assigned_room_id=v_room, assigned_bed_id=p_bed_id
    where id = v_resident_id;
  else
    insert into resident (
      first_name, last_name, date_of_birth, gender, status, move_in_date,
      resident_match_key, assigned_facility_id, llc_id, assigned_room_id, assigned_bed_id
    ) values (
      ld.first_name, ld.last_name, ld.date_of_birth, ld.gender, 'active', v_move_in,
      v_match_key, v_fac, v_llc, v_room, p_bed_id
    ) returning id into v_resident_id;
  end if;

  insert into assignment (resident_id, bed_id, start_date, status)
  values (v_resident_id, p_bed_id, v_move_in, 'active')
  returning id into v_assignment_id;

  update bed set status = 'occupied' where id = p_bed_id;

  update lead set
    status='placed', converted_resident_id=v_resident_id, converted_at=now(), stage_entered_at=now()
  where id = p_lead_id;

  -- NOTE: lead-phase assessment re-pointing is a no-op until the assessment
  -- tables are added; revisit with that batch.

  return jsonb_build_object('ok',true,'dry_run',false,
    'action', v_action, 'resident_id', v_resident_id, 'assignment_id', v_assignment_id,
    'bed_id', p_bed_id, 'facility_id', v_fac, 'move_in_date', v_move_in);
end;
$function$
;
