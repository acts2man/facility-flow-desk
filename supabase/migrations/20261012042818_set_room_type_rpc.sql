-- Vacancy Tracker: "Change type" on a room (private / shared_male / shared_female).
--
-- 1. public.can_change_room_type() — the gate. PRIMARY functional role
--    (functional_assignment.assigned_role, active profile) in
--    resident_services_coordinator, executive_director, app_manager,
--    office_manager. Same shape as is_legal_exec() / is_licensing_access();
--    additional_roles do NOT count. Client twin: canChangeRoomType() in
--    src/lib/permissions.js (ROOM_TYPE_CHANGE_ROLES); a test checks the lists match.
--
-- 2. public.set_room_type(room_id, new_type, reason, acknowledge_mismatch) —
--    the ONLY path the Vacancy Tracker's button uses. Refuses (42501) anyone
--    the gate refuses; only the three resident types (never caregiver/office);
--    a reason is required. If anyone CURRENTLY lives in the room (active
--    assignment -> bed -> room; never bed.status / resident.assigned_facility_id)
--    and the new type contradicts their recorded gender (female into
--    shared_male, male into shared_female; private never contradicts; blank or
--    'other' gender never contradicts), the change is ALLOWED but only with
--    p_acknowledge_mismatch = true. Writes exactly one audit_log row
--    (action 'update', entity_type 'room', field_changes room_type old/new,
--    notes = reason + contradicting residents).
--
-- Refused attempts are NOT logged: the refusal raises, which rolls back the
-- transaction, so an audit row written before it would vanish too. Logging
-- refusals would need an autonomous transaction (dblink/pg_background).
--
-- Unchanged on purpose: room's RLS policy "authenticated_all" (ALL, true) still
-- lets any signed-in login write room directly; tightening it needs the
-- owner's decision (FacilityDetail.jsx's room form writes through it today).

create or replace function public.can_change_room_type()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role = any (array[
        'resident_services_coordinator', 'executive_director', 'app_manager', 'office_manager'
      ])
  );
$$;

revoke all on function public.can_change_room_type() from public, anon;
grant execute on function public.can_change_room_type() to authenticated;

create or replace function public.set_room_type(
  p_room_id              uuid,
  p_new_type             text,
  p_reason               text,
  p_acknowledge_mismatch boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_id    uuid := auth.uid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_reason      text := nullif(btrim(coalesce(p_reason, '')), '');
  v_room        public.room%rowtype;
  v_facility    text;
  v_old         text;
  v_conflicts   jsonb;
  v_unknown     jsonb;
  v_actor_email text;
  v_actor_name  text;
  v_notes       text;
begin
  if v_actor_id is null or not public.can_change_room_type() then
    raise exception 'Only Resident Services, the Executive Director, the App Manager or the Operations Supervisor can change a room''s type.'
      using errcode = '42501';
  end if;

  if p_new_type is null or p_new_type not in ('private', 'shared_male', 'shared_female') then
    raise exception 'Room type must be private, shared_male or shared_female.'
      using errcode = '22023';
  end if;

  if v_reason is null then
    raise exception 'A reason is required to change a room''s type.'
      using errcode = '22023';
  end if;

  select * into v_room from public.room where id = p_room_id for update;
  if not found then
    raise exception 'Room not found.' using errcode = 'P0002';
  end if;

  v_old := nullif(btrim(coalesce(v_room.room_type, '')), '');
  if v_old is not distinct from p_new_type then
    raise exception 'This room is already %.', p_new_type using errcode = '22023';
  end if;

  select name into v_facility from public.facility where id = v_room.facility_id;

  -- Current residents of this room: active assignments only, resolved
  -- assignment -> bed -> room.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'resident_id', r.id,
      'name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
      'gender', r.gender
    ) order by r.last_name, r.first_name) filter (where
      (p_new_type = 'shared_male'   and r.gender = 'female') or
      (p_new_type = 'shared_female' and r.gender = 'male')
    ), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'resident_id', r.id,
      'name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, ''))
    ) order by r.last_name, r.first_name) filter (where
      p_new_type <> 'private' and (r.gender is null or r.gender not in ('male', 'female'))
    ), '[]'::jsonb)
  into v_conflicts, v_unknown
  from public.assignment a
  join public.bed b on b.id = a.bed_id
  join public.resident r on r.id = a.resident_id
  where a.status = 'active'
    and b.room_id = v_room.id;

  if jsonb_array_length(v_conflicts) > 0 and not coalesce(p_acknowledge_mismatch, false) then
    raise exception 'The new type contradicts % current resident(s); confirm the mismatch to save.', jsonb_array_length(v_conflicts)
      using errcode = 'P0001', hint = 'MISMATCH_NOT_ACKNOWLEDGED';
  end if;

  update public.room set room_type = p_new_type where id = v_room.id;

  -- Actor fields resolved the same way as record_audit_event().
  select up.email,
         coalesce(
           nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
           nullif(btrim(up.display_name), ''),
           'Unknown User (' || left(up.id::text, 8) || ')'
         )
    into v_actor_email, v_actor_name
    from public.user_profile up
   where up.id = v_actor_id;
  v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
  v_actor_name  := coalesce(v_actor_name, v_claims ->> 'email', 'Unknown User');

  v_notes := 'Room type change, ' || coalesce(v_facility, 'unknown home') || ' Rm ' || coalesce(v_room.room_number, '?')
          || ': ' || coalesce(v_old, 'not set') || ' -> ' || p_new_type
          || '. Reason: ' || v_reason;
  if jsonb_array_length(v_conflicts) > 0 then
    v_notes := v_notes || '. Residents who contradict the new type (acknowledged): '
      || (select string_agg((c ->> 'name') || ' (' || (c ->> 'gender') || ')', ', ')
            from jsonb_array_elements(v_conflicts) c);
  end if;
  if jsonb_array_length(v_unknown) > 0 then
    v_notes := v_notes || '. Residents with sex not recorded: '
      || (select string_agg(c ->> 'name', ', ') from jsonb_array_elements(v_unknown) c);
  end if;

  insert into public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, ip_address, user_agent, notes
  ) values (
    now(), v_actor_id, v_actor_email, v_actor_name, 'user',
    'mutation', 'update', 'room', v_room.id::text, null,
    jsonb_build_object('room_type', jsonb_build_object('old', v_old, 'new', p_new_type)),
    nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    v_headers ->> 'user-agent',
    v_notes
  );

  return jsonb_build_object(
    'room_id', v_room.id,
    'old_type', v_old,
    'new_type', p_new_type,
    'contradicting_residents', v_conflicts,
    'sex_not_recorded', v_unknown
  );
end;
$$;

revoke all on function public.set_room_type(uuid, text, text, boolean) from public, anon;
grant execute on function public.set_room_type(uuid, text, text, boolean) to authenticated;
