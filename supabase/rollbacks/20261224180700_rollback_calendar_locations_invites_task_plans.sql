-- ROLLBACK for 20261224180700_calendar_locations_invites_task_plans.sql. Not a migration: run by hand only if the owner asks.
-- Puts back the round-1 functions (bodies copied from 20261223093700) and removes the round-2 functions. The new columns
-- and calendar_task_plan are LEFT in place on purpose (dropping them would lose what people entered); the round-1 code
-- never reads them. Invite rows (response <> 'accepted') would show again as ordinary people rows: withdraw them first.
begin;
drop function if exists public.calendar_entry_respond(uuid, boolean);
drop function if exists public.calendar_task_plan_set(uuid, date);
drop function if exists public.calendar_places(text, uuid);
drop function if exists public.calendar_invitable();
drop function if exists public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean, text, text, text, uuid, text, uuid[]);

create or replace function public.calendar__entry_json(p_e public.calendar_entry, p_user uuid, p_rel text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_show_res boolean;
  v_p        public.calendar_entry_person;
  v_fu       jsonb;
begin
  v_show_res := p_e.resident_id is not null
                and (p_rel in ('self', 'leadership') or public.overseer_can_access_resident(p_e.resident_id::text));
  select * into v_p from public.calendar_entry_person where entry_id = p_e.id and user_id = p_user;
  if v_p.followup_task_id is not null and p_rel in ('self', 'leadership') then
    select jsonb_build_object('task_id', t.id, 'title', t.title, 'due_date', t.due_date, 'status', t.status)
      into v_fu from public.task t where t.id = v_p.followup_task_id;
  end if;
  return jsonb_build_object(
    'id', 'entry:' || p_e.id || ':' || p_user, 'entry_id', p_e.id, 'user_id', p_user, 'source', 'entry', 'kind', p_e.kind,
    'title', p_e.title, 'starts_at', p_e.starts_at, 'ends_at', p_e.ends_at, 'all_day', false,
    'date', public.calendar__pt_date(p_e.starts_at),
    'home', public.calendar__home_label(p_e.facility_id),
    'resident_id', case when v_show_res then p_e.resident_id end,
    'resident_name', case when v_show_res then public.calendar__resident_name(p_e.resident_id) end,
    'notes', case when p_rel in ('self', 'leadership') or (p_e.resident_id is null or v_show_res) then p_e.notes end,
    'added_by_leadership', p_e.added_by_leadership,
    'added_by_name', public.calendar__person_name(coalesce(p_e.created_by_actor, p_e.created_by)),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('user_id', cp.user_id, 'name', public.calendar__person_name(cp.user_id))
                                         order by cp.added_at), '[]'::jsonb)
                 from public.calendar_entry_person cp where cp.entry_id = p_e.id),
    'checked_in_at', p_e.checked_in_at, 'check_in_result', p_e.check_in_result,
    'checked_out_at', p_e.checked_out_at, 'check_out_result', p_e.check_out_result,
    'location_saved', (p_e.check_in_result = 'saved'),
    'resident_note_id', case when v_show_res then p_e.resident_note_id end,
    'queue_task_id', case when p_rel in ('self', 'leadership') then v_p.task_id end,
    'followup', v_fu,
    'can_change', public.calendar__can_change(p_e),
    'can_check_in', (auth.uid() = p_user and p_e.cancelled_at is null),
    'link', null);
end $$;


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
             'role', public.overseer__role_of(up.id), 'relation', public.calendar__relation(up.id),
             'homes', (select coalesce(jsonb_agg(public.calendar__home_label(h) order by
                                         nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last), '[]'::jsonb)
                         from public.overseer__own_homes_of(up.id) h join public.facility f on f.id = h)) as x
      from public.user_profile up
     where coalesce(up.is_active, false)
       and public.calendar__relation(up.id) is not null
       and (not coalesce(up.exclude_from_task_assignment, false) or up.id = v_me)
  ) s where (s.x->>'relation') is not null;
  return jsonb_build_object('ok', true, 'me', v_me, 'today', public.calendar__today(),
                            'is_leadership', public.overseer__is_leadership(), 'people', v_out);
