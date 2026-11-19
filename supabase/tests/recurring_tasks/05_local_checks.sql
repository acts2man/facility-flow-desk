-- Local checks for 20261119020205_recurring_tasks_management_screen.sql.
-- THROWAWAY CLUSTER ONLY — run by scripts/verify-recurring-tasks-management-sql.sh
-- after the fixture and the three migrations. Never run against live.
--
-- It pins THE SAME next-date lists that
-- supabase/tests/recurring_tasks/04_management_screen_rollback_test.sql pins on
-- live, so a mistake in those dates is caught here, before any live contact.
--
-- Two things differ from live, by design:
--   • pg_cron is not installed, so migration 1 does not register the job and
--     recurring_task_job_state() returns NO ROWS. That is the banner's third
--     state ("not registered"), which live cannot show — so it is tested here.
--   • The seeded templates' start_date is the day the migration ran. It is set
--     to 2026-11-16 below (live's seed date) so this file gives the same answer
--     whenever it is run.

\set ON_ERROR_STOP on
\pset pager off

-- ONE transaction for the whole file, like the live proof: set_config(..., true)
-- is transaction-local, and psql autocommits each statement otherwise, which
-- silently empties the simulated login between statements.
begin;

update public.recurring_task_template set start_date = '2026-11-16';

create temp table r (seq serial, test text, expected text, actual text);
-- The seat blocks below run as `authenticated` (SET LOCAL ROLE) and have to be
-- able to record their result, so the temp table and its sequence are granted.
grant select, insert on r to authenticated;
grant usage on sequence r_seq_seq to authenticated;

-- Become Nina (executive_director): the three functions refuse a caller with no
-- auth.uid(), the admin included.
do $$
begin
  perform set_config('test.nina',
    (select id::text from public.user_profile where email = 'ninaj1984@gmail.com'), true);
  perform set_config('test.esther',
    (select id::text from public.user_profile where email = 'tikotikocaesther@gmail.com'), true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.nina'), 'role', 'authenticated')::text, true);
end $$;

insert into r (test, expected, actual)
select 'L0 the fixture seats Nina as a manager', 'manager',
       case when public.can_manage_recurring_tasks() then 'manager' else 'NOT a manager' end;

create temp table nx as
select t.title,
       (select string_agg(nd.occurrence_date::text || '->' || nd.due_date::text, '; '
                          order by nd.occurrence_date)
          from public.recurring_task_next_dates(t.id, 5, '2026-11-19') nd) as dates,
       (select count(*) from public.recurring_task_next_dates(t.id, 5, '2026-11-19')) as n
  from public.recurring_task_template t;

insert into r (test, expected, actual)
select 'L1 16 templates seeded, all paused', '16 | 16',
       (select count(*)::text || ' | ' || count(*) filter (where is_paused)::text
          from public.recurring_task_template)
union all
select 'L2 every template returns exactly 5 next dates', '16 | 5 | 5',
       (select count(*)::text || ' | ' || min(n)::text || ' | ' || max(n)::text from nx)
union all
-- The same four pinned lists as proof 04 (N1-N4).
select 'L3 Caregiver payout prep',
       '2026-11-30->2026-12-02; 2026-12-14->2026-12-16; 2026-12-24->2026-12-29; '
       || '2027-01-11->2027-01-13; 2027-01-25->2027-01-27',
       (select dates from nx where title = 'Caregiver payout prep')
union all
select 'L4 Admin payout prep (5th)',
       '2026-12-01->2026-12-03; 2026-12-30->2027-01-04; 2027-02-02->2027-02-04; '
       || '2027-03-02->2027-03-04; 2027-03-31->2027-04-02',
       (select dates from nx where title = 'Admin payout prep (5th)')
union all
select 'L5 Admin payout prep (20th)',
       '2026-12-15->2026-12-17; 2027-01-15->2027-01-19; 2027-02-16->2027-02-18; '
       || '2027-03-16->2027-03-18; 2027-04-15->2027-04-19',
       (select dates from nx where title = 'Admin payout prep (20th)')
union all
select 'L6 Monthly deep clean',
       '2026-12-01->2026-12-08; 2027-01-04->2027-01-11; 2027-02-01->2027-02-08; '
       || '2027-03-01->2027-03-08; 2027-04-01->2027-04-08',
       (select dates from nx where title = 'Monthly deep clean')
union all
select 'L7 a daily template: next 5 work days (Thanksgiving skipped)',
       '2026-11-19->2026-11-19; 2026-11-20->2026-11-20; 2026-11-23->2026-11-23; '
       || '2026-11-24->2026-11-24; 2026-11-25->2026-11-25',
       (select dates from nx where title = 'Run and send time reports to the homes')
union all
select 'L8 Weekly insurance check (Mondays, due end of week)',
       '2026-11-23->2026-11-25; 2026-11-30->2026-12-04; 2026-12-07->2026-12-11; '
       || '2026-12-14->2026-12-18; 2026-12-21->2026-12-24',
       (select dates from nx where title = 'Weekly insurance check')
union all
select 'L9 every date: work day, >= p_from, due >= created', 'all ok',
       (select case when count(*) = 0 then 'all ok' else count(*)::text || ' broken' end
          from public.recurring_task_template t
         where exists (select 1 from public.recurring_task_next_dates(t.id, 5, '2026-11-19') nd
                        where not public.is_work_day(nd.occurrence_date)
                           or nd.occurrence_date < '2026-11-19'
                           or nd.due_date < nd.occurrence_date))
union all
select 'L10 next_dates agrees with the live preview path over the same window', 'no disagreement',
       (select case when count(*) = 0 then 'no disagreement' else count(*)::text || ' differ' end
          from (
            select t.title
              from public.recurring_task_template t
              join lateral (
                select array_agg(distinct p.occurrence_date order by p.occurrence_date) as prev
                  from public.preview_recurring_tasks('2026-11-19', 40, true) p
                 where p.template_title = t.title) pv on true
              join lateral (
                select array_agg(nd.occurrence_date order by nd.occurrence_date) as nxt
                  from public.recurring_task_next_dates(t.id, 5, '2026-11-19') nd) nx2 on true
             -- Compare the SAME number of dates from each side: the preview window
             -- holds up to 40 work days of occurrences, next_dates holds 5.
             -- Comparing all of one against five of the other just measures the
             -- window, not agreement.
             where coalesce(pv.prev[1:5], '{}') <> nx2.nxt[1:coalesce(array_length(pv.prev[1:5], 1), 0)]) d)
union all
select 'L11 p_count clamped 1..20, unknown id = no rows', '1 | 20 | 0',
       (select (select count(*) from public.recurring_task_next_dates(id, 0, '2026-11-19'))::text || ' | '
               || (select count(*) from public.recurring_task_next_dates(id, 99, '2026-11-19'))::text || ' | '
               || (select count(*) from public.recurring_task_next_dates(
                     '00000000-0000-4000-8000-000000000000', 5, '2026-11-19'))::text
          from public.recurring_task_template
         where title = 'Run and send time reports to the homes')
union all
-- pg_cron is absent here, so the job is NOT registered. This is the banner
-- state live cannot show.
select 'L13 with no pg_cron the job reader returns no rows (not "on")', '0',
       (select count(*)::text from public.recurring_task_job_state())
union all
select 'L14 the overview returns one row per template, no misses yet', '16 | 0',
       (select count(*)::text || ' | ' || coalesce(sum(misses_not_completed), 0)::text
          from public.recurring_task_overview(5))
union all
select 'L15 overview next_dates match recurring_task_next_dates exactly', 'every template agrees',
       (select case when count(*) = 0 then 'every template agrees' else count(*)::text || ' differ' end
          from public.recurring_task_overview(5) o
         where (select coalesce(string_agg(nd.occurrence_date::text, ';' order by nd.occurrence_date), '')
                  from public.recurring_task_next_dates(o.template_id, 5) nd)
            <> (select coalesce(string_agg(x->>'occurrence_date', ';'), '')
                  from jsonb_array_elements(o.next_dates) x))
union all
select 'L16 the three functions are stable, definer, search_path pinned', '3 | 3 | 3',
       (select count(*) filter (where provolatile = 's')::text || ' | '
               || count(*) filter (where prosecdef)::text || ' | '
               || count(*) filter (where array_to_string(coalesce(proconfig, '{}'), ',')
                                        like '%search_path=public, pg_temp%')::text
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('recurring_task_next_dates', 'recurring_task_job_state',
                             'recurring_task_overview'))
union all
select 'L17 authenticated may execute; anon and service_role may not', 't/f/f t/f/f t/f/f',
       (select string_agg(
                 left(has_function_privilege('authenticated', p.oid, 'execute')::text, 1) || '/'
                 || left(has_function_privilege('anon', p.oid, 'execute')::text, 1) || '/'
                 || left(has_function_privilege('service_role', p.oid, 'execute')::text, 1),
                 ' ' order by p.proname)
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('recurring_task_next_dates', 'recurring_task_job_state',
                             'recurring_task_overview'))
union all
select 'L18 generate_recurring_tasks stays out of reach of the browser', 'f/f/f',
       (select left(has_function_privilege('authenticated', p.oid, 'execute')::text, 1) || '/'
               || left(has_function_privilege('anon', p.oid, 'execute')::text, 1) || '/'
               || left(has_function_privilege('service_role', p.oid, 'execute')::text, 1)
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'generate_recurring_tasks');

-- An end_date stops the series. Done as its own block (it writes), and undone
-- straight afterwards so nothing below sees a changed template.
do $$
declare
  v_tpl uuid := (select id from public.recurring_task_template
                  where title = 'Run and send time reports to the homes');
  v_dates text;
begin
  update public.recurring_task_template set end_date = '2026-11-20' where id = v_tpl;
  select string_agg(nd.occurrence_date::text, '; ' order by nd.occurrence_date)
    into v_dates
    from public.recurring_task_next_dates(v_tpl, 5, '2026-11-19') nd;
  insert into r (test, expected, actual)
  values ('L12 an end_date stops the series', '2026-11-19; 2026-11-20', coalesce(v_dates, '(none)'));

  update public.recurring_task_template set end_date = null where id = v_tpl;
  select count(*)::text into v_dates
    from public.recurring_task_next_dates(v_tpl, 5, '2026-11-19');
  insert into r (test, expected, actual)
  values ('L12b clearing the end_date brings the series back', '5', v_dates);
end $$;

-- A caller with NO auth.uid() is refused too (the admin included).
do $$
declare v text; v_tpl uuid := (select id from public.recurring_task_template limit 1);
begin
  perform set_config('request.jwt.claims', '{}', true);
  begin
    perform * from public.recurring_task_overview(5);
    v := 'NOT REFUSED';
  exception when others then v := sqlstate;
  end;
  insert into r (test, expected, actual) values ('L19 no auth.uid() is refused', '42501', v);
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.nina'), 'role', 'authenticated')::text, true);
end $$;

-- A real non-manager seat (office_manager — owner-tier elsewhere in this app).
do $$
declare v text; v_tpl uuid := (select id from public.recurring_task_template limit 1);
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.esther'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    begin
      perform * from public.recurring_task_next_dates(v_tpl, 5, '2026-11-19');
      v := 'NOT REFUSED';
    exception when others then v := sqlstate;
    end;
    insert into r (test, expected, actual) values ('L20 office_manager refused next_dates', '42501', v);

    begin
      perform * from public.recurring_task_job_state();
      v := 'NOT REFUSED';
    exception when others then v := sqlstate;
    end;
    insert into r (test, expected, actual) values ('L21 office_manager refused job_state', '42501', v);

    begin
      perform * from public.recurring_task_overview(5);
      v := 'NOT REFUSED';
    exception when others then v := sqlstate;
    end;
    insert into r (test, expected, actual) values ('L22 office_manager refused overview', '42501', v);

    insert into r (test, expected, actual)
    select 'L23 office_manager sees 0 templates and 0 miss rows (RLS)', '0 | 0',
           (select count(*)::text from public.recurring_task_template) || ' | '
           || (select count(*)::text from public.recurring_task_missed);
  exception when others then
    insert into r (test, expected, actual)
    values ('L20-L23 block', 'ran', 'BLOCK FAILED: ' || sqlstate || ' ' || sqlerrm);
  end;
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.nina'), 'role', 'authenticated')::text, true);
end $$;

-- Miss counting (admin writes; this cluster is thrown away anyway).
do $$
declare v_tpl uuid := (select id from public.recurring_task_template where title = 'Monthly deep clean');
begin
  insert into public.recurring_task_miss (template_id, task_date, kind, assignee_names)
  values (v_tpl, (now() at time zone 'America/Los_Angeles')::date - 1, 'not_completed', array['Test']),
         (v_tpl, (now() at time zone 'America/Los_Angeles')::date - 200, 'not_completed', array['Test']),
         (v_tpl, (now() at time zone 'America/Los_Angeles')::date - 2, 'skipped_day', array[]::text[]),
         (v_tpl, (now() at time zone 'America/Los_Angeles')::date - 3, 'merged_holiday', array[]::text[]);
end $$;

insert into r (test, expected, actual)
select 'L24 the overview counts not_completed only, with a 90-day window', 'all:2 90d:1 info:2',
       (select 'all:' || misses_not_completed::text || ' 90d:' || misses_not_completed_90d::text
               || ' info:' || misses_info::text
          from public.recurring_task_overview(5) o
          join public.recurring_task_template t on t.id = o.template_id
         where t.title = 'Monthly deep clean')
union all
select 'L25 another template''s counts are untouched', '0',
       (select coalesce(sum(misses_not_completed), 0)::text
          from public.recurring_task_overview(5) o
          join public.recurring_task_template t on t.id = o.template_id
         where t.title <> 'Monthly deep clean');

-- ── report ──────────────────────────────────────────────────────────────────
create function pg_temp.verdict(p_expected text, p_actual text) returns text language sql immutable as $f$
  select case
    when p_expected ~ '^[0-9]{5}' then
      case when left(p_actual, 5) = left(p_expected, 5) then 'PASS' else 'FAIL' end
    else case when btrim(coalesce(p_actual, '')) = btrim(coalesce(p_expected, '')) then 'PASS' else 'FAIL' end
  end;
$f$;

do $$
declare rec record; v_pass int; v_fail int;
begin
  for rec in select seq, test, expected, actual, pg_temp.verdict(expected, actual) as v from r order by seq loop
    raise notice '% % % | %', lpad(rec.seq::text, 3), rec.v, rpad(left(rec.test, 58), 58),
                 left(coalesce(rec.actual, '(null)'), 70);
    if rec.v = 'FAIL' then
      raise notice '        expected: %', rec.expected;
    end if;
  end loop;
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL')
    into v_pass, v_fail from r;
  raise notice '----- % passed, % failed -----', v_pass, v_fail;
  if v_fail > 0 then
    raise exception 'local checks failed: % of %', v_fail, v_pass + v_fail;
  end if;
end $$;

rollback;
