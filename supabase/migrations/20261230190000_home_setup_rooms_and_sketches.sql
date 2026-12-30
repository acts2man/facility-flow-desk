-- Home Setup: who is in each room (pick from dropdowns), and the home's facility sketch (owner request 2026-12-30).
--
-- 1. WHO IS IN WHAT ROOM. A resident's placement stays Assignment -> Bed -> Room -> Facility. A move INSIDE one home only
--    changes assignment.bed_id in place (same as the existing swap_resident_bed_assignments): the facility and LLC do not change,
--    so billing (which reads the assignment's facility / LLC only), rates, invoices, move_history and occupancy counts are not
--    touched. It also keeps resident.assigned_bed_id / assigned_room_id and bed.status in step (the same fields transfer_resident
--    keeps). It never creates, ends or re-dates an assignment, so a resident with no room cannot be placed here (that stays on the
--    Assignments page, because placing starts billing) and an occupied bed cannot be emptied here (the person must be moved first).
--      home_room_occupants(home)         read: rooms, beds, who is in each bed, the home's residents, residents with no room
--      home_room_move(home, resident, bed, dry_run default true)   move into an empty bed, or swap with the person in that bed
--      home_room_log(home, limit)        who changed what, newest first
--    WHO: read = maintenance_review_scope_ok(home) (same as the rest of Home Setup). CHANGE = leadership (Home Director, Team Lead,
--    executive, app manager), the resident-records seats (can_change_resident_records()) or an Administrator Overseer for her own
--    home. Maintenance-only seats can read, not change. A mismatch with a male / female room is a WARNING in the preview, never a block.
--    History: home_room_move_log (RLS on, no client grant), one row per resident moved, written only by home_room_move.
-- 2. FACILITY SKETCH. Several pictures per home (label, e.g. "Main floor"), kept as history (soft remove, never deleted) so the
--    walkthrough can later be rebuilt from them. Private bucket home-sketches, signed links only. Same gate as the shutoff photos.
-- GRANTS: every function SECURITY DEFINER, search_path = public, pg_temp; PUBLIC and anon revoked; authenticated + service_role.
-- ROLLBACK: supabase/rollbacks/20261230190000_rollback_home_setup_rooms_and_sketches.sql

-- ── 1. move history ─────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.home_room_move_log (
  id               uuid primary key default gen_random_uuid(),
  facility_id      uuid not null references public.facility(id) on delete cascade,
  resident_id      uuid not null references public.resident(id) on delete cascade,
  from_bed_id      uuid references public.bed(id) on delete set null,
  to_bed_id        uuid references public.bed(id) on delete set null,
  from_label       text,
  to_label         text,
  swapped_with_id  uuid references public.resident(id) on delete set null,
  warnings         jsonb not null default '[]'::jsonb,
  moved_by         uuid references public.user_profile(id),
  moved_at         timestamptz not null default now()
);
comment on table public.home_room_move_log is
  'Who moved which resident to which bed inside one home, from Home Setup. Written only by home_room_move; read through home_room_log.';
create index if not exists home_room_move_log_home_idx on public.home_room_move_log (facility_id, moved_at desc);
alter table public.home_room_move_log enable row level security;
revoke all on table public.home_room_move_log from public, anon;
revoke all on table public.home_room_move_log from authenticated;
revoke truncate, references, trigger on table public.home_room_move_log from authenticated;

-- ── 2. who may change rooms ─────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.home_room_can_edit(p_facility_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
         public.overseer__is_leadership()
      or (public.can_change_resident_records() and (not public.overseer_lock_applies() or public.overseer__home_ok(p_facility_id)))
      or (public.overseer__is_overseer() and public.overseer__home_ok(p_facility_id)));
$$;
revoke all on function public.home_room_can_edit(uuid) from public, anon;
grant execute on function public.home_room_can_edit(uuid) to authenticated, service_role;

-- ── 3. read ─────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.home_room_occupants(p_facility_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not (coalesce(public.maintenance_review_scope_ok(p_facility_id), false) or coalesce(public.home_room_can_edit(p_facility_id), false)) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_edit', coalesce(public.home_room_can_edit(p_facility_id), false),
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', rm.id, 'room_number', rm.room_number, 'room_type', rm.room_type,
          'beds', coalesce((
            select jsonb_agg(jsonb_build_object('id', b.id, 'label', b.bed_label, 'resident_id', a.resident_id)
                             order by b.bed_label)
              from public.bed b
              left join public.assignment a on a.bed_id = b.id and a.status = 'active'
             where b.room_id = rm.id), '[]'::jsonb))
        order by rm.room_number)
      from public.room rm
     where rm.facility_id = p_facility_id and rm.status is distinct from 'inactive'
       and rm.room_type in ('private', 'shared_male', 'shared_female')), '[]'::jsonb),
    'residents', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'first_name', r.first_name, 'last_name', r.last_name, 'gender', r.gender,
                                          'bed_id', a.bed_id) order by r.last_name, r.first_name)
        from public.assignment a
        join public.bed b on b.id = a.bed_id
        join public.room rm on rm.id = b.room_id
        join public.resident r on r.id = a.resident_id
       where a.status = 'active' and rm.facility_id = p_facility_id
         and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false), '[]'::jsonb),
    'unplaced', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'first_name', r.first_name, 'last_name', r.last_name)
                       order by r.last_name, r.first_name)
        from public.resident r
       where r.assigned_facility_id = p_facility_id and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
         and not exists (select 1 from public.assignment a where a.resident_id = r.id and a.status = 'active')), '[]'::jsonb));