end $$;
revoke all on function public.calendar_people() from public, anon;
grant execute on function public.calendar_people() to authenticated;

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
       where e.cancelled_at is null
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
      -- d) her tasks on their due date (the Tasks page stays the place to work them)
      for r in
        select t.id, t.title, t.task_type, t.status, t.due_date, t.facility_id, t.resident_id, t.priority
          from public.task t
         where t.assigned_to = v_uid and t.due_date between p_from and p_to and t.status <> 'cancelled'
           and coalesce(t.task_type, '') not in ('legal_case', 'permit_item')
         order by t.due_date, t.title
         limit 400
      loop
        v_items := v_items || jsonb_build_object(
          'id', 'task:' || r.id, 'user_id', v_uid, 'source', 'task', 'kind', coalesce(r.task_type, 'task'),
          'title', r.title, 'date', r.due_date, 'all_day', true, 'status', r.status, 'priority', r.priority,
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

create or replace function public.calendar_entry_save(
  p_id uuid, p_kind text, p_title text, p_facility_id uuid, p_resident_id uuid, p_starts_at timestamptz, p_ends_at timestamptz,
  p_notes text, p_people uuid[] default null, p_add_tasks boolean default false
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
begin
  if v_me is null or not (v_lead or v_ovs) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('caregiver_training', 'resident_visit', 'doctor_call', 'meeting', 'purchasing', 'admin_work', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_kind', 'error', 'Pick what kind of activity this is.');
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
    if v_lead then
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
      if v_uid <> v_me and public.overseer__role_of(v_uid) is distinct from 'home_overseer' then
        return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'You can add this to overseers'' calendars only.');
      end if;
    end loop;
  else
    if p_people is not null and exists (select 1 from unnest(p_people) u where u is distinct from v_me) then
      return jsonb_build_object('ok', false, 'code', 'invalid_people', 'error', 'You can add activities to your own calendar only.');
    end if;
    v_people := array[v_me];
  end if;
  if coalesce(p_add_tasks, false) and not v_lead then
    return jsonb_build_object('ok', false, 'code', 'not_allowed', 'error', 'Only Leadership can put an activity in someone''s task queue.');
  end if;

  if v_new then
    insert into public.calendar_entry (kind, title, facility_id, resident_id, starts_at, ends_at, notes,
                                       created_by, created_by_actor, added_by_leadership)
    values (p_kind, v_title, p_facility_id, p_resident_id, p_starts_at, p_ends_at, v_notes,
            v_me, public.effective_actor_uuid(v_me), v_lead)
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
           starts_at = p_starts_at, ends_at = p_ends_at, notes = v_notes, updated_at = now()
     where id = v_e.id returning * into v_e;
    if v_lead and p_people is not null then
      insert into public.calendar_entry_person (entry_id, user_id)
        select v_e.id, u from unnest(v_people) u on conflict do nothing;
      -- removed people: only rows with no task attached are dropped; a task stays where it is
      delete from public.calendar_entry_person cp
       where cp.entry_id = v_e.id and not (cp.user_id = any (v_people)) and cp.task_id is null and cp.followup_task_id is null;
    end if;
    -- a moved day moves the open queue tasks made from it (never a follow-up: that is her own date)
    if public.calendar__pt_date(v_e.starts_at) <> v_old_day then
      update public.task t set due_date = public.calendar__pt_date(v_e.starts_at), last_activity_at = now()
        from public.calendar_entry_person cp
       where cp.entry_id = v_e.id and cp.task_id = t.id and t.status in ('pending', 'rework');
    end if;
  end if;

  if coalesce(p_add_tasks, false) then
    for v_uid in select cp.user_id from public.calendar_entry_person cp
                  where cp.entry_id = v_e.id and cp.task_id is null and cp.user_id <> v_me loop
      v_task := public.calendar__make_task(v_e, v_uid, v_e.title,
                  v_e.title || ' on ' || to_char(v_e.starts_at at time zone 'America/Los_Angeles', 'Dy Mon FMDD "at" FMHH12:MI AM')
                  || coalesce(' at Home #' || (public.calendar__home_label(v_e.facility_id)->>'home_number'), '')
                  || coalesce('. ' || v_e.notes, '') || '. Added to your calendar by Leadership.',
                  public.calendar__pt_date(v_e.starts_at), 'calendar_entry');
      update public.calendar_entry_person set task_id = v_task where entry_id = v_e.id and user_id = v_uid;
      v_tasks := v_tasks + 1;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'entry_id', v_e.id, 'created', v_new, 'tasks_created', v_tasks,
                            'resident_id', v_e.resident_id, 'resident_name', public.calendar__resident_name(v_e.resident_id));
end $$;
revoke all on function public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean) from public, anon;
grant execute on function public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean) to authenticated;

create or replace function public.calendar_entry_cancel(p_id uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_e  public.calendar_entry;
  v_n  integer;
begin
  if auth.uid() is null or not (public.overseer__is_leadership() or public.overseer__is_overseer()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select * into v_e from public.calendar_entry where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'That activity no longer exists.'); end if;
  if v_e.cancelled_at is not null then return jsonb_build_object('ok', true, 'already', true); end if;
  if not public.calendar__can_change(v_e) then
    return jsonb_build_object('ok', false, 'code', 'not_allowed', 'error', 'Only the person who added this can remove it.');
  end if;
  update public.calendar_entry set cancelled_at = now(), cancelled_by = public.effective_actor_uuid(auth.uid()),
         cancel_reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 500), updated_at = now()
   where id = v_e.id;
  -- queue tasks made from it close as cancelled (her own follow-ups stay: they are hers to finish or close)
  with c as (
    update public.task t set status = 'cancelled', review_note = 'Calendar entry removed', closed_at = now(), last_activity_at = now()
      from public.calendar_entry_person cp
     where cp.entry_id = v_e.id and cp.task_id = t.id and t.status in ('pending', 'rework', 'submitted')
    returning t.id)
  select count(*) into v_n from c;
  return jsonb_build_object('ok', true, 'tasks_cancelled', v_n);
