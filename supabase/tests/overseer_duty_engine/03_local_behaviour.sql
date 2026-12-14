-- Behaviour checks for 20261207051500_overseer_duty_engine.sql on the throwaway cluster. Needs: psql -v test_email=<address>.
-- Every block that changes data runs inside begin ... rollback, so each block starts from the seed.
-- Output: one "PASS: ..." or "FAIL: ..." notice per check.
\set ON_ERROR_STOP on

create schema t;
create function t.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin
  if coalesce(p_cond, false) then raise notice 'PASS: %', p_name; else raise notice 'FAIL: %', p_name; end if;
end $$;

-- rows the engine's DRY RUN would produce, by filter
create function t.cnt(p_today date, p_action text, p_duty text default null, p_level text default null, p_week date default null)
returns bigint language sql as $$
  select count(*) from public.overseer_duty_engine(true, p_today) e
   where e.o_action = p_action and (p_duty is null or e.o_duty = p_duty) and (p_level is null or e.o_level = p_level)
     and (p_week is null or e.o_week = p_week)
$$;
create function t.who(p_today date, p_duty text, p_level text, p_week date default null) returns text language sql as $$
  select coalesce(string_agg(e.o_overseer || '@' || e.o_home, ',' order by e.o_overseer, e.o_home), '')
    from public.overseer_duty_engine(true, p_today) e
   where e.o_action = 'would create' and e.o_duty = p_duty and e.o_level = p_level and (p_week is null or e.o_week = p_week)
$$;
create function t.on() returns void language sql as $$
  update public.overseer_rule set value = 'true'::jsonb where key = 'duty_alerts_enabled'