end $$;

create or replace function public.home_room_log(p_facility_id uuid, p_limit int default 50)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not (coalesce(public.maintenance_review_scope_ok(p_facility_id), false) or coalesce(public.home_room_can_edit(p_facility_id), false)) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'moved_at' desc) from (
      select jsonb_build_object(
        'moved_at', l.moved_at,
        'resident', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
        'from_label', l.from_label, 'to_label', l.to_label,
        'swapped_with', nullif(btrim(coalesce(o.first_name, '') || ' ' || coalesce(o.last_name, '')), ''),
        'warnings', l.warnings,
        'by', coalesce(nullif(btrim(coalesce(u.display_name, '')), ''), nullif(btrim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), ''), 'System')) as x
        from public.home_room_move_log l
        join public.resident r on r.id = l.resident_id
        left join public.resident o on o.id = l.swapped_with_id
        left join public.user_profile u on u.id = l.moved_by
       where l.facility_id = p_facility_id
       order by l.moved_at desc
       limit greatest(1, least(coalesce(p_limit, 50), 200))) t), '[]'::jsonb);
end $$;

-- ── 4. move or swap ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.home_room_move(p_facility_id uuid, p_resident_id uuid, p_bed_id uuid, p_dry_run boolean default true,
                                         p_expect_kind text default null, p_expect_other uuid default null, p_expect_from uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a_asg uuid; a_bed uuid; a_room uuid; a_rtype text; a_label text; a_name text; a_g text; a_fac uuid;
  b_asg uuid; b_res uuid; b_name text; b_g text;
  t_room uuid; t_rtype text; t_label text; t_fac uuid; t_rstatus text;
  v_warn jsonb := '[]'::jsonb;
  v_swap boolean;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
begin
  if auth.uid() is null or not coalesce(public.home_room_can_edit(p_facility_id), false) then
    raise exception 'Not allowed to change rooms in this home' using errcode = '42501';
  end if;
  p_dry_run := coalesce(p_dry_run, true);   -- anything but an explicit false is a preview
  if not p_dry_run and (p_expect_kind is null or p_expect_from is null) then
    return jsonb_build_object('ok', false, 'error', 'Preview the change first, then confirm it.');
  end if;
  -- one room change per home at a time: two people editing at once cannot put two residents in one bed or deadlock
  perform pg_advisory_xact_lock(hashtextextended('home_room_move:' || p_facility_id::text, 0));

  -- the resident: exactly one active assignment, in this home
  select a.id, a.bed_id, rm.id, rm.room_type, rm.room_number || ' / ' || b.bed_label, rm.facility_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), lower(coalesce(r.gender, ''))
    into a_asg, a_bed, a_room, a_rtype, a_label, a_fac, a_name, a_g
    from public.assignment a
    join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    join public.resident r on r.id = a.resident_id
   where a.resident_id = p_resident_id and a.status = 'active' and r.status = 'active' and not coalesce(r.is_soft_deleted, false)
   for update of a;
  if a_asg is null or a_fac is distinct from p_facility_id then
    return jsonb_build_object('ok', false, 'error', 'That resident does not have a room in this home. Placing a resident is done on the Assignments page.');
  end if;
  if (select count(*) from public.assignment where resident_id = p_resident_id and status = 'active') <> 1 then
    return jsonb_build_object('ok', false, 'error', 'That resident has more than one active placement. Fix it on the Assignments page first.');
  end if;

  -- the target bed: in this home, in a resident room that is in use
  select rm.id, rm.room_type, rm.room_number || ' / ' || b.bed_label, rm.facility_id, rm.status
    into t_room, t_rtype, t_label, t_fac, t_rstatus
    from public.bed b join public.room rm on rm.id = b.room_id
   where b.id = p_bed_id;
  if t_room is null or t_fac is distinct from p_facility_id or t_rstatus = 'inactive'
     or t_rtype is null or t_rtype not in ('private', 'shared_male', 'shared_female') then
    return jsonb_build_object('ok', false, 'error', 'That bed is not a resident bed in this home.');
  end if;
  if coalesce((select status from public.bed where id = p_bed_id), '') not in ('vacant', 'occupied') then
    return jsonb_build_object('ok', false, 'error', 'That bed is reserved or out of service. Use the Assignments page.');
  end if;
  if (select count(*) from public.assignment where bed_id = p_bed_id and status = 'active') > 1
     or (select count(*) from public.assignment where bed_id = a_bed and status = 'active') > 1 then
    return jsonb_build_object('ok', false, 'error', 'A bed here has more than one active person. Fix it on the Assignments page first.');
  end if;
  if p_bed_id = a_bed then
    return jsonb_build_object('ok', false, 'error', 'That resident is already in that bed.');
  end if;

  select a.id, a.resident_id, btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), lower(coalesce(r.gender, ''))
    into b_asg, b_res, b_name, b_g
    from public.assignment a join public.resident r on r.id = a.resident_id
   where a.bed_id = p_bed_id and a.status = 'active'
     and r.status = 'active' and not coalesce(r.is_soft_deleted, false)
   for update of a;
  v_swap := b_asg is not null;
  -- what the person confirmed must still be what happens (a bed that was empty at preview may have been filled since)
  if not p_dry_run and (p_expect_kind <> (case when v_swap then 'swap' else 'move' end)
                        or p_expect_from is distinct from a_bed or p_expect_other is distinct from b_res) then
    return jsonb_build_object('ok', false, 'error', 'Something changed in this home while you were choosing. Please pick again.');
  end if;
  if v_swap and (a_rtype is null or a_rtype not in ('private', 'shared_male', 'shared_female')
                 or (select status from public.room where id = a_room) = 'inactive') then
    return jsonb_build_object('ok', false, 'error', 'Trading places would send the other person to a room that is not a resident room. Use the Assignments page.');
  end if;
  if v_swap and (select count(*) from public.assignment where resident_id = b_res and status = 'active') <> 1 then
    return jsonb_build_object('ok', false, 'error', 'The person in that bed has more than one active placement. Fix it on the Assignments page first.');
  end if;

  -- warnings only (never a block): a man in a women's room and the other way round; a person with no gender on file in a shared room
  if exists (select 1 from public.lead l where l.target_bed_id = p_bed_id and l.status not in ('placed', 'closed_lost')) then
    v_warn := v_warn || to_jsonb('A lead has a tentative hold on ' || t_label || '.'); -- warning only, never a block
  end if;
  if t_rtype = 'shared_female' and a_g not like 'f%' then v_warn := v_warn || to_jsonb(a_name || ' would be in a women''s room (' || t_label || ').'); end if;
  if t_rtype = 'shared_male'   and a_g not like 'm%' then v_warn := v_warn || to_jsonb(a_name || ' would be in a men''s room (' || t_label || ').'); end if;
  if v_swap then
    if a_rtype = 'shared_female' and b_g not like 'f%' then v_warn := v_warn || to_jsonb(b_name || ' would be in a women''s room (' || a_label || ').'); end if;
    if a_rtype = 'shared_male'   and b_g not like 'm%' then v_warn := v_warn || to_jsonb(b_name || ' would be in a men''s room (' || a_label || ').'); end if;
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'kind', case when v_swap then 'swap' else 'move' end,
      'resident', a_name, 'from', a_label, 'to', t_label, 'other', b_name, 'other_id', b_res, 'from_bed_id', a_bed, 'warnings', v_warn);
  end if;

  -- same home: only the bed on the existing assignment changes (no new / ended assignment, no billing or move_history row)
  if v_swap then
    update public.assignment set bed_id = case id when a_asg then p_bed_id else a_bed end, updated_at = now()
     where id in (a_asg, b_asg);
    update public.resident set assigned_bed_id = case id when p_resident_id then p_bed_id else a_bed end,
                               assigned_room_id = case id when p_resident_id then t_room else a_room end, updated_at = now()
     where id in (p_resident_id, b_res);
    update public.bed set status = 'occupied', updated_at = now() where id in (a_bed, p_bed_id) and status is distinct from 'occupied';
    insert into public.home_room_move_log (facility_id, resident_id, from_bed_id, to_bed_id, from_label, to_label, swapped_with_id, warnings, moved_by)
    values (p_facility_id, p_resident_id, a_bed, p_bed_id, a_label, t_label, b_res, v_warn, v_actor),
           (p_facility_id, b_res, p_bed_id, a_bed, t_label, a_label, p_resident_id, v_warn, v_actor);
  else
    update public.assignment set bed_id = p_bed_id, updated_at = now() where id = a_asg;
    update public.resident set assigned_bed_id = p_bed_id, assigned_room_id = t_room, updated_at = now() where id = p_resident_id;
    update public.bed set status = 'vacant', updated_at = now() where id = a_bed;
    update public.bed set status = 'occupied', updated_at = now() where id = p_bed_id;
    insert into public.home_room_move_log (facility_id, resident_id, from_bed_id, to_bed_id, from_label, to_label, warnings, moved_by)
    values (p_facility_id, p_resident_id, a_bed, p_bed_id, a_label, t_label, v_warn, v_actor);
  end if;
  return jsonb_build_object('ok', true, 'dry_run', false, 'kind', case when v_swap then 'swap' else 'move' end, 'warnings', v_warn);
