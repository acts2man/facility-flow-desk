CREATE OR REPLACE FUNCTION public.transfer_resident(p_resident_id uuid, p_new_bed_id uuid, p_transfer_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_last_day          date := p_transfer_date - 1;
  v_old_assignment    assignment%rowtype;
  v_old_bed_id        uuid;
  v_old_facility_id   uuid;
  v_old_fac_name      text;
  v_new_facility_id   uuid;
  v_new_fac_name      text;
  v_new_assignment_id uuid;
  v_is_same_facility  boolean;
  v_transfer_type     text;
  v_invoice_result    jsonb := null;
  v_history_status    text := 'written';
  v_active_count      int;
begin
  -- ── VALIDATE — nothing changes if any of these fail ───────────────────
  if p_resident_id is null or p_new_bed_id is null or p_transfer_date is null then
    raise exception 'transfer_resident: resident_id, new_bed_id and transfer_date are all required';
  end if;

  if not exists (select 1 from resident where id = p_resident_id) then
    raise exception 'transfer_resident: resident % not found', p_resident_id;
  end if;

  select count(*) into v_active_count
  from assignment where resident_id = p_resident_id and status = 'active';
  if v_active_count = 0 then
    raise exception 'transfer_resident: resident % has no active assignment to move from', p_resident_id;
  elsif v_active_count > 1 then
    raise exception 'transfer_resident: resident % has % active assignments (data error — expected 1)', p_resident_id, v_active_count;
  end if;

  select * into v_old_assignment
  from assignment where resident_id = p_resident_id and status = 'active'
  order by start_date desc limit 1;
  v_old_bed_id := v_old_assignment.bed_id;

  if p_transfer_date <= v_old_assignment.start_date then
    raise exception 'transfer_resident: transfer_date % must be after current placement start %',
      p_transfer_date, v_old_assignment.start_date;
  end if;

  if p_new_bed_id = v_old_bed_id then
    raise exception 'transfer_resident: destination bed is the same as the current bed';
  end if;

  select f.id, f.name into v_new_facility_id, v_new_fac_name
  from bed b join room rm on rm.id = b.room_id join facility f on f.id = rm.facility_id
  where b.id = p_new_bed_id;
  if v_new_facility_id is null then
    raise exception 'transfer_resident: destination bed % not found', p_new_bed_id;
  end if;

  if exists (select 1 from assignment where bed_id = p_new_bed_id and status = 'active') then
    raise exception 'transfer_resident: destination bed % is already occupied', p_new_bed_id;
  end if;

  select f.id, f.name into v_old_facility_id, v_old_fac_name
  from bed b join room rm on rm.id = b.room_id join facility f on f.id = rm.facility_id
  where b.id = v_old_bed_id;

  v_is_same_facility := (v_old_facility_id = v_new_facility_id);
  v_transfer_type    := case when v_is_same_facility then 'room_change' else 'cross_facility' end;

  -- ── MOVE — atomic from here; any unhandled error rolls all of it back ──
  -- 1. close old assignment + free old bed
  update assignment set end_date = v_last_day, status = 'completed', updated_at = now()
   where id = v_old_assignment.id;
  update bed set status = 'vacant', updated_at = now() where id = v_old_bed_id;

  -- 2. open new assignment + occupy new bed
  insert into assignment (resident_id, bed_id, start_date, status)
  values (p_resident_id, p_new_bed_id, p_transfer_date, 'active')
  returning id into v_new_assignment_id;
  update bed set status = 'occupied', updated_at = now() where id = p_new_bed_id;

  -- 3. old-home final invoice — only on a real home change, and protected so
  --    an invoice problem records itself instead of vanishing OR rolling back the move
  if not v_is_same_facility then
    begin
      v_invoice_result := generate_transfer_final_invoice(p_resident_id, v_old_facility_id, p_transfer_date);
    exception when others then
      v_invoice_result := jsonb_build_object('success', false, 'error', SQLERRM);
    end;
  else
    v_invoice_result := jsonb_build_object('success', true, 'skipped', 'same facility — no final invoice');
  end if;

  -- 4. sync resident to new placement (facility, room, bed, llc) — part of the
  --    atomic move; if this fails the whole transfer rolls back
  perform sync_resident_from_assignment(p_resident_id::text, p_new_bed_id::text);

  -- 5. move history — surfaced, not silent; wrapped so a schema mismatch can't
  --    break the transfer (we harden this once columns are confirmed)
  begin
    insert into move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
    values (p_resident_id, v_old_facility_id, v_new_facility_id, p_transfer_date, v_transfer_type);
  exception when others then
    v_history_status := 'failed: ' || SQLERRM;
  end;

  return jsonb_build_object(
    'success', true,
    'resident_id', p_resident_id,
    'transfer_type', v_transfer_type,
    'old_facility', v_old_fac_name,
    'new_facility', v_new_fac_name,
    'transfer_date', to_char(p_transfer_date, 'YYYY-MM-DD'),
    'old_last_day',  to_char(v_last_day, 'YYYY-MM-DD'),
    'new_assignment_id', v_new_assignment_id,
    'final_invoice', v_invoice_result,
    'move_history', v_history_status
  );
end;
$function$