$$;
create function t.rule(p_key text, p_value jsonb) returns void language sql as $$
  insert into public.overseer_rule (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value
$$;
-- one hash over the named tables (row text, order-independent)
create function t.hash_of(p_tables text[]) returns text language plpgsql as $$
declare r text; v text; acc text := '';
begin
  foreach r in array (select array_agg(x order by x) from unnest(p_tables) x) loop
    execute format('select coalesce(md5(string_agg(x::text, %L order by x::text)), %L) || %L || count(*) from public.%I x', ',', '-', '/', r) into v;
    acc := acc || r || '=' || v || ';';
  end loop;
  return md5(acc);
end $$;
create function t.all_but(p_skip text[]) returns text[] language sql as $$
  select coalesce(array_agg(c.relname::text order by c.relname), '{}')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relname <> all (p_skip)
$$;

\echo == 1. the switch
begin;
select t.ok('switch is seeded OFF', not public.overseer__duty_enabled()
  and (select value from public.overseer_rule where key = 'duty_alerts_enabled') = 'false'::jsonb);
select t.ok('a real run while OFF returns exactly one "disabled" row and writes nothing',
  (select count(*) from public.overseer_duty_engine(false, '2026-12-07')) = 1
  and (select o_action from public.overseer_duty_engine(false, '2026-12-07')) like 'disabled:%'
  and (select count(*) from public.system_alert) = 0);
select t.ok('a dry run while OFF prints a note and still lists what would be created',
  t.cnt('2026-12-07', 'note: duty_alerts_enabled is OFF; this shows what a run would create once it is on') = 1
  and t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 6);
select t.rule('duty_alerts_enabled', '"yes"'::jsonb);
select t.ok('the text "yes" is not ON', not public.overseer__duty_enabled());
select t.rule('duty_alerts_enabled', '1'::jsonb);
select t.ok('the number 1 is not ON', not public.overseer__duty_enabled());
select t.rule('duty_alerts_enabled', 'null'::jsonb);
select t.ok('json null is not ON', not public.overseer__duty_enabled());
select t.rule('duty_alerts_enabled', '"true"'::jsonb);
select t.ok('the text "true" is ON', public.overseer__duty_enabled());
select t.rule('duty_alerts_enabled', 'true'::jsonb);
select t.ok('json true is ON', public.overseer__duty_enabled());
delete from public.overseer_rule where key = 'duty_alerts_enabled';
select t.ok('a missing switch row is OFF', not public.overseer__duty_enabled());
rollback;

\echo == 2. Monday 2026-12-07: walkthrough reminders, nothing else
begin;
select t.ok('walkthrough reminders: exactly her homes (5, practice, no-number, inactive and bed-lease homes left out)',
  t.who('2026-12-07', 'walkthrough', 'reminder') = 'Diana Overseer@1,Diana Overseer@2,Jackee Overseer@3,Kristine Overseer@2,Lyenna Overseer@15,Lyenna Overseer@3');
select t.ok('exactly 6 rows would be created on 12-07 in total', t.cnt('2026-12-07', 'would create') = 6);
select t.ok('no day 1 / day 2 on the due day', t.cnt('2026-12-07', 'would create', 'walkthrough', 'day1') = 0 and t.cnt('2026-12-07', 'would create', 'walkthrough', 'day2') = 0);
select t.ok('the week before (11-30) is before walkthrough_late_start_week: nothing', t.cnt('2026-12-07', 'would create', 'walkthrough', null, '2026-11-30') = 0);
select t.ok('MAR check and scorecard: nothing on 12-07', t.cnt('2026-12-07', 'would create', 'mar_check') = 0 and t.cnt('2026-12-07', 'would create', 'scorecard') = 0);
select t.ok('verify prints one "not built" row and creates nothing',
  t.cnt('2026-12-07', 'skipped: verify is not built (no submission record exists yet)', 'verify') = 1);
select t.ok('the test login, an inactive overseer and an excluded overseer never appear',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_overseer in ('Test Overseer', 'Gone Overseer', 'Skip Overseer')));
select t.ok('home 5, practice home 9, home 20 (inactive), 21 (bed lease) never appear',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_home in ('5', '9', '20', '21')));
select t.ok('home 15 is NOT excluded just because it contains a 5', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Lyenna Overseer@15%');
select t.ok('a reminder is addressed to the overseer by name',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create' and e.o_recipient <> e.o_overseer));
select t.ok('the key carries overseer, home, week, duty and level',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create'
              and e.o_key !~ '^overseer_duty:reminder:walkthrough:2026-12-07:[0-9a-f-]{36}:[0-9a-f-]{36}$'));
select t.ok('two overseers at one home each get their own row (home 2: Diana and Kristine)',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create' and e.o_home = '2') = 2);
select t.ok('a dry run is repeatable: same rows, same order',
  (select array_agg(o_key order by o_key) from public.overseer_duty_engine(true, '2026-12-07') where o_key is not null)
  = (select array_agg(o_key order by o_key) from public.overseer_duty_engine(true, '2026-12-07') where o_key is not null));
rollback;

\echo == 3. day 1 and day 2, and the catch-up window
begin;
select t.ok('12-08: day 1 for all 6, no day 2, no reminder',
  t.cnt('2026-12-08', 'would create', 'walkthrough', 'day1', '2026-12-07') = 6
  and t.cnt('2026-12-08', 'would create', 'walkthrough', 'day2') = 0 and t.cnt('2026-12-08', 'would create', 'walkthrough', 'reminder') = 0);
select t.ok('day 1 goes to the role in late_alert.day1_role with its label',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-08') e where e.o_level = 'day1' and e.o_recipient <> 'Team Lead (compliance_manager)'));
select t.ok('12-09: day 2 appears (and day 1 is caught up, because none was created)',
  t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2', '2026-12-07') = 6 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1', '2026-12-07') = 6);
select t.ok('day 2 goes to the role in late_alert.day2_role with its label',
  not exists (select 1 from public.overseer_duty_engine(true, '2026-12-09') e where e.o_level = 'day2' and e.o_recipient <> 'Home Director (home_director)'));
select t.ok('late dates are due + 1 and due + 2 work days',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-09') e where e.o_level = 'day1' and e.o_level_date = '2026-12-08' and e.o_due = '2026-12-07') = 6
  and (select count(*) from public.overseer_duty_engine(true, '2026-12-09') e where e.o_level = 'day2' and e.o_level_date = '2026-12-09') = 6);
select t.ok('12-15: last week (12-07) is still inside the catch-up window',
  t.cnt('2026-12-15', 'would create', 'walkthrough', 'day2', '2026-12-07') = 6);
select t.ok('12-22: week 12-07 is two weeks back, outside the window: nothing for it',
  t.cnt('2026-12-22', 'would create', 'walkthrough', null, '2026-12-07') = 0);
rollback;

\echo == 4. start weeks (walkthrough own key; MAR reminder own key; MAR late + scorecard use late_flags_start_week)
begin;
select t.ok('MAR check reminder on due Wed 12-09 (mar_check_first_week = 12-07): 6',
  t.who('2026-12-09', 'mar_check', 'reminder') = 'Diana Overseer@1,Diana Overseer@2,Jackee Overseer@3,Kristine Overseer@2,Lyenna Overseer@15,Lyenna Overseer@3');
select t.ok('MAR check late alerts in week 12-07 are before late_flags_start_week (12-14): none on 12-10 or 12-11',
  t.cnt('2026-12-10', 'would create', 'mar_check') = 0 and t.cnt('2026-12-11', 'would create', 'mar_check') = 0);
select t.ok('MAR check, week 11-30: no reminder on 12-02 (before mar_check_first_week)', t.cnt('2026-12-02', 'would create', 'mar_check') = 0);
select t.ok('scorecard: no reminder on Fri 12-11 and no late alert for week 12-07 (before late_flags_start_week)',
  t.cnt('2026-12-11', 'would create', 'scorecard') = 0 and t.cnt('2026-12-14', 'would create', 'scorecard') = 0);
select t.ok('scorecard reminder on Fri 12-18 (week 12-14): 6', t.cnt('2026-12-18', 'would create', 'scorecard', 'reminder', '2026-12-14') = 6);
select t.ok('MAR check week 12-14: day 1 on 12-17 (6), no day 2 yet; day 2 on 12-18 (6)',
  t.cnt('2026-12-17', 'would create', 'mar_check', 'day1', '2026-12-14') = 6 and t.cnt('2026-12-17', 'would create', 'mar_check', 'day2') = 0
  and t.cnt('2026-12-18', 'would create', 'mar_check', 'day2', '2026-12-14') = 6);
select t.ok('scorecard week 12-14: day 1 on Mon 12-21 (6), day 2 on 12-22 (6)',
  t.cnt('2026-12-21', 'would create', 'scorecard', 'day1', '2026-12-14') = 6 and t.cnt('2026-12-21', 'would create', 'scorecard', 'day2') = 0
  and t.cnt('2026-12-22', 'would create', 'scorecard', 'day2', '2026-12-14') = 6);
-- the three start-week rules are READ, not hard-coded
select t.rule('walkthrough_late_start_week', '"2026-12-14"'::jsonb);
select t.ok('walkthrough_late_start_week moved to 12-14: no walkthrough reminder on 12-07, one on 12-14',
  t.cnt('2026-12-07', 'would create', 'walkthrough') = 0 and t.cnt('2026-12-14', 'would create', 'walkthrough', 'reminder', '2026-12-14') = 6);
select t.rule('walkthrough_late_start_week', '"2026-12-07"'::jsonb);
select t.rule('mar_check_first_week', '"2026-12-14"'::jsonb);
select t.ok('mar_check_first_week moved to 12-14: no MAR reminder on 12-09', t.cnt('2026-12-09', 'would create', 'mar_check') = 0);
select t.rule('mar_check_first_week', '"2026-12-07"'::jsonb);
select t.rule('late_flags_start_week', '"2026-12-07"'::jsonb);
select t.ok('late_flags_start_week moved to 12-07: MAR day 1 on 12-10 and a scorecard reminder on 12-11 now appear',
  t.cnt('2026-12-10', 'would create', 'mar_check', 'day1', '2026-12-07') = 6 and t.cnt('2026-12-11', 'would create', 'scorecard', 'reminder', '2026-12-07') = 6);
select t.ok('late_flags_start_week does NOT move the walkthrough or the MAR reminder',
  t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 6 and t.cnt('2026-12-09', 'would create', 'mar_check', 'reminder') = 6);
rollback;

\echo == 5. holidays and the holiday shift (read from rhythm.<duty>.holiday_shift)
begin;
select t.ok('scorecard week 12-21: Friday 12-25 is Christmas, shift "previous" -> due Thu 12-24',
  t.cnt('2026-12-24', 'would create', 'scorecard', 'reminder', '2026-12-21') = 6);
select t.ok('12-25 itself is not a work day: one row, nothing created', t.cnt('2026-12-25', 'not a work day: nothing to do') = 1 and t.cnt('2026-12-25', 'would create') = 0);
select t.ok('late dates skip the holiday and the weekend: day 1 Mon 12-28, day 2 Tue 12-29',
  t.cnt('2026-12-28', 'would create', 'scorecard', 'day1', '2026-12-21') = 6 and t.cnt('2026-12-28', 'would create', 'scorecard', 'day2', '2026-12-21') = 0
  and t.cnt('2026-12-29', 'would create', 'scorecard', 'day2', '2026-12-21') = 6);
select t.ok('the REPORTED level dates skip the holiday and the weekend too (day 1 = Mon 12-28, day 2 = Tue 12-29; calendar days would say 12-25 and 12-26)',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-29') e where e.o_duty = 'scorecard' and e.o_week = '2026-12-21' and e.o_level = 'day1' and e.o_level_date = '2026-12-28' and e.o_due = '2026-12-24') = 6
  and (select count(*) from public.overseer_duty_engine(true, '2026-12-29') e where e.o_duty = 'scorecard' and e.o_week = '2026-12-21' and e.o_level = 'day2' and e.o_level_date = '2026-12-29') = 6);
select t.ok('week 12-28: Friday 2027-01-01 is New Year, due Thu 12-31', t.cnt('2026-12-31', 'would create', 'scorecard', 'reminder', '2026-12-28') = 6
  and t.cnt('2027-01-01', 'would create') = 0);
insert into public.holidays (holiday_date, name) values ('2026-12-14', 'Test Monday holiday');
select t.ok('Monday holiday, shift "next": the 12-14 walkthrough is due Tue 12-15, not 12-14',
  t.cnt('2026-12-14', 'would create', 'walkthrough', 'reminder') = 0 and t.cnt('2026-12-15', 'would create', 'walkthrough', 'reminder', '2026-12-14') = 6);
rollback;
begin;
insert into public.holidays (holiday_date, name) values ('2026-12-08', 'Test Tuesday holiday');
select t.ok('a holiday between due and late1: day 1 is the next WORK day (Wed 12-09), not Tue 12-08',
  t.cnt('2026-12-08', 'would create') = 0 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1', '2026-12-07') = 6
  and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2', '2026-12-07') = 0 and t.cnt('2026-12-10', 'would create', 'walkthrough', 'day2', '2026-12-07') = 6);
rollback;
begin;
select t.rule('rhythm.walkthrough', '{"weekday":1,"holiday_shift":"previous","late1":1,"late2":2}'::jsonb);
insert into public.holidays (holiday_date, name) values ('2026-12-14', 'Test Monday holiday');
select t.ok('same Monday holiday, shift read as "previous": due moves BACK to Fri 12-11',
  t.cnt('2026-12-11', 'would create', 'walkthrough', 'reminder', '2026-12-14') = 6 and t.cnt('2026-12-15', 'would create', 'walkthrough', 'reminder', '2026-12-14') = 0);
rollback;

\echo == 6. "submitted" suppresses (and only a real submission does)
begin;
insert into public.walkthrough (facility_id, week_start, status, is_practice) values
  ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'draft', false),        -- a draft does not count
  ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'cancelled', false),    -- cancelled does not count
  ('00000000-0000-0000-0000-00000000f003', '2026-12-07', 'submitted', true),     -- practice does not count
  ('00000000-0000-0000-0000-00000000f003', '2026-12-14', 'submitted', false),    -- another week does not count
  ('00000000-0000-0000-0000-00000000f002', '2026-12-07', 'draft', false);
select t.ok('draft, cancelled, practice-submitted and other-week rows do not suppress anything', t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 6);
insert into public.walkthrough (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'submitted', false);
select t.ok('a real submitted walkthrough at home 1 removes home 1 (Diana) only', t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 5
  and not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_home = '1'));