end $$;

revoke all on function public.home_room_occupants(uuid) from public, anon;
revoke all on function public.home_room_log(uuid, int) from public, anon;
revoke all on function public.home_room_move(uuid, uuid, uuid, boolean, text, uuid, uuid) from public, anon;
grant execute on function public.home_room_occupants(uuid) to authenticated, service_role;
grant execute on function public.home_room_log(uuid, int) to authenticated, service_role;
grant execute on function public.home_room_move(uuid, uuid, uuid, boolean, text, uuid, uuid) to authenticated, service_role;

-- ── 5. facility sketches ────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.home_sketch (
  id          uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  label       text check (label is null or length(label) <= 100),
  photo_path  text not null check (length(photo_path) <= 200),
  note        text check (note is null or length(note) <= 1000),
  created_by  uuid references public.user_profile(id),
  created_at  timestamptz not null default now(),
  removed_at  timestamptz,
  removed_by  uuid references public.user_profile(id)
);
comment on table public.home_sketch is
  'Scanned or photographed facility sketches per home, kept as history (removed = hidden, never deleted). Written only by home_sketch_add / home_sketch_remove.';
create index if not exists home_sketch_home_idx on public.home_sketch (facility_id, created_at desc);
alter table public.home_sketch enable row level security;
revoke all on table public.home_sketch from public, anon;
revoke all on table public.home_sketch from authenticated;
revoke truncate, references, trigger on table public.home_sketch from authenticated;

