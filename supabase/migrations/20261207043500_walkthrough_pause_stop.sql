-- My Homes overseer portal: pause and stop a walkthrough visit (database half only; no screens, no wrappers).
-- DEPENDS ON (all must be applied first): Slice 1 core, S1 rules, walkthrough_visit (20261203183000), force_urgent, and PR #1422
-- (20261207002800_overseer_task_extension_requests.sql), whose public.task_extension_approvers(task_id) this file CALLS and does not copy.
--
-- OWNER DECISIONS (Troy, final)
--   * 60 minutes of excused pause per walkthrough. Pause time past 60 minutes counts as active time again.
--   * One stop per walkthrough. ONE pause allowance across every sitting of a walkthrough, so stopping cannot reset the clock.
--   * If an administrator cancels a stopped walkthrough, its make-up task closes with a note.
--   * A reason is a code plus 20 to 500 trimmed characters plus a junk check, in ONE helper used everywhere.
--   * page_open.visit_guide stays "false". NOTHING in this file writes overseer_rule or turns it on; every new function refuses while it is false.
--
-- HOW TIME IS COUNTED (one function, walkthrough_visit__time; the visit JSON, the departure trigger and the proof all call it)
--   wall   = as_of - arrival
--   stop   = every stop interval, taken out IN FULL (the overseer is not at the home, possibly overnight)
--   pause  = every pause interval, summed over ALL sittings of the walkthrough
--   excused = least(pause, 60 minutes)        <- the cap; the part over 60 minutes is NOT excused
--   active = greatest(wall - stop - excused, 0)    and "over" is decided on ACTIVE time with the same arithmetic as before.
--   With no pause and no stop, active = wall, so a visit that was never interrupted is judged exactly as it was.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B)
--   * walkthrough_visit_interruption: row security ON, NO policy, NO privilege for PUBLIC, anon or authenticated (service_role keeps the
--     Supabase default). Written ONLY by visit_interrupt / visit_resume (SECURITY DEFINER) through the transaction-local flag
--     app.walkthrough_interruption_rpc; started_at, ended_at and who are stamped by a trigger, never taken from the caller.
--   * visit_interrupt / visit_resume: SECURITY DEFINER, PUBLIC and anon revoked, execute for authenticated; the REAL auth.uid() must own
--     the walkthrough and be an overseer (42501 otherwise, leadership included).
--   * walkthrough_makeup tasks: created and closed by the walkthrough functions only. A signed-in user cannot INSERT or DELETE one or
--     change its due date, assignee or status (task_walkthrough_makeup_guard).
--   * Alerts: one system_alert per person (system_alert is readable by every signed-in login, so NO reason text and no names are in them).
--   * Recipients: public.task_extension_approvers(make-up task) from PR #1422, called as is. Nothing is copied.
--   * No billing, payment, payout, invoice or bank table is read or written.
--
-- CHANGES TO EXISTING FUNCTIONS (each is CREATE OR REPLACE of live's body, listed so a reviewer can diff):
--   visit_step_mark           + refuses (ok:false, code 'interrupted') while a pause or stop is open.
--   visit_set_over_reason     reason text is now required for EVERY code, 20 to 500 trimmed characters, junk-checked (was: required for 'other'
--                             only, 500 max); the stored text is the trimmed text; new answer codes reason_too_short / reason_junk.
--   walkthrough_visit__on_departure   + refuses while a pause or stop is open (55000, hint visit_interrupted); counts ACTIVE time;
--                             uses the shared reason rule (every code needs the explanation; the 'other' refusal text now also says
--                             "over your allowed time"); a check-out is "late" only against the start of the LAST sitting (the resume
--                             after a stop), not against the first arrival; stores wall / excused / stopped microseconds.
--   walkthrough_visit__json   minutes_so_far / elapsed_microseconds / over are ACTIVE time; no_checkout uses the last sitting; adds
--                             wall_microseconds, excused_pause_microseconds, stopped_microseconds, pause_allowance_left_microseconds,
--                             interruption (the open one), stop_used.
--   Not touched: walkthrough_submit, walkthrough_save_answers, walkthrough_stamp_*, visit_skip_*, visit_set_location, walkthrough_visit__frozen
--   and trg_walkthrough_answer_force_urgent (a NEW trigger guards answers instead).
-- Rollback: supabase/rollbacks/ (outside migrations on purpose).

-- -- 1. the ONE reason rule ------------------------------------------------------------------------------------------------------
create or replace function public.walkthrough_visit__reason_codes() returns text[]
language sql immutable set search_path = public as $$
  select array['licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other']::text[]
$$;

-- null = fine. Otherwise the first thing wrong, as a code. Trimming and "blank" use the visit migration's own helpers (U+00A0 counts as space).
-- Junk = fewer than 4 distinct characters once whitespace is left out and case is ignored (so one repeated character, "abab...", "aaa bbb" fail).
create or replace function public.walkthrough_visit__reason_problem(p_code text, p_text text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_code is null or not (p_code = any (public.walkthrough_visit__reason_codes())) then 'reason_code_invalid'
    when public.walkthrough_visit__blank(p_text) then 'reason_text_required'
    when char_length(public.walkthrough_visit__trim(p_text)) < 20 then 'reason_too_short'
    when char_length(public.walkthrough_visit__trim(p_text)) > 500 then 'reason_too_long'
    when (select count(distinct c) from regexp_split_to_table(lower(public.walkthrough_visit__trim(p_text)), '') as c
           where c !~ ('[\s' || chr(160) || ']')) < 4 then 'reason_junk'
  end
$$;

create or replace function public.walkthrough_visit__reason_message(p_problem text) returns text
language sql immutable set search_path = public as $$
  select case p_problem
    when 'reason_code_invalid'   then 'Choose one of the reasons in the list.'
    when 'reason_text_required'  then 'Explain what happened (20 to 500 characters).'
    when 'reason_too_short'      then 'Add a little more: the explanation needs at least 20 characters.'
    when 'reason_too_long'       then 'Keep the explanation to 500 characters or fewer.'
    when 'reason_junk'           then 'Write a real explanation in your own words, not repeated characters.'
  end
$$;

-- photo OR a written reason, never both, never neither (the reason is at least 10 trimmed characters, at most 500, like the arrival skip)
create or replace function public.walkthrough_visit__evidence_ok(p_photo text, p_skip text) returns boolean
language sql immutable set search_path = public as $$
  select (p_photo is not null and p_skip is null)
      or (p_photo is null and p_skip is not null
          and char_length(public.walkthrough_visit__trim(p_skip)) >= 10 and char_length(p_skip) <= 500)
$$;

-- the cap, in ONE place (60 minutes, in microseconds)
create or replace function public.walkthrough_visit__pause_cap_us() returns bigint
language sql immutable set search_path = public as $$
  select 3600000000::bigint
$$;

-- -- 2. the reason rule on the visit row, and the new facts a closed visit keeps -----------------------------------------------------
alter table public.walkthrough_visit add column if not exists wall_microseconds bigint;
alter table public.walkthrough_visit add column if not exists excused_pause_microseconds bigint;
alter table public.walkthrough_visit add column if not exists stopped_microseconds bigint;

alter table public.walkthrough_visit drop constraint if exists walkthrough_visit_reason_rule_ck;
alter table public.walkthrough_visit add constraint walkthrough_visit_reason_rule_ck
  check (reason_code is null or reason_code = 'forgot_to_check_out'
         or public.walkthrough_visit__reason_problem(reason_code, reason_text) is null);

-- -- 3. the interruption table -------------------------------------------------------------------------------------------------------
create table if not exists public.walkthrough_visit_interruption (
  id                uuid primary key default gen_random_uuid(),
  visit_id          uuid not null references public.walkthrough_visit(id) on delete cascade,
  walkthrough_id    uuid not null references public.walkthrough(id) on delete cascade,
  kind              text not null,
  reason_code       text not null,
  reason_text       text not null,
  started_at        timestamptz not null default now(),
  ended_at          timestamptz,
  start_photo_path  text,
  start_skip_reason text,
  end_photo_path    text,
  end_skip_reason   text,
  created_by        uuid not null,
  ended_by          uuid,
  makeup_task_id    uuid references public.task(id) on delete set null,
  created_at        timestamptz not null default now(),
  constraint walkthrough_visit_interruption_kind_ck check (kind in ('pause', 'stop')),
  constraint walkthrough_visit_interruption_reason_ck
    check (public.walkthrough_visit__reason_problem(reason_code, reason_text) is null),
  constraint walkthrough_visit_interruption_start_evidence_ck
    check (public.walkthrough_visit__evidence_ok(start_photo_path, start_skip_reason)),
  constraint walkthrough_visit_interruption_end_evidence_ck
    check ((ended_at is null and end_photo_path is null and end_skip_reason is null and ended_by is null)
        or (ended_at is not null and ended_by is not null and public.walkthrough_visit__evidence_ok(end_photo_path, end_skip_reason))),
  constraint walkthrough_visit_interruption_order_ck check (ended_at is null or ended_at >= started_at),
  constraint walkthrough_visit_interruption_makeup_ck check (makeup_task_id is null or kind = 'stop')
);
-- one open pause per visit; one stop per walkthrough; and never two open interruptions at once
create unique index if not exists walkthrough_visit_interruption_one_open_pause
  on public.walkthrough_visit_interruption (visit_id) where kind = 'pause' and ended_at is null;
create unique index if not exists walkthrough_visit_interruption_one_stop
  on public.walkthrough_visit_interruption (walkthrough_id) where kind = 'stop';
create unique index if not exists walkthrough_visit_interruption_one_open
  on public.walkthrough_visit_interruption (visit_id) where ended_at is null;
create index if not exists walkthrough_visit_interruption_visit on public.walkthrough_visit_interruption (visit_id, started_at);

alter table public.walkthrough_visit_interruption enable row level security;
revoke all on public.walkthrough_visit_interruption from public, anon, authenticated;

-- Only the two screen functions write this table; the server stamps the clock and the actor. started_at / ended_at are never taken from the caller.
create or replace function public.walkthrough_visit_interruption__stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.walkthrough_interruption_rpc', true), '') <> 'on' then
    raise exception 'Walkthrough pauses and stops are recorded by the walkthrough only.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.started_at := now();
    new.ended_at := null; new.end_photo_path := null; new.end_skip_reason := null; new.ended_by := null; new.makeup_task_id := null;
    new.created_by := public.effective_actor_uuid(auth.uid());
    new.created_at := now();
    return new;
  end if;
  -- UPDATE: the only changes are "this one ended" (once) and "this stop's make-up task is linked" (once)
  if old.ended_at is not null then
    raise exception 'A pause or stop that has ended cannot be changed.' using errcode = '55000';
  end if;
  if new.id is distinct from old.id or new.visit_id is distinct from old.visit_id or new.walkthrough_id is distinct from old.walkthrough_id
     or new.kind is distinct from old.kind or new.reason_code is distinct from old.reason_code or new.reason_text is distinct from old.reason_text
     or new.started_at is distinct from old.started_at or new.start_photo_path is distinct from old.start_photo_path
     or new.start_skip_reason is distinct from old.start_skip_reason or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'A recorded pause or stop cannot be changed.' using errcode = '55000';
  end if;
  if old.makeup_task_id is not null and new.makeup_task_id is distinct from old.makeup_task_id then
    raise exception 'A recorded pause or stop cannot be changed.' using errcode = '55000';
  end if;
  if new.ended_at is not null then
    new.ended_at := now();
    new.ended_by := public.effective_actor_uuid(auth.uid());
  else
    new.ended_by := null; new.end_photo_path := null; new.end_skip_reason := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_walkthrough_visit_interruption_stamp on public.walkthrough_visit_interruption;
create trigger trg_walkthrough_visit_interruption_stamp before insert or update on public.walkthrough_visit_interruption
  for each row execute function public.walkthrough_visit_interruption__stamp();

-- -- 4. time, and "is something open" ---------------------------------------------------------------------------------------------
create or replace function public.walkthrough_visit__time(p_visit_id uuid, p_as_of timestamptz)
returns table (wall_us bigint, stopped_us bigint, pause_us bigint, excused_us bigint, active_us bigint)
language plpgsql stable security definer set search_path = public as $$
declare v_arr timestamptz; v_wall bigint; v_stop bigint; v_pause bigint; v_exc bigint;
begin
  select arrival_at into v_arr from public.walkthrough_visit where id = p_visit_id;
  v_wall := greatest(coalesce((extract(epoch from (p_as_of - v_arr)) * 1000000)::bigint, 0), 0);
  select coalesce(sum(x.len) filter (where x.kind = 'stop'), 0)::bigint, coalesce(sum(x.len) filter (where x.kind = 'pause'), 0)::bigint
    into v_stop, v_pause
    from (select i.kind,
                 greatest((extract(epoch from (least(coalesce(i.ended_at, p_as_of), p_as_of) - least(i.started_at, p_as_of))) * 1000000)::bigint, 0) as len
            from public.walkthrough_visit_interruption i where i.visit_id = p_visit_id) x;
  v_exc := least(v_pause, public.walkthrough_visit__pause_cap_us());
  return query select v_wall, v_stop, v_pause, v_exc, greatest(v_wall - v_stop - v_exc, 0);
end $$;

-- A pause or stop is open AND the feature is on (the visit was taken with the switch on, and the switch is still on). With the switch off
-- nothing here refuses anything, so turning it off can never leave a person stuck behind a pause she cannot end.
create or replace function public.walkthrough_interruption__blocks(p_walkthrough_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.walkthrough_visit__enforce()
     and exists (select 1 from public.walkthrough_visit_interruption i join public.walkthrough_visit v on v.id = i.visit_id
                  where i.walkthrough_id = p_walkthrough_id and i.ended_at is null and v.enforce)
$$;

-- the start of the CURRENT sitting: the arrival, or the resume of the stop
create or replace function public.walkthrough_visit__sitting_start(p_visit_id uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select coalesce((select max(i.ended_at) from public.walkthrough_visit_interruption i where i.visit_id = p_visit_id and i.kind = 'stop' and i.ended_at is not null),
                  (select v.arrival_at from public.walkthrough_visit v where v.id = p_visit_id))
$$;

-- -- 5. existing functions, replaced (live's bodies plus the changes listed at the top) ---------------------------------------------------
create or replace function public.walkthrough_visit__json(v public.walkthrough_visit) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_us bigint; v_over boolean; v_steps jsonb; t record; v_open jsonb; v_wall bigint; v_exc bigint; v_stp bigint; v_pause bigint; v_sit timestamptz;
begin
  select * into t from public.walkthrough_visit__time(v.id, coalesce(v.departure_at, now()));
  if v.departure_at is null then
    v_us := t.active_us;
    v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
    v_wall := t.wall_us; v_exc := t.excused_us; v_stp := t.stopped_us; v_pause := t.pause_us;
  else
    v_us := v.elapsed_microseconds;
    v_over := v.over;
    v_wall := coalesce(v.wall_microseconds, v.elapsed_microseconds); v_exc := coalesce(v.excused_pause_microseconds, 0);
    v_stp := coalesce(v.stopped_microseconds, 0); v_pause := t.pause_us;
  end if;
  select jsonb_build_object('id', i.id, 'kind', i.kind, 'started_at', i.started_at) into v_open
    from public.walkthrough_visit_interruption i where i.visit_id = v.id and i.ended_at is null;
  v_sit := public.walkthrough_visit__sitting_start(v.id);
  select coalesce(jsonb_agg(jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
           'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late) order by s.step_no), '[]'::jsonb)
    into v_steps from public.walkthrough_visit_step s where s.visit_id = v.id;
  return jsonb_build_object(
    'id', v.id, 'walkthrough_id', v.walkthrough_id, 'arrival_at', v.arrival_at, 'departure_at', v.departure_at, 'server_now', now(),
    'home_count', v.home_count, 'allowed_minutes', v.allowed_minutes, 'grace_minutes', v.grace_minutes, 'enforce', v.enforce,
    'minutes_so_far', v_us::numeric / 60000000, 'actual_minutes', v.actual_minutes, 'elapsed_microseconds', v_us,
    'over', v_over, 'closed', v.departure_at is not null,
    'no_checkout', v.departure_at is null and v_open is null and public.overseer__today() > public.walkthrough_visit__pacific_date(v_sit),
    'late_checkout', v.late_checkout, 'minutes_reliable', v.minutes_reliable,
    'reason_code', v.reason_code, 'reason_text', v.reason_text,
    'arrival_skipped', v.arrival_skipped, 'departure_skipped', v.departure_skipped,
    'arrival_location', jsonb_build_object('result', v.arrival_location_result, 'lat', v.arrival_lat, 'lng', v.arrival_lng,
                          'accuracy_m', v.arrival_accuracy_m, 'at', v.arrival_location_at),
    'departure_location', jsonb_build_object('result', v.departure_location_result, 'lat', v.departure_lat, 'lng', v.departure_lng,
                          'accuracy_m', v.departure_accuracy_m, 'at', v.departure_location_at),
    'wall_microseconds', v_wall, 'excused_pause_microseconds', v_exc, 'stopped_microseconds', v_stp,
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(v_pause, public.walkthrough_visit__pause_cap_us()),
    'interruption', v_open,
    'stop_used', exists (select 1 from public.walkthrough_visit_interruption i where i.visit_id = v.id and i.kind = 'stop'),
    'steps', v_steps);
end $$;

create or replace function public.walkthrough_visit__on_departure() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.walkthrough_visit; t record; v_us bigint; v_over boolean; v_late boolean; v_problem text;
begin
  select * into v from public.walkthrough_visit where walkthrough_id = new.id for update;
  if not found then return new; end if;   -- arrival was stamped before this migration: no visit row, nothing to check
  if public.walkthrough_interruption__blocks(new.id) then
    raise exception 'Resume your walkthrough before you check out.' using errcode = '55000', hint = 'visit_interrupted';
  end if;
  select * into t from public.walkthrough_visit__time(v.id, new.departure_at);
  v_us := t.active_us;
  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  v_late := public.walkthrough_visit__pacific_date(new.departure_at) > public.walkthrough_visit__pacific_date(public.walkthrough_visit__sitting_start(v.id));
  if v.enforce and v_over and not v_late then
    v_problem := public.walkthrough_visit__reason_problem(v.reason_code, v.reason_text);
    if v_problem = 'reason_code_invalid' then
      raise exception 'Choose a reason before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_required';
    elsif v_problem is not null then
      raise exception 'Explain the reason (20 to 500 characters, in your own words) before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_text_required';
    end if;
  end if;
  update public.walkthrough_visit set
    departure_at = new.departure_at, departure_photo_path = new.departure_photo_path,
    elapsed_microseconds = v_us, actual_minutes = v_us::numeric / 60000000, over = v_over,
    late_checkout = v_late, minutes_reliable = not v_late,
    reason_code = case when v_late then 'forgot_to_check_out' else v.reason_code end,
    wall_microseconds = t.wall_us, excused_pause_microseconds = t.excused_us, stopped_microseconds = t.stopped_us
  where id = v.id;
  return new;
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
  if public.walkthrough_interruption__blocks(w.id) then
    -- one code for both (the screen branches on it); the sentence differs: a stop is finished from the make-up task, a pause is resumed
    return jsonb_build_object('ok', false, 'code', 'interrupted', 'error',
      case when exists (select 1 from public.walkthrough_visit_interruption i where i.walkthrough_id = w.id and i.ended_at is null and i.kind = 'stop')
           then 'You stopped this visit. Finish it from your make-up task.'
           else 'Your walkthrough is paused. Resume it first.' end);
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

create or replace function public.visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; v_text text; v_problem text;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  v_text := public.walkthrough_visit__trim(p_reason_text);
  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);
  if v_problem is not null then
    return jsonb_build_object('ok', false,
      'code', case v_problem when 'reason_code_invalid' then 'invalid_value' when 'reason_too_long' then 'invalid_value' else v_problem end,
      'error', public.walkthrough_visit__reason_message(v_problem));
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
  update public.walkthrough_visit set reason_code = p_reason_code, reason_text = v_text where id = v.id;
  return jsonb_build_object('ok', true);
end $$;

-- -- 6. answers cannot change while a pause or stop is open ---------------------------------------------------------------------------
create or replace function public.walkthrough_answer__interruption_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.walkthrough_interruption__blocks(new.walkthrough_id) then
    raise exception 'Your walkthrough is paused. Resume it before you answer.' using errcode = '55000', hint = 'visit_interrupted';
  end if;
  return new;
end $$;

drop trigger if exists trg_walkthrough_answer_interruption_guard on public.walkthrough_answer;
create trigger trg_walkthrough_answer_interruption_guard before insert or update on public.walkthrough_answer
  for each row execute function public.walkthrough_answer__interruption_guard();

-- -- 7. the make-up task: its guard, its alerts, and how it closes ----------------------------------------------------------------------
-- Same pattern as task_walkthrough_item_guard / task_mar_check_item_guard: the walkthrough functions run as the owner (and so do the
-- scheduled jobs and the service role), so only a signed-in browser session is held to it.
create or replace function public.task_walkthrough_makeup_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_makeup' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_makeup' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_makeup' and new.task_type is distinct from 'walkthrough_makeup' then return new; end if;
  end if;
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.status is distinct from old.status or new.due_date is distinct from old.due_date
     or new.assigned_to is distinct from old.assigned_to or new.assigned_by is distinct from old.assigned_by
     or new.reviewer_id is distinct from old.reviewer_id or new.requested_approver_id is distinct from old.requested_approver_id
     or new.escalated_to is distinct from old.escalated_to or new.facility_id is distinct from old.facility_id
     or new.title is distinct from old.title or new.description is distinct from old.description
     or new.acceptance_criteria is distinct from old.acceptance_criteria or new.priority is distinct from old.priority
     or new.source_entity_type is distinct from old.source_entity_type or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A make-up walkthrough task closes by itself when the walkthrough is submitted. Its owner, due date and status cannot be changed here.'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_task_walkthrough_makeup_guard on public.task;
create trigger trg_task_walkthrough_makeup_guard before insert or update or delete on public.task
  for each row execute function public.task_walkthrough_makeup_guard();

-- One alert per person, key walkthrough_stop_<interruption>_<user>: a replay inserts nothing (checked against every row, open or resolved,
-- and backed by the open-context-key unique index). Never any reason text or name: system_alert is readable by every signed-in login.
create or replace function public.walkthrough_interruption__alert(p_interruption_id uuid, p_user uuid, p_facility uuid, p_title text, p_description text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_key text := 'walkthrough_stop_' || p_interruption_id::text || '_' || p_user::text; v_n integer;
begin
  if exists (select 1 from public.system_alert a where a.context_key = v_key) then return false; end if;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    ('walkthrough_stopped', 'walkthrough', 'warning', p_user::text, p_facility, p_title, p_description, '/tasks', v_key,
     'walkthrough_interruption', p_interruption_id::text, 'walkthrough_stop', 'none', false)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- When a walkthrough becomes submitted or cancelled: close its make-up task (approved / cancelled, with a note) and resolve its alerts.
create or replace function public.walkthrough_interruption__on_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; v_note text; v_status text;
begin
  v_status := case new.status when 'submitted' then 'approved' else 'cancelled' end;
  v_note := case new.status when 'submitted' then 'Closed automatically - the walkthrough was submitted.'
                            else 'Closed automatically - the walkthrough was cancelled by an administrator.' end;
  for r in select i.id as iid, i.makeup_task_id as tid from public.walkthrough_visit_interruption i
            where i.walkthrough_id = new.id and i.kind = 'stop' and i.makeup_task_id is not null loop
    update public.task set status = v_status, review_note = v_note, reviewed_at = now(), closed_at = now(), last_activity_at = now()
     where id = r.tid and status not in ('approved', 'cancelled');
    if found then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.tid, v_status, 'pending', v_status, null, v_note);
    end if;
    update public.system_alert set resolved_at = now(), resolved_by = 'system', resolved_notes = v_note
     where source_entity_type = 'walkthrough_interruption' and source_entity_id = r.iid::text and resolved_at is null;
  end loop;
  return null;
end $$;

drop trigger if exists trg_walkthrough_interruption_on_status on public.walkthrough;
create trigger trg_walkthrough_interruption_on_status after update of status on public.walkthrough
  for each row when (old.status is distinct from new.status and new.status in ('submitted', 'cancelled'))
  execute function public.walkthrough_interruption__on_status();

-- -- 8. the two functions the screens will call ----------------------------------------------------------------------------------------
create or replace function public.visit_interrupt(p_walkthrough_id uuid, p_kind text, p_reason_code text, p_reason_text text,
                                                  p_photo_path text default null, p_skip_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w public.walkthrough; v public.walkthrough_visit; o public.walkthrough_visit_interruption; r record;
  v_text text; v_problem text; v_task uuid; v_home text; v_due date; v_id uuid; v_now timestamptz; v_actor uuid; t record;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if not public.walkthrough_visit__enforce() then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');
  end if;
  if w.arrival_at is null then return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.'); end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if not v.enforce then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available for this visit.');
  end if;
  if v.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_checked_out', 'error', 'You have already checked out.');
  end if;
  if p_kind is null or p_kind not in ('pause', 'stop') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Choose pause or stop.');
  end if;
  v_text := public.walkthrough_visit__trim(p_reason_text);
  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'code', v_problem, 'error', public.walkthrough_visit__reason_message(v_problem));
  end if;
  if not public.walkthrough_visit__evidence_ok(p_photo_path, p_skip_reason) then
    return jsonb_build_object('ok', false, 'code', 'photo_or_reason', 'error', 'Add a photo, or write at least 10 characters about why there is none (not both).');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');
  end if;

  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null;
  if found then
    -- the same request again (a retry after a lost reply): answer it, write nothing
    if o.kind = p_kind and o.reason_code = p_reason_code and o.reason_text = v_text
       and o.start_photo_path is not distinct from p_photo_path and o.start_skip_reason is not distinct from p_skip_reason then
      return jsonb_build_object('ok', true, 'replayed', true,
        'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at), 'makeup_task_id', o.makeup_task_id);
    end if;
    return jsonb_build_object('ok', false, 'code', 'already_interrupted',
      'error', case o.kind when 'stop' then 'Your walkthrough is stopped. Resume it first.' else 'Your walkthrough is already paused. Resume it first.' end);
  end if;
  if p_kind = 'stop' and exists (select 1 from public.walkthrough_visit_interruption where walkthrough_id = w.id and kind = 'stop') then
    return jsonb_build_object('ok', false, 'code', 'stop_already_used', 'error', 'This walkthrough has already been stopped once. It can be paused, not stopped again.');
  end if;

  perform set_config('app.walkthrough_interruption_rpc', 'on', true);
  v_actor := public.effective_actor_uuid(auth.uid());
  insert into public.walkthrough_visit_interruption
    (visit_id, walkthrough_id, kind, reason_code, reason_text, start_photo_path, start_skip_reason, created_by)
  values (v.id, w.id, p_kind, p_reason_code, v_text, p_photo_path, p_skip_reason, v_actor)
  returning id, started_at into v_id, v_now;

  if p_kind = 'stop' then
    select f.home_number into v_home from public.facility f where f.id = w.facility_id;
    v_due := public.add_work_days(public.overseer__today(), 1);
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                             facility_id, source_entity_type, source_entity_id)
    values ('walkthrough_makeup', 'Finish the stopped walkthrough at home #' || coalesce(v_home, '?'),
            'You stopped this walkthrough before it was finished. Open My Homes, resume it, finish it and submit it.',
            'The walkthrough is submitted. This task closes by itself when it is.',
            v_due, w.overseer_id, v_actor, 'normal', 'auto', 'pending', w.facility_id, 'walkthrough', w.id)
    returning id into v_task;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'Made when the walkthrough was stopped.');
    update public.walkthrough_visit_interruption set makeup_task_id = v_task where id = v_id;
    -- the heads-up goes to exactly the people PR #1422's task_extension_approvers returns for this task (Team Lead, Home Director,
    -- the operations holder); the overseer herself is never among them
    for r in select a.user_id from public.task_extension_approvers(v_task) a where a.user_id is distinct from w.overseer_id loop
      perform public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,
        'Walkthrough stopped at home #' || coalesce(v_home, '?'),
        'A weekly walkthrough was stopped before it was finished. A make-up task is due ' || to_char(v_due, 'FMMon FMDD') || '. Open Tasks.');
    end loop;
  end if;
  perform set_config('app.walkthrough_interruption_rpc', 'off', true);

  select * into t from public.walkthrough_visit__time(v.id, now());
  return jsonb_build_object('ok', true, 'replayed', false,
    'interruption', jsonb_build_object('id', v_id, 'kind', p_kind, 'started_at', v_now), 'makeup_task_id', v_task,
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(t.pause_us, public.walkthrough_visit__pause_cap_us()));
end $$;

create or replace function public.visit_resume(p_walkthrough_id uuid, p_photo_path text default null, p_skip_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; o public.walkthrough_visit_interruption; t record;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if not public.walkthrough_visit__enforce() then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if not v.enforce then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available for this visit.');
  end if;
  if not public.walkthrough_visit__evidence_ok(p_photo_path, p_skip_reason) then
    return jsonb_build_object('ok', false, 'code', 'photo_or_reason', 'error', 'Add a photo, or write at least 10 characters about why there is none (not both).');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');
  end if;

  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null for update;
  if not found then
    -- the same request again: the most recent interruption already ended with exactly this evidence
    select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is not null order by ended_at desc, started_at desc limit 1;
    if found and o.end_photo_path is not distinct from p_photo_path and o.end_skip_reason is not distinct from p_skip_reason then
      return jsonb_build_object('ok', true, 'replayed', true, 'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at, 'ended_at', o.ended_at));
    end if;
    return jsonb_build_object('ok', false, 'code', 'not_interrupted', 'error', 'Your walkthrough is not paused or stopped.');
  end if;

  perform set_config('app.walkthrough_interruption_rpc', 'on', true);
  update public.walkthrough_visit_interruption set ended_at = now(), end_photo_path = p_photo_path, end_skip_reason = p_skip_reason
   where id = o.id returning * into o;
  perform set_config('app.walkthrough_interruption_rpc', 'off', true);

  select * into t from public.walkthrough_visit__time(v.id, now());
  return jsonb_build_object('ok', true, 'replayed', false,
    'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at, 'ended_at', o.ended_at),
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(t.pause_us, public.walkthrough_visit__pause_cap_us()));
end $$;

-- -- 9. grants: nothing for PUBLIC or anon; the two screen functions go to authenticated only ---------------------------------------------
revoke all on function public.walkthrough_visit__reason_codes() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__reason_problem(text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__reason_message(text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__evidence_ok(text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__pause_cap_us() from public, anon, authenticated;
revoke all on function public.walkthrough_visit_interruption__stamp() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__time(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__blocks(uuid) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__sitting_start(uuid) from public, anon, authenticated;
revoke all on function public.walkthrough_answer__interruption_guard() from public, anon, authenticated;
revoke all on function public.task_walkthrough_makeup_guard() from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__alert(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__on_status() from public, anon, authenticated;

-- the three replaced functions keep exactly the grants they have (these lines restate them for the definer-grants guard; no change on live)
revoke all on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) from public, anon;
grant execute on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) to authenticated;
revoke all on function public.visit_set_over_reason(uuid, text, text) from public, anon;
grant execute on function public.visit_set_over_reason(uuid, text, text) to authenticated;
revoke all on function public.walkthrough_visit__json(public.walkthrough_visit) from public, anon, authenticated;
revoke all on function public.visit_interrupt(uuid, text, text, text, text, text) from public, anon;
revoke all on function public.visit_resume(uuid, text, text) from public, anon;
grant execute on function public.visit_interrupt(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.visit_resume(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