insert into public.walkthrough (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f002', '2026-12-07', 'submitted', false);
select t.ok('submission is per HOME: home 2 submitted removes both Diana and Kristine', t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 3);
select t.ok('late alerts are suppressed the same way', t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1', '2026-12-07') = 3 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2', '2026-12-07') = 3);
rollback;
begin;
insert into public.mar_check (facility_id, week_start, status, is_practice) values
  ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'draft', false), ('00000000-0000-0000-0000-00000000f003', '2026-12-07', 'submitted', true);
select t.ok('MAR check: draft and practice do not suppress', t.cnt('2026-12-09', 'would create', 'mar_check', 'reminder') = 6);
insert into public.mar_check (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'submitted', false);
select t.ok('MAR check: a real submission at home 1 removes it', t.cnt('2026-12-09', 'would create', 'mar_check', 'reminder') = 5);
rollback;
begin;
insert into public.scorecard (facility_id, kind, week_start, status, is_practice) values
  ('00000000-0000-0000-0000-00000000f001', 'resident', '2026-12-14', 'submitted', false),
  ('00000000-0000-0000-0000-00000000f001', 'facility', '2026-12-14', 'submitted', false);
select t.ok('scorecard: two of three kinds submitted is NOT submitted', t.cnt('2026-12-18', 'would create', 'scorecard', 'reminder') = 6);
insert into public.scorecard (facility_id, kind, week_start, status, is_practice) values
  ('00000000-0000-0000-0000-00000000f001', 'resident', '2026-12-14', 'submitted', false),   -- a second resident row is not a third kind
  ('00000000-0000-0000-0000-00000000f001', 'staff', '2026-12-14', 'draft', false),
  ('00000000-0000-0000-0000-00000000f001', 'staff', '2026-12-14', 'submitted', true),
  ('00000000-0000-0000-0000-00000000f001', 'staff', '2026-12-14', 'cancelled', false);