end $$;
revoke all on function public.calendar_entry_cancel(uuid, text) from public, anon;
grant execute on function public.calendar_entry_cancel(uuid, text) to authenticated;

create or replace function public.calendar_entry_check(p_id uuid, p_which text, p_result text,
                                                      p_lat numeric default null, p_lng numeric default null,
                                                      p_accuracy_m numeric default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_e  public.calendar_entry;
begin
  if auth.uid() is null or not public.calendar__is_seat(auth.uid()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_which is null or p_which not in ('in', 'out') or p_result is null or p_result not in ('saved', 'location_off')
     or (p_result = 'saved' and (p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That location is not valid.');
  end if;
  select * into v_e from public.calendar_entry where id = p_id for update;
  if not found or not exists (select 1 from public.calendar_entry_person where entry_id = p_id and user_id = auth.uid()) then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'That activity is not on your calendar.');
  end if;
  if v_e.cancelled_at is not null then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'That activity was removed.'); end if;
  if public.calendar__pt_date(v_e.starts_at) <> public.calendar__today() then
    return jsonb_build_object('ok', false, 'code', 'not_today', 'error', 'You can check in only on the day of the activity.');
  end if;
  if p_which = 'in' then
    if v_e.checked_in_at is not null then return jsonb_build_object('ok', true, 'already', true, 'at', v_e.checked_in_at); end if;
    update public.calendar_entry set checked_in_at = now(), check_in_result = p_result,
           check_in_lat = case when p_result = 'saved' then p_lat end, check_in_lng = case when p_result = 'saved' then p_lng end,
           check_in_accuracy_m = case when p_result = 'saved' then p_accuracy_m end, updated_at = now()
     where id = v_e.id returning * into v_e;
    return jsonb_build_object('ok', true, 'at', v_e.checked_in_at);
  end if;
  if v_e.checked_in_at is null then return jsonb_build_object('ok', false, 'code', 'not_checked_in', 'error', 'Check in first.'); end if;
  if v_e.checked_out_at is not null then return jsonb_build_object('ok', true, 'already', true, 'at', v_e.checked_out_at); end if;
  update public.calendar_entry set checked_out_at = now(), check_out_result = p_result,
         check_out_lat = case when p_result = 'saved' then p_lat end, check_out_lng = case when p_result = 'saved' then p_lng end,
         check_out_accuracy_m = case when p_result = 'saved' then p_accuracy_m end, updated_at = now()
   where id = v_e.id returning * into v_e;
  return jsonb_build_object('ok', true, 'at', v_e.checked_out_at);
end $$;
revoke all on function public.calendar_entry_check(uuid, text, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.calendar_entry_check(uuid, text, text, numeric, numeric, numeric) to authenticated;

create or replace function public.calendar_entry_followup(p_id uuid, p_due date, p_text text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_e     public.calendar_entry;
  v_p     public.calendar_entry_person;
  v_text  text := nullif(btrim(coalesce(p_text, '')), '');
  v_today date := public.calendar__today();
  v_task  uuid;
begin
  if auth.uid() is null or not public.calendar__is_seat(auth.uid()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select * into v_e from public.calendar_entry where id = p_id;
  select * into v_p from public.calendar_entry_person where entry_id = p_id and user_id = auth.uid() for update;
  if v_e.id is null or v_p.entry_id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'That activity is not on your calendar.');
  end if;
  if v_e.cancelled_at is not null then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'That activity was removed.'); end if;
  if v_p.followup_task_id is not null then
    return jsonb_build_object('ok', true, 'already', true, 'task_id', v_p.followup_task_id);
  end if;
  if p_due is null or p_due < v_today or p_due > v_today + 90 then
    return jsonb_build_object('ok', false, 'code', 'invalid_date', 'error', 'Pick a follow-up date from today to 90 days out.');
  end if;
  if v_text is null or length(v_text) > 200 then
    return jsonb_build_object('ok', false, 'code', 'invalid_text', 'error', 'Say what to follow up on (up to 200 characters).');
  end if;
  v_task := public.calendar__make_task(v_e, auth.uid(), 'Follow-up: ' || v_text,
              'Follow-up from "' || v_e.title || '" on '
              || to_char(v_e.starts_at at time zone 'America/Los_Angeles', 'Dy Mon FMDD')
              || coalesce(' at Home #' || (public.calendar__home_label(v_e.facility_id)->>'home_number'), '') || '.',
              p_due, 'calendar_followup');
  update public.calendar_entry_person set followup_task_id = v_task where entry_id = p_id and user_id = auth.uid();
  return jsonb_build_object('ok', true, 'task_id', v_task);
end $$;
revoke all on function public.calendar_entry_followup(uuid, date, text) from public, anon;
grant execute on function public.calendar_entry_followup(uuid, date, text) to authenticated;

drop function if exists public.calendar__invitable(uuid);
alter table public.calendar_entry drop constraint if exists calendar_entry_kind_check;
-- (re-adding the old kind list fails while any 'doctor_appointment' entry exists: change those first)
alter table public.calendar_entry add constraint calendar_entry_kind_check check (kind in ('caregiver_training', 'resident_visit', 'doctor_call', 'meeting', 'purchasing', 'admin_work', 'other'));
commit;
