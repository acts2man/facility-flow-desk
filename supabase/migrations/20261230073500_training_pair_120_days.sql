-- Training pairs (overseer_cover rows whose note is exactly 'Training pair') may run up to 120 days; every other cover window stays at 30.
-- Owner request 2026-12-29 (a training pair of about 3 months). Only the window-length rule changes: the table CHECK and the length test in
-- overseer_cover_set. Body otherwise identical to the live function (md5 aa733a5657a756ebb676140469d9c5e9 before this change).
-- To extend a pair: End now, then turn it on again with the new end date (an ended window no longer counts as an overlap).
set local lock_timeout = '3s';

alter table public.overseer_cover drop constraint if exists overseer_cover_window_check;
alter table public.overseer_cover add constraint overseer_cover_window_check
  check (ends_on >= starts_on and (ends_on - starts_on <= 29 or (training and ends_on - starts_on <= 119)));

create or replace function public.overseer_cover_set(p_covered uuid, p_covering uuid, p_starts_on date, p_ends_on date,
  p_note text default null, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_today date := public.overseer__today();
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_cov record; v_ov record; v_role text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_homes jsonb; v_id uuid; v_ucid uuid;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an executive can set overseer cover.' using errcode = '42501';
  end if;
  if p_covered is null or p_covering is null then return jsonb_build_object('ok', false, 'error', 'Pick who is out and who covers.'); end if;
  if p_starts_on is null or p_ends_on is null then return jsonb_build_object('ok', false, 'error', 'A start date and an end date are both required.'); end if;
  if p_covered = p_covering then return jsonb_build_object('ok', false, 'error', 'Nobody can cover for themselves.'); end if;
  if p_starts_on < v_today then return jsonb_build_object('ok', false, 'error', 'The start date cannot be in the past.'); end if;
  if p_ends_on < p_starts_on then return jsonb_build_object('ok', false, 'error', 'The end date is before the start date.'); end if;
  if v_note is not distinct from 'Training pair' then
    if p_ends_on - p_starts_on > 119 then return jsonb_build_object('ok', false, 'error', 'A training window can be at most 120 days.'); end if;
  elsif p_ends_on - p_starts_on > 29 then return jsonb_build_object('ok', false, 'error', 'A cover window can be at most 30 days.'); end if;
  if v_note is not null and char_length(v_note) > 500 then return jsonb_build_object('ok', false, 'error', 'The note is too long (500 characters at most).'); end if;

  select up.id, up.email, up.is_active into v_ov from public.user_profile up where up.id = p_covered;
  if not found or not coalesce(v_ov.is_active, false) or not exists (
       select 1 from public.functional_assignment fa
       where lower(fa.user_email) = lower(v_ov.email) and public.normalize_role(fa.assigned_role) = 'home_overseer') then
    return jsonb_build_object('ok', false, 'error', 'The person who is out must be an active Administrator Overseer.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number) order by f.home_number), '[]'::jsonb) into v_homes
    from public.facility f where f.id in (select public.overseer__own_homes_of(p_covered));
  if v_homes = '[]'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'She has no active home on file, so there is nothing to cover.');
  end if;

  select up.id, up.email, up.is_active into v_cov from public.user_profile up where up.id = p_covering;
  if not found or not coalesce(v_cov.is_active, false) then
    return jsonb_build_object('ok', false, 'error', 'The covering person must be an active login.');
  end if;
  select public.normalize_role(fa.assigned_role) into v_role from public.functional_assignment fa
    where lower(fa.user_email) = lower(v_cov.email) order by fa.created_at limit 1;
  if v_role is null or v_role not in ('home_overseer', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') then
    return jsonb_build_object('ok', false, 'error', 'Cover can be another Administrator Overseer, a Team Lead, a Home Director or an executive.');
  end if;
  if exists (select 1 from public.overseer_cover c
             where c.covered_user_id = p_covered and c.covering_user_id = p_covering and c.cancelled_at is null
               and daterange(c.starts_on, c.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')) then
    return jsonb_build_object('ok', false, 'error', 'This pair already has a cover window that overlaps these dates.');
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'starts_on', p_starts_on, 'ends_on', p_ends_on, 'covering_role', v_role,
      'homes', v_homes, 'homes_and_residents', v_role = 'home_overseer',
      'note', 'A covering overseer works these homes; a Team Lead, Home Director or executive gets the out overseer''s tasks. Nothing was written.');
  end if;

  insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)
  values (p_covered, p_covering, p_starts_on, p_ends_on, coalesce('Overseer cover: ' || v_note, 'Overseer cover'), v_actor)
  returning id into v_ucid;
  insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on, note, user_coverage_id, created_by)
  values (p_covered, p_covering, p_starts_on, p_ends_on, v_note, v_ucid, v_actor)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'dry_run', false, 'id', v_id, 'user_coverage_id', v_ucid, 'starts_on', p_starts_on, 'ends_on', p_ends_on,
    'covering_role', v_role, 'homes', v_homes);
end $$;

revoke all on function public.overseer_cover_set(uuid, uuid, date, date, text, boolean) from public, anon;
grant execute on function public.overseer_cover_set(uuid, uuid, date, date, text, boolean) to authenticated, service_role;