select t.ok('scorecard: duplicate kind, draft, practice and cancelled staff rows still do not complete it', t.cnt('2026-12-18', 'would create', 'scorecard', 'reminder') = 6);
insert into public.scorecard (facility_id, kind, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001', 'staff', '2026-12-14', 'submitted', false);
select t.ok('scorecard: all three kinds submitted removes home 1', t.cnt('2026-12-18', 'would create', 'scorecard', 'reminder') = 5);
rollback;

\echo == 7. a real run: what is written
begin;
select t.on();
create temp table run1 as select * from public.overseer_duty_engine(false, '2026-12-07');
select t.ok('real run on 12-07 created 6 and nothing else', (select count(*) from run1 where o_action = 'created') = 6
  and (select count(*) from run1 where o_action like 'skipped: already%') = 0);
select t.ok('exactly 6 system_alert rows now exist', (select count(*) from public.system_alert) = 6);
select t.ok('every row: domain overseer_duty, type reminder, promotable FALSE, no task, not notified, open',
  (select bool_and(alert_domain = 'overseer_duty' and alert_type = 'overseer_duty_reminder' and promotable = false and task_id is null
                   and notified_at is null and resolved_at is null and source_entity_type = 'overseer_duty'
                   and triggered_by_action = 'overseer_duty_engine') from public.system_alert));
select t.ok('a reminder is addressed to the overseer (assigned_to_user_id), not to a role',
  (select bool_and(assigned_role is null and notify_roles is null and assigned_to_user_id ~ '^00000000-0000-0000-0000-0000000000a[1-4]$') from public.system_alert));
select t.ok('every row names its home (facility_id) and has a deterministic key',
  (select bool_and(facility_id is not null and context_key ~ '^overseer_duty:reminder:walkthrough:2026-12-07:[0-9a-f-]{36}:[0-9a-f-]{36}$') from public.system_alert));
select t.ok('title and text carry names, home and dates only',
  (select bool_and(title ~ '^Walkthrough due today - Home #\d+$'
                   and description ~ '^Your walkthrough for home #\d+ \(.+\) is due today, Monday, Dec 7\. It has not been submitted yet\.$') from public.system_alert));
select t.ok('the home name in the text has its "#N " prefix stripped',
  exists (select 1 from public.system_alert where description like 'Your walkthrough for home #1 (Alder House)%'));
create temp table run2 as select * from public.overseer_duty_engine(false, '2026-12-07');
select t.ok('REPLAY writes nothing: 0 created, 6 skipped, still 6 rows',
  (select count(*) from run2 where o_action = 'created') = 0 and (select count(*) from run2 where o_action = 'skipped: already created') = 6
  and (select count(*) from public.system_alert) = 6);
update public.system_alert set resolved_at = now(), resolved_by = 'someone' where id = (select id from public.system_alert order by context_key limit 1);
create temp table run3 as select * from public.overseer_duty_engine(false, '2026-12-07');
select t.ok('a key a person RESOLVED is never recreated', (select count(*) from run3 where o_action = 'created') = 0 and (select count(*) from public.system_alert) = 6);
rollback;

begin;
select t.on();
select count(*) from public.overseer_duty_engine(false, '2026-12-07');
select count(*) from public.overseer_duty_engine(false, '2026-12-08');
select t.ok('day 1 rows: addressed to the role, not to a person, severity warning',
  (select bool_and(assigned_role = 'compliance_manager' and notify_roles = array['compliance_manager'] and assigned_to_user_id is null
                   and severity = 'warning' and promotable = false and task_id is null)
     from public.system_alert where alert_type = 'overseer_duty_late_day1'));
select t.ok('day 1: 6 rows, one per overseer and home (not multiplied per Team Lead)',
  (select count(*) from public.system_alert where alert_type = 'overseer_duty_late_day1') = 6);
select t.ok('day 1 text names the overseer, home and due date, and who it was sent to',
  (select bool_and(title ~ '^Walkthrough not submitted, day 1 late - Home #\d+ \(\w+ Overseer\)$'
                   and description ~ '^\w+ Overseer has not submitted the walkthrough for home #\d+ \(.+\)\. It was due Monday, Dec 7\. This is the day 1 late alert, sent to the Team Lead\.$')
     from public.system_alert where alert_type = 'overseer_duty_late_day1'));
select count(*) from public.overseer_duty_engine(false, '2026-12-09');
select t.ok('day 2 rows: addressed to home_director with its label',
  (select count(*) = 6 and bool_and(assigned_role = 'home_director' and notify_roles = array['home_director'] and severity = 'warning'
                                     and description like '%This is the day 2 late alert, sent to the Home Director.')
     from public.system_alert where alert_type = 'overseer_duty_late_day2'));
select t.ok('no alert text carries a reason, an answer or a note',
  not exists (select 1 from public.system_alert where title || ' ' || description ~* '(reason|answer|because|note:)'));
select t.ok('no alert row is a task or an email candidate (task_id null, notified_at null, promotable false)',
  (select bool_and(task_id is null and notified_at is null and promotable = false) from public.system_alert));
rollback;

\echo == 8. closes its own alerts when the duty is submitted; touches nothing else
begin;
select t.on();
select count(*) from public.overseer_duty_engine(false, '2026-12-07');
insert into public.system_alert (alert_type, alert_domain, triggered_by_action, context_key, title, description, source_entity_id, promotable) values
  ('overseer_duty_reminder', 'overseer_duty', 'manual', 'decoy:a', 'a', 'a', 'walkthrough|2026-12-07|00000000-0000-0000-0000-00000000f001', false),        -- same type, human-made
  ('overseer_duty_reminder', 'something_else', 'overseer_duty_engine', 'decoy:b', 'b', 'b', 'walkthrough|2026-12-07|00000000-0000-0000-0000-00000000f001', false), -- other domain
  ('overseer_duty_reminder', 'overseer_duty', 'overseer_duty_engine', 'decoy:c', 'c', 'c', 'garbage', false),                                                    -- malformed source
  ('overseer_duty_reminder', 'overseer_duty', 'overseer_duty_engine', 'decoy:d', 'd', 'd', 'walkthrough|not-a-date|00000000-0000-0000-0000-00000000f001', false),
  ('task_assigned', 'overseer_duty', 'overseer_duty_engine', 'decoy:e', 'e', 'e', 'walkthrough|2026-12-07|00000000-0000-0000-0000-00000000f001', true);        -- other type
insert into public.walkthrough (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'submitted', false);
select t.ok('dry run on 12-08 says it would resolve exactly 1 (Diana, home 1)', t.cnt('2026-12-08', 'would resolve: submitted') = 1);
select t.ok('a dry run resolves nothing', (select count(*) from public.system_alert where resolved_at is not null) = 0);
create temp table r8 as select * from public.overseer_duty_engine(false, '2026-12-08');
select t.ok('real run on 12-08 resolved exactly the engine-made alert of home 1 (and did not crash on the malformed decoys)',
  (select count(*) from r8 where o_action = 'resolved: submitted') = 1
  and (select count(*) from public.system_alert where resolved_at is not null and resolved_by = 'overseer_duty_engine'
         and resolved_notes = 'The duty was submitted.' and context_key like 'overseer_duty:reminder:walkthrough:2026-12-07:%00000000-0000-0000-0000-00000000f001:%') = 1);
select t.ok('the five decoys (human-made, other domain, malformed, other type) were left open',
  (select count(*) from public.system_alert where context_key like 'decoy:%' and resolved_at is null) = 5);
select t.ok('the five other reminders are still open', (select count(*) from public.system_alert where context_key like 'overseer_duty:reminder:%' and resolved_at is null) = 5);
create temp table r8b as select * from public.overseer_duty_engine(false, '2026-12-08');
select t.ok('after resolving, a replay creates nothing and resolves nothing more',
  (select count(*) from r8b where o_action in ('created', 'resolved: submitted')) = 0);
rollback;

\echo == 9. weekends, holidays
begin;
select t.on();
select t.ok('Saturday 12-12: one row, nothing written, even on a real run',
  (select count(*) from public.overseer_duty_engine(false, '2026-12-12')) = 1 and (select count(*) from public.system_alert) = 0
  and t.cnt('2026-12-12', 'not a work day: nothing to do') = 1);
select t.ok('Sunday 12-13 and Christmas 12-25 likewise', t.cnt('2026-12-13', 'not a work day: nothing to do') = 1 and t.cnt('2026-12-25', 'not a work day: nothing to do') = 1);
rollback;

\echo == 10. who hears: late_alert is READ, and a bad one is a warning, never a crash
begin;
select t.on();
select t.rule('late_alert', '{"day1_role":"home_director","day1_label":"Team Lead","day1_scope":"all","day2_role":"home_director","day2_label":"Home Director","day2_scope":"all"}'::jsonb);
select t.ok('day 1 is not hard-coded: change day1_role to home_director and the recipient follows',
  t.cnt('2026-12-08', 'would create', 'walkthrough', 'day1') = 6
  and (select bool_and(o_recipient = 'Team Lead (home_director)') from public.overseer_duty_engine(true, '2026-12-08') where o_level = 'day1'));
select t.rule('late_alert', '{"day1_role":"compliance_manager","day1_label":"Leads","day1_scope":"all","day2_role":"home_director","day2_label":"Directors","day2_scope":"all"}'::jsonb);
select t.ok('labels are read too', (select bool_and(o_recipient = 'Leads (compliance_manager)') from public.overseer_duty_engine(true, '2026-12-08') where o_level = 'day1')
  and (select bool_and(o_recipient = 'Directors (home_director)') from public.overseer_duty_engine(true, '2026-12-09') where o_level = 'day2'));
select t.rule('late_alert', '{"day1_role":"compliance_manager","day1_label":"Team Lead","day1_scope":"mine","day2_role":"home_director","day2_label":"Home Director","day2_scope":"all"}'::jsonb);
select t.ok('day 1 scope other than "all": warning, no day 1 rows, day 2 still works',
  t.cnt('2026-12-09', 'warning: late_alert day 1 role or scope is not usable, no day 1 alerts') = 1
  and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1') = 0 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2') = 6);
