-- Birthday heads-up for Administrator Overseers (pilot).
--
-- WHAT IT IS: one weekly task per active login that holds the home_overseer role, listing the resident
-- birthdays coming up at HER homes only (home number, resident name, birthday day, turning age). Purpose: she
-- plans for it. It is a heads-up, NOT a report to send.
--
-- SAME CADENCE AS THE EXISTING REPORT TASK (generate_birthday_report_tasks, 20261016132344): the generator acts
-- only on a MONDAY (Pacific), covers the FOLLOWING Monday-Sunday, and the task is due that Friday.
--
-- REUSE, NOT A COPY:
--   * WHO IS LISTED comes from public.weekly_birthday_rows(week) - the function behind /reports/birthdays, with all of its
--     rules (active resident, not soft-deleted, not a bed-lease resident, placed Assignment -> Bed -> Room -> Facility in an
--     active home that has a home number and is not bed_lease / room_and_board, residents on hold included, Feb 29 on Feb 28).
--     Those rules are NOT repeated here. This file only keeps the rows whose home is one of HERS.
--   * HER HOMES come from public.overseer__my_homes() (the function the overseer portal and the overseer locks use).
--     That function answers for auth.uid(), and a scheduled job has no signed-in user, so birthday_heads_up_homes()
--     sets the sign-in claims to ONE overseer for the duration of the call (transaction-local, put back afterwards) and
--     asks overseer__my_homes(). Nothing existing is edited. Alternative if a reviewer dislikes that: give
--     overseer__my_homes() a user-id twin that it delegates to - this PR does not touch that security function.
--   * weekly_birthday_rows() carries no facility id (deliberately minimal), so rows are matched to her homes by home number.
--     A home number shared by two active homes would leak the other home's residents, so such a home is SKIPPED and the
--     generator reports it ("warning: home # shared with another home") instead of guessing.
--
-- KEPT APART FROM THE RSC / TEAM LEAD TASK (owner requirement):
--   * task_type 'birthday_heads_up' (the report task is 'birthday_report'),
--   * its own week key: source_entity_id = md5('birthday_heads_up:' || week)::uuid (the report's is md5('birthday_report:' || week)),
--   * its own unique index on (source_entity_id, assigned_to) for that type,
--   * trg_task_close_birthday_report_siblings fires only for task_type = 'birthday_report', so an overseer finishing hers
--     closes nobody else's, and an RSC finishing theirs never closes hers.
--   The existing generator, its trigger, its index, its app_config keys and its cron job are NOT touched.
--
-- PRIVACY / NO EMAIL FROM THIS FILE:
--   * Resident names are written ONLY into task.description. The title and "done when" line are generic.
--   * NO system_alert is written (system_alert is readable by every signed-in login), so no alert text exists, and the
--     15:50 UTC alert digest (send-alert-task-emails, which picks up alerts with a task_id) has nothing to mail.
--   * No communication row is written. NOTE (outside this file): the existing task-reminder-sweep edge function reminds the
--     assignee about ANY open task by email using only the task's title and "done when" text (never the description). The
--     priority is 'low' so that is at most one reminder on the due Friday and one every 3 days after.
--
-- WHO GETS ONE: active login with ANY functional_assignment row whose normalized role is home_overseer (the same test the
-- overseer lock uses), not flagged user_profile.exclude_from_task_assignment, with at least one birthday that week at her
-- homes. No birthdays = no task (the run reports "skipped: no birthdays at her homes that week").
--
-- SAFE TWICE: dry run is the default; (source_entity_id, assigned_to) is unique for the type, the generator checks first
-- and inserts with ON CONFLICT DO NOTHING, so a second run creates nothing.
--
-- CRON: 'birthday-heads-up-daily' is registered INACTIVE (acts only on Mondays). Turn it on only on the owner's OK:
--   select cron.alter_job((select jobid from cron.job where jobname = 'birthday-heads-up-daily'), active := true);
--
-- ROLLBACK: supabase/rollbacks/20261204018000_rollback_birthday_heads_up_overseers.sql
-- PROOF:    scripts/verify-birthday-heads-up-sql.sh (throwaway cluster) and supabase/tests/birthday_heads_up/assemble_live.sh
--           (rolled-back live batch).

-- -- 1. her homes (internal) --------------------------------------------------
create or replace function public.birthday_heads_up_homes(p_user uuid)
returns table (facility_id uuid, home_number text, shared_number boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
begin
  if p_user is null then
    return;
  end if;

  -- overseer__my_homes() reads auth.uid(); both places auth.uid() may read are set, transaction-local.
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user::text)::text, true);

  return query
    select f.id,
           btrim(f.home_number),
           exists (select 1 from public.facility o
                    where o.id <> f.id
                      and o.status = 'active'
                      and btrim(o.home_number) = btrim(f.home_number))
      from public.facility f
     where f.id in (select public.overseer__my_homes())
       and nullif(btrim(f.home_number), '') is not null;

  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
end;
$$;

revoke all on function public.birthday_heads_up_homes(uuid) from public, anon, authenticated;

-- -- 2. one printed line (internal; the JS twin is birthdayLine() in src/lib/weeklyBirthdays.js) --
create or replace function public.birthday_heads_up_line(
  p_home_number text, p_resident_name text, p_birthday date, p_turning integer
)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select 'Home #' || btrim(p_home_number) || ' - ' || p_resident_name || ' - '
      || (array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                'September', 'October', 'November', 'December'])[extract(month from p_birthday)::int]
      || ' ' || extract(day from p_birthday)::int
      || case
           when extract(day from p_birthday)::int % 100 between 11 and 13 then 'th'
           else case extract(day from p_birthday)::int % 10
                  when 1 then 'st' when 2 then 'nd' when 3 then 'rd' else 'th' end
         end
      || ' - turning ' || p_turning;
