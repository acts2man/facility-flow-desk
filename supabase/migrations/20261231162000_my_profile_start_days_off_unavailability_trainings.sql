-- My Profile, part 2: start date, days off left, report unavailability, my trainings.
--
-- Builds on 20261231131500 (my_profile_link, my_profile__me, my_profile__log). Every
-- function reads the REAL login (auth.uid()); a person only ever sees or changes their
-- own record. Office functions need an account administrator (can_administer_user_accounts()).
--
-- * Start date: the person PROPOSES it; it shows as "waiting for the office" until an
--   account administrator confirms it (or types a different date). Nothing else reads it yet.
-- * Days off left: shown only for a payee the office gave an agreed number of days a year.
--   Used = distinct weekdays (not holidays) from Jan 1 through today that the person blocked out on
--   the calendar, plus, for a caregiver, notices the office acknowledged. Later blocks show as planned.
--   The make-up deadline is a SETTING (my_profile_setting 'make_up_deadline'), not code,
--   because the owner has not decided between the same pay period and the end of the next one.
--   While it is not set, the page says so and nothing is calculated from it.
-- * Report unavailability: calendar seats (office, overseers, placement, leadership) get a
--   calendar "Out" block plus one in-app alert to the Executive Director (no reason or note
--   in it). A linked caregiver who is not a calendar seat gets a notice in the existing
--   caregiver unavailability queue (public.time_off, status 'requested'), exactly as the
--   timesheet-link portal files one, so the existing acknowledgement and scheduler notices
--   follow. That path sends no reason and no note (the queue's triggers copy both into a shared
--   alert and an email) and is capped like the link. No shift, schedule or pay row is changed by either path.
-- * My trainings: the person's own training log entries (public.staff_training_entry),
--   only when the login is linked to a staff record.

-- 1. tables ------------------------------------------------------------------------------
create table if not exists public.my_profile_start_date (
  vendor_id    uuid primary key references public.vendor(id) on delete cascade,
  proposed_on  date,
  proposed_by  uuid references public.user_profile(id),
  proposed_at  timestamptz,
  confirmed_on date,
  confirmed_by uuid references public.user_profile(id),
  confirmed_at timestamptz,
  check (proposed_on is null or proposed_on between date '1990-01-01' and date '2100-01-01'),
  check (confirmed_on is null or confirmed_on between date '1990-01-01' and date '2100-01-01')
);
alter table public.my_profile_start_date enable row level security;
revoke all on table public.my_profile_start_date from public, anon, authenticated;

create table if not exists public.my_profile_days_off (
  vendor_id     uuid primary key references public.vendor(id) on delete cascade,
  days_per_year numeric(5,1) not null check (days_per_year >= 0 and days_per_year <= 366),
  set_by        uuid not null references public.user_profile(id),
  set_at        timestamptz not null default now()
);
alter table public.my_profile_days_off enable row level security;
revoke all on table public.my_profile_days_off from public, anon, authenticated;

create table if not exists public.my_profile_setting (
  key        text primary key check (key in ('make_up_deadline')),
  value      text,
  set_by     uuid references public.user_profile(id),
  set_at     timestamptz not null default now(),
  check (key <> 'make_up_deadline' or value is null or value in ('same_pay_period', 'end_of_next_pay_period'))
);
alter table public.my_profile_setting enable row level security;
revoke all on table public.my_profile_setting from public, anon, authenticated;
insert into public.my_profile_setting (key, value) values ('make_up_deadline', null) on conflict (key) do nothing;

-- the event log gains the new actions
alter table public.my_profile_event drop constraint if exists my_profile_event_action_check;
alter table public.my_profile_event add constraint my_profile_event_action_check check (action in (
  'view', 'save_contact', 'open_w9_form', 'link_request', 'link_set', 'link_decline', 'link_clear',
  'start_date_propose', 'start_date_confirm', 'days_off_set', 'setting_set', 'unavailability_report',
  'unavailability_cancel'));

-- 2. helpers (internal) ----------------------------------------------------------------
create or replace function public.my_profile__today() returns date
language sql stable set search_path = public, pg_temp as
$$ select (now() at time zone 'America/Los_Angeles')::date $$;
revoke all on function public.my_profile__today() from public, anon, authenticated;

