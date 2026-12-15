-- Rollback for 20261215041000_walkthrough_departure_needs_answers.sql: restores the three function bodies
-- exactly as read from live on 2026-12-14 (before the migration).

create or replace function public.walkthrough_stamp_departure(p_walkthrough_id uuid, p_photo_path text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if w.arrival_at is null then return jsonb_build_object('ok', false, 'error', 'Record your arrival photo first.'); end if;
  if not public.overseer__photo_ok(p_photo_path, w.id) then return jsonb_build_object('ok', false, 'error', 'The departure photo is missing or not valid.'); end if;
  if w.departure_at is null then
    update public.walkthrough set departure_at = now(), departure_photo_path = p_photo_path where id = w.id returning * into w;
  end if;
  return jsonb_build_object('ok', true, 'departure_at', w.departure_at);
end $function$;

create or replace function public.visit_skip_departure(p_walkthrough_id uuid, p_reason text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare w public.walkthrough; v public.walkthrough_visit;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if char_length(public.walkthrough_visit__trim(p_reason)) < 10 then
    return jsonb_build_object('ok', false, 'code', 'reason_too_short', 'error', 'Write at least 10 characters about why there is no departure photo.');
  end if;
  if char_length(p_reason) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Keep the reason under 500 characters.');
  end if;
  if w.arrival_at is null then
    return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.');
  end if;
  if w.is_practice then
    update public.walkthrough set departure_at = now(), departure_photo_path = null where id = w.id and departure_at is null;
    return jsonb_build_object('ok', true, 'practice', true);
  end if;
  if w.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_exists', 'error', 'Your departure is already recorded.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  update public.walkthrough_visit set departure_skipped = true, departure_skip_reason = p_reason where id = v.id;
  update public.walkthrough set departure_at = now(), departure_photo_path = null where id = w.id;   -- the departure trigger runs here
  select * into v from public.walkthrough_visit where id = v.id;
  return jsonb_build_object('ok', true, 'departure_at', v.departure_at, 'over', v.over, 'actual_minutes', v.actual_minutes,
    'late_checkout', v.late_checkout, 'minutes_reliable', v.minutes_reliable);
end $function$;

create or replace function public.walkthrough_get(p_walkthrough_id uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id;
  if not found or not (w.overseer_id = auth.uid() or (public.overseer__is_leadership() and not w.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w), 'answers', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'code', i.code, 'label', i.label, 'status', a.status,
      'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label, 'maintenance_route', a.maintenance_route, 'task_id', a.task_id) order by i.sort, i.code)
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb));
end $function$;

revoke all on function public.walkthrough_stamp_departure(uuid, text) from public, anon;
revoke all on function public.visit_skip_departure(uuid, text) from public, anon;
revoke all on function public.walkthrough_get(uuid) from public, anon;
grant execute on function public.walkthrough_stamp_departure(uuid, text) to authenticated;
grant execute on function public.visit_skip_departure(uuid, text) to authenticated;
grant execute on function public.walkthrough_get(uuid) to authenticated;