$$;

revoke all on function public.birthday_heads_up_line(text, text, date, integer) from public, anon, authenticated;

-- -- 3. the birthdays at her homes for one week (internal) -------------------
create or replace function public.birthday_heads_up_lines(p_user uuid, p_week_start date)
returns table (home_number text, resident_name text, birthday date, turning integer, line text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select r.home_number,
         r.resident_name,
         r.birthday,
         r.turning,
         public.birthday_heads_up_line(r.home_number, r.resident_name, r.birthday, r.turning)
    from public.weekly_birthday_rows(p_week_start) r
    join public.birthday_heads_up_homes(p_user) h
      on h.home_number = r.home_number
     and not h.shared_number
   where r.birthday is not null
     and r.resident_name is not null
   order by case when r.home_number ~ '^\d+$' then r.home_number::int end nulls last,
            r.home_number, r.birthday, r.resident_name;
$$;

revoke all on function public.birthday_heads_up_lines(uuid, date) from public, anon, authenticated;

-- -- 4. one task per overseer per week ---------------------------------------
create unique index if not exists uq_task_birthday_heads_up_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'birthday_heads_up';

create or replace function public.generate_birthday_heads_up_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action           text,
  assignee_email   text,
  title            text,
  due_date         date,
  report_week_start date,
  birthdays        integer,
  description      text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_title  constant text := 'Birthday heads-up for next week at your homes';
  v_ac     constant text := 'You have looked at next week''s birthdays at your homes and planned for them.';
  v_months constant text[] := array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                                    'September', 'October', 'November', 'December'];
  v_due    date;
  v_week   date;
  v_key    uuid;
  v_by     uuid;
  v_range  text;
  v_count  integer;
  v_lines  text;
  v_desc   text;
  v_task   uuid;
  v_n      integer := 0;
  r        record;
  h        record;
begin
  if extract(isodow from v_today) <> 1 then
    return query select 'not a trigger day (runs Mondays, Pacific)'::text, null::text, null::text, null::date,
                        null::date, null::integer, null::text;
    return;
  end if;

  v_due  := v_today + 4;  -- Friday
  v_week := v_today + 7;  -- the FOLLOWING Monday
  v_key  := md5('birthday_heads_up:' || v_week::text)::uuid;
  v_range := 'Monday, ' || v_months[extract(month from v_week)::int] || ' ' || extract(day from v_week)::int
          || ' - Sunday, ' || v_months[extract(month from v_week + 6)::int] || ' ' || extract(day from v_week + 6)::int;

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the report task).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    v_n := v_n + 1;

    if r.excluded then
      return query select 'skipped: excluded from task assignment'::text, r.email, v_title, v_due, v_week,
                          null::integer, null::text;
      continue;
    end if;

    if exists (select 1 from public.task t
                where t.task_type = 'birthday_heads_up'
                  and t.source_entity_id = v_key
                  and t.assigned_to = r.id) then
      return query select 'skipped: already created'::text, r.email, v_title, v_due, v_week, null::integer, null::text;
      continue;
    end if;

    for h in select x.home_number from public.birthday_heads_up_homes(r.id) x where x.shared_number order by x.home_number loop
      return query select ('warning: home #' || h.home_number || ' shared with another home, left out')::text, r.email,
                          v_title, v_due, v_week, null::integer, null::text;
    end loop;

    select count(*)::integer,
           string_agg(l.line, E'\n' order by l.n)
      into v_count, v_lines
      from public.birthday_heads_up_lines(r.id, v_week) with ordinality as l(home_number, resident_name, birthday, turning, line, n);

    if coalesce(v_count, 0) = 0 then
      return query select 'skipped: no birthdays at her homes that week'::text, r.email, v_title, v_due, v_week,
                          0, null::text;
      continue;
    end if;

    v_desc := 'Heads-up for ' || v_range || ': these residents have a birthday at your homes. '
           || 'Use it to plan ahead. There is nothing to send.' || E'\n\n' || v_lines;

    if p_dry_run then
      return query select 'would create'::text, r.email, v_title, v_due, v_week, v_count, v_desc;
      continue;
    end if;

    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             last_activity_at)
    values (v_title, v_desc, v_ac, v_due, 'low', 'auto', 'birthday_heads_up',
            r.id, v_by, r.id, 'pending', 'birthday_heads_up', v_key, now())
    on conflict do nothing
    returning id into v_task;

    if v_task is null then
      return query select 'skipped: already created'::text, r.email, v_title, v_due, v_week, null::integer, null::text;
      continue;
    end if;

    return query select 'created'::text, r.email, v_title, v_due, v_week, v_count, v_desc;
    v_task := null;
  end loop;

  if v_n = 0 then
    return query select 'no overseers found'::text, null::text, v_title, v_due, v_week, null::integer, null::text;
  end if;
end;
$$;

revoke all on function public.generate_birthday_heads_up_tasks(boolean, date) from public, anon, authenticated;

-- -- 5. the daily job, registered INACTIVE (acts only on Mondays, Pacific) ---
-- 15:22 UTC = 07:22 PST / 08:22 PDT, always the same Pacific date; after the report task's 15:20 job. Created only when it
-- does not exist, so a re-run of this file never switches a job the owner has already turned on back off.
do $$
declare
  v_jobid bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - birthday-heads-up-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'birthday-heads-up-daily') then
    return;
  end if;
  v_jobid := cron.schedule('birthday-heads-up-daily', '22 15 * * *',
                           'select public.generate_birthday_heads_up_tasks(false);');
  perform cron.alter_job(v_jobid, active := false);
end $$;
