-- My Homes overseer portal, Slice 2: the guided visit (database half). Contract v1.5, section 10 (V1, V2).
--
-- WHAT IT ADDS
--   * walkthrough_visit: one row per REAL-home walkthrough, created by a trigger when walkthrough.arrival_at is stamped
--     (or by visit_skip_arrival when the arrival photo is skipped). It snapshots the home count, the allowed minutes
--     (360 / home count, exact numeric, never rounded), the grace (rule visit_grace_minutes) and the switch
--     (page_open.visit_guide) at arrival, so a later rule change never rewrites a stored visit.
--   * walkthrough_visit_step: the five step times (server receive time; a queued tap also keeps the phone time).
--   * overseer_visit_step: the five step hints (contract V2, texts copied verbatim). Edited by migration only.
--   * A BEFORE UPDATE trigger on walkthrough.departure_at that sets actual minutes, the over flag and the late
--     check-out facts, and refuses a check-out that is over its time with no reason (when the switch was on at arrival).
--   * Seven functions: visit_get, visit_steps_get, visit_step_mark, visit_skip_arrival, visit_skip_departure,
--     visit_set_location, visit_set_over_reason.
--
-- RULES (one place: the departure trigger)
--   over = elapsed_microseconds * home_count > (360 + grace_minutes * home_count) * 60000000. That is
--   actual_minutes > allowed_minutes + grace_minutes with the division removed, so it is exact for every home count.
--   A check-out on a later Pacific day than arrival gets reason_code forgot_to_check_out and its minutes are marked
--   not reliable; a same-day check-out can never carry that code (CHECK). The picker codes are licensing_visit,
--   resident_emergency_awol, staff_shortage and other; other needs text that is not blank (any whitespace, including
--   U+00A0, is blank). With the switch off at arrival no reason requirement runs, but the late facts are still stored.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B)
--   * All three tables: row security ON, no policy, no privilege for PUBLIC, anon or authenticated. Nothing in the
--     browser reads or writes them directly; only the seven functions below do.
--   * Every function is SECURITY DEFINER, PUBLIC and anon revoked, execute for authenticated. The caller rule follows
--     contract section 0: may-they = the REAL auth.uid() must own the walkthrough (and be an overseer); who =
--     effective_actor_uuid, applied to the visit's overseer_id. visit_steps_get is also open to leadership.
--   * No leadership read, no step tasks, and no change to walkthrough_submit or any Slice 1 function body.
--   * Practice (walkthrough.is_practice): no visit row, no skip count, no location, no reason. The functions return
--     {ok:true, practice:true}; the two skip functions still stamp the practice walkthrough's own arrival_at /
--     departure_at (and refuse a reason under 10 characters) so a practice walkthrough can be submitted.
-- DEPENDS ON: Slice 1 core (walkthrough, overseer__* helpers) and the S1 rules file (overseer_rule), applied first.
-- Rollback: supabase/rollbacks/ (outside migrations on purpose). No cron job, no email.

-- -- 1. internal helpers the table CHECKs and the functions share (no grants to client roles) ----------------------
-- The non-breaking space (U+00A0) is written as chr(160), never as a backslash-u escape in the regex text: a tool that decodes escapes
-- would turn the escape into the real character and change the length of this file (the live batch guard refused it for that reason).
create or replace function public.walkthrough_visit__blank(p_text text) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(regexp_replace(p_text, '[\s' || chr(160) || ']', '', 'g'), '') = ''
$$;

create or replace function public.walkthrough_visit__trim(p_text text) returns text
language sql immutable set search_path = public as $$
  select regexp_replace(coalesce(p_text, ''), '^[\s' || chr(160) || ']+|[\s' || chr(160) || ']+$', '', 'g')
$$;

create or replace function public.walkthrough_visit__pacific_date(p_ts timestamptz) returns date
language sql stable set search_path = public as $$
  select (p_ts at time zone 'America/Los_Angeles')::date
$$;

-- grace from the S1 rule; a missing or invalid value falls back to 5 so an arrival stamp can never fail on it
create or replace function public.walkthrough_visit__grace() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when jsonb_typeof(r.value) = 'number' then
             case when (r.value #>> '{}')::numeric >= 0 and (r.value #>> '{}')::numeric = trunc((r.value #>> '{}')::numeric)
                  then (r.value #>> '{}')::numeric end
           end
    from public.overseer_rule r where r.key = 'visit_grace_minutes'), 5::numeric)