create or replace function public.home_sketch_photo_ok(p_name text)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  if auth.uid() is null then return false; end if;
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then
    return false;
  end if;
  v_fac := split_part(p_name, '/', 1)::uuid;
  return coalesce(public.maintenance_review_scope_ok(v_fac), false);
end $$;

create or replace function public.home_sketch_list(p_facility_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.maintenance_review_scope_ok(p_facility_id), false) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'photo_path', s.photo_path, 'note', s.note, 'created_at', s.created_at)
                     order by s.created_at desc)
      from public.home_sketch s where s.facility_id = p_facility_id and s.removed_at is null), '[]'::jsonb);
end $$;

create or replace function public.home_sketch_add(p_facility_id uuid, p_label text, p_photo_path text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_path  text := nullif(btrim(coalesce(p_photo_path, '')), '');
begin
  if auth.uid() is null or not coalesce(public.maintenance_review_scope_ok(p_facility_id), false) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  if v_path is null or not (split_part(v_path, '/', 1) = p_facility_id::text and public.home_sketch_photo_ok(v_path)) then
    return jsonb_build_object('ok', false, 'error', 'That picture does not belong to this home.');
  end if;
  if length(coalesce(v_label, '')) > 100 or length(coalesce(v_note, '')) > 1000 then
    return jsonb_build_object('ok', false, 'error', 'The label or note is too long.');
  end if;
  insert into public.home_sketch (facility_id, label, photo_path, note, created_by)
  values (p_facility_id, v_label, v_path, v_note, public.effective_actor_uuid(auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.home_sketch_remove(p_facility_id uuid, p_sketch_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.maintenance_review_scope_ok(p_facility_id), false) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  update public.home_sketch set removed_at = now(), removed_by = public.effective_actor_uuid(auth.uid())
   where id = p_sketch_id and facility_id = p_facility_id and removed_at is null;
  if not found then return jsonb_build_object('ok', false, 'error', 'That sketch was not found.'); end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_sketch_photo_ok(text) from public, anon;
revoke all on function public.home_sketch_list(uuid) from public, anon;
revoke all on function public.home_sketch_add(uuid, text, text, text) from public, anon;
revoke all on function public.home_sketch_remove(uuid, uuid) from public, anon;
grant execute on function public.home_sketch_photo_ok(text) to authenticated, service_role;
grant execute on function public.home_sketch_list(uuid) to authenticated, service_role;
grant execute on function public.home_sketch_add(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.home_sketch_remove(uuid, uuid) to authenticated, service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('home-sketches', 'home-sketches', false, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "home_sketches_select" on storage.objects;
create policy "home_sketches_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'home-sketches' and public.home_sketch_photo_ok(name));

drop policy if exists "home_sketches_insert" on storage.objects;
create policy "home_sketches_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'home-sketches' and public.home_sketch_photo_ok(name));
