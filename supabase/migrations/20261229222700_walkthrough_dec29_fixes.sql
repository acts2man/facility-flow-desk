-- Walkthrough fixes asked for on 2026-12-29 (owner):
--   1. "On walkthrough fire ext IF THE exp date is in the crm, remove from that home's walkthroughs."
--      The date check now lives in ONE item (KD07, service tag or receipt current). home_setup_read() returns the home's latest
--      fire extinguisher expiration on file, and the screen hides KD07 while that date is today or later (Pacific). P29 keeps the
--      in-person check (charged, easy to reach) for every home; its receipt wording moves to KD07, which homes without a date
--      on file still answer. An expired date shows KD07 again.
--   2. "Check drawers for kitchen walkthrough, we need to check for sharps; can be combined with a similar item."
--      Folded into TX02 (Kitchen: chemicals and cleaning supplies are locked), which now also names the kitchen drawers and sharps.
--   3. "Practice home: she clicked Everything else is met and it won't let her unclick it."
--      The screen now lets her untick it. Unticking clears the answers that button filled in. A cleared answer is sent as
--      {item_id, resident_label, clear: true}; walkthrough_save_answers deletes that one answer row of HER draft walkthrough, and only
--      while it is still Met and nothing (a repair or urgent alert) points at it. Everything else in the function is the live body.
-- Data change: three walkthrough_item rows' wording (labels and hint text). No item is added, removed or deactivated.

-- 1. home_setup_read: the live body plus fire_extinguisher_expires ------------------------------------------------------------
create or replace function public.home_setup_read(p_facility_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v jsonb;
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'bathrooms', hs.bathrooms, 'living_rooms', hs.living_rooms, 'staff_rooms', hs.staff_rooms, 'other_notes', hs.other_notes,
    'rooms', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'room_number', r.room_number, 'room_type', r.room_type, 'capacity', r.capacity,
        'hospice_bedridden', r.hospice_bedridden, 'care_kind', r.care_kind, 'mobility', r.mobility) order by r.room_number)
      from public.room r
      where r.facility_id = p_facility_id and r.status is distinct from 'inactive'
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb),
    -- The home's current fire extinguisher expiration = the latest expiration on file (Operations > Fire Extinguishers).
    'fire_extinguisher_expires', (select max(f.expiration_date) from public.facility_fire_extinguisher_service f
                                   where f.facility_id = p_facility_id))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;
revoke all on function public.home_setup_read(uuid) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;

