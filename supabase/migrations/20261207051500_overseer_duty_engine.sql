-- Overseer duty reminder and late-alert engine (DRAFT; not live until merged, the switch is turned on, and the job is turned on).
--
-- What it does: once a day, on a work day, at the Pacific hour in overseer_rule 'late_alert_hour', for every active overseer and
-- each of her homes and each duty (walkthrough, MAR check, scorecard; verify is NOT built, see below) that is NOT submitted:
--   * on the due day  -> a reminder to the overseer herself;
--   * late1 work days after the due day -> a day 1 alert to the role in late_alert.day1_role;
--   * late2 work days after the due day -> a day 2 alert to the role in late_alert.day2_role.
-- Nothing here is hard-coded that Troy can change in overseer_rule: the due weekday and holiday shift (rhythm.<duty>), late1 / late2
-- (rhythm.<duty>), the two roles and labels and scope (late_alert), the hour (late_alert_hour), and the start weeks:
--   walkthrough: reminder and late alerts  -> walkthrough_late_start_week
--   MAR check  : reminder                  -> mar_check_first_week;  late alerts -> late_flags_start_week
--   scorecard  : reminder and late alerts  -> late_flags_start_week
-- (owner answer, 2026-12-07). A start week is compared with the Monday of the week that holds the due date, the same way
-- overseer_late_work_days() compares late_flags_start_week.
--
-- What it writes: in-app system_alert rows ONLY. Alert domain 'overseer_duty' (no existing sweep resolves by that domain), types
-- overseer_duty_reminder / _late_day1 / _late_day2, promotable = false, task_id NULL. Not one of those three types is in
-- promote_alerts_to_tasks()'s default list, so cron job 37 never turns them into tasks, and send-alert-task-emails only mails alerts
-- that already have a task_id, so nothing is emailed. The alert text carries names, home and dates only: no answer, no reason.
-- Day 1 / day 2 alerts are addressed to the ROLE (assigned_role + notify_roles), one row per overseer, home, week, duty and level,
-- so every active holder of the role sees the same row (scope "all"); they are not multiplied per person.
--
-- Safety: one switch, overseer_rule 'duty_alerts_enabled', seeded OFF (anything but true / "true" is OFF). A real run while OFF
-- writes nothing; a dry run always works. The daily job is registered INACTIVE. The engine reads and writes no billing table.
-- A replay writes nothing: every alert has a deterministic context_key, and a key is never recreated once it exists, open or
-- resolved. Alerts it created are resolved by itself once the duty is submitted.
--
-- Excluded: the test login (compared by md5 of the lower-cased address so the address is not stored here), logins flagged
-- exclude_from_task_assignment, inactive logins, home number 5, any home whose name contains "practice", and practice
-- submissions (a practice row never counts as submitted).
--
-- NOT built, on purpose: 'verify'. No table records a verify submission, so there is nothing to test "not submitted" against. The
-- engine reads rhythm.verify, prints one "not built" row, and sends nothing for it.
--
-- Catch-up: a late alert is created on its day, or on a later work day if the run was missed, but only for a due date in this
-- Monday-Sunday week or the one before (c_catchup_weeks). A reminder is created on the due day only.
--
-- Date rules are not copied: due date = recurring_task_shift() over is_work_day()/next/prev helpers; late dates = add_work_days();
-- week = overseer__week_start(); today = overseer__today() (Pacific).
-- ROLLBACK: supabase/rollbacks/20261207051500_rollback_overseer_duty_engine.sql
-- PROOF:    scripts/verify-overseer-duty-engine-sql.sh, scripts/mutate-overseer-duty-engine-sql.sh,
--           supabase/tests/overseer_duty_engine/assemble_live.sh (rolled-back live batch, NOT run).

-- -- 1. the one switch (OFF) ---------------------------------------------------
insert into public.overseer_rule (key, value, note) values
  ('duty_alerts_enabled', 'false'::jsonb,
   'Master switch for the overseer duty reminder and late-alert engine. ON only when the value is exactly true (or the text "true"); anything else is OFF.')
on conflict (key) do nothing;

create or replace function public.overseer__duty_enabled()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb)
                     from public.overseer_rule r where r.key = 'duty_alerts_enabled'), false)
$$;

