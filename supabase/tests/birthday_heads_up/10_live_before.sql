-- LIVE PROOF, PART 1 of 3 (runs BEFORE the migration text, in the same single transaction). ALWAYS ROLLED BACK.
--
-- Do not run this file by itself. scripts: supabase/tests/birthday_heads_up/assemble_live.sh joins
--   10_live_before.sql  +  the migration file, byte for byte  +  11_live_checks.sql
-- into ONE batch. The last statement of 11_live_checks.sql is a RAISE EXCEPTION, so everything the batch did (the migration, the
-- week's test tasks) is rolled back and the report comes back as the error text. Afterwards run 12_live_leftover_check.sql.
--
-- WHAT THIS PART DOES: reads only. It picks the week to test and stores a "before" picture of everything the new code must NOT
-- change, as digests and counts (never names, e-mail addresses or task text).
--
-- Output rule for the whole proof: counts, home numbers and PASS/FAIL only. No resident name, no login e-mail.

create or replace function pg_temp.hu_leap(y int) returns boolean language sql immutable as
$$ select (y % 4 = 0 and y % 100 <> 0) or y % 400 = 0 $$;

-- The overseer logins, found the way the generator finds them (active login, any home_overseer row) - restated here from base tables.
create temp table zz_hu_over as
select distinct up.id, lower(up.email) as email, coalesce(up.exclude_from_task_assignment, false) as excluded
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
 where coalesce(up.is_active, false)
   and public.normalize_role(fa.assigned_role) = 'home_overseer';

-- Her homes, restated from base tables (the shape overseer__my_homes() reads: user_facility_access -> active main home).
create temp table zz_hu_homes as
select distinct o.id as user_id, f.id as facility_id, btrim(f.home_number) as home_number,
       exists (select 1 from public.facility x
                where x.id <> f.id and x.status = 'active' and btrim(x.home_number) = btrim(f.home_number)) as shared
  from zz_hu_over o
  join public.user_facility_access u
    on u.user_id = o.id or lower(coalesce(u.user_email, '')) = o.email
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
 where nullif(btrim(f.home_number), '') is not null;

-- The eligible birthdays for one Monday-to-Sunday week, computed from base tables only (not from weekly_birthday_rows).
create or replace function pg_temp.hu_oracle(p_week date)
returns table (resident_key text, home_number text, resident_name text, birthday date, turning int)
language sql stable as $$
  with homes as (
    select f.id, btrim(f.home_number) as home_number
      from public.facility f
     where f.status = 'active'
       and coalesce(f.facility_type, 'main') not in ('bed_lease', 'room_and_board')
       and nullif(btrim(f.home_number), '') is not null
       and f.llc_id is not null),
  cand as (
    select r.id, r.first_name, r.last_name, r.date_of_birth, a.start_date, h.home_number
      from public.resident r
      join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id
      join public.room rm on rm.id = b.room_id
      join homes h on h.id = rm.facility_id
     where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
       and r.placement_type is distinct from 'bed_lease' and r.date_of_birth is not null),
  latest as (
    select c.* from cand c
     where c.start_date is not distinct from (select c2.start_date from cand c2 where c2.id = c.id
                                               order by c2.start_date desc nulls last limit 1)),
  days as (select (p_week + g)::date as d from generate_series(0, 6) g)
  select l.id::text || '|' || l.home_number,
         l.home_number,
         btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')),
         d.d,
         extract(year from d.d)::int - extract(year from l.date_of_birth)::int
    from latest l
    join days d
      on (extract(month from d.d) = extract(month from l.date_of_birth)
          and extract(day from d.d) = extract(day from l.date_of_birth))
      or (extract(month from l.date_of_birth) = 2 and extract(day from l.date_of_birth) = 29
          and extract(month from d.d) = 2 and extract(day from d.d) = 28
          and not pg_temp.hu_leap(extract(year from d.d)::int))
$$;

-- Pick the Monday to test: the first of the next 60 Mondays whose FOLLOWING week has a birthday at an overseer's (non-shared) home
-- AND a birthday at some other home, so "0 from any other home" is not an empty claim.
create temp table zz_hu_pick (run_monday date, report_week date, at_her_homes int, at_other_homes int, found_both boolean);
do $$
declare
  v_first  date := ((now() at time zone 'America/Los_Angeles')::date
                    + ((8 - extract(isodow from (now() at time zone 'America/Los_Angeles')::date)::int) % 7));
  v_m      date;
  v_week   date;
  v_her    int;
  v_other  int;
  v_fallback date;
  v_fb_her int; v_fb_other int;
begin
  -- v_first is the next Monday strictly after today when today is not Monday, and today when today is Monday.
  for i in 0..59 loop
    v_m := v_first + 7 * i;
    v_week := v_m + 7;
    select count(*) filter (where o.home_number in (select h.home_number from zz_hu_homes h where not h.shared)),
           count(*) filter (where o.home_number not in (select h.home_number from zz_hu_homes h))
      into v_her, v_other
      from pg_temp.hu_oracle(v_week) o;
    if v_fallback is null and v_her > 0 then v_fallback := v_m; v_fb_her := v_her; v_fb_other := v_other; end if;
    if v_her > 0 and v_other > 0 then
      insert into zz_hu_pick values (v_m, v_week, v_her, v_other, true);
      return;
    end if;
  end loop;
  if v_fallback is not null then
    insert into zz_hu_pick values (v_fallback, v_fallback + 7, v_fb_her, v_fb_other, false);
  else
    insert into zz_hu_pick values (v_first, v_first + 7, 0, 0, false);
  end if;
end $$;

-- "Before" picture of what must not move. Digests only.
create temp table zz_hu_before (item text primary key, val text);
insert into zz_hu_before
select 'objects', md5(concat_ws('|',
         (select string_agg(md5(pg_get_functiondef(p.oid)), ',' order by p.proname)
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and p.proname in ('generate_birthday_report_tasks', 'weekly_birthday_rows', 'get_weekly_birthdays',
                               'birthday_in_week', 'can_view_birthday_report', 'task_close_birthday_report_siblings')),
         (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_task_close_birthday_report_siblings'),
         (select indexdef from pg_indexes where indexname = 'uq_task_birthday_report_once'),
         (select string_agg(key || '=' || coalesce(value, ''), ';' order by key) from public.app_config
           where key like 'birthday_report%'),
         (select jobname || ' ' || schedule || ' ' || md5(command) || ' ' || active::text
            from cron.job where jobname = 'birthday-report-tasks-daily')));
insert into zz_hu_before
select 'report_generator_dry_run', md5(coalesce((
         select string_agg(concat_ws('~', g.action, g.assignee_email, g.title, g.due_date::text, g.report_week_start::text), '#' order by g.assignee_email, g.action)
           from public.generate_birthday_report_tasks(true, (select run_monday from zz_hu_pick)) g), 'none'));
insert into zz_hu_before
select 'report_week_rows', md5(coalesce((
         select string_agg(concat_ws('~', r.llc_id, r.home_number, r.resident_name, r.birthday::text, r.turning::text),
                           '#' order by r.llc_id, r.home_number, r.birthday, r.resident_name)
           from public.weekly_birthday_rows((select report_week from zz_hu_pick)) r), 'none'));
insert into zz_hu_before
select 'report_tasks', md5(coalesce((
         select string_agg(concat_ws('~', t.id::text, t.status, t.assigned_to::text), '#' order by t.id)
           from public.task t where t.task_type = 'birthday_report'), 'none'));
insert into zz_hu_before
select 'row_counts', concat_ws('|',
         (select count(*) from public.task), (select count(*) from public.task_event), (select count(*) from public.system_alert),
         (select count(*) from public.communication_thread), (select count(*) from public.communication_message));
