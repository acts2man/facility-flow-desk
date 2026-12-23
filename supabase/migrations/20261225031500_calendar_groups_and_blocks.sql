-- Calendars for placement, office administration and executives (owner decision 2026-12-23, Troy).
-- Same calendar as the overseer's (20261223093700, 20261224180700): ONE set of functions, ONE set of tables, no second calendar.
--
-- Who has a calendar and who can open whose (calendar__group_of / calendar__relation):
--   overseer   home_overseer                                             (unchanged)
--   placement  placement_agent
--   office     office_manager, accounting_manager, resident_services_coordinator
--   leadership home_director, compliance_manager: still see every overseer, as before; no placement / office calendars
--   executive  executive_director, app_manager: see EVERY calendar (views: Overseers, Placement, Office, Everyone, Mine)
--   A person in overseer / placement / office can open a colleague of the SAME group who turned sharing on (times and kinds only).
-- Roles are read from the primary role only (overseer__role_of), by role, never by name. Nobody else gets in: calendar__is_seat.
--
-- New: "Block out" (vacation, sick, personal day, other) on every calendar: calendar_block, written only by calendar_block_save /
-- calendar_block_cancel, own calendar only. It reads as a day out (source time_off), so the double-booking warning uses it.
-- Others see "Out"; the reason and note only the person and executives.
--
-- Locked from the start (CLAUDE.md 0B): calendar_block RLS on, no policy, no grant to anon / authenticated; SECURITY DEFINER
-- functions with search_path = public, pg_temp, PUBLIC and anon revoked. Entries / blocks are cancelled, never deleted.
-- Not touched: calendar_entry / calendar_entry_person / calendar_share tables, the push functions, any task maker.