$$;

create or replace function public.walkthrough_visit__enforce() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.value #>> '{}' from public.overseer_rule r where r.key = 'page_open.visit_guide') = 'true', false)
$$;

-- -- 2. tables -----------------------------------------------------------------------------------------------------
create table if not exists public.overseer_visit_step (
  step_no   integer primary key check (step_no between 1 and 5),
  key       text not null unique,
  title     text not null,
  hint_text text not null,
  sort      integer not null
);

create table if not exists public.walkthrough_visit (
  id                    uuid primary key default gen_random_uuid(),
  walkthrough_id        uuid not null unique references public.walkthrough(id) on delete cascade,
  overseer_id           uuid not null,
  facility_id           uuid not null references public.facility(id),
  arrival_at            timestamptz not null,
  arrival_photo_path    text,
  departure_at          timestamptz,
  departure_photo_path  text,
  home_count            integer not null check (home_count >= 1),
  allowed_minutes       numeric not null,
  grace_minutes         numeric not null check (grace_minutes >= 0),
  enforce               boolean not null,
  elapsed_microseconds  bigint,
  actual_minutes        numeric,
  over                  boolean,
  reason_code           text,
  reason_text           text,
  late_checkout         boolean not null default false,
  minutes_reliable      boolean not null default true,
  arrival_skipped       boolean not null default false,
  arrival_skip_reason   text,
  departure_skipped     boolean not null default false,
  departure_skip_reason text,
  arrival_location_result   text,
  arrival_lat               numeric,
  arrival_lng               numeric,
  arrival_accuracy_m        numeric,
  arrival_location_at       timestamptz,
  departure_location_result text,
  departure_lat             numeric,
  departure_lng             numeric,
  departure_accuracy_m      numeric,
  departure_location_at     timestamptz,
  created_at            timestamptz not null default now(),
  constraint walkthrough_visit_reason_code_ck
    check (reason_code is null or reason_code in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other', 'forgot_to_check_out')),
  constraint walkthrough_visit_reason_text_len_ck check (char_length(coalesce(reason_text, '')) <= 500),
  constraint walkthrough_visit_other_text_ck
    check (reason_code is distinct from 'other' or not public.walkthrough_visit__blank(reason_text)),
  constraint walkthrough_visit_late_code_ck
    check ((coalesce(reason_code, '') = 'forgot_to_check_out') = late_checkout),
  constraint walkthrough_visit_late_reliable_ck check (not late_checkout or not minutes_reliable),
  constraint walkthrough_visit_closed_ck
    check ((departure_at is null and over is null and actual_minutes is null and elapsed_microseconds is null)
        or (departure_at is not null and over is not null and actual_minutes is not null and elapsed_microseconds is not null)),
  constraint walkthrough_visit_over_reason_ck
    check (not (departure_at is not null and enforce and over and not late_checkout)
           or coalesce(reason_code in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other'), false)),
  constraint walkthrough_visit_arrival_skip_ck
    check ((arrival_skipped and char_length(public.walkthrough_visit__trim(arrival_skip_reason)) >= 10 and char_length(arrival_skip_reason) <= 500)
        or (not arrival_skipped and arrival_skip_reason is null)),
  constraint walkthrough_visit_departure_skip_ck
    check ((departure_skipped and char_length(public.walkthrough_visit__trim(departure_skip_reason)) >= 10 and char_length(departure_skip_reason) <= 500)
        or (not departure_skipped and departure_skip_reason is null)),
  constraint walkthrough_visit_arrival_location_ck
    check ((arrival_location_result is null and arrival_lat is null and arrival_lng is null and arrival_accuracy_m is null and arrival_location_at is null)
        or (arrival_location_result = 'location_off' and arrival_lat is null and arrival_lng is null and arrival_accuracy_m is null and arrival_location_at is not null)
        or (arrival_location_result = 'saved' and arrival_lat between -90 and 90 and arrival_lng between -180 and 180 and arrival_location_at is not null)),
  constraint walkthrough_visit_departure_location_ck
    check ((departure_location_result is null and departure_lat is null and departure_lng is null and departure_accuracy_m is null and departure_location_at is null)
        or (departure_location_result = 'location_off' and departure_lat is null and departure_lng is null and departure_accuracy_m is null and departure_location_at is not null)
        or (departure_location_result = 'saved' and departure_lat between -90 and 90 and departure_lng between -180 and 180 and departure_location_at is not null))
);
create index if not exists walkthrough_visit_overseer_arrival on public.walkthrough_visit (overseer_id, arrival_at);

create table if not exists public.walkthrough_visit_step (
  visit_id            uuid not null references public.walkthrough_visit(id) on delete cascade,
  step_no             integer not null check (step_no between 1 and 5),
  started_at          timestamptz,
  ended_at            timestamptz,
  client_started_at   timestamptz,
  client_ended_at     timestamptz,
  started_synced_late boolean not null default false,
  ended_synced_late   boolean not null default false,
  primary key (visit_id, step_no),
  constraint walkthrough_visit_step_order_ck check (ended_at is null or started_at is not null)
);

alter table public.overseer_visit_step enable row level security;
revoke all on public.overseer_visit_step from public, anon, authenticated;
alter table public.walkthrough_visit enable row level security;
revoke all on public.walkthrough_visit from public, anon, authenticated;
alter table public.walkthrough_visit_step enable row level security;
revoke all on public.walkthrough_visit_step from public, anon, authenticated;

-- -- 3. the five step hints (contract V2, verbatim) ---------------------------------------------------------------
insert into public.overseer_visit_step (step_no, key, title, hint_text, sort) values
  (1, 'greeting', 'Greeting', $hint$Spend about 10 minutes greeting residents and caregivers. Make people feel seen and welcomed. Tell them you're about to focus on the walkthrough and make time to connect afterward. This builds relationships and protects quiet time to observe carefully.$hint$, 1),
  (2, 'walkthrough', 'Walkthrough', $hint$Do the full weekly walkthrough (about 45 minutes). Check the physical plant and safety, resident files, and staff files. Save the medication audit for Tuesday or Wednesday. Write down what you actually see, what's missing or pending, and where training would help. Rank the findings before you sit down with the caregiver.$hint$, 2),
  (3, 'caregiver_huddle', 'Caregiver huddle', $hint$This is the most important part of the visit. Connect the walkthrough to the mission and Level 10 vision so the caregiver helps set and hold the standard. Praise specific things they're doing well, then be clear about what needs to improve. Go through the results together, delegate priorities the caregiver can own, and say what you'll handle as overseer.$hint$, 3),
  (4, 'encourage_and_train', 'Encourage and train', $hint$Use what you saw this week and what held or slipped since last week to choose one or two skills to coach. Show what Level 10 looks like, let the caregiver practice, and encourage their progress. If time remains in your allowed time, start on the home's highest-priority items.$hint$, 4),
  (5, 'write_and_send', 'Write it down and send it', $hint$On the walkthrough or a separate sheet, list the caregiver's priorities and your own. Give the caregiver their list in writing. Record what you discussed and trained on, who owns each next step, when it is due, and how you'll follow up. Send the walkthrough and priorities to the approved group before leaving.$hint$, 5)
on conflict (step_no) do nothing;

-- -- 4. internal functions -----------------------------------------------------------------------------------------
-- the caller's own walkthrough, or 42501 (may-they = the REAL auth.uid(), contract section 0)
create or replace function public.walkthrough_visit__owned(p_id uuid, p_lock boolean default false) returns public.walkthrough
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_lock then
    select * into w from public.walkthrough where id = p_id and overseer_id = auth.uid() for update;
  else
    select * into w from public.walkthrough where id = p_id and overseer_id = auth.uid();
  end if;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return w;
end $$;

-- creates the visit row for a real-home walkthrough whose arrival is stamped; idempotent
create or replace function public.walkthrough_visit__create(w public.walkthrough, p_skipped boolean, p_skip_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  select greatest(count(*), 1) into v_n from public.overseer__my_homes();
  insert into public.walkthrough_visit (walkthrough_id, overseer_id, facility_id, arrival_at, arrival_photo_path,
    home_count, allowed_minutes, grace_minutes, enforce, arrival_skipped, arrival_skip_reason)
  values (w.id, public.effective_actor_uuid(w.overseer_id), w.facility_id, w.arrival_at, w.arrival_photo_path,
    v_n, 360::numeric / v_n, public.walkthrough_visit__grace(), public.walkthrough_visit__enforce(),
    p_skipped, case when p_skipped then p_skip_reason else null end)
  on conflict (walkthrough_id) do nothing;
end $$;

create or replace function public.walkthrough_visit__json(v public.walkthrough_visit) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_us bigint; v_over boolean; v_steps jsonb;
begin
  if v.departure_at is null then
    v_us := (extract(epoch from (now() - v.arrival_at)) * 1000000)::bigint;
    v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  else
    v_us := v.elapsed_microseconds;
    v_over := v.over;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
           'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late) order by s.step_no), '[]'::jsonb)
    into v_steps from public.walkthrough_visit_step s where s.visit_id = v.id;
  return jsonb_build_object(
    'id', v.id, 'walkthrough_id', v.walkthrough_id, 'arrival_at', v.arrival_at, 'departure_at', v.departure_at, 'server_now', now(),
    'home_count', v.home_count, 'allowed_minutes', v.allowed_minutes, 'grace_minutes', v.grace_minutes, 'enforce', v.enforce,
    'minutes_so_far', v_us::numeric / 60000000, 'actual_minutes', v.actual_minutes, 'elapsed_microseconds', v_us,
    'over', v_over, 'closed', v.departure_at is not null,
    'no_checkout', v.departure_at is null and public.overseer__today() > public.walkthrough_visit__pacific_date(v.arrival_at),
    'late_checkout', v.late_checkout, 'minutes_reliable', v.minutes_reliable,
    'reason_code', v.reason_code, 'reason_text', v.reason_text,
    'arrival_skipped', v.arrival_skipped, 'departure_skipped', v.departure_skipped,
    'arrival_location', jsonb_build_object('result', v.arrival_location_result, 'lat', v.arrival_lat, 'lng', v.arrival_lng,
                          'accuracy_m', v.arrival_accuracy_m, 'at', v.arrival_location_at),
    'departure_location', jsonb_build_object('result', v.departure_location_result, 'lat', v.departure_lat, 'lng', v.departure_lng,
                          'accuracy_m', v.departure_accuracy_m, 'at', v.departure_location_at),
    'steps', v_steps);
end $$;

-- -- 5. triggers on walkthrough -----------------------------------------------------------------------------------
create or replace function public.walkthrough_visit__on_arrival() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.walkthrough_visit__create(new, false, null);
  return null;
end $$;

drop trigger if exists trg_walkthrough_visit_arrival on public.walkthrough;
create trigger trg_walkthrough_visit_arrival after update of arrival_at on public.walkthrough
  for each row when (old.arrival_at is null and new.arrival_at is not null and not new.is_practice)
  execute function public.walkthrough_visit__on_arrival();

create or replace function public.walkthrough_visit__on_departure() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.walkthrough_visit; v_us bigint; v_over boolean; v_late boolean;
begin
  select * into v from public.walkthrough_visit where walkthrough_id = new.id for update;
  if not found then return new; end if;   -- arrival was stamped before this migration: no visit row, nothing to check
  v_us := greatest((extract(epoch from (new.departure_at - v.arrival_at)) * 1000000)::bigint, 0);
  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  v_late := public.walkthrough_visit__pacific_date(new.departure_at) > public.walkthrough_visit__pacific_date(v.arrival_at);
  if v.enforce and v_over and not v_late then
    if v.reason_code is null or v.reason_code not in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other') then
      raise exception 'Choose a reason before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_required';
    end if;
    if v.reason_code = 'other' and public.walkthrough_visit__blank(v.reason_text) then
      raise exception 'Add a few words for "other" before you check out.'
        using errcode = '22023', hint = 'visit_reason_text_required';
    end if;
  end if;
  update public.walkthrough_visit set
    departure_at = new.departure_at, departure_photo_path = new.departure_photo_path,
    elapsed_microseconds = v_us, actual_minutes = v_us::numeric / 60000000, over = v_over,
    late_checkout = v_late, minutes_reliable = not v_late,
    reason_code = case when v_late then 'forgot_to_check_out' else v.reason_code end
  where id = v.id;
  return new;
end $$;

drop trigger if exists trg_walkthrough_visit_departure on public.walkthrough;
create trigger trg_walkthrough_visit_departure before update of departure_at on public.walkthrough
  for each row when (old.departure_at is null and new.departure_at is not null and not new.is_practice)
  execute function public.walkthrough_visit__on_departure();

-- the snapshot never changes; after check-out only the two locations may change
create or replace function public.walkthrough_visit__frozen() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_loc text[] := array['arrival_location_result', 'arrival_lat', 'arrival_lng', 'arrival_accuracy_m', 'arrival_location_at',
                              'departure_location_result', 'departure_lat', 'departure_lng', 'departure_accuracy_m', 'departure_location_at'];
begin
  if new.walkthrough_id is distinct from old.walkthrough_id or new.overseer_id is distinct from old.overseer_id
     or new.facility_id is distinct from old.facility_id or new.arrival_at is distinct from old.arrival_at
     or new.home_count is distinct from old.home_count or new.allowed_minutes is distinct from old.allowed_minutes
     or new.grace_minutes is distinct from old.grace_minutes or new.enforce is distinct from old.enforce then
    raise exception 'A stored visit snapshot cannot be changed.' using errcode = '55000';
  end if;
  if old.departure_at is not null and (to_jsonb(new) - v_loc) is distinct from (to_jsonb(old) - v_loc) then
    raise exception 'A visit that is checked out cannot be changed.' using errcode = '55000';
  end if;
  return new;
end $$;

drop trigger if exists trg_walkthrough_visit_frozen on public.walkthrough_visit;
create trigger trg_walkthrough_visit_frozen before update on public.walkthrough_visit
  for each row execute function public.walkthrough_visit__frozen();

-- -- 6. functions the screens call --------------------------------------------------------------------------------
create or replace function public.visit_get(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; v_n integer;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id);
  if w.is_practice then
    select greatest(count(*), 1) into v_n from public.overseer__my_homes();
    return jsonb_build_object('ok', true, 'practice', true, 'home_count', v_n, 'allowed_minutes', 360::numeric / v_n,
      'grace_minutes', public.walkthrough_visit__grace(), 'enforce', public.walkthrough_visit__enforce(), 'server_now', now());
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  return jsonb_build_object('ok', true, 'practice', false, 'visit', public.walkthrough_visit__json(v));
end $$;

create or replace function public.visit_steps_get() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_overseer() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'steps', coalesce((
    select jsonb_agg(jsonb_build_object('step_no', s.step_no, 'key', s.key, 'title', s.title, 'hint_text', s.hint_text, 'sort', s.sort) order by s.sort, s.step_no)
    from public.overseer_visit_step s), '[]'::jsonb));
end $$;

create or replace function public.visit_step_mark(p_walkthrough_id uuid, p_step_no integer, p_action text,
                                                  p_client_time timestamptz default null, p_queued boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; s public.walkthrough_visit_step;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if p_step_no is null or p_step_no not between 1 and 5 or p_action is null or p_action not in ('start', 'end') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That step is not valid.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if p_action = 'start' then
    insert into public.walkthrough_visit_step (visit_id, step_no, started_at, client_started_at, started_synced_late)
    values (v.id, p_step_no, now(), p_client_time, coalesce(p_queued, false))
    on conflict (visit_id, step_no) do nothing;
  else
    select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no for update;
    if not found or s.started_at is null then
      return jsonb_build_object('ok', false, 'code', 'step_not_started', 'error', 'Start this step before you end it.');
    end if;
    update public.walkthrough_visit_step
       set ended_at = now(), client_ended_at = p_client_time, ended_synced_late = coalesce(p_queued, false)
     where visit_id = v.id and step_no = p_step_no and ended_at is null;
  end if;
  select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no;
  return jsonb_build_object('ok', true, 'step', jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
    'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late));
end $$;

create or replace function public.visit_skip_arrival(p_walkthrough_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if char_length(public.walkthrough_visit__trim(p_reason)) < 10 then
    return jsonb_build_object('ok', false, 'code', 'reason_too_short', 'error', 'Write at least 10 characters about why there is no arrival photo.');
  end if;
  if char_length(p_reason) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Keep the reason under 500 characters.');
  end if;
  if w.is_practice then
    update public.walkthrough set arrival_at = now(), arrival_photo_path = null where id = w.id and arrival_at is null;
    return jsonb_build_object('ok', true, 'practice', true);
  end if;
  if w.arrival_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_exists', 'error', 'Your arrival is already recorded.');
  end if;
  w.arrival_at := now();
  w.arrival_photo_path := null;
  perform public.walkthrough_visit__create(w, true, p_reason);
  update public.walkthrough set arrival_at = w.arrival_at, arrival_photo_path = null where id = w.id;
  return jsonb_build_object('ok', true, 'arrival_at', w.arrival_at);
end $$;

create or replace function public.visit_skip_departure(p_walkthrough_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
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
end $$;

create or replace function public.visit_set_location(p_walkthrough_id uuid, p_which text, p_result text,
                                                     p_lat numeric default null, p_lng numeric default null,
                                                     p_accuracy_m numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if p_which is null or p_which not in ('arrival', 'departure') or p_result is null or p_result not in ('saved', 'location_off')
     or (p_result = 'saved' and (p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That location is not valid.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  -- a location can only follow its own stamp: before the stamp there is nothing to attach it to
  if not found or (p_which = 'departure' and v.departure_at is null) then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'Record your photo or skip it before you save your location.');
  end if;
  if p_which = 'arrival' then
    update public.walkthrough_visit set arrival_location_result = p_result,
      arrival_lat = case when p_result = 'saved' then p_lat end, arrival_lng = case when p_result = 'saved' then p_lng end,
      arrival_accuracy_m = case when p_result = 'saved' then p_accuracy_m end, arrival_location_at = now() where id = v.id;
  else
    update public.walkthrough_visit set departure_location_result = p_result,
      departure_lat = case when p_result = 'saved' then p_lat end, departure_lng = case when p_result = 'saved' then p_lng end,
      departure_accuracy_m = case when p_result = 'saved' then p_accuracy_m end, departure_location_at = now() where id = v.id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if p_reason_code is null or p_reason_code not in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Choose one of the reasons in the list.');
  end if;
  if char_length(coalesce(p_reason_text, '')) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Keep the reason under 500 characters.');
  end if;
  if p_reason_code = 'other' and public.walkthrough_visit__blank(p_reason_text) then
    return jsonb_build_object('ok', false, 'code', 'reason_text_required', 'error', 'Add a few words for "other".');
  end if;
  if w.arrival_at is null then
    return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if v.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_checked_out', 'error', 'You have already checked out.');
  end if;
  update public.walkthrough_visit set reason_code = p_reason_code, reason_text = p_reason_text where id = v.id;
  return jsonb_build_object('ok', true);
end $$;

-- -- 7. grants: nothing for PUBLIC or anon; the seven screen functions go to authenticated only --------------------
revoke all on function public.walkthrough_visit__blank(text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__trim(text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__pacific_date(timestamptz) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__grace() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__enforce() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__owned(uuid, boolean) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__create(public.walkthrough, boolean, text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__json(public.walkthrough_visit) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__on_arrival() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__on_departure() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__frozen() from public, anon, authenticated;

revoke all on function public.visit_get(uuid) from public, anon;
revoke all on function public.visit_steps_get() from public, anon;
revoke all on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) from public, anon;
revoke all on function public.visit_skip_arrival(uuid, text) from public, anon;
revoke all on function public.visit_skip_departure(uuid, text) from public, anon;
revoke all on function public.visit_set_location(uuid, text, text, numeric, numeric, numeric) from public, anon;
revoke all on function public.visit_set_over_reason(uuid, text, text) from public, anon;
grant execute on function public.visit_get(uuid) to authenticated;
grant execute on function public.visit_steps_get() to authenticated;
grant execute on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) to authenticated;
grant execute on function public.visit_skip_arrival(uuid, text) to authenticated;
grant execute on function public.visit_skip_departure(uuid, text) to authenticated;
grant execute on function public.visit_set_location(uuid, text, text, numeric, numeric, numeric) to authenticated;
grant execute on function public.visit_set_over_reason(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