-- weekdays from p_from to p_to that are not in public.holidays
create or replace function public.my_profile__work_days(p_from date, p_to date) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from generate_series(p_from, p_to, interval '1 day') d
   where extract(isodow from d) < 6
     and not exists (select 1 from public.holidays h where h.holiday_date = d::date)
$$;
revoke all on function public.my_profile__work_days(date, date) from public, anon, authenticated;

create or replace function public.my_profile__display_name(p_vendor uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), v.display_name, v.name)
    from public.vendor v left join public.staff s on s.id = v.staff_id where v.id = p_vendor
$$;
revoke all on function public.my_profile__display_name(uuid) from public, anon, authenticated;

-- 3. the person's own view of these four parts --------------------------------------------
create or replace function public.my_profile_extras() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  m record;
  v_uid uuid := auth.uid();
  v_today date := public.my_profile__today();
  v_year_start date := date_trunc('year', public.my_profile__today())::date;
  v_year_end date := (date_trunc('year', public.my_profile__today()) + interval '1 year - 1 day')::date;
  sd public.my_profile_start_date;
  v_allow numeric;
  v_used int;
  v_planned int := 0;
  v_rule text;
  v_seat boolean;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then return jsonb_build_object('linked', false); end if;
  v_seat := coalesce(public.calendar__is_seat(v_uid), false);
  select * into sd from public.my_profile_start_date where vendor_id = m.vendor_id;
  select days_per_year into v_allow from public.my_profile_days_off where vendor_id = m.vendor_id;
  select value into v_rule from public.my_profile_setting where key = 'make_up_deadline';
  if v_allow is not null then
    -- distinct work days from Jan 1 through today, so overlapping blocks or a block plus a notice count once
    select count(distinct d)::int into v_used
      from (
        select generate_series(greatest(b.starts_on, v_year_start), least(b.ends_on, v_today), interval '1 day')::date d
          from public.calendar_block b
         where b.user_id = v_uid and b.cancelled_at is null and b.ends_on >= v_year_start and b.starts_on <= v_today
        union all
        -- a caregiver's days out live in the caregiver notice queue; count the ones the office acknowledged
        select generate_series(greatest(t.starts_on, v_year_start), least(coalesce(t.ends_on, v_today), v_today), interval '1 day')::date
          from public.time_off t
         where m.staff_id is not null and t.staff_id = m.staff_id and t.status = 'approved'
           and coalesce(t.ends_on, v_today) >= v_year_start and t.starts_on <= v_today
      ) x
     where extract(isodow from d) < 6
       and not exists (select 1 from public.holidays h where h.holiday_date = d);
    v_planned := coalesce((select sum(public.my_profile__work_days(greatest(b.starts_on, v_today + 1), least(b.ends_on, v_year_end)))
                             from public.calendar_block b
                            where b.user_id = v_uid and b.cancelled_at is null and b.ends_on > v_today and b.starts_on <= v_year_end), 0);
  end if;
  return jsonb_build_object(
    'linked', true,
    'start_date', jsonb_build_object(
      'confirmed_on', sd.confirmed_on,
      'proposed_on', case when sd.confirmed_on is null or sd.proposed_at > sd.confirmed_at then sd.proposed_on end,
      'waiting', sd.proposed_on is not null and (sd.confirmed_at is null or sd.proposed_at > sd.confirmed_at)),
    'days_off', case when v_allow is null then null else jsonb_build_object(
      'year', extract(year from v_today)::int, 'per_year', v_allow, 'used', v_used, 'planned', v_planned,
      'left', greatest(v_allow - v_used, 0), 'over', greatest(v_used - v_allow, 0),
      'make_up_deadline', v_rule) end,
    'unavailability', jsonb_build_object(
      'route', case when v_seat then 'calendar' when m.staff_id is not null then 'caregiver_notice' else 'none' end,
      'upcoming', case when v_seat then coalesce((
          select jsonb_agg(jsonb_build_object('id', b.id, 'starts_on', b.starts_on, 'ends_on', b.ends_on, 'reason', b.reason)
                           order by b.starts_on)
            from public.calendar_block b
           where b.user_id = v_uid and b.cancelled_at is null and b.ends_on >= v_today), '[]'::jsonb)
        when m.staff_id is not null then coalesce((
          select jsonb_agg(jsonb_build_object('id', t.id, 'starts_on', t.starts_on, 'ends_on', coalesce(t.ends_on, t.starts_on),
                                              'reason', t.reason, 'status', t.status) order by t.starts_on)
            from public.time_off t
           where t.staff_id = m.staff_id and t.status in ('requested', 'approved', 'denied')
             and coalesce(t.ends_on, t.starts_on) >= v_today), '[]'::jsonb)
        else '[]'::jsonb end),
    'trainings', case when m.staff_id is null then null else coalesce((
        select jsonb_agg(jsonb_build_object('date', e.entry_date, 'kind', e.kind,
                 'title', coalesce(tm.title, e.module_key, e.kind), 'hours', e.hours) order by e.entry_date desc, e.created_at desc)
          from public.staff_training_entry e left join public.training_module tm on tm.module_key = e.module_key
         where e.staff_id = m.staff_id and e.voided_at is null), '[]'::jsonb) end);