-- 2. walkthrough_save_answers: the live body plus the "clear" answer --------------------------------------------------------
create or replace function public.walkthrough_save_answers(p_walkthrough_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.walkthrough; a jsonb; v_item uuid; v_status text; v_paths text[]; v_n int := 0; p text;
  v_route text; v_cat text; v_issue text; v_label text; v_cleared int := 0; v_del int;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then return jsonb_build_object('ok', false, 'error', 'Answers must be a list.'); end if;
  for a in select * from jsonb_array_elements(p_answers) loop
    v_item := nullif(a->>'item_id', '')::uuid;
    v_status := a->>'status';
    if v_item is null or not exists (select 1 from public.walkthrough_item where id = v_item and active) then
      return jsonb_build_object('ok', false, 'error', 'An answer points at an item that does not exist.');
    end if;
    -- Untick (2026-12-29): take back a Met answer. Only her own draft (checked above), only while it is still Met, and never a row a
    -- repair or an urgent alert points at. Same pause rule as answering.
    if coalesce(a->>'clear', '') = 'true' then
      if public.walkthrough_interruption__blocks(w.id) then
        raise exception 'Your walkthrough is paused. Resume it before you answer.' using errcode = '55000', hint = 'visit_interrupted';
      end if;
      v_label := nullif(btrim(a->>'resident_label'), '');
      delete from public.walkthrough_answer wa
       where wa.walkthrough_id = w.id and wa.item_id = v_item
         and coalesce(lower(btrim(wa.resident_label)), '') = coalesce(lower(v_label), '')
         and wa.status = 'met'
         and not exists (select 1 from public.overseer_repair_state rs where rs.answer_id = wa.id)
         and not exists (select 1 from public.overseer_urgent_outbox uo where uo.answer_id = wa.id);
      get diagnostics v_del = row_count;
      v_cleared := v_cleared + v_del;
      continue;
    end if;
    if v_status not in ('met', 'needs_attention', 'not_met', 'na') then
      return jsonb_build_object('ok', false, 'error', 'Pick Met, Needs attention, Not met or N/A.');
    end if;
    -- the maintenance choice: only 'self' or 'refer'. Kept only on a maintenance item answered Needs attention or Not met;
    -- on anything else it is stored as nothing, so a stale choice can never ride along.
    v_route := nullif(btrim(a->>'maintenance_route'), '');
    if v_route is not null and v_route not in ('self', 'refer') then
      return jsonb_build_object('ok', false, 'error', 'Choose \"I''ll handle it\" or \"Forward to leadership\".');
    end if;
    select i.category into v_cat from public.walkthrough_item i where i.id = v_item;
    if v_cat is distinct from 'maintenance' or v_status not in ('needs_attention', 'not_met') then v_route := null; end if;
    -- the Forms choice (owner decision 2026-12-18): Missing / Out of date (Not met) or Worn (Needs attention). Kept only on a
    -- 'files' item answered Needs attention or Not met, the same way as the maintenance choice.
    v_issue := nullif(btrim(a->>'form_issue'), '');
    if v_issue is not null and v_issue not in ('missing', 'out_of_date', 'worn') then
      return jsonb_build_object('ok', false, 'error', 'Pick Missing, Out of date, Worn or N/A.');
    end if;
    if v_cat is distinct from 'files' or v_status not in ('needs_attention', 'not_met') then v_issue := null; end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(a->'photo_paths', '[]'::jsonb)) x;
    foreach p in array v_paths loop
      if not public.overseer__photo_ok(p, w.id) then return jsonb_build_object('ok', false, 'error', 'A photo path is not valid.'); end if;
    end loop;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, note, urgent, photo_paths, resident_label, maintenance_route, form_issue)
    values (w.id, v_item, v_status, nullif(btrim(a->>'note'), ''), coalesce((a->>'urgent')::boolean, false), v_paths,
            nullif(btrim(a->>'resident_label'), ''), v_route, v_issue)
    on conflict (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), ''))) do update
      set status = excluded.status, note = excluded.note, urgent = excluded.urgent, photo_paths = excluded.photo_paths,
          maintenance_route = excluded.maintenance_route, form_issue = excluded.form_issue, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n, 'cleared', v_cleared);
end $$;
revoke all on function public.walkthrough_save_answers(uuid, jsonb) from public, anon;
grant execute on function public.walkthrough_save_answers(uuid, jsonb) to authenticated, service_role;

-- 3. item wording ----------------------------------------------------------------------------------------------------------------
update public.walkthrough_item set
  label = 'Fire extinguisher is charged and easy to reach (gauge in the green, nothing blocking it)',
  looks_like = 'Gauge in the red, missing, or blocked.',
  check_text = 'Look at the gauge and where it hangs.',
  then_text = 'Photo of the gauge. Task to Safety and compliance.',
  updated_at = now()
where code = 'P29';

update public.walkthrough_item set
  label = 'Fire extinguisher service tag or receipt is current (if store-bought, the receipt is within 1 year)',
  looks_like = 'Tag out of date, or no receipt from the last year.',
  check_text = 'Read the service tag, or find the receipt. Shown only when the CRM has no current expiration date for this home.',
  then_text = 'Photo of the tag or receipt. A task is created.',
  updated_at = now()
where code = 'KD07';

update public.walkthrough_item set
  label = 'Kitchen: chemicals, cleaning supplies and sharps are locked (open the kitchen drawers: knives, scissors, peelers)',
  looks_like = 'Cleaners, chemicals, knives or scissors in an unlocked cabinet or drawer.',
  check_text = 'Open every kitchen drawer and cabinet. Rule: 22 CCR 87309(a). Unchecked against official text.',
  then_text = 'Photo of the unlocked spot. A task is created.',
  updated_at = now()
where code = 'TX02';

do $$
begin
  if (select count(*) from public.walkthrough_item where code in ('P29','KD07','TX02') and active) <> 3 then
    raise exception 'Expected the three active items P29, KD07, TX02';
  end if;
end $$;
