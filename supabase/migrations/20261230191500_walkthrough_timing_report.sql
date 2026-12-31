-- Walkthrough timing report (Care Home Reports > "Walkthrough timing").
--
-- Owner ask (2026-12-30): everything on the walkthrough for pausing, stopping and restarting is tracked, recorded and time
-- stamped so leadership can see trends of how each overseer is doing, performing and timing.
--
-- The CRM already records all of it (walkthrough_visit: arrival, departure, active / paused / stopped time, over time and its
-- reason; walkthrough_visit_interruption: every pause and stop with its start, its resume, the reason and the photo or skip
-- reason; walkthrough_visit_step: the start and end of each of the five steps). Nothing showed it. This adds ONE read-only
-- function that returns it per visit for a run of weeks, plus its gate. No table, no trigger, no write, no cron job.
--
--   can_view_walkthrough_timing()            yes/no gate: an active login holding executive_director, app_manager,
--                                            home_director or compliance_manager (the /* timing_roles */ array; the
--                                            screen list in src/lib/careHomeReports.js is compared with it by a test).
--   walkthrough_timing_report(week, weeks)   jsonb, STABLE SECURITY DEFINER, 42501 for anyone failing the gate.
--                                            The weeks that END with the given week's Monday-Sunday (Pacific), 1 to 26 of
--                                            them (default 8). One entry per visit, oldest first, with its pauses / stops
--                                            and step times. The screen only groups and prints.
--
-- Left out, the same way the overseer accountability report leaves them out: practice walkthroughs, home 5 (the pilot test
-- home) and anyone not listed by overseer_accountability__overseers() (inactive logins and the pilot test login).
-- Reason codes are printed with the same labels that report uses.

create or replace function public.can_view_walkthrough_timing()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array['executive_director', 'app_manager', 'home_director', 'compliance_manager'] /* timing_roles */)
  );
$$;

revoke all on function public.can_view_walkthrough_timing() from public, anon;
grant execute on function public.can_view_walkthrough_timing() to authenticated, service_role;

create or replace function public.walkthrough_timing_report(p_week_start date default null, p_weeks integer default 8)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  c_home   constant text := '5';   -- home 5 is the pilot test home: never reported
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_weeks  integer;
  v_last   date;
  v_first  date;
  v_since  date;
  v_steps  jsonb;
  v_visits jsonb;
begin
  if not public.can_view_walkthrough_timing() then
    raise exception 'Not allowed to view the walkthrough timing report' using errcode = '42501';
  end if;

  v_weeks := least(greatest(coalesce(p_weeks, 8), 1), 26);
  v_last  := public.overseer__week_start(coalesce(p_week_start, v_today));
  v_first := v_last - 7 * (v_weeks - 1);

  -- the Pacific day the guided-visit switch last changed: visits before it were not collected
  select (r.updated_at at time zone 'America/Los_Angeles')::date into v_since
    from public.overseer_rule r where r.key = 'page_open.visit_guide';

  select coalesce(jsonb_agg(jsonb_build_object('step_no', s.step_no, 'title', s.title) order by s.step_no), '[]'::jsonb)
    into v_steps from public.overseer_visit_step s;

  with ov as (select o.id, o.name from public.overseer_accountability__overseers() o),
  v as (
    select vi.*, ov.name as overseer_name, f.home_number, regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '') as home_name,
           (vi.arrival_at at time zone 'America/Los_Angeles')::date as visit_date
    from public.walkthrough_visit vi
    join public.walkthrough w on w.id = vi.walkthrough_id
    join ov on ov.id = vi.overseer_id
    left join public.facility f on f.id = vi.facility_id
    where not w.is_practice
      and coalesce(f.home_number, '') <> c_home
      and (vi.arrival_at at time zone 'America/Los_Angeles')::date between v_first and v_last + 6
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'visit_id',          v.id,
      'overseer_id',       v.overseer_id,
      'overseer_name',     v.overseer_name,
      'week_start',        public.overseer__week_start(v.visit_date),
      'visit_date',        v.visit_date,
      'home_number',       v.home_number,
      'home_name',         v.home_name,
      'arrival_at',        v.arrival_at,
      'departure_at',      v.departure_at,
      'checked_out',       v.departure_at is not null,
      'home_count',        v.home_count,
      'allowed_minutes',   v.allowed_minutes,
      'grace_minutes',     v.grace_minutes,
      'wall_minutes',      round(v.wall_microseconds / 60000000.0, 1),
      'active_minutes',    round(coalesce(v.elapsed_microseconds / 60000000.0, v.actual_minutes), 1),
      'excused_pause_minutes', round(v.excused_pause_microseconds / 60000000.0, 1),
      'stopped_minutes',   round(v.stopped_microseconds / 60000000.0, 1),
      'over',              coalesce(v.over, false),
      'over_reason',       case when v.over then concat_ws(' - ',
                             case v.reason_code when 'licensing_visit' then 'Licensing visit'
                                                when 'resident_emergency_awol' then 'Resident emergency or AWOL'
                                                when 'staff_shortage' then 'Staff shortage'
                                                when 'forgot_to_check_out' then 'Forgot to check out'
                                                when 'other' then 'Other' end,
                             nullif(left(v.reason_text, 300), '')) end,
      'late_checkout',     v.late_checkout,
      'minutes_reliable',  v.minutes_reliable,
      'arrival_skipped',   v.arrival_skipped,
      'departure_skipped', v.departure_skipped,
      'interruptions', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'kind',        i.kind,
                   'reason',      case i.reason_code when 'licensing_visit' then 'Licensing visit'
                                                     when 'resident_emergency_awol' then 'Resident emergency or AWOL'
                                                     when 'staff_shortage' then 'Staff shortage'
                                                     when 'other' then 'Other' else i.reason_code end,
                   'reason_text', left(i.reason_text, 300),
                   'started_at',  i.started_at,
                   'ended_at',    i.ended_at,
                   'minutes',     case when i.ended_at is not null then round(extract(epoch from i.ended_at - i.started_at) / 60.0, 1) end,
                   'open',        i.ended_at is null,
                   'start_photo', i.start_photo_path is not null,
                   'end_photo',   i.end_photo_path is not null,
                   'makeup_task', i.makeup_task_id is not null)
                 order by i.started_at)
          from public.walkthrough_visit_interruption i where i.visit_id = v.id), '[]'::jsonb),
      'steps', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'step_no',     st.step_no,
                   'started_at',  st.started_at,
                   'ended_at',    st.ended_at,
                   'minutes',     case when st.ended_at is not null then round(extract(epoch from st.ended_at - st.started_at) / 60.0, 1) end,
                   'synced_late', coalesce(st.started_synced_late, false) or coalesce(st.ended_synced_late, false))
                 order by st.step_no)
          from public.walkthrough_visit_step st where st.visit_id = v.id), '[]'::jsonb)
    ) order by v.arrival_at, v.id), '[]'::jsonb)
  into v_visits
  from v;

  return jsonb_build_object(
    'first_week',    v_first,
    'last_week',     v_last,
    'weeks',         v_weeks,
    'tracked_since', v_since,
    'enforced',      public.walkthrough_visit__enforce(),
    'steps',         v_steps,
    'visits',        v_visits);
end;
$$;

revoke all on function public.walkthrough_timing_report(date, integer) from public, anon;
grant execute on function public.walkthrough_timing_report(date, integer) to authenticated, service_role;

comment on function public.walkthrough_timing_report(date, integer) is
  'Care Home Reports > Walkthrough timing. Read only. Per visit: active / paused / stopped minutes, over time, every pause and stop, step times. Gate can_view_walkthrough_timing().';