end $$;
revoke all on function public.my_profile_extras() from public, anon;
grant execute on function public.my_profile_extras() to authenticated;

-- 4. start date ---------------------------------------------------------------------------
create or replace function public.my_profile_propose_start_date(p_date date) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m record;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  if p_date is null or p_date < date '1990-01-01' or p_date > public.my_profile__today() + 90 then
    return jsonb_build_object('ok', false, 'error', 'bad_start_date');
  end if;
  insert into public.my_profile_start_date (vendor_id, proposed_on, proposed_by, proposed_at)
  values (m.vendor_id, p_date, auth.uid(), now())
  on conflict (vendor_id) do update set proposed_on = excluded.proposed_on, proposed_by = excluded.proposed_by,
                                       proposed_at = excluded.proposed_at;
  insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, context_key, title,
                                   description, action_url, source_entity_type, source_entity_id, triggered_at,
                                   triggered_by_action, promotable)
  values ('my_profile_start_date', 'admin', 'info', 'executive_director', array['executive_director'],
          'my_profile_start_date:' || m.vendor_id,
          'Start date to confirm',
          coalesce(public.my_profile__display_name(m.vendor_id), 'Someone') || ' entered a start date on My Profile. Confirm it on the office card at the bottom of My Profile.',
          '/my-profile', 'vendor', m.vendor_id::text, now(), 'my_profile_propose_start_date', false)
  on conflict (context_key) where resolved_at is null do update set triggered_at = now(), updated_at = now();
  perform public.my_profile__log(m.staff_id, m.vendor_id, 'start_date_propose', array['start_date'], null);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.my_profile_propose_start_date(date) from public, anon;
grant execute on function public.my_profile_propose_start_date(date) to authenticated;

-- 5. office: start dates waiting, days-off numbers, the make-up setting -------------------
create or replace function public.my_profile_office_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can see this' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'vendor_id', l.vendor_id, 'user_id', l.user_id, 'is_me', l.user_id = auth.uid(),
               'name', public.my_profile__display_name(l.vendor_id),
               'start_proposed_on', sd.proposed_on, 'start_confirmed_on', sd.confirmed_on,
               'start_waiting', sd.proposed_on is not null and (sd.confirmed_at is null or sd.proposed_at > sd.confirmed_at),
               'days_per_year', d.days_per_year)
             order by lower(public.my_profile__display_name(l.vendor_id)))
        from public.my_profile_link l
        left join public.my_profile_start_date sd on sd.vendor_id = l.vendor_id
        left join public.my_profile_days_off d on d.vendor_id = l.vendor_id), '[]'::jsonb),
    'make_up_deadline', (select value from public.my_profile_setting where key = 'make_up_deadline'),
    'may_set_rule', coalesce(public.calendar__is_exec(auth.uid()), false));
end $$;
revoke all on function public.my_profile_office_list() from public, anon;
grant execute on function public.my_profile_office_list() to authenticated;