-- 1. groups ----------------------------------------------------------------------------------------------------------------
create or replace function public.calendar__group_of(p_role text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when p_role = 'home_overseer' then 'overseer'
    when p_role = 'placement_agent' then 'placement'
    when p_role in ('office_manager', 'accounting_manager', 'resident_services_coordinator') then 'office'
    when p_role in ('executive_director', 'app_manager') then 'executive'
    when p_role in ('home_director', 'compliance_manager') then 'leadership'
  end
$$;
revoke all on function public.calendar__group_of(text) from public, anon, authenticated;
grant execute on function public.calendar__group_of(text) to service_role;

create or replace function public.calendar__is_seat(p_uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role_of(p_uid) in ('home_overseer', 'placement_agent', 'office_manager', 'accounting_manager',
                                                       'resident_services_coordinator', 'executive_director', 'app_manager',
                                                       'home_director', 'compliance_manager'), false)
$$;

create or replace function public.calendar__is_exec(p_uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role_of(p_uid) in ('executive_director', 'app_manager'), false)
$$;
revoke all on function public.calendar__is_exec(uuid) from public, anon, authenticated;
grant execute on function public.calendar__is_exec(uuid) to service_role;

-- 'self' | 'leadership' | 'shared' | null, for the signed-in login looking at p_owner
create or replace function public.calendar__relation(p_owner uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_me   uuid := auth.uid();
  v_mine text;
  v_his  text;
begin
  if v_me is null or p_owner is null or not public.calendar__is_seat(v_me) then return null; end if;
  if p_owner = v_me then return 'self'; end if;
  if not public.calendar__is_seat(p_owner) then return null; end if;
  v_mine := public.overseer__role_of(v_me);
  v_his  := public.overseer__role_of(p_owner);
  if v_mine in ('executive_director', 'app_manager') then return 'leadership'; end if;
  if v_his = 'home_overseer' and public.overseer__is_leadership() then return 'leadership'; end if;
  if public.calendar__group_of(v_mine) in ('overseer', 'placement', 'office')
     and public.calendar__group_of(v_mine) = public.calendar__group_of(v_his)
     and exists (select 1 from public.calendar_share s where s.owner_user_id = p_owner and s.viewer_user_id = v_me) then
    return 'shared';
  end if;
  return null;
end $$;


-- 2. block yourself out ----------------------------------------------------------------------------------------------------
create table if not exists public.calendar_block (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.user_profile(id) on delete restrict,
  starts_on    date not null,
  ends_on      date not null,
  reason       text not null check (reason in ('vacation', 'sick', 'personal', 'other')),
  note         text check (note is null or length(note) <= 500),
  created_by   uuid not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  cancelled_at timestamptz,
  constraint calendar_block_range_check check (ends_on >= starts_on and ends_on <= starts_on + 366)
);
create index if not exists calendar_block_user_idx on public.calendar_block (user_id, starts_on);
alter table public.calendar_block enable row level security;
revoke all on public.calendar_block from public, anon, authenticated;
grant all on public.calendar_block to service_role;
comment on table public.calendar_block is
  'Calendar: days a person blocked herself out (vacation, sick, personal, other). Written only by calendar_block_save / calendar_block_cancel; cancelled, never deleted.';

create or replace function public.calendar_block_save(p_id uuid, p_from date, p_to date, p_reason text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me    uuid := auth.uid();
  v_today date := public.calendar__today();
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_row   public.calendar_block;
begin
  if v_me is null or not public.calendar__is_seat(v_me) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('vacation', 'sick', 'personal', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_reason', 'error', 'Pick vacation, sick, personal day or other.');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to > p_from + 366 then
    return jsonb_build_object('ok', false, 'code', 'invalid_dates', 'error', 'Pick the first and last day you are out (up to a year).');
  end if;
  if p_from < v_today - 31 or p_from > v_today + 366 then
    return jsonb_build_object('ok', false, 'code', 'invalid_dates', 'error', 'Pick days from the last month up to a year ahead.');
  end if;
  if v_note is not null and length(v_note) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_note', 'error', 'Keep the note to 500 characters.');
  end if;
  if p_id is null then
    insert into public.calendar_block (user_id, starts_on, ends_on, reason, note, created_by)
    values (v_me, p_from, p_to, p_reason, v_note, v_me) returning * into v_row;
  else
    update public.calendar_block set starts_on = p_from, ends_on = p_to, reason = p_reason, note = v_note, updated_at = now()
     where id = p_id and user_id = v_me and cancelled_at is null returning * into v_row;
    if not found then
      return jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'That block is gone or is not yours.');
    end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_row.id, 'created', p_id is null);
end $$;
revoke all on function public.calendar_block_save(uuid, date, date, text, text) from public, anon;
grant execute on function public.calendar_block_save(uuid, date, date, text, text) to authenticated;

create or replace function public.calendar_block_cancel(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null or not public.calendar__is_seat(v_me) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  update public.calendar_block set cancelled_at = now(), updated_at = now()
   where id = p_id and user_id = v_me and cancelled_at is null;
  if not found then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.calendar_block_cancel(uuid) from public, anon;
grant execute on function public.calendar_block_cancel(uuid) to authenticated;


-- 3. the people list carries each person's group
create or replace function public.calendar_people() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_me  uuid := auth.uid();
  v_out jsonb;
begin
  if v_me is null or not public.calendar__is_seat(v_me) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x order by x->>'relation' <> 'self', x->>'name'), '[]'::jsonb) into v_out
  from (
    select jsonb_build_object('user_id', up.id, 'name', public.calendar__person_name(up.id),
             'role', public.overseer__role_of(up.id),
             'group', public.calendar__group_of(public.overseer__role_of(up.id)), 'relation', public.calendar__relation(up.id),
             'homes', (select coalesce(jsonb_agg(public.calendar__home_label(h) order by
                                         nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last), '[]'::jsonb)
                         from public.overseer__own_homes_of(up.id) h join public.facility f on f.id = h)) as x
      from public.user_profile up
     where coalesce(up.is_active, false)
       and public.calendar__relation(up.id) is not null
       and (not coalesce(up.exclude_from_task_assignment, false) or up.id = v_me)
  ) s where (s.x->>'relation') is not null;
  -- requests waiting for the signed-in login's answer (any date from yesterday on), so the page can ask wherever she is looking
  return jsonb_build_object('ok', true, 'me', v_me, 'today', public.calendar__today(),
                            'is_leadership', public.overseer__is_leadership(), 'people', v_out,
                            'requests', coalesce((
    select jsonb_agg(jsonb_build_object('entry_id', e.id, 'title', e.title, 'kind', e.kind, 'starts_at', e.starts_at,
                                        'ends_at', e.ends_at, 'date', public.calendar__pt_date(e.starts_at),
                                        'from_name', public.calendar__person_name(cp.invited_by),
                                        'location_name', e.location_name, 'location_address', e.location_address)
                     order by e.starts_at)
      from public.calendar_entry_person cp join public.calendar_entry e on e.id = cp.entry_id
     where cp.user_id = v_me and cp.response = 'invited' and e.cancelled_at is null
       and public.calendar__pt_date(e.starts_at) >= public.calendar__today() - 1), '[]'::jsonb));
end $$;


-- 4. calendar_read: blocks show as days out
create or replace function public.calendar_read(p_from date, p_to date, p_user_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_me       uuid := auth.uid();
  v_today    date := public.calendar__today();
  v_items    jsonb := '[]'::jsonb;
  v_people   jsonb := '[]'::jsonb;
  v_uid      uuid;
  v_rel      text;
  v_role     text;
  v_email    text;
  v_homes    uuid[];
  v_numbers  text[];
  v_ws       date;
  v_due      date;
  v_duty     text;
  v_label    text;
  v_overdue  integer;
  v_lic      boolean := false;
  v_row      public.calendar_entry;
  r          record;
begin
  if v_me is null or not public.calendar__is_seat(v_me) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    return jsonb_build_object('ok', false, 'code', 'invalid_range', 'error', 'Pick a range of up to two months.');
  end if;
  if p_user_ids is null or cardinality(p_user_ids) = 0 or cardinality(p_user_ids) > 20 then
    return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'Pick between 1 and 20 people.');
  end if;
  foreach v_uid in array p_user_ids loop
    if public.calendar__relation(v_uid) is null then
      raise exception 'You do not have access to this calendar.' using errcode = '42501';
    end if;
  end loop;
  begin v_lic := coalesce(public.is_facility_licensing_access(), false); exception when others then v_lic := false; end;

  -- holidays (everyone, once)
  for r in select h.holiday_date, h.name from public.holidays h where h.holiday_date between p_from and p_to loop
    v_items := v_items || jsonb_build_object('id', 'holiday:' || r.holiday_date, 'user_id', null, 'source', 'holiday',
      'kind', 'holiday', 'title', coalesce(r.name, 'Holiday') || ' - office closed', 'date', r.holiday_date, 'all_day', true);
  end loop;

  foreach v_uid in array (select array_agg(distinct u) from unnest(p_user_ids) u) loop
    v_rel   := public.calendar__relation(v_uid);
    v_role  := public.overseer__role_of(v_uid);
    select email into v_email from public.user_profile where id = v_uid;
    v_homes := coalesce(array(select h from public.overseer__own_homes_of(v_uid) h), '{}'::uuid[]);
    v_numbers := coalesce(array(select btrim(f.home_number) from public.facility f where f.id = any (v_homes) and f.home_number is not null), '{}'::text[]);
    v_people := v_people || jsonb_build_object('user_id', v_uid, 'name', public.calendar__person_name(v_uid), 'role', v_role,
                                               'relation', v_rel);

    -- a) activities and meetings on this person's calendar
    for v_row in
      select e.* from public.calendar_entry e
        join public.calendar_entry_person cp on cp.entry_id = e.id and cp.user_id = v_uid
       where e.cancelled_at is null and cp.response in ('accepted', 'invited')
         and public.calendar__pt_date(e.starts_at) between p_from and p_to
    loop
      v_items := v_items || public.calendar__entry_json(v_row, v_uid, v_rel);
    end loop;

    -- b) walkthrough visits she made (the CRM's own record: times, minutes, location, photos)
    for r in
      select w.id as wid, w.facility_id, w.status, w.submitted_at,
             coalesce(v.arrival_at, w.arrival_at) as arr, coalesce(v.departure_at, w.departure_at) as dep,
             v.actual_minutes, v.allowed_minutes, v.over, v.arrival_location_result, v.departure_location_result,
             (coalesce(v.arrival_photo_path, w.arrival_photo_path) is not null) as arr_photo,
             (coalesce(v.departure_photo_path, w.departure_photo_path) is not null) as dep_photo,
             round(coalesce(v.excused_pause_microseconds, 0) / 60000000.0) as pause_min, v.reason_code
        from public.walkthrough w
        left join public.walkthrough_visit v on v.walkthrough_id = w.id
       where w.overseer_id = v_uid and not coalesce(w.is_practice, false) and w.status <> 'cancelled'
         and coalesce(v.arrival_at, w.arrival_at) is not null
         and public.calendar__pt_date(coalesce(v.arrival_at, w.arrival_at)) between p_from and p_to
    loop
      v_items := v_items || jsonb_build_object(
        'id', 'walkthrough:' || r.wid, 'user_id', v_uid, 'source', 'walkthrough', 'kind', 'walkthrough',
        'title', 'Walkthrough', 'starts_at', r.arr,
        'ends_at', coalesce(r.dep, case when r.status = 'draft' then greatest(now(), r.arr + interval '15 minutes') end,
                            r.arr + interval '15 minutes'),
        'in_progress', (r.dep is null and r.status = 'draft'),
        'all_day', false, 'date', public.calendar__pt_date(r.arr), 'home', public.calendar__home_label(r.facility_id),
        'walkthrough_id', r.wid, 'status', r.status, 'submitted_at', r.submitted_at,
        'minutes', r.actual_minutes, 'allowed_minutes', r.allowed_minutes, 'over', r.over,
        'arrival_location', r.arrival_location_result, 'departure_location', r.departure_location_result,
        'arrival_photo', r.arr_photo, 'departure_photo', r.dep_photo, 'pause_minutes', r.pause_min,
        'link', '/care-home?facility_id=' || r.facility_id || '&tab=walkthrough');
    end loop;

    -- c) duties: walkthrough / MAR check / scorecards, from the same rules as Today and "Coming up"
    if v_role = 'home_overseer' then
      v_ws := public.overseer__week_start(p_from);
      while v_ws <= p_to loop
        foreach v_duty in array array['walkthrough', 'mar_check', 'scorecard'] loop
          if v_duty = 'mar_check' and coalesce(public.overseer__duty_rule('page_open.mar_check') #>> '{}', '') <> 'true' then continue; end if;
          if v_duty = 'scorecard' and coalesce(public.overseer__duty_rule('page_open.scorecard') #>> '{}', '') <> 'true' then continue; end if;
          v_due := public.overseer__duty_due(v_duty, v_ws);
          if v_due is null or v_due < p_from or v_due > p_to then continue; end if;
          v_label := case v_duty when 'walkthrough' then 'Walkthrough' when 'mar_check' then 'MAR check' else 'Scorecards' end;
          for r in
            select f.id from public.facility f
             where f.id = any (v_homes) and f.facility_type = 'main' and f.status = 'active'
               and f.home_number ~ '^\d+$' and f.name !~* 'practice'
             order by f.home_number::integer
          loop
            if public.overseer__duty_submitted(v_duty, r.id, v_ws) then
              if v_duty <> 'walkthrough' then   -- a walkthrough shows as its visit (b)
                v_items := v_items || jsonb_build_object(
                  'id', 'duty:' || v_duty || ':' || r.id || ':' || v_ws, 'user_id', v_uid, 'source', 'duty', 'kind', v_duty,
                  'title', v_label || ' done', 'date', v_due, 'all_day', true, 'state', 'done',
                  'home', public.calendar__home_label(r.id), 'week_start', v_ws);
              end if;
            else
              v_items := v_items || jsonb_build_object(
                'id', 'duty:' || v_duty || ':' || r.id || ':' || v_ws, 'user_id', v_uid, 'source', 'duty', 'kind', v_duty,
                'title', v_label, 'date', v_due, 'all_day', true,
                'state', case when v_due < v_today then 'late' when v_due = v_today then 'due_today' else 'planned' end,
                'home', public.calendar__home_label(r.id), 'week_start', v_ws,
                'link', '/care-home?facility_id=' || r.id || '&tab=' ||
                        case v_duty when 'walkthrough' then 'walkthrough' when 'mar_check' then 'mar-check' else 'scorecard' end);
            end if;
          end loop;
        end loop;
        v_ws := v_ws + 7;
      end loop;
    end if;

    if v_rel in ('self', 'leadership') then
      -- d) her tasks on their due date, or on the day she planned to do them (calendar_task_plan). The due date itself
      --    never moves here; asking for more time stays on the Tasks page. A request to join a calendar entry shows as
      --    the entry (a), so its task is not listed twice.
      for r in
        select t.id, t.title, t.task_type, t.status, t.due_date, t.facility_id, t.resident_id, t.priority,
               pl.planned_date, coalesce(pl.planned_date, t.due_date) as on_date
          from public.task t
          left join public.calendar_task_plan pl on pl.task_id = t.id and pl.user_id = t.assigned_to
         where t.assigned_to = v_uid and coalesce(pl.planned_date, t.due_date) between p_from and p_to and t.status <> 'cancelled'
           and coalesce(t.task_type, '') not in ('legal_case', 'permit_item', 'calendar_invite')
         order by coalesce(pl.planned_date, t.due_date), t.title
         limit 400
      loop
        v_items := v_items || jsonb_build_object(
          'id', 'task:' || r.id, 'user_id', v_uid, 'source', 'task', 'kind', coalesce(r.task_type, 'task'),
          'title', r.title, 'date', r.on_date, 'all_day', true, 'status', r.status, 'priority', r.priority,
          'due_date', r.due_date, 'planned_date', r.planned_date,
          'can_plan', (v_uid = v_me and r.status not in ('approved', 'cancelled')),
          'state', case when r.status = 'approved' then 'done' when r.due_date < v_today then 'late' else 'open' end,
          'home', public.calendar__home_label(r.facility_id), 'resident_id', r.resident_id,
          'resident_name', public.calendar__resident_name(r.resident_id), 'task_id', r.id, 'link', '/tasks?task=' || r.id);
      end loop;
      select count(*) into v_overdue from public.task t
       where t.assigned_to = v_uid and t.due_date < v_today and t.status in ('pending', 'rework')
         and coalesce(t.task_type, '') not in ('legal_case', 'permit_item');

      -- e) resident appointments at her homes (PCP & Transportation tab is where they are made and changed)
      if v_role = 'home_overseer' then
        for r in
          select rt.id, rt.resident_id, rt.appointment_date, rt.appointment_time, rt.destination, rt.purpose,
                 rt.appointment_category, rt.transport_type, rt.status, public.appointment_task_home(rt.resident_id) as home
            from public.resident_transportation rt
           where rt.appointment_date between p_from and p_to
        loop
          continue when r.home is null or not (r.home = any (v_homes));
          v_items := v_items || jsonb_build_object(
            'id', 'appointment:' || r.id, 'user_id', v_uid, 'source', 'appointment', 'kind', 'resident_appointment',
            'title', 'Appointment: ' || coalesce(public.calendar__resident_name(r.resident_id), 'resident'),
            'date', r.appointment_date,
            'time', case when r.appointment_time ~ '^\d{1,2}:\d{2}$' then r.appointment_time end,
            'all_day', not coalesce(r.appointment_time ~ '^\d{1,2}:\d{2}$', false),
            'status', r.status, 'destination', r.destination, 'purpose', r.purpose, 'category', r.appointment_category,
            'transport_type', r.transport_type, 'home', public.calendar__home_label(r.home),
            'resident_id', r.resident_id, 'resident_name', public.calendar__resident_name(r.resident_id),
            'link', '/residents/' || r.resident_id || '?tab=transportation');
        end loop;

        -- g) birthdays at her homes (the same list the birthday report and her heads-up task use)
        v_ws := public.overseer__week_start(p_from);
        while v_ws <= p_to loop
          for r in select b.* from public.weekly_birthday_rows(v_ws) b where btrim(b.home_number) = any (v_numbers) loop
            continue when r.birthday < p_from or r.birthday > p_to;
            v_items := v_items || jsonb_build_object(
              'id', 'birthday:' || r.home_number || ':' || r.birthday || ':' || md5(coalesce(r.resident_name, '')), 'user_id', v_uid,
              'source', 'birthday', 'kind', 'birthday',
              'title', coalesce(r.resident_name, 'Resident') || ' turns ' || r.turning, 'date', r.birthday, 'all_day', true,
              'home', (select public.calendar__home_label(f.id) from public.facility f
                        where f.id = any (v_homes) and btrim(f.home_number) = btrim(r.home_number) limit 1));
          end loop;
          v_ws := v_ws + 7;
        end loop;
      end if;
    end if;

    -- f) licensing / ombudsman visits at her homes: only for a viewer the licensing records are open to
    if v_lic and v_rel in ('self', 'leadership') then
      for r in
        select lv.id, lv.facility_id, lv.visit_date, lv.visit_type, lv.visit_agency, lv.time_began, lv.time_completed, lv.cited
          from public.facility_licensing_visit lv
         where lv.facility_id = any (v_homes) and lv.visit_date between p_from and p_to
      loop
        v_items := v_items || jsonb_build_object(
          'id', 'licensing:' || r.id, 'user_id', v_uid, 'source', 'licensing_visit', 'kind', 'licensing_visit',
          'title', initcap(replace(coalesce(r.visit_agency, 'licensing'), '_', ' ')) || ' visit', 'date', r.visit_date,
          'all_day', r.time_began is null, 'time', to_char(r.time_began, 'HH24:MI'), 'end_time', to_char(r.time_completed, 'HH24:MI'),
          'cited', r.cited, 'home', public.calendar__home_label(r.facility_id),
          'link', '/care-home?facility_id=' || r.facility_id || '&tab=operations');
      end loop;
    end if;

    -- h) days out and cover
    for r in
      select t.id, t.starts_on, t.ends_on, t.status from public.time_off t join public.staff s on s.id = t.staff_id
       where v_email is not null and lower(coalesce(s.contact_email, '')) = lower(v_email)
         and t.status in ('approved', 'requested') and t.starts_on <= p_to and t.ends_on >= p_from
    loop
      v_items := v_items || jsonb_build_object('id', 'timeoff:' || r.id, 'user_id', v_uid, 'source', 'time_off', 'kind', 'time_off',
        'title', case when r.status = 'approved' then 'Out' else 'Out (requested)' end,
        'date', r.starts_on, 'end_date', r.ends_on, 'all_day', true, 'status', r.status);
    end loop;
    for r in
      select b.id, b.starts_on, b.ends_on, b.reason, b.note from public.calendar_block b
       where b.user_id = v_uid and b.cancelled_at is null and b.starts_on <= p_to and b.ends_on >= p_from
    loop
      v_items := v_items || jsonb_build_object('id', 'block:' || r.id, 'user_id', v_uid, 'source', 'time_off', 'kind', 'time_off',
        'block_id', r.id, 'can_change', (v_uid = v_me),
        'title', case when v_rel in ('self', 'leadership')
                      then 'Out: ' || case r.reason when 'vacation' then 'vacation' when 'sick' then 'sick' when 'personal' then 'personal day' else 'out' end
                      else 'Out' end,
        'reason', case when v_rel in ('self', 'leadership') then r.reason end,
        'notes', case when v_rel in ('self', 'leadership') then r.note end,
        'date', r.starts_on, 'end_date', r.ends_on, 'all_day', true, 'status', 'approved');
    end loop;
    for r in
      select c.id, c.starts_on, c.ends_on, c.covered_user_id, c.covering_user_id from public.overseer_cover c
       where c.cancelled_at is null and (c.covered_user_id = v_uid or c.covering_user_id = v_uid)
         and c.starts_on <= p_to and c.ends_on >= p_from
    loop
      v_items := v_items || jsonb_build_object('id', 'cover:' || r.id || ':' || v_uid, 'user_id', v_uid, 'source', 'cover', 'kind', 'cover',
        'title', case when r.covering_user_id = v_uid
                      then 'Covering ' || coalesce(public.calendar__person_name(r.covered_user_id), 'an overseer') || '''s homes'
                      else coalesce(public.calendar__person_name(r.covering_user_id), 'Someone') || ' is covering your homes' end,
        'date', r.starts_on, 'end_date', r.ends_on, 'all_day', true);
    end loop;

    v_people := jsonb_set(v_people, array[(jsonb_array_length(v_people) - 1)::text, 'overdue_tasks'],
                          coalesce(to_jsonb(case when v_rel in ('self', 'leadership') then coalesce(v_overdue, 0) end), 'null'::jsonb));
    v_overdue := null;
  end loop;

  return jsonb_build_object('ok', true, 'from', p_from, 'to', p_to, 'today', v_today, 'now', now(),
                            'people', v_people, 'items', v_items);
end $$;
revoke all on function public.calendar_read(date, date, uuid[]) from public, anon;
grant execute on function public.calendar_read(date, date, uuid[]) to authenticated;


-- 5. saving an activity works for every calendar seat; Leadership adds to the calendars it may open
create or replace function public.calendar_entry_save(
  p_id uuid, p_kind text, p_title text, p_facility_id uuid, p_resident_id uuid, p_starts_at timestamptz, p_ends_at timestamptz,
  p_notes text, p_people uuid[] default null, p_add_tasks boolean default false,
  p_location_type text default null, p_location_name text default null, p_location_address text default null,
  p_location_facility_id uuid default null, p_other_reason text default null, p_invites uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me      uuid := auth.uid();
  v_lead    boolean := public.overseer__is_leadership();
  v_ovs     boolean := public.overseer__is_overseer();
  v_people  uuid[];
  v_e       public.calendar_entry;
  v_uid     uuid;
  v_task    uuid;
  v_today   date := public.calendar__today();
  v_title   text := nullif(btrim(coalesce(p_title, '')), '');
  v_notes   text := nullif(btrim(coalesce(p_notes, '')), '');
  v_new     boolean := p_id is null;
  v_tasks   integer := 0;
  v_old_day date;
  v_other   text := nullif(btrim(coalesce(p_other_reason, '')), '');
  v_ltype   text := nullif(btrim(coalesce(p_location_type, '')), '');
  v_lname   text := nullif(btrim(coalesce(p_location_name, '')), '');
  v_laddr   text := nullif(btrim(coalesce(p_location_address, '')), '');
  v_lfac    uuid := p_location_facility_id;
  v_inv     uuid[];
  v_invited integer := 0;
  v_p       public.calendar_entry_person;
  v_tmp     public.calendar_entry;
begin
  if v_me is null or not public.calendar__is_seat(v_me) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('caregiver_training', 'resident_visit', 'doctor_appointment', 'doctor_call', 'meeting',
                                      'purchasing', 'admin_work', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_kind', 'error', 'Pick what kind of activity this is.');
  end if;
  if p_kind <> 'other' then v_other := null; end if;
  if p_kind = 'other' and v_other is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_other_reason', 'error', 'Say what this "Other" activity is for.');
  end if;
  if v_other is not null and length(v_other) > 200 then
    return jsonb_build_object('ok', false, 'code', 'invalid_other_reason', 'error', 'Keep the reason to 200 characters.');
  end if;
  -- where it happens (optional). A care home picked from the list carries its id, so the place stays tied to the home.
  if v_ltype is null then
    v_lname := null; v_laddr := null; v_lfac := null;
  else
    if v_ltype not in ('care_home', 'hospital', 'emergency_room', 'doctor_office', 'other') then
      return jsonb_build_object('ok', false, 'code', 'invalid_location', 'error', 'Pick what kind of place this is.');
    end if;
    if v_lname is null and v_laddr is null and v_lfac is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_location', 'error', 'Give the place a name or an address.');
    end if;
    if length(coalesce(v_lname, '')) > 200 or length(coalesce(v_laddr, '')) > 300 then
      return jsonb_build_object('ok', false, 'code', 'invalid_location', 'error', 'The place name or address is too long.');
    end if;
    if v_lfac is not null then
      if v_ltype <> 'care_home'
         or not exists (select 1 from public.facility f where f.id = v_lfac and f.status = 'active') then
        return jsonb_build_object('ok', false, 'code', 'invalid_location', 'error', 'That home is not active.');
      end if;
      select coalesce(v_lname, 'Home #' || nullif(btrim(f.home_number), '') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''),
                      regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')),
             coalesce(v_laddr, nullif(btrim(f.address), ''))
        into v_lname, v_laddr from public.facility f where f.id = v_lfac;
    end if;
  end if;
  if v_title is null or length(v_title) > 200 then
    return jsonb_build_object('ok', false, 'code', 'invalid_title', 'error', 'Give it a short title (up to 200 characters).');
  end if;
  if v_notes is not null and length(v_notes) > 4000 then
    return jsonb_build_object('ok', false, 'code', 'invalid_notes', 'error', 'Notes can be up to 4,000 characters.');
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at or p_ends_at > p_starts_at + interval '16 hours' then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'error', 'The end time must be after the start time, on the same day.');
  end if;
  if public.calendar__pt_date(p_starts_at) not between v_today - 366 and v_today + 366 then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'error', 'Pick a date within a year of today.');
  end if;
  if p_resident_id is not null and p_facility_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_home', 'error', 'Pick the home first, then the resident.');
  end if;
  if p_kind = 'resident_visit' and p_resident_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_resident', 'error', 'Pick the resident you are visiting.');
  end if;
  if p_facility_id is not null then
    if v_lead or not v_ovs then
      if not exists (select 1 from public.facility f where f.id = p_facility_id and f.status = 'active') then
        return jsonb_build_object('ok', false, 'code', 'invalid_home', 'error', 'That home is not active.');
      end if;
    elsif not exists (select 1 from public.overseer__work_homes() h where h = p_facility_id) then
      return jsonb_build_object('ok', false, 'code', 'invalid_home', 'error', 'Pick one of your homes.');
    end if;
  end if;
  if p_resident_id is not null then
    if public.appointment_task_home(p_resident_id) is distinct from p_facility_id then
      return jsonb_build_object('ok', false, 'code', 'invalid_resident', 'error', 'That resident does not live in that home.');
    end if;
    if not v_lead and not public.overseer_can_access_resident(p_resident_id::text) then
      return jsonb_build_object('ok', false, 'code', 'invalid_resident', 'error', 'That resident does not live in one of your homes.');
    end if;
  end if;

  -- who it is for
  if v_lead then
    v_people := coalesce((select array_agg(distinct u) from unnest(coalesce(p_people, array[v_me])) u where u is not null), array[v_me]);
    if cardinality(v_people) > 20 then
      return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'A meeting can have up to 20 people.');
    end if;
    foreach v_uid in array v_people loop
      if v_uid <> v_me and public.calendar__relation(v_uid) is distinct from 'leadership' then
        return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'You can add this to calendars you manage only.');
      end if;
    end loop;
  else
    if p_people is not null and exists (select 1 from unnest(p_people) u where u is distinct from v_me) then
      return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'You can add activities to your own calendar only.');
    end if;
    v_people := array[v_me];
  end if;
  -- people asked to join (a request they accept or decline; only accepted ones are on their calendar for good)
  if p_invites is not null then
    v_inv := coalesce((select array_agg(distinct u) from unnest(p_invites) u where u is not null and u <> v_me), '{}'::uuid[]);
    if cardinality(v_inv) > 20 then
      return jsonb_build_object('ok', false, 'code', 'invalid_invites', 'error', 'You can ask up to 20 people.');
    end if;
    foreach v_uid in array v_inv loop
      if not public.calendar__invitable(v_uid) then
        return jsonb_build_object('ok', false, 'code', 'invalid_invites', 'error', 'One of those people cannot be asked to join.');
      end if;
    end loop;
  end if;
  if coalesce(p_add_tasks, false) and not v_lead then
    return jsonb_build_object('ok', false, 'code', 'not_allowed', 'error', 'Only Leadership can put an activity in someone''s task queue.');
  end if;

  if v_new then
    insert into public.calendar_entry (kind, title, facility_id, resident_id, starts_at, ends_at, notes,
                                       created_by, created_by_actor, added_by_leadership, other_reason,
                                       location_type, location_name, location_address, location_facility_id)
    values (p_kind, v_title, p_facility_id, p_resident_id, p_starts_at, p_ends_at, v_notes,
            v_me, public.effective_actor_uuid(v_me), v_lead, v_other, v_ltype, v_lname, v_laddr, v_lfac)
    returning * into v_e;
    insert into public.calendar_entry_person (entry_id, user_id) select v_e.id, u from unnest(v_people) u;
  else
    select * into v_e from public.calendar_entry where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'That activity no longer exists.'); end if;
    if not public.calendar__can_change(v_e) then
      return jsonb_build_object('ok', false, 'code', 'not_allowed', 'error',
        case when v_e.cancelled_at is not null then 'That activity was cancelled.'
             else 'Only the person who added this can change it.' end);
    end if;
    v_old_day := public.calendar__pt_date(v_e.starts_at);
    update public.calendar_entry set kind = p_kind, title = v_title, facility_id = p_facility_id, resident_id = p_resident_id,
           starts_at = p_starts_at, ends_at = p_ends_at, notes = v_notes, other_reason = v_other,
           location_type = v_ltype, location_name = v_lname, location_address = v_laddr, location_facility_id = v_lfac,
           updated_at = now()
     where id = v_e.id returning * into v_e;
    if v_lead and p_people is not null then
      insert into public.calendar_entry_person (entry_id, user_id)
        select v_e.id, u from unnest(v_people) u on conflict do nothing;
      -- removed people: only rows with no task attached are dropped; a task stays where it is
      delete from public.calendar_entry_person cp
       where cp.entry_id = v_e.id and not (cp.user_id = any (v_people)) and cp.task_id is null and cp.followup_task_id is null
         and cp.invited_by is null;
    end if;
    -- a moved day moves the open queue tasks made from it (never a follow-up: that is her own date)
    if public.calendar__pt_date(v_e.starts_at) <> v_old_day then
      update public.task t set due_date = public.calendar__pt_date(v_e.starts_at), last_activity_at = now()
        from public.calendar_entry_person cp
       where cp.entry_id = v_e.id and cp.task_id = t.id and t.status in ('pending', 'rework');
      update public.task t set due_date = greatest(v_today, least(public.calendar__pt_date(v_e.starts_at), v_today + 2)),
             last_activity_at = now()
        from public.calendar_entry_person cp
       where cp.entry_id = v_e.id and cp.invite_task_id = t.id and cp.response = 'invited' and t.status in ('pending', 'rework');
    end if;
  end if;

  if coalesce(p_add_tasks, false) then
    for v_uid in select cp.user_id from public.calendar_entry_person cp
                  where cp.entry_id = v_e.id and cp.task_id is null and cp.user_id <> v_me and cp.invited_by is null loop
      v_task := public.calendar__make_task(v_e, v_uid, v_e.title,
                  v_e.title || ' on ' || to_char(v_e.starts_at at time zone 'America/Los_Angeles', 'Dy Mon FMDD "at" FMHH12:MI AM')
                  || coalesce(' at Home #' || (public.calendar__home_label(v_e.facility_id)->>'home_number'), '')
                  || coalesce('. ' || v_e.notes, '') || '. Added to your calendar by Leadership.',
                  public.calendar__pt_date(v_e.starts_at), 'calendar_entry');
      update public.calendar_entry_person set task_id = v_task where entry_id = v_e.id and user_id = v_uid;
      v_tasks := v_tasks + 1;
    end loop;
  end if;

  if p_invites is not null then
    -- taken off the list: the request is withdrawn and its task closes (the row stays, marked removed)
    with gone as (
      update public.calendar_entry_person cp set response = 'removed', responded_at = now()
       where cp.entry_id = v_e.id and cp.invited_by is not null and cp.response in ('invited', 'accepted')
         and not (cp.user_id = any (v_inv))
      returning cp.invite_task_id)
    update public.task t set status = 'cancelled', review_note = 'Calendar request withdrawn', closed_at = now(), last_activity_at = now()
      from gone where t.id = gone.invite_task_id and t.status in ('pending', 'rework', 'submitted');
    -- the task carries no resident: an invited colleague may work at another home
    v_tmp := v_e; v_tmp.resident_id := null;
    foreach v_uid in array v_inv loop
      select * into v_p from public.calendar_entry_person where entry_id = v_e.id and user_id = v_uid for update;
      if found and not (v_p.invited_by is not null and v_p.response in ('removed', 'declined')) then
        continue;   -- already on it (asked and waiting, accepted, or put there by Leadership)
      end if;
      v_task := public.calendar__make_task(v_tmp, v_uid,
                  'Calendar request from ' || coalesce(public.calendar__person_name(v_me), 'a colleague'),
                  coalesce(public.calendar__person_name(v_me), 'A colleague') || ' asked you to join "' || v_e.title || '" on '
                  || to_char(v_e.starts_at at time zone 'America/Los_Angeles', 'Dy Mon FMDD "at" FMHH12:MI AM')
                  || coalesce(' at ' || v_lname, '') || '. Open your calendar to accept or decline.',
                  greatest(v_today, least(public.calendar__pt_date(v_e.starts_at), v_today + 2)), 'calendar_invite');
      update public.task set acceptance_criteria = 'Accept or decline the request on your calendar.' where id = v_task;
      if v_p.entry_id is not null then
        update public.calendar_entry_person set response = 'invited', responded_at = null, invited_by = v_me,
               invite_task_id = v_task where entry_id = v_e.id and user_id = v_uid;
      else
        insert into public.calendar_entry_person (entry_id, user_id, response, invited_by, invite_task_id)
        values (v_e.id, v_uid, 'invited', v_me, v_task);
      end if;
      v_invited := v_invited + 1;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'entry_id', v_e.id, 'created', v_new, 'tasks_created', v_tasks, 'invited', v_invited,
                            'resident_id', v_e.resident_id, 'resident_name', public.calendar__resident_name(v_e.resident_id));
end $$;
revoke all on function public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean, text, text, text, uuid, text, uuid[]) from public, anon;
grant execute on function public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean, text, text, text, uuid, text, uuid[]) to authenticated;


-- 6. the resident picker for every seat (a non-overseer is limited by overseer_can_access_resident, as everywhere)
create or replace function public.calendar_home_residents(p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_lead boolean := public.overseer__is_leadership();
begin
  if auth.uid() is null or not public.calendar__is_seat(auth.uid()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_facility_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_home', 'error', 'Pick a home first.');
  end if;
  if not v_lead and public.overseer__is_overseer() and not exists (select 1 from public.overseer__work_homes() h where h = p_facility_id) then
    return jsonb_build_object('ok', false, 'code', 'invalid_home', 'error', 'Pick one of your homes.');
  end if;
  return jsonb_build_object('ok', true, 'residents', coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name, x.id)
      from (select distinct r.id, btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as name
              from public.assignment a
              join public.bed b on b.id = a.bed_id
              join public.room rm on rm.id = b.room_id
              join public.resident r on r.id = a.resident_id
             where a.status = 'active' and rm.facility_id = p_facility_id
               and coalesce(r.status, 'active') = 'active' and not coalesce(r.is_soft_deleted, false)
               and public.appointment_task_home(r.id) = p_facility_id
               and (v_lead or public.overseer_can_access_resident(r.id::text))) x), '[]'::jsonb));
end $$;
revoke all on function public.calendar_home_residents(uuid) from public, anon;
grant execute on function public.calendar_home_residents(uuid) to authenticated;


-- 7. sharing: inside the same group (overseers with overseers, placement with placement, office with office)
create or replace function public.calendar_share_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_grp text := public.calendar__group_of(public.overseer__role_of(auth.uid()));
begin
  if auth.uid() is null or v_grp is null or v_grp not in ('overseer', 'placement', 'office') then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'group', v_grp, 'overseers', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', up.id, 'name', public.calendar__person_name(up.id),
             'can_see_mine', exists (select 1 from public.calendar_share s where s.owner_user_id = auth.uid() and s.viewer_user_id = up.id),
             'i_can_see', exists (select 1 from public.calendar_share s where s.owner_user_id = up.id and s.viewer_user_id = auth.uid()))
           order by public.calendar__person_name(up.id))
      from public.user_profile up
     where up.id <> auth.uid() and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
       and public.calendar__group_of(public.overseer__role_of(up.id)) = v_grp), '[]'::jsonb));
end $$;
revoke all on function public.calendar_share_list() from public, anon;
grant execute on function public.calendar_share_list() to authenticated;

create or replace function public.calendar_share_set(p_viewer uuid, p_on boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_grp text := public.calendar__group_of(public.overseer__role_of(auth.uid()));
begin
  if auth.uid() is null or v_grp is null or v_grp not in ('overseer', 'placement', 'office') then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_viewer is null or p_viewer = auth.uid()
     or public.calendar__group_of(public.overseer__role_of(p_viewer)) is distinct from v_grp then
    return jsonb_build_object('ok', false, 'code', 'invalid_viewer', 'error', 'You can share your calendar with people in your own team only.');
  end if;
  if coalesce(p_on, false) then
    insert into public.calendar_share (owner_user_id, viewer_user_id) values (auth.uid(), p_viewer) on conflict do nothing;
  else
    delete from public.calendar_share where owner_user_id = auth.uid() and viewer_user_id = p_viewer;
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.calendar_share_set(uuid, boolean) from public, anon;
grant execute on function public.calendar_share_set(uuid, boolean) to authenticated;

-- Who is out on a day? Used when someone asks colleagues to join an activity: the page says "Maria is out that day". Returns ids and
-- names only, never the reason (vacation / sick) or a note. Only people the caller may ask to join (calendar__invitable) are answered.
create or replace function public.calendar_out_on(p_date date, p_user_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.calendar__is_seat(auth.uid()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_date is null or p_user_ids is null then return jsonb_build_object('ok', true, 'out', '[]'::jsonb); end if;
  if coalesce(array_length(p_user_ids, 1), 0) > 50 then
    return jsonb_build_object('ok', false, 'code', 'too_many', 'error', 'Too many people.');
  end if;
  return jsonb_build_object('ok', true, 'out', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', up.id, 'name', public.calendar__person_name(up.id)) order by public.calendar__person_name(up.id))
      from public.user_profile up
     where up.id = any(p_user_ids) and public.calendar__invitable(up.id)
       and (exists (select 1 from public.calendar_block b
                     where b.user_id = up.id and b.cancelled_at is null and b.starts_on <= p_date and b.ends_on >= p_date)
         or exists (select 1 from public.time_off t join public.staff s on s.id = t.staff_id
                     where lower(coalesce(s.contact_email, '')) = lower(coalesce(up.email, ''))
                       and t.status = 'approved' and t.starts_on <= p_date and t.ends_on >= p_date))), '[]'::jsonb));
end $$;
revoke all on function public.calendar_out_on(date, uuid[]) from public, anon;
grant execute on function public.calendar_out_on(date, uuid[]) to authenticated;

-- Re-created helpers: keep PUBLIC and anon off them (grants to other roles are unchanged by create or replace).
revoke all on function public.calendar__is_seat(uuid) from public, anon;
revoke all on function public.calendar__relation(uuid) from public, anon;
revoke all on function public.calendar_people() from public, anon;
