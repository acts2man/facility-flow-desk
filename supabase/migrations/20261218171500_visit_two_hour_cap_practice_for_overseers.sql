-- Visit time: never more than 2 hours, and Practice Home for every active overseer (owner decision 2026-12-18).
--
-- 1. The allowed visit time was 360 / (number of her homes). Four homes = 90 minutes, three homes = 120 minutes (both correct, checked on the
--    Dec 7-8 visits). The test login has ONE home (#5), so it got 360 minutes. The rule now counts at least 3 homes: 360 / greatest(homes, 3).
--    Four homes stay 90, three homes stay 120, and one or two homes get 120 (2 hours). The stored home_count is the count the time was worked out
--    from, so the server's "over" rule (elapsed * home_count > (360 + grace * home_count)) still matches allowed_minutes exactly.
--    Only walkthrough_visit__create (new visits) and visit_get's practice branch change; a visit already stored keeps its own time.
-- 2. Practice Home: every active login whose role is home_overseer gets a row in overseer_practice_access (by role, never by name), so the
--    Practice Home entry shows on her phone. A practice walkthrough creates no task, no alert and no report row (walkthrough_submit returns early).
--    Inserted with added_by NULL (System). Removing one again: overseer_practice_access_set(user_id, false).
-- Bodies are the live ones (read 2026-12-18) with greatest(..., 3) as the only change.

create or replace function public.walkthrough_visit__create(w public.walkthrough, p_skipped boolean, p_skip_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n integer;
begin
  -- at least 3, so a visit is never allowed more than 2 hours (360 / 3)
  select greatest(count(*), 3) into v_n from public.overseer__my_homes();
  insert into public.walkthrough_visit (walkthrough_id, overseer_id, facility_id, arrival_at, arrival_photo_path,
    home_count, allowed_minutes, grace_minutes, enforce, arrival_skipped, arrival_skip_reason)
  values (w.id, public.effective_actor_uuid(w.overseer_id), w.facility_id, w.arrival_at, w.arrival_photo_path,
    v_n, 360::numeric / v_n, public.walkthrough_visit__grace(), public.walkthrough_visit__enforce(),
    p_skipped, case when p_skipped then p_skip_reason else null end)
  on conflict (walkthrough_id) do nothing;
end $$;
revoke all on function public.walkthrough_visit__create(public.walkthrough, boolean, text) from public, anon, authenticated;

create or replace function public.visit_get(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.walkthrough; v public.walkthrough_visit; v_n integer;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id);
  if w.is_practice then
    -- at least 3, so a visit is never allowed more than 2 hours (360 / 3)
    select greatest(count(*), 3) into v_n from public.overseer__my_homes();
    return jsonb_build_object('ok', true, 'practice', true, 'home_count', v_n, 'allowed_minutes', 360::numeric / v_n,
      'grace_minutes', public.walkthrough_visit__grace(), 'enforce', public.walkthrough_visit__enforce(), 'server_now', now());
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  return jsonb_build_object('ok', true, 'practice', false, 'visit', public.walkthrough_visit__json(v));
end $$;
revoke all on function public.visit_get(uuid) from public, anon;
grant execute on function public.visit_get(uuid) to authenticated;

insert into public.overseer_practice_access (user_id, added_by)
select distinct up.id, null::uuid
  from public.functional_assignment fa
  join public.user_profile up on lower(up.email) = lower(fa.user_email)
 where fa.assigned_role = 'home_overseer'
   and coalesce(up.is_active, false)
on conflict (user_id) do nothing;