-- confirm the proposed date (p_date null) or set a different one
create or replace function public.my_profile_confirm_start_date(p_vendor_id uuid, p_date date default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_date date;
  v_user uuid;
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can confirm a start date' using errcode = '42501';
  end if;
  select user_id into v_user from public.my_profile_link where vendor_id = p_vendor_id;
  if v_user is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  if v_user = auth.uid() then return jsonb_build_object('ok', false, 'error', 'own_login'); end if;
  v_date := coalesce(p_date, (select proposed_on from public.my_profile_start_date where vendor_id = p_vendor_id));
  if v_date is null or v_date < date '1990-01-01' or v_date > public.my_profile__today() + 90 then
    return jsonb_build_object('ok', false, 'error', 'bad_start_date');
  end if;
  insert into public.my_profile_start_date (vendor_id, confirmed_on, confirmed_by, confirmed_at)
  values (p_vendor_id, v_date, auth.uid(), now())
  on conflict (vendor_id) do update set confirmed_on = excluded.confirmed_on, confirmed_by = excluded.confirmed_by,
                                       confirmed_at = excluded.confirmed_at;
  update public.system_alert set resolved_at = now(), updated_at = now()
   where context_key = 'my_profile_start_date:' || p_vendor_id and resolved_at is null;
  perform public.my_profile__log((select staff_id from public.my_profile_link where vendor_id = p_vendor_id),
                                 p_vendor_id, 'start_date_confirm', array['start_date'], v_user);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.my_profile_confirm_start_date(uuid, date) from public, anon;
grant execute on function public.my_profile_confirm_start_date(uuid, date) to authenticated;

-- the agreed number of days off a year (null clears it, and the person no longer sees the card)
create or replace function public.my_profile_set_days_off(p_vendor_id uuid, p_days numeric) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid;
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can set days off' using errcode = '42501';
  end if;
  select user_id into v_user from public.my_profile_link where vendor_id = p_vendor_id;
  if v_user is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  if v_user = auth.uid() then return jsonb_build_object('ok', false, 'error', 'own_login'); end if;
  if p_days is null then
    delete from public.my_profile_days_off where vendor_id = p_vendor_id;
  elsif p_days < 0 or p_days > 366 or p_days <> round(p_days * 2) / 2 then
    return jsonb_build_object('ok', false, 'error', 'bad_days_off');
  else
    insert into public.my_profile_days_off (vendor_id, days_per_year, set_by, set_at)
    values (p_vendor_id, p_days, auth.uid(), now())
    on conflict (vendor_id) do update set days_per_year = excluded.days_per_year, set_by = excluded.set_by, set_at = now();
  end if;
  perform public.my_profile__log((select staff_id from public.my_profile_link where vendor_id = p_vendor_id),
                                 p_vendor_id, 'days_off_set', array['days_off'], v_user);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.my_profile_set_days_off(uuid, numeric) from public, anon;
grant execute on function public.my_profile_set_days_off(uuid, numeric) to authenticated;

-- the make-up deadline rule: executives only (an owner decision, not an office one)
create or replace function public.my_profile_set_make_up_deadline(p_value text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.calendar__is_exec(auth.uid()), false) then
    raise exception 'Only an executive can set the make-up rule' using errcode = '42501';
  end if;
  if p_value is not null and p_value not in ('same_pay_period', 'end_of_next_pay_period') then
    return jsonb_build_object('ok', false, 'error', 'bad_setting');
  end if;
  update public.my_profile_setting set value = p_value, set_by = auth.uid(), set_at = now() where key = 'make_up_deadline';
  perform public.my_profile__log(null, null, 'setting_set', array['make_up_deadline'], null);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.my_profile_set_make_up_deadline(text) from public, anon;
grant execute on function public.my_profile_set_make_up_deadline(text) to authenticated;

-- 6. report unavailability --------------------------------------------------------------
create or replace function public.my_profile_report_unavailable(p_from date, p_to date, p_reason text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m record;
  v_uid uuid := auth.uid();
  v_today date := public.my_profile__today();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
  v_when text;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  if p_reason is null or p_reason not in ('vacation', 'sick', 'personal', 'other') then
    return jsonb_build_object('ok', false, 'error', 'bad_reason');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to > p_from + 366
     or p_from < v_today - 31 or p_from > v_today + 366 then
    return jsonb_build_object('ok', false, 'error', 'bad_dates');
  end if;
  if v_note is not null and length(v_note) > 500 then
    return jsonb_build_object('ok', false, 'error', 'note_too_long');
  end if;
  v_when := case when p_from = p_to then to_char(p_from, 'FMMon FMDD') else to_char(p_from, 'FMMon FMDD') || ' to ' || to_char(p_to, 'FMMon FMDD') end;

  if coalesce(public.calendar__is_seat(v_uid), false) then
    insert into public.calendar_block (user_id, starts_on, ends_on, reason, note, created_by)
    values (v_uid, p_from, p_to, p_reason, v_note, v_uid) returning id into v_id;
    insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, context_key, title,
                                     description, action_url, source_entity_type, source_entity_id, triggered_at,
                                     triggered_by_action, promotable)
    values ('my_profile_unavailable', 'admin', 'info', 'executive_director', array['executive_director'],
            'my_profile_unavailable:' || v_id, 'Someone will be out',
            coalesce(public.my_profile__display_name(m.vendor_id), 'Someone') || ' will be out ' || v_when || '. It is on the calendar.',
            '/my-calendar', 'calendar_block', v_id::text, now(), 'my_profile_report_unavailable', false);
    perform public.my_profile__log(m.staff_id, m.vendor_id, 'unavailability_report', array['calendar'], null);
    return jsonb_build_object('ok', true, 'route', 'calendar', 'id', v_id);
  elsif m.staff_id is not null then
    -- the existing caregiver unavailability queue; its own triggers acknowledge it and tell the leads.
    -- Those triggers copy reason and note into a shared alert and an email, so this path sends neither:
    -- a neutral 'not_available' and no note. Same caps as the caregiver link.
    if (select count(*) from public.time_off where staff_id = m.staff_id and status = 'requested') >= 5
       or (select count(*) from public.time_off where staff_id = m.staff_id and requested_via = 'my_profile'
             and requested_at > now() - interval '1 day') >= 5 then
      return jsonb_build_object('ok', false, 'error', 'too_many_notices');
    end if;
    insert into public.time_off (staff_id, starts_on, ends_on, scope, reason, note, status, requested_at, requested_via)
    values (m.staff_id, p_from, p_to, 'range', 'not_available', null, 'requested', now(), 'my_profile')
    returning id into v_id;
    perform public.my_profile__log(m.staff_id, m.vendor_id, 'unavailability_report', array['caregiver_notice'], null);
    return jsonb_build_object('ok', true, 'route', 'caregiver_notice', 'id', v_id);
  end if;
  return jsonb_build_object('ok', false, 'error', 'no_unavailability_route');
end $$;
revoke all on function public.my_profile_report_unavailable(date, date, text, text) from public, anon;
grant execute on function public.my_profile_report_unavailable(date, date, text, text) to authenticated;

create or replace function public.my_profile_cancel_unavailable(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m record;
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  update public.calendar_block set cancelled_at = now(), updated_at = now()
   where id = p_id and user_id = v_uid and cancelled_at is null;
  if found then
    update public.system_alert set resolved_at = now(), updated_at = now()
     where context_key = 'my_profile_unavailable:' || p_id and resolved_at is null;
  elsif m.staff_id is not null then
    -- only a notice the office has not answered yet can be taken back here
    update public.time_off set status = 'cancelled'
     where id = p_id and staff_id = m.staff_id and status = 'requested';
    if not found then return jsonb_build_object('ok', false, 'error', 'cannot_cancel'); end if;
  else
    return jsonb_build_object('ok', false, 'error', 'cannot_cancel');
  end if;
  perform public.my_profile__log(m.staff_id, m.vendor_id, 'unavailability_cancel', null, null);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.my_profile_cancel_unavailable(uuid) from public, anon;
grant execute on function public.my_profile_cancel_unavailable(uuid) to authenticated;