select t.rule('late_alert', '{"day1_role":"compliance_manager","day1_label":"Team Lead","day1_scope":"all","day2_role":"home_director","day2_label":"Home Director","day2_scope":"someone"}'::jsonb);
select t.ok('day 2 scope other than "all": warning, no day 2 rows, day 1 still works',
  t.cnt('2026-12-09', 'warning: late_alert day 2 role or scope is not usable, no day 2 alerts') = 1
  and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2') = 0 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1') = 6);
delete from public.overseer_rule where key = 'late_alert';
select t.ok('late_alert missing: two warnings, no late alerts, reminders still work',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-09') where o_action like 'warning: late_alert%') = 2
  and t.cnt('2026-12-09', 'would create', 'mar_check', 'reminder') = 6 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1') = 0);
select t.rule('late_alert', '"nonsense"'::jsonb);
select t.ok('late_alert not an object: warnings, no crash', (select count(*) from public.overseer_duty_engine(true, '2026-12-09') where o_action like 'warning: late_alert%') = 2);
select t.rule('late_alert', '[1,2]'::jsonb);
select t.ok('late_alert an array: warnings, no crash', (select count(*) from public.overseer_duty_engine(true, '2026-12-09') where o_action like 'warning: late_alert%') = 2);
rollback;
begin;
update public.user_profile set is_active = false where id in ('00000000-0000-0000-0000-0000000000b1');
select t.ok('one of two Team Leads inactive: day 1 still goes out (the other holds the role)', t.cnt('2026-12-08', 'would create', 'walkthrough', 'day1') = 6);
update public.user_profile set is_active = false where id in ('00000000-0000-0000-0000-0000000000b2');
select t.ok('NO active Team Lead: a warning naming the role, and no day 1 rows',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-08') where o_action = 'warning: nobody active holds the day 1 role (compliance_manager), no day 1 alerts') = 1
  and t.cnt('2026-12-08', 'would create', 'walkthrough', 'day1') = 0);
delete from public.functional_assignment where user_email = 'una@example.test';
select t.ok('NO Home Director: a warning naming the role, and no day 2 rows',
  (select count(*) from public.overseer_duty_engine(true, '2026-12-09') where o_action = 'warning: nobody active holds the day 2 role (home_director), no day 2 alerts') = 1
  and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2') = 0);
rollback;
begin;
select t.ok('a role stored under its legacy spelling (care_home_director) counts as home_director',
  (select count(*) from public.functional_assignment where assigned_role = 'care_home_director') = 1 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2') = 6);
rollback;

\echo == 11. every rhythm and start-week rule is READ
begin;
select t.rule('rhythm.walkthrough', '{"weekday":2,"holiday_shift":"next","late1":1,"late2":2}'::jsonb);
select t.ok('walkthrough weekday 2: due Tuesday 12-08, not Monday', t.cnt('2026-12-07', 'would create', 'walkthrough', 'reminder') = 0
  and t.cnt('2026-12-08', 'would create', 'walkthrough', 'reminder', '2026-12-07') = 6);
select t.rule('rhythm.walkthrough', '{"weekday":1,"holiday_shift":"next","late1":2,"late2":3}'::jsonb);
select t.ok('late1 2 / late2 3: day 1 on 12-09 (not 12-08), day 2 on 12-10',
  t.cnt('2026-12-08', 'would create', 'walkthrough', 'day1') = 0 and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day1', '2026-12-07') = 6
  and t.cnt('2026-12-09', 'would create', 'walkthrough', 'day2') = 0 and t.cnt('2026-12-10', 'would create', 'walkthrough', 'day2', '2026-12-07') = 6);
select t.rule('rhythm.mar_check', '{"weekday":5,"window_start_weekday":2,"holiday_shift":"next","late1":1,"late2":2}'::jsonb);
select t.ok('MAR weekday 5: reminder on Fri 12-11, none on Wed 12-09', t.cnt('2026-12-09', 'would create', 'mar_check') = 0 and t.cnt('2026-12-11', 'would create', 'mar_check', 'reminder') = 6);
select t.rule('rhythm.scorecard', '{"weekday":3,"holiday_shift":"previous","late1":1,"late2":2}'::jsonb);
select t.ok('scorecard weekday 3 (week 12-14 -> Wed 12-16) reminds on 12-16', t.cnt('2026-12-16', 'would create', 'scorecard', 'reminder', '2026-12-14') = 6);
rollback;

\echo == 12. malformed or missing rules: a warning for THAT duty, never a crash, the others carry on
begin;
do $$
declare
  c record; orig jsonb; ok boolean; other_ok boolean; raised boolean;
begin
  for c in select * from (values
    ('rhythm.scorecard',            '{"weekday":9,"holiday_shift":"previous","late1":1,"late2":2}', 'scorecard',   'weekday above 7'),
    ('rhythm.scorecard',            '{"weekday":0,"holiday_shift":"previous","late1":1,"late2":2}', 'scorecard',   'weekday 0'),
    ('rhythm.scorecard',            '{"weekday":"5","holiday_shift":"previous","late1":1,"late2":2}', 'scorecard', 'weekday as text'),
    ('rhythm.scorecard',            '{"weekday":2.5,"holiday_shift":"previous","late1":1,"late2":2}', 'scorecard', 'weekday fractional'),
    ('rhythm.scorecard',            '{"weekday":5,"holiday_shift":"sideways","late1":1,"late2":2}', 'scorecard',  'unknown holiday shift'),
    ('rhythm.scorecard',            '{"weekday":5,"late1":1,"late2":2}', 'scorecard',                               'holiday shift missing'),
    ('rhythm.scorecard',            '{"weekday":5,"holiday_shift":"previous","late1":3,"late2":2}', 'scorecard',  'late1 after late2'),
    ('rhythm.scorecard',            '{"weekday":5,"holiday_shift":"previous","late1":0,"late2":2}', 'scorecard',  'late1 zero'),
    ('rhythm.scorecard',            '{"weekday":5,"holiday_shift":"previous","late1":1.5,"late2":2}', 'scorecard','late1 fractional'),
    ('rhythm.scorecard',            '{"weekday":5,"holiday_shift":"previous","late1":1,"late2":99}', 'scorecard', 'late2 absurd'),
    ('rhythm.scorecard',            '[5,1,2]', 'scorecard',                                                          'rule is an array'),
    ('rhythm.scorecard',            '"friday"', 'scorecard',                                                         'rule is a string'),
    ('rhythm.mar_check',            '{"holiday_shift":"next","late1":1,"late2":2}', 'mar_check',                     'weekday missing'),
    ('late_flags_start_week',       '"tomorrow"', 'scorecard',                                                       'start week not a date'),
    ('late_flags_start_week',       '5', 'scorecard',                                                                'start week a number'),
    ('late_flags_start_week',       '"2026-13-45"', 'scorecard',                                                     'start week impossible date'),
    ('walkthrough_late_start_week', '"nope"', 'walkthrough',                                                         'walkthrough start week not a date')
  ) as v(k, val, duty, why)
  loop
    select value into orig from public.overseer_rule where key = c.k;
    update public.overseer_rule set value = c.val::jsonb where key = c.k;
    raised := false;
    begin
      ok := exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action like 'warning:%' and e.o_duty = c.duty);
      ok := ok and not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create' and e.o_duty = c.duty);
      other_ok := case when c.duty = 'walkthrough' then true
                       else (select count(*) from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create' and e.o_duty = 'walkthrough') = 6 end;
    exception when others then raised := true; ok := false; other_ok := false;
    end;
    perform t.ok('bad rule (' || c.why || '): a warning for ' || c.duty || ', nothing created for it, no crash', ok and not raised);
    perform t.ok('bad rule (' || c.why || '): the other duties still produce rows', other_ok);
    update public.overseer_rule set value = orig where key = c.k;
  end loop;
  -- missing rows
  for c in select * from (values ('rhythm.walkthrough','walkthrough'), ('rhythm.mar_check','mar_check'), ('rhythm.scorecard','scorecard'),
                                   ('walkthrough_late_start_week','walkthrough'), ('mar_check_first_week','mar_check'), ('late_flags_start_week','scorecard')) v(k, duty)
  loop
    select value into orig from public.overseer_rule where key = c.k;
    delete from public.overseer_rule where key = c.k;
    raised := false;
    begin
      ok := exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action like 'warning:%' and e.o_duty = c.duty);
      ok := ok and not exists (select 1 from public.overseer_duty_engine(true, '2026-12-07') e where e.o_action = 'would create' and e.o_duty = c.duty);
    exception when others then raised := true; ok := false;
    end;
    perform t.ok('missing rule ' || c.k || ': a warning for ' || c.duty || ', nothing created for it, no crash', ok and not raised);
    insert into public.overseer_rule (key, value) values (c.k, orig);
  end loop;
end $$;
rollback;

\echo == 13. exclusions are real (each one removed makes the row appear, so the checks above are not vacuous)
begin;
update public.user_profile set exclude_from_task_assignment = false where id = '00000000-0000-0000-0000-0000000000a7';
select t.ok('clearing exclude_from_task_assignment brings Skip back (home 3)', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Skip Overseer@3%');
update public.user_profile set is_active = true where id = '00000000-0000-0000-0000-0000000000a6';
select t.ok('re-activating Gone brings Gone back (home 2)', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Gone Overseer@2%');
update public.facility set home_number = '6' where id = '00000000-0000-0000-0000-00000000f005';
select t.ok('home 5 renumbered to 6 appears for Diana', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Diana Overseer@6%');
update public.facility set name = '#9 Garden Home' where id = '00000000-0000-0000-0000-00000000f009';
select t.ok('the practice home renamed appears for Diana', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Diana Overseer@9%');
update public.facility set name = '#9 pRaCtIcE annex' where id = '00000000-0000-0000-0000-00000000f009';
select t.ok('"practice" is matched in any letter case, anywhere in the name', t.who('2026-12-07', 'walkthrough', 'reminder') not like '%Diana Overseer@9%');
update public.facility set status = 'active' where id = '00000000-0000-0000-0000-00000000f0bb';
select t.ok('an inactive home reactivated appears for Kristine (home 20)', t.who('2026-12-07', 'walkthrough', 'reminder') like '%Kristine Overseer@20%');
rollback;
begin;
select t.ok('the test login: its hash is the constant in the migration (the address is passed at run time, never stored)',
  md5(lower(btrim(:'test_email'))) = '445ec7f70855f15de1b5cd70e889e21e');
select t.ok('the test login is excluded (it holds home 1 and an overseer role)', t.who('2026-12-07', 'walkthrough', 'reminder') not like '%Test Overseer%');
update public.user_profile set email = upper(email) where id = '00000000-0000-0000-0000-0000000000a5';
update public.functional_assignment set user_email = upper(user_email) where lower(user_email) = lower(:'test_email');
select t.ok('the test login stays excluded in upper case', t.who('2026-12-07', 'walkthrough', 'reminder') not like '%Test Overseer%');
update public.user_profile set email = 'someone.else@example.test' where id = '00000000-0000-0000-0000-0000000000a5';
update public.functional_assignment set user_email = 'someone.else@example.test' where lower(user_email) = lower(:'test_email');
select t.ok('with any OTHER address the same person IS listed at home 1 (so the exclusion above is what hides her)',
  t.who('2026-12-07', 'walkthrough', 'reminder') like '%Test Overseer@1%');
rollback;

\echo == 14. the sign-in claim is borrowed and put back
begin;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111"}', true);
select count(*) from public.overseer_duty_engine(true, '2026-12-07');
select t.ok('the callers sign-in claim is restored exactly after the engine runs',
  current_setting('request.jwt.claim.sub', true) = '11111111-1111-1111-1111-111111111111'
  and current_setting('request.jwt.claims', true) = '{"sub":"11111111-1111-1111-1111-111111111111"}'
  and auth.uid() = '11111111-1111-1111-1111-111111111111');
rollback;
begin;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
select count(*) from public.overseer_duty_engine(true, '2026-12-07');
select t.ok('with no sign-in at all (the cron case) auth.uid() is still null afterwards', auth.uid() is null);
rollback;

\echo == 15. nothing but system_alert changes (money tables counted and hashed, every other table hashed)
begin;
select t.on();
insert into public.walkthrough (facility_id, week_start, status, is_practice) values
  ('00000000-0000-0000-0000-00000000f001', '2026-12-07', 'draft', false), ('00000000-0000-0000-0000-00000000f002', '2026-12-14', 'submitted', false);
insert into public.walkthrough_answer (walkthrough_id, status, note) select id, 'met', 'SECRET-ANSWER-TEXT' from public.walkthrough limit 1;
insert into public.mar_check (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f003', '2026-12-14', 'draft', false);
insert into public.scorecard (facility_id, kind, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f003', 'resident', '2026-12-14', 'draft', false);
create temp table h as select
  t.hash_of(array['accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case',
                  'collection_effort','intercompany_transfer','check_register','contractor_payment','billing_audit_log','payment_allocation']) as money,
  t.hash_of(t.all_but(array['system_alert'])) as everything_else;
create temp table r15 (n integer);
do $$
declare d date; n integer;
begin
  for d in select g::date from generate_series(date '2026-12-01', date '2027-01-15', interval '1 day') g loop
    select count(*) into n from public.overseer_duty_engine(false, d) where o_action = 'created';
    insert into r15 values (n);
  end loop;
end $$;
select t.ok('a real run over 46 days created alerts (the test is not vacuous)', (select sum(n) from r15) > 100);
select t.ok('the money tables are byte-identical (count + hash) after those runs',
  (select money from h) = t.hash_of(array['accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case',
                  'collection_effort','intercompany_transfer','check_register','contractor_payment','billing_audit_log','payment_allocation']));
select t.ok('every other table except system_alert is byte-identical too',
  (select everything_else from h) = t.hash_of(t.all_but(array['system_alert'])));
create temp table r15b (n integer);
do $$
declare d date; n integer;
begin
  for d in select g::date from generate_series(date '2026-12-01', date '2027-01-15', interval '1 day') g loop
    select count(*) into n from public.overseer_duty_engine(false, d) where o_action = 'created';
    insert into r15b values (n);
  end loop;
end $$;
select t.ok('a full second pass over the same 46 days creates nothing (replay-safe)', (select sum(n) from r15b) = 0);
select t.ok('no alert row was ever promotable, task-linked or notified',
  (select bool_and(promotable = false and task_id is null and notified_at is null) from public.system_alert));
select t.ok('every alert is one of the three engine types in the overseer_duty domain',
  (select bool_and(alert_domain = 'overseer_duty' and alert_type in ('overseer_duty_reminder', 'overseer_duty_late_day1', 'overseer_duty_late_day2')) from public.system_alert));
select t.ok('an answer text in the duty tables never reaches an alert',
  not exists (select 1 from public.system_alert where title || ' ' || description like '%SECRET-ANSWER-TEXT%'));
select t.ok('no alert for the test login, an inactive or an excluded overseer, or an excluded home',
  not exists (select 1 from public.system_alert a where a.assigned_to_user_id in ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000a7')
              or a.facility_id in ('00000000-0000-0000-0000-00000000f005', '00000000-0000-0000-0000-00000000f009', '00000000-0000-0000-0000-00000000f0aa',
                                    '00000000-0000-0000-0000-00000000f0bb', '00000000-0000-0000-0000-00000000f0cc')
              or a.description like '%Test Overseer%' or a.description like '%Gone Overseer%' or a.description like '%Skip Overseer%'));
rollback;

\echo == 16. nobody signed in, anonymous or the service key can run any of it
do $$
declare
  f regprocedure; r text; ok boolean; n integer := 0;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and (p.proname like 'overseer\_\_duty\_%' or p.proname = 'overseer_duty_engine') loop
    n := n + 1;
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      perform t.ok('no EXECUTE for ' || r || ' on ' || f::text, not has_function_privilege(r, f, 'EXECUTE'));
    end loop;
    perform t.ok('no EXECUTE for PUBLIC on ' || f::text, not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                                                    where p.oid = f and a.grantee = 0 and a.privilege_type = 'EXECUTE'));
  end loop;
  perform t.ok('all 9 engine functions were checked', n = 9);
end $$;
begin;
do $$
declare r text; denied boolean; res boolean[] := '{}';
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    denied := false;
    begin
      execute format('set local role %I', r);
      perform * from public.overseer_duty_engine(true, '2026-12-07');
    exception when insufficient_privilege then denied := true;
    end;
    reset role;
    res := res || denied;
  end loop;
  perform t.ok('calling the engine AS anon is refused (42501)', res[1]);
  perform t.ok('calling the engine AS authenticated is refused (42501)', res[2]);
  perform t.ok('calling the engine AS service_role is refused (42501)', res[3]);
end $$;
do $$
declare denied boolean := false;
begin
  begin
    execute 'set local role authenticated';
    perform * from public.overseer_rule limit 1;
  exception when insufficient_privilege then denied := true;
  end;
  reset role;
  perform t.ok('a signed-in login still cannot read overseer_rule (the switch and the rules stay private)', denied);
end $$;
rollback;
select t.ok('every function is SECURITY DEFINER with a pinned search_path (except the pure case-expression helper)',
  (select bool_and(p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))
     from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname like 'overseer\_\_duty\_%' and p.proname <> 'overseer__duty_gate_key'));

\echo == 17. the scheduled job
select t.ok('job overseer-duty-engine-daily exists, is INACTIVE, ticks hourly',
  (select count(*) = 1 and bool_and(active = false) and bool_and(schedule = '0 * * * *') from cron.job where jobname = 'overseer-duty-engine-daily'));
select t.ok('the job reads the hour from overseer_rule late_alert_hour and converts to Pacific, no hour is typed in',
  (select command like '%late_alert_hour%' and command like '%America/Los_Angeles%' and command !~ '= *[0-9]+ *;?$' from cron.job where jobname = 'overseer-duty-engine-daily'));
begin;
select t.on();
do $$
declare cmd text; la_hour integer := extract(hour from (now() at time zone 'America/Los_Angeles'))::integer; n_other integer; n_same integer;
begin
  select rtrim(command, ';') into cmd from cron.job where jobname = 'overseer-duty-engine-daily';
  perform t.rule('late_alert_hour', to_jsonb((la_hour + 1) % 24));
  execute 'select count(*) from (' || cmd || ') q' into n_other;
  perform t.rule('late_alert_hour', to_jsonb(la_hour));
  execute 'select count(*) from (' || cmd || ') q' into n_same;
  perform t.ok('the job does nothing in any other Pacific hour than late_alert_hour', n_other = 0);
  perform t.ok('the job runs the engine in the Pacific hour of late_alert_hour', n_same >= 1);
end $$;
rollback;