-- -- 2. rule readers (internal; a missing or malformed rule returns NULL, never raises) --------------------------------
create or replace function public.overseer__duty_rule(p_key text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.value from public.overseer_rule r where r.key = p_key
$$;

-- The due date of a duty for the Monday-to-Sunday week p_week_start: the rhythm weekday of that week, moved off a weekend or
-- holiday by rhythm.<duty>.holiday_shift ('next' or 'previous'). NULL when the rule is missing or malformed.
create or replace function public.overseer__duty_due(p_duty text, p_week_start date)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r       jsonb := public.overseer__duty_rule('rhythm.' || p_duty);
  v_wd    numeric;
  v_shift text;
begin
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then return null; end if;
  if r is null or jsonb_typeof(r) <> 'object' then return null; end if;
  if coalesce(jsonb_typeof(r -> 'weekday'), '') <> 'number' then return null; end if;
  v_wd := (r ->> 'weekday')::numeric;
  v_shift := r ->> 'holiday_shift';
  if v_wd <> trunc(v_wd) or v_wd < 1 or v_wd > 7 or coalesce(v_shift, '') not in ('next', 'previous') then return null; end if;
  return public.recurring_task_shift(p_week_start + (v_wd::integer - 1), v_shift);
end;
$$;

-- {late1, late2} work days after the due date; NULL when missing or not 1 <= late1 <= late2 <= 30.
create or replace function public.overseer__duty_late_days(p_duty text)
returns integer[]
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r jsonb := public.overseer__duty_rule('rhythm.' || p_duty);
  a numeric;
  b numeric;
begin
  if r is null or jsonb_typeof(r) <> 'object' then return null; end if;
  if coalesce(jsonb_typeof(r -> 'late1'), '') <> 'number' or coalesce(jsonb_typeof(r -> 'late2'), '') <> 'number' then return null; end if;
  a := (r ->> 'late1')::numeric;
  b := (r ->> 'late2')::numeric;
  if a <> trunc(a) or b <> trunc(b) or a < 1 or b < a or b > 30 then return null; end if;
  return array[a::integer, b::integer];
end;
$$;

-- A start-week rule as a date; NULL when missing or not a date.
create or replace function public.overseer__duty_gate(p_key text)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb := public.overseer__duty_rule(p_key);
begin
  if v is null or jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return (v #>> '{}')::date;
exception when others then
  return null;
end;
$$;

-- Which start-week rule gates a level of a duty (owner answer 2026-12-07). NULL = the duty has no gate (verify: not built).
create or replace function public.overseer__duty_gate_key(p_duty text, p_level text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_duty
           when 'walkthrough' then 'walkthrough_late_start_week'
           when 'mar_check'   then case when p_level = 'reminder' then 'mar_check_first_week' else 'late_flags_start_week' end
           when 'scorecard'   then 'late_flags_start_week'
         end
$$;

-- -- 3. "is this duty submitted for this home and week" (practice rows never count) -------------------------------------
-- walkthrough / MAR check: a submitted, non-practice row for the home and week. Scorecard: all three kinds submitted.
create or replace function public.overseer__duty_submitted(p_duty text, p_facility uuid, p_week date)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_duty = 'walkthrough' then
    return exists (select 1 from public.walkthrough w
                    where w.facility_id = p_facility and w.week_start = p_week
                      and w.status = 'submitted' and not coalesce(w.is_practice, false));
  elsif p_duty = 'mar_check' then
    return exists (select 1 from public.mar_check m
                    where m.facility_id = p_facility and m.week_start = p_week
                      and m.status = 'submitted' and not coalesce(m.is_practice, false));
  elsif p_duty = 'scorecard' then
    return (select count(distinct s.kind) from public.scorecard s
             where s.facility_id = p_facility and s.week_start = p_week
               and s.status = 'submitted' and not coalesce(s.is_practice, false)
               and s.kind in ('resident', 'facility', 'staff')) = 3;
  end if;
  return null;
end;
$$;

-- -- 4. one overseer's homes: overseer__my_homes() reads auth.uid(), so the sign-in claim is borrowed for the call and put back ----
create or replace function public.overseer__duty_homes(p_user uuid)
returns table (facility_id uuid, home_number text, home_name text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
begin
  if p_user is null then return; end if;
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user::text)::text, true);
  return query
    select f.id, btrim(f.home_number), regexp_replace(f.name, '^#\d+\s*', '')
      from public.facility f
     where f.id in (select public.overseer__my_homes())
       and nullif(btrim(f.home_number), '') is not null;
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
end;
$$;

-- -- 5. the engine --------------------------------------------------------------------------------------------------------
create or replace function public.overseer_duty_engine(
  p_dry_run boolean default true,
  p_today   date    default null
)
returns table (
  o_action text, o_duty text, o_level text, o_week date, o_due date, o_level_date date,
  o_overseer text, o_home text, o_recipient text, o_key text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_test_login_md5 constant text    := '445ec7f70855f15de1b5cd70e889e21e';
  c_excluded_homes constant text[]  := array['5'];
  c_catchup_weeks  constant integer := 1;
  c_duties         constant text[]  := array['walkthrough', 'mar_check', 'verify', 'scorecard'];
  v_today   date := coalesce(p_today, public.overseer__today());
  v_on      boolean := public.overseer__duty_enabled();
  v_la      jsonb;
  v_role1   text; v_role2 text; v_label1 text; v_label2 text; v_ok1 boolean := true; v_ok2 boolean := true;
  v_duty    text; v_dn text; v_late integer[]; v_gate_r date; v_gate_l date;
  v_k       integer; v_wk date; v_due date; v_dueweek date;
  v_l1      date; v_l2 date; v_a0 boolean; v_a1 boolean; v_a2 boolean;
  v_lv      integer; v_lname text; v_ldate date; v_role text; v_label text;
  v_key     text; v_title text; v_desc text; v_rows integer; v_name text; v_recipient text;
  o         record;
  h         record;
  a         record;
begin
  if not p_dry_run and not v_on then
    return query select 'disabled: duty_alerts_enabled is off, nothing written'::text, null::text, null::text, null::date,
                        null::date, null::date, null::text, null::text, null::text, null::text;
    return;
  end if;
  if p_dry_run and not v_on then
    return query select 'note: duty_alerts_enabled is OFF; this shows what a run would create once it is on'::text, null::text,
                        null::text, null::date, null::date, null::date, null::text, null::text, null::text, null::text;
  end if;

  if not public.is_work_day(v_today) then
    return query select 'not a work day: nothing to do'::text, null::text, null::text, null::date, null::date, null::date,
                        null::text, null::text, null::text, null::text;
    return;
  end if;

  -- who hears about a late item (late_alert); the scope must be "all" (every active holder sees the role-addressed row)
  v_la := public.overseer__duty_rule('late_alert');
  v_role1  := nullif(btrim(v_la ->> 'day1_role'), '');  v_role2  := nullif(btrim(v_la ->> 'day2_role'), '');
  v_label1 := coalesce(nullif(btrim(v_la ->> 'day1_label'), ''), v_role1);
  v_label2 := coalesce(nullif(btrim(v_la ->> 'day2_label'), ''), v_role2);
  if v_role1 is null or coalesce(v_la ->> 'day1_scope', '') <> 'all' then
    v_ok1 := false;
    return query select 'warning: late_alert day 1 role or scope is not usable, no day 1 alerts'::text, null::text, null::text,
                        null::date, null::date, null::date, null::text, null::text, null::text, null::text;
  elsif not exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = v_role1) then
    v_ok1 := false;
    return query select ('warning: nobody active holds the day 1 role (' || v_role1 || '), no day 1 alerts')::text, null::text,
                        null::text, null::date, null::date, null::date, null::text, null::text, null::text, null::text;
  end if;
  if v_role2 is null or coalesce(v_la ->> 'day2_scope', '') <> 'all' then
    v_ok2 := false;
    return query select 'warning: late_alert day 2 role or scope is not usable, no day 2 alerts'::text, null::text, null::text,
                        null::date, null::date, null::date, null::text, null::text, null::text, null::text;
  elsif not exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = v_role2) then
    v_ok2 := false;
    return query select ('warning: nobody active holds the day 2 role (' || v_role2 || '), no day 2 alerts')::text, null::text,
                        null::text, null::date, null::date, null::date, null::text, null::text, null::text, null::text;
  end if;

  if not p_dry_run then
    perform pg_advisory_xact_lock(hashtext('overseer_duty_engine'));
  end if;

  foreach v_duty in array c_duties loop
    if v_duty = 'verify' then
      return query select 'skipped: verify is not built (no submission record exists yet)'::text, v_duty, null::text, null::date,
                          null::date, null::date, null::text, null::text, null::text, null::text;
      continue;
    end if;
    v_dn := case v_duty when 'walkthrough' then 'walkthrough' when 'mar_check' then 'MAR check' else 'scorecard' end;
    v_late   := public.overseer__duty_late_days(v_duty);
    v_gate_r := public.overseer__duty_gate(public.overseer__duty_gate_key(v_duty, 'reminder'));
    v_gate_l := public.overseer__duty_gate(public.overseer__duty_gate_key(v_duty, 'late'));
    if v_late is null or v_gate_r is null or v_gate_l is null then
      return query select ('warning: a rule for ' || v_duty || ' is missing or invalid (rhythm late days or start week), skipped')::text,
                          v_duty, null::text, null::date, null::date, null::date, null::text, null::text, null::text, null::text;
      continue;
    end if;

    for v_k in -c_catchup_weeks .. 1 loop
      v_wk  := public.overseer__week_start(v_today) + 7 * v_k;
      v_due := public.overseer__duty_due(v_duty, v_wk);
      if v_due is null then
        return query select ('warning: rhythm.' || v_duty || ' is missing or invalid, skipped')::text, v_duty, null::text, v_wk,
                            null::date, null::date, null::text, null::text, null::text, null::text;
        continue;
      end if;
      v_dueweek := public.overseer__week_start(v_due);
      v_l1 := public.add_work_days(v_due, v_late[1]);
      v_l2 := public.add_work_days(v_due, v_late[2]);
      v_a0 := v_today = v_due and v_dueweek >= v_gate_r;
      v_a1 := v_ok1 and v_today >= v_l1 and v_dueweek >= v_gate_l;
      v_a2 := v_ok2 and v_today >= v_l2 and v_dueweek >= v_gate_l;
      if not (v_a0 or v_a1 or v_a2) then continue; end if;

      for o in
        select up.id, coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), 'An overseer') as nm
          from public.user_profile up
         where coalesce(up.is_active, false)
           and not coalesce(up.exclude_from_task_assignment, false)
           and md5(lower(btrim(coalesce(up.email, '')))) <> c_test_login_md5
           and exists (select 1 from public.functional_assignment fa
                        where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
         order by up.created_at, up.id
      loop
        for h in
          select x.facility_id, x.home_number, x.home_name from public.overseer__duty_homes(o.id) x
           where x.home_number <> all (c_excluded_homes) and x.home_name !~* 'practice'
           order by case when x.home_number ~ '^\d+$' then x.home_number::integer end, x.home_number
        loop
          if public.overseer__duty_submitted(v_duty, h.facility_id, v_wk) then continue; end if;

          for v_lv in 0 .. 2 loop
            if v_lv = 0 then
              if not v_a0 then continue; end if;
              v_lname := 'reminder'; v_ldate := v_due; v_role := null; v_label := null; v_recipient := o.nm;
            elsif v_lv = 1 then
              if not v_a1 then continue; end if;
              v_lname := 'day1'; v_ldate := v_l1; v_role := v_role1; v_label := v_label1;
              v_recipient := v_label1 || ' (' || v_role1 || ')';
            else
              if not v_a2 then continue; end if;
              v_lname := 'day2'; v_ldate := v_l2; v_role := v_role2; v_label := v_label2;
              v_recipient := v_label2 || ' (' || v_role2 || ')';
            end if;

            v_key := 'overseer_duty:' || v_lname || ':' || v_duty || ':' || v_wk::text || ':' || h.facility_id::text || ':' || o.id::text;

            -- a key is never recreated once it exists, open OR resolved: a replay, and a person's "resolved", both stay as they are
            if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then
              return query select 'skipped: already created'::text, v_duty, v_lname, v_wk, v_due, v_ldate, o.nm,
                                  h.home_number, v_recipient, v_key;
              continue;
            end if;

            if v_lv = 0 then
              v_title := (upper(left(v_dn, 1)) || substr(v_dn, 2)) || ' due today - Home #' || h.home_number;
              v_desc  := 'Your ' || v_dn || ' for home #' || h.home_number || ' (' || h.home_name || ') is due today, '
                      || to_char(v_due, 'FMDay, FMMon FMDD') || '. It has not been submitted yet.';
            else
              v_title := (upper(left(v_dn, 1)) || substr(v_dn, 2)) || ' not submitted, day ' || v_lv || ' late - Home #' || h.home_number || ' (' || o.nm || ')';
              v_desc  := o.nm || ' has not submitted the ' || v_dn || ' for home #' || h.home_number || ' (' || h.home_name
                      || '). It was due ' || to_char(v_due, 'FMDay, FMMon FMDD') || '. This is the day ' || v_lv
                      || ' late alert, sent to the ' || v_label || '.';
            end if;

            if p_dry_run then
              return query select 'would create'::text, v_duty, v_lname, v_wk, v_due, v_ldate, o.nm, h.home_number, v_recipient, v_key;
              continue;
            end if;

            insert into public.system_alert
              (alert_type, alert_domain, severity, assigned_role, notify_roles, assigned_to_user_id, facility_id,
               triggered_at, triggered_by_action, escalation_status, context_key, title, description,
               source_entity_type, source_entity_id, promotable)
            values
              (case v_lv when 0 then 'overseer_duty_reminder' when 1 then 'overseer_duty_late_day1' else 'overseer_duty_late_day2' end,
               'overseer_duty', case when v_lv = 0 then 'info' else 'warning' end,
               v_role, case when v_role is null then null else array[v_role] end,
               case when v_lv = 0 then o.id::text end, h.facility_id,
               now(), 'overseer_duty_engine', 'none', v_key, v_title, v_desc,
               'overseer_duty', v_duty || '|' || v_wk::text || '|' || h.facility_id::text, false)
            on conflict (context_key) where resolved_at is null do nothing;
            get diagnostics v_rows = row_count;
            return query select (case when v_rows = 1 then 'created' else 'skipped: already created' end)::text, v_duty, v_lname,
                                v_wk, v_due, v_ldate, o.nm, h.home_number, v_recipient, v_key;
          end loop;
        end loop;
      end loop;
    end loop;
  end loop;

  -- close this engine's own open alerts once the duty is submitted (its own types and domain only)
  for a in
    select sa.id, sa.context_key,
           split_part(sa.source_entity_id, '|', 1)         as d,
           split_part(sa.source_entity_id, '|', 2)::date   as wk,
           split_part(sa.source_entity_id, '|', 3)::uuid   as fac
      from public.system_alert sa
     where sa.resolved_at is null
       and sa.alert_domain = 'overseer_duty'
       and sa.triggered_by_action = 'overseer_duty_engine'
       and sa.alert_type in ('overseer_duty_reminder', 'overseer_duty_late_day1', 'overseer_duty_late_day2')
       and sa.source_entity_id ~ '^(walkthrough|mar_check|scorecard)\|\d{4}-\d{2}-\d{2}\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  loop
    if public.overseer__duty_submitted(a.d, a.fac, a.wk) then
      if p_dry_run then
        return query select 'would resolve: submitted'::text, a.d, null::text, a.wk, null::date, null::date, null::text,
                            null::text, null::text, a.context_key;
      else
        update public.system_alert sa
           set resolved_at = now(), resolved_by = 'overseer_duty_engine', resolved_notes = 'The duty was submitted.', updated_at = now()
         where sa.id = a.id and sa.resolved_at is null;
        return query select 'resolved: submitted'::text, a.d, null::text, a.wk, null::date, null::date, null::text,
                            null::text, null::text, a.context_key;
      end if;
    end if;
  end loop;
end;
$$;

-- -- 6. nobody signed in (or anonymous) can run any of it ---------------------------------------------------------------
revoke all on function public.overseer__duty_enabled()                    from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_rule(text)                   from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_due(text, date)              from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_late_days(text)              from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_gate(text)                   from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_gate_key(text, text)        from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_submitted(text, uuid, date)  from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_homes(uuid)                  from public, anon, authenticated, service_role;
revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated, service_role;

-- -- 7. the daily job, registered INACTIVE ---------------------------------------------------------------------------------
-- Ticks every hour (UTC) on every day; the WHERE clause lets only the tick that is the Pacific hour in 'late_alert_hour' run
-- the engine, and the engine itself returns at once on a weekend or holiday. Created only when it does not exist, so a re-run
-- of this file never switches a job the owner has turned on back off. Turn on (after the switch, on the owner's explicit go):
--   select cron.alter_job((select jobid from cron.job where jobname = 'overseer-duty-engine-daily'), active := true);
do $$
declare
  v_jobid bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - overseer-duty-engine-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'overseer-duty-engine-daily') then
    return;
  end if;
  v_jobid := cron.schedule('overseer-duty-engine-daily', '0 * * * *',
    'select public.overseer_duty_engine(false) where extract(hour from (now() at time zone ''America/Los_Angeles''))::integer = '
    || '(select (r.value #>> ''{}'')::integer from public.overseer_rule r where r.key = ''late_alert_hour'');');
  perform cron.alter_job(v_jobid, active := false);
end $$;
