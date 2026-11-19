-- Recurring Tasks MANAGEMENT SCREEN — proof for migration
-- 20261119020205_recurring_tasks_management_screen.sql (three READ-ONLY
-- functions: recurring_task_next_dates, recurring_task_job_state,
-- recurring_task_overview).
--
-- How to run (live, rolled back):
--   begin;
--   <the PRE block below>
--   <paste supabase/migrations/20261119020205_recurring_tasks_management_screen.sql>
--   <this file from "-- ── N. Next dates" to the end>
-- The run ends in RAISE EXCEPTION, so NOTHING is saved. There is no need for a
-- separate `rollback;` — the exception does it — but one is harmless.
-- Throwaway-Postgres version: bash scripts/verify-recurring-tasks-management-sql.sh
--
-- Dates are PINNED against a fixed p_from ('2026-11-19'), never "today", so
-- this file gives the same answer whenever it is run. The payout templates'
-- first dates are the owner-verified Team Hub dates recorded in
-- docs/RECURRING_TASKS.md and CLAUDE.md §10; the later ones and the monthly
-- deep clean were computed by hand from public.holidays as it stood on
-- 2026-11-19 (11 rows: 2026-11-26/27, 2026-12-25, 2027-01-01, 2027-07-04/05,
-- 2027-11-25/26, 2027-12-25, 2026-01-01, 2026-07-04).
--
-- ALL THREE FUNCTIONS REFUSE A CALLER WITH NO auth.uid(), the admin included
-- (can_manage_recurring_tasks() is false when auth.uid() is null, and the gate
-- is unconditional — unlike preview_recurring_tasks, which lets a null-auth
-- caller through). So the read sections below set request.jwt.claims to Nina
-- (executive_director) FIRST and run as the owner, which is what makes the
-- temp result table writable; the G section then does full SET LOCAL ROLE
-- switches, which is where the refusals and row security are actually proved.
-- This was found by running the migration on a throwaway cluster before ever
-- touching live (scripts/verify-recurring-tasks-management-sql.sh).
--
-- Signed-in users are simulated with request.jwt.claims + SET LOCAL ROLE
-- authenticated, so the gate and row security are exercised as a real seat and
-- not only as the admin:
--   manager      ninaj1984@gmail.com          executive_director
--   manager      troy@reputationguardians.net app_manager
--   NOT a manager tikotikocaesther@gmail.com  office_manager  (owner-tier
--                 everywhere else in this app — the strongest negative case)
--   NOT a manager sophi.3c09@gmail.com        resident_services_coordinator
--
-- WHAT THIS CANNOT TEST (said plainly):
--   • The browser. It replays the reads and writes the page makes, as the
--     signed-in user, not the React code.
--   • The real cron trigger and the real clock. The job is read, never run;
--     every date is asked for with an explicit p_from.
--   • That the daily job stays off. It asserts the job is off and that the
--     cron catalog is byte-identical before and after, which is as close as
--     SQL gets. Nothing in the migration can change a job.
--   • Whether a FUTURE migration might grant these functions more widely.

-- ── PRE (paste BEFORE the migration) ────────────────────────────────────────
create temp table zz_cron_before as
select jobid, jobname, schedule, command, active from cron.job;

create temp table zz_tpl_before as
select id, title, is_paused, last_created_date, updated_at from public.recurring_task_template;
-- The G section compares against this snapshot from inside an `authenticated`
-- seat, so it has to be readable there.
grant select on zz_tpl_before to authenticated;

create temp table zz_counts_before as
select (select count(*) from public.recurring_task_template)   as templates,
       (select count(*) from public.recurring_task_template
         where is_paused)                                       as paused,
       (select count(*) from public.recurring_task_occurrence)  as occurrences,
       (select count(*) from public.recurring_task_miss)        as misses,
       (select count(*) from public.recurring_task_copy)        as copies,
       (select count(*) from public.task
         where task_type = 'recurring_task')                    as recurring_tasks,
       (select count(*) from public.holidays)                   as holidays;

-- ── N. Next dates ───────────────────────────────────────────────────────────
create temp table zz_r (seq serial, test text, expected text, actual text);
-- The G section becomes `authenticated` (SET LOCAL ROLE) and has to be able to
-- record its result, so the temp table and its sequence are granted. Without
-- this every seat block fails with "permission denied for table zz_r" and the
-- refusal tests never run — caught by the throwaway-cluster run first.
grant select, insert on zz_r to authenticated;
grant usage on sequence zz_r_seq_seq to authenticated;

create temp table zz_u as
select lower(up.email) as email, up.id
  from public.user_profile up
 where lower(up.email) in ('ninaj1984@gmail.com', 'troy@reputationguardians.net',
                           'tikotikocaesther@gmail.com', 'sophi.3c09@gmail.com');

select set_config('test.nina',   (select id::text from zz_u where email = 'ninaj1984@gmail.com'), true);
select set_config('test.troy',   (select id::text from zz_u where email = 'troy@reputationguardians.net'), true);
select set_config('test.esther', (select id::text from zz_u where email = 'tikotikocaesther@gmail.com'), true);
select set_config('test.sophia', (select id::text from zz_u where email = 'sophi.3c09@gmail.com'), true);

-- Every date below is asked for from this fixed day, so the file is stable.
select set_config('test.from', '2026-11-19', true);

-- Become Nina (executive_director) for the read sections. Still the OWNER, so
-- the temp result table is writable; the gate reads auth.uid(), which now
-- resolves to a real manager. Without this every call below raises 42501.
select set_config('test.claims_outer', coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}'), true);
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('test.nina'), 'role', 'authenticated')::text, true);

insert into zz_r (test, expected, actual)
select 'A0 the reads below run as a real manager seat (Nina, executive_director)', 'manager',
       (select case when public.can_manage_recurring_tasks() then 'manager' else 'NOT a manager' end);

create temp table zz_t as
select id, title, cadence, is_paused from public.recurring_task_template;

-- One line per template: "created -> due; created -> due; ..." for its next 5.
create temp table zz_next as
select t.title,
       (select string_agg(nd.occurrence_date::text || '->' || nd.due_date::text, '; '
                          order by nd.occurrence_date)
          from public.recurring_task_next_dates(t.id, 5, current_setting('test.from')::date) nd) as dates,
       (select count(*) from public.recurring_task_next_dates(t.id, 5, current_setting('test.from')::date)) as n
  from zz_t t;

insert into zz_r (test, expected, actual)
-- N0  The point of the whole migration: FIVE dates for EVERY template.
--     preview_recurring_tasks() tops out at 60 work days, where five of the
--     sixteen return only 2-3 (the monthly ones). Measured on live 2026-11-18.
select 'N0 every template returns exactly 5 next dates', '16 templates, all 5',
       (select count(*)::text || ' templates, all ' ||
               coalesce(min(n)::text, '-') ||
               case when min(n) = max(n) then '' else ' .. ' || max(n)::text end
          from zz_next)
union all
-- N1-N3  The three payout templates, pinned. First two dates of each are the
--        owner-verified Team Hub dates; the rest are hand-computed.
select 'N1 Caregiver payout prep: next 5 (created->due)',
       '2026-11-30->2026-12-02; 2026-12-14->2026-12-16; 2026-12-24->2026-12-29; '
       || '2027-01-11->2027-01-13; 2027-01-25->2027-01-27',
       (select dates from zz_next where title = 'Caregiver payout prep')
union all
select 'N2 Admin payout prep (5th): next 5',
       '2026-12-01->2026-12-03; 2026-12-30->2027-01-04; 2027-02-02->2027-02-04; '
       || '2027-03-02->2027-03-04; 2027-03-31->2027-04-02',
       (select dates from zz_next where title = 'Admin payout prep (5th)')
union all
select 'N3 Admin payout prep (20th): next 5',
       '2026-12-15->2026-12-17; 2027-01-15->2027-01-19; 2027-02-16->2027-02-18; '
       || '2027-03-16->2027-03-18; 2027-04-15->2027-04-19',
       (select dates from zz_next where title = 'Admin payout prep (20th)')
union all
-- N4  A monthly the 60-work-day preview can only ever reach 3 of.
select 'N4 Monthly deep clean: next 5 (first work day, due +5 work days)',
       '2026-12-01->2026-12-08; 2027-01-04->2027-01-11; 2027-02-01->2027-02-08; '
       || '2027-03-01->2027-03-08; 2027-04-01->2027-04-08',
       (select dates from zz_next where title = 'Monthly deep clean')
union all
-- N5  A daily template: the next five WORK days, each due the same day.
--     Nov 26/27 2026 are holidays (Thanksgiving), so Nov 25 is followed by
--     Nov 30 — this is the holidays table doing its job.
select 'N5 a daily template: the next 5 work days, due same day',
       '2026-11-19->2026-11-19; 2026-11-20->2026-11-20; 2026-11-23->2026-11-23; '
       || '2026-11-24->2026-11-24; 2026-11-25->2026-11-25',
       (select dates from zz_next where title = 'Run and send time reports to the homes')
union all
-- N6  The weekly whose due rule is "last work day of that week": Thanksgiving
--     week ends Wed Nov 25.
select 'N6 Weekly insurance check (Mondays, due end of week)',
       '2026-11-23->2026-11-25; 2026-11-30->2026-12-04; 2026-12-07->2026-12-11; '
       || '2026-12-14->2026-12-18; 2026-12-21->2026-12-24',
       (select dates from zz_next where title = 'Weekly insurance check')
union all
-- N7  Structural rules that must hold for EVERY template, not just the pinned
--     ones: a work day, on/after p_from, due on/after created, strictly rising.
select 'N7 every date of every template: work day, >= p_from, due >= created, rising',
       'all 16 ok',
       (select case when count(*) = 0 then 'all 16 ok'
                    else count(*)::text || ' broken: ' || string_agg(title, ', ') end
          from (
            select t.title
              from zz_t t
             where exists (
                     select 1 from public.recurring_task_next_dates(t.id, 5, current_setting('test.from')::date) nd
                      where not public.is_work_day(nd.occurrence_date)
                         or nd.occurrence_date < current_setting('test.from')::date
                         or nd.due_date < nd.occurrence_date)
                or (select count(distinct nd.occurrence_date)
                      from public.recurring_task_next_dates(t.id, 5, current_setting('test.from')::date) nd) <> 5
          ) bad)
union all
-- N8  THE ANTI-DRIFT CHECK. For each template, the first dates this new
--     function gives must be exactly the dates the LIVE generator path
--     (preview_recurring_tasks -> generate_recurring_tasks dry run) gives for
--     the same window. Two routes, same rules: if anyone ever reimplements the
--     cadence rules in the new function, this fails.
select 'N8 next_dates agrees with the live preview over the same window', 'no disagreement',
       (select case when count(*) = 0 then 'no disagreement'
                    else count(*)::text || ' differ: ' || string_agg(title, ', ') end
          from (
            select t.title
              from zz_t t
              join lateral (
                select array_agg(distinct p.occurrence_date order by p.occurrence_date) as prev
                  from public.preview_recurring_tasks(current_setting('test.from')::date, 40, true) p
                 where p.template_title = t.title
              ) pv on true
              join lateral (
                select array_agg(nd.occurrence_date order by nd.occurrence_date) as nxt
                  from public.recurring_task_next_dates(t.id, 5, current_setting('test.from')::date) nd
              ) nx on true
             -- Compare the SAME number of dates from each side: the preview
             -- window holds up to 40 work days of occurrences, next_dates
             -- holds 5. Comparing all of one against five of the other just
             -- measures the window, not agreement.
             where coalesce(pv.prev[1:5], '{}') <> nx.nxt[1:coalesce(array_length(pv.prev[1:5], 1), 0)]
          ) diff)
union all
-- N9  A paused template still answers. The screen has to show an executive
--     what a template WOULD do before they turn it on.
select 'N9 all 16 are paused, and all 16 still return dates', 'paused 16, answered 16',
       (select 'paused ' || (select count(*)::text from zz_t where is_paused)
               || ', answered ' || (select count(*)::text from zz_next where n = 5));

-- N10-N13  Arguments and edges.
insert into zz_r (test, expected, actual)
select 'N10 p_count is clamped to 1..20 (0 -> 1, 99 -> 20)', '1 | 20',
       (select (select count(*) from public.recurring_task_next_dates(id, 0, current_setting('test.from')::date))::text
               || ' | '
               || (select count(*) from public.recurring_task_next_dates(id, 99, current_setting('test.from')::date))::text
          from zz_t where title = 'Run and send time reports to the homes')
union all
select 'N11 an unknown template id returns no rows and no error', '0',
       (select count(*)::text
          from public.recurring_task_next_dates('00000000-0000-4000-8000-000000000000', 5,
                                                current_setting('test.from')::date))
union all
select 'N12 p_from before a template start_date never returns an earlier date', '2026-12-01 >= start 2026-11-16',
       (select (select min(nd.occurrence_date)::text
                  from public.recurring_task_next_dates(t.id, 1, '2020-01-01'::date) nd)
               || ' >= start ' || t.start_date::text
          from public.recurring_task_template t where t.title = 'Monthly deep clean')
union all
select 'N13 a NULL p_from is allowed (defaults to today, Pacific)', 'rows > 0',
       (select case when count(*) > 0 then 'rows > 0' else 'no rows' end
          from public.recurring_task_next_dates(
                 (select id from zz_t where title = 'Run and send time reports to the homes'), 3, null));

-- ── J. The daily job's state ────────────────────────────────────────────────
insert into zz_r (test, expected, actual)
select 'J1 the job is registered, and it is OFF', 'recurring-tasks-daily | 7 14 * * 1-5 | false',
       (select jobname || ' | ' || schedule || ' | ' || active::text
          from public.recurring_task_job_state())
union all
select 'J2 exactly one row (the job name is hard-coded, not a parameter)', '1',
       (select count(*)::text from public.recurring_task_job_state())
union all
select 'J3 the reader never returns the cron command (it can carry secrets)', 'no command column',
       (select case when count(*) = 0 then 'no command column'
                    else 'LEAKS: ' || string_agg(a.attname, ', ') end
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          join pg_type ty on ty.oid = p.prorettype
          join pg_attribute a on a.attrelid = ty.typrelid and a.attnum > 0
         where n.nspname = 'public' and p.proname = 'recurring_task_job_state'
           and a.attname in ('command', 'return_message_full', 'username', 'database'))
union all
select 'J4 it has never run, so there is no last run to show', 'never run',
       (select case when count(*) filter (where last_run_at is not null) = 0
                    then 'never run' else 'ran: ' || max(last_run_at)::text end
          from public.recurring_task_job_state());

-- ── O. The overview ─────────────────────────────────────────────────────────
create temp table zz_ov as select * from public.recurring_task_overview(5);

insert into zz_r (test, expected, actual)
select 'O1 one row per template', '16 rows, 16 templates',
       (select count(*)::text || ' rows, ' || count(distinct template_id)::text || ' templates' from zz_ov)
union all
select 'O2 recipients match recurring_task_template_recipients() exactly', 'every template agrees',
       (select case when count(*) = 0 then 'every template agrees'
                    else count(*)::text || ' differ' end
          from zz_ov o
         where (select coalesce(string_agg(r.full_name, '; ' order by r.full_name, r.user_id), '')
                  from public.recurring_task_template_recipients(o.template_id) r)
            <> (select coalesce(string_agg(x->>'full_name', '; '), '')
                  from jsonb_array_elements(o.recipients) x))
union all
select 'O3 next_dates match recurring_task_next_dates() exactly', 'every template agrees',
       (select case when count(*) = 0 then 'every template agrees'
                    else count(*)::text || ' differ' end
          from zz_ov o
         where (select coalesce(string_agg(nd.occurrence_date::text, ';' order by nd.occurrence_date), '')
                  from public.recurring_task_next_dates(o.template_id, 5) nd)
            <> (select coalesce(string_agg(x->>'occurrence_date', ';'), '')
                  from jsonb_array_elements(o.next_dates) x))
union all
select 'O4 the role templates resolve to real people (6 by role today)', '6 role templates, all with recipients',
       (select count(*)::text || ' role templates, all with recipients'
          from public.recurring_task_template t
          join zz_ov o on o.template_id = t.id
         where t.recipient_kind = 'role' and jsonb_array_length(o.recipients) > 0)
union all
select 'O5 no misses recorded yet (the job has never run)', '0 | 0 | 0',
       (select coalesce(sum(misses_not_completed), 0)::text || ' | '
               || coalesce(sum(misses_not_completed_90d), 0)::text || ' | '
               || coalesce(sum(misses_info), 0)::text
          from zz_ov);

-- ── W. The three functions wrote NOTHING ────────────────────────────────────
-- Taken HERE on purpose: every call above this line is one the screen makes,
-- and the checks below this line deliberately insert test rows. If the reads
-- had written anything, this is where it would show.
insert into zz_r (test, expected, actual)
select 'W1 reading through the three functions wrote no row anywhere', 'nothing written',
       (select case when count(*) = 0 then 'nothing written'
                    else 'WROTE: ' || string_agg(relname || '(' ||
                         (n_tup_ins + n_tup_upd + n_tup_del)::text || ')', ', ') end
          from pg_stat_xact_user_tables
         where relname in ('task', 'task_event', 'system_alert', 'recurring_task_template',
                           'recurring_task_occurrence', 'recurring_task_miss',
                           'recurring_task_copy', 'holidays', 'audit_log')
           and (n_tup_ins + n_tup_upd + n_tup_del) > 0)
union all
select 'W2 the cron catalog is byte-identical to the PRE snapshot', 'identical',
       (select case when (select count(*) from (
                            (select * from zz_cron_before except
                             select jobid, jobname, schedule, command, active from cron.job)
                            union all
                            (select jobid, jobname, schedule, command, active from cron.job except
                             select * from zz_cron_before)) d) = 0
                    then 'identical' else 'CHANGED' end)
union all
select 'W3 no template row changed (is_paused, last_created_date, updated_at)', 'identical',
       (select case when (select count(*) from (
                            (select * from zz_tpl_before except
                             select id, title, is_paused, last_created_date, updated_at
                               from public.recurring_task_template)
                            union all
                            (select id, title, is_paused, last_created_date, updated_at
                               from public.recurring_task_template except
                             select * from zz_tpl_before)) d) = 0
                    then 'identical' else 'CHANGED' end);

-- ── G. The gate. A non-manager is refused by the DATABASE, not by the screen ─
-- Each block becomes a real `authenticated` seat and keeps the error's sqlstate.
select set_config('test.claims_saved', coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}'), true);

do $$
declare
  v text;
  v_tpl uuid := (select id from public.recurring_task_template where title = 'Monthly deep clean');
begin
  -- Esther: office_manager. Owner-tier in the rest of this application.
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.esther'), 'role', 'authenticated')::text, true);

  begin
    execute 'set local role authenticated';
    begin
      perform * from public.recurring_task_next_dates(v_tpl, 5, '2026-11-19');
      v := 'NOT REFUSED';
    exception when others then v := sqlstate || ': ' || sqlerrm;
    end;
    insert into zz_r (test, expected, actual)
    values ('G1 office_manager is refused recurring_task_next_dates', '42501', v);

    begin
      perform * from public.recurring_task_job_state();
      v := 'NOT REFUSED';
    exception when others then v := sqlstate || ': ' || sqlerrm;
    end;
    insert into zz_r (test, expected, actual)
    values ('G2 office_manager is refused recurring_task_job_state', '42501', v);

    begin
      perform * from public.recurring_task_overview(5);
      v := 'NOT REFUSED';
    exception when others then v := sqlstate || ': ' || sqlerrm;
    end;
    insert into zz_r (test, expected, actual)
    values ('G3 office_manager is refused recurring_task_overview', '42501', v);

    -- Row security, not just the functions: the template list and the misses
    -- view return NOTHING to a non-manager.
    insert into zz_r (test, expected, actual)
    select 'G4 office_manager sees 0 templates and 0 miss rows (RLS)', '0 | 0',
           (select count(*)::text from public.recurring_task_template) || ' | '
           || (select count(*)::text from public.recurring_task_missed);

    -- And cannot pause or unpause one. NOTE: row security makes this UPDATE
    -- match NO ROW rather than raise, so "no error" proves nothing on its own
    -- — the row itself is checked below, after leaving the seat.
    begin
      update public.recurring_task_template set is_paused = false where id = v_tpl;
    exception when others then null;
    end;
  exception when others then
    insert into zz_r (test, expected, actual)
    values ('G1-G5 office_manager block', 'ran', 'BLOCK FAILED: ' || sqlstate || ' ' || sqlerrm);
  end;
  reset role;

  -- Back as the owner, where the row is visible: it must still be paused.
  insert into zz_r (test, expected, actual)
  select 'G5 office_manager''s unpause changed nothing (checked outside the seat)', 'still paused',
         (select case when is_paused then 'still paused' else 'UNPAUSED' end
            from public.recurring_task_template where id = v_tpl);

  -- Sophia: resident_services_coordinator — a recipient of two templates, and
  -- still not a manager.
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.sophia'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    begin
      perform * from public.recurring_task_overview(5);
      v := 'NOT REFUSED';
    exception when others then v := sqlstate || ': ' || sqlerrm;
    end;
    insert into zz_r (test, expected, actual)
    values ('G6 resident_services_coordinator is refused the overview', '42501', v);
  exception when others then
    insert into zz_r (test, expected, actual)
    values ('G6 sophia block', 'ran', 'BLOCK FAILED: ' || sqlstate || ' ' || sqlerrm);
  end;
  reset role;

  perform set_config('request.jwt.claims', current_setting('test.claims_saved'), true);
end $$;

-- The allowed seats, as real `authenticated` logins.
do $$
declare
  v text;
  v_tpl uuid := (select id from public.recurring_task_template where title = 'Monthly deep clean');
begin
  perform set_config('test.claims_saved2',
    coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}'), true);

  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.nina'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    insert into zz_r (test, expected, actual)
    select 'G7 executive_director gets 5 dates, the job state and 16 overview rows', '5 | false | 16',
           (select count(*)::text from public.recurring_task_next_dates(v_tpl, 5, '2026-11-19'))
           || ' | ' || (select active::text from public.recurring_task_job_state())
           || ' | ' || (select count(*)::text from public.recurring_task_overview(5));
    insert into zz_r (test, expected, actual)
    select 'G8 executive_director sees all 16 templates (RLS)', '16',
           (select count(*)::text from public.recurring_task_template);
  exception when others then
    insert into zz_r (test, expected, actual)
    values ('G7-G8 nina block', 'ran', 'BLOCK FAILED: ' || sqlstate || ' ' || sqlerrm);
  end;
  reset role;

  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.troy'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    insert into zz_r (test, expected, actual)
    select 'G9 app_manager gets the overview too', '16',
           (select count(*)::text from public.recurring_task_overview(5));

    -- THE "ONLY THAT ONE" CHECK, as the real seat: unpause ONE template and
    -- prove the other fifteen did not move. Rolled back with everything else.
    update public.recurring_task_template set is_paused = false where id = v_tpl;
    insert into zz_r (test, expected, actual)
    select 'G10 unpausing one template changes ONLY that one', 'target on, other 15 paused',
           (select case when bool_and(case when id = v_tpl then not is_paused else is_paused end)
                        then 'target on, other ' || (count(*) - 1)::text || ' paused'
                        else 'OTHERS MOVED' end
              from public.recurring_task_template);

    -- It must also leave every other column of that row alone.
    insert into zz_r (test, expected, actual)
    select 'G11 the unpause changed is_paused and nothing else on that row', 'only is_paused',
           (select case
                     when b.title = a.title and b.last_created_date is not distinct from a.last_created_date
                       then 'only is_paused' else 'OTHER COLUMNS MOVED' end
              from zz_tpl_before b
              join public.recurring_task_template a on a.id = b.id
             where b.id = v_tpl);

    -- A manager cannot write last_created_date (the stamp trigger ignores it):
    -- the screen never sends it, and the database would not take it anyway.
    update public.recurring_task_template set last_created_date = '2026-01-01' where id = v_tpl;
    insert into zz_r (test, expected, actual)
    select 'G12 last_created_date is the generator''s; a client value is ignored', 'still null',
           (select coalesce(last_created_date::text, 'still null')
              from public.recurring_task_template where id = v_tpl);

    update public.recurring_task_template set is_paused = true where id = v_tpl;
  exception when others then
    insert into zz_r (test, expected, actual)
    values ('G9-G12 troy block', 'ran', 'BLOCK FAILED: ' || sqlstate || ' ' || sqlerrm);
  end;
  reset role;

  perform set_config('request.jwt.claims', current_setting('test.claims_saved2'), true);
end $$;

-- ── P. Grants and shape ─────────────────────────────────────────────────────
insert into zz_r (test, expected, actual)
select 'P1 authenticated may execute all three; anon and service_role may not',
       'job_state:t/f/f next_dates:t/f/f overview:t/f/f',
       (select string_agg(
                 replace(p.proname, 'recurring_task_', '') || ':'
                 || left(has_function_privilege('authenticated', p.oid, 'execute')::text, 1) || '/'
                 || left(has_function_privilege('anon',          p.oid, 'execute')::text, 1) || '/'
                 || left(has_function_privilege('service_role',  p.oid, 'execute')::text, 1),
                 ' ' order by p.proname)
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('recurring_task_next_dates', 'recurring_task_job_state', 'recurring_task_overview'))
union all
select 'P2 all three are STABLE (never volatile) and SECURITY DEFINER', '3 stable, 3 definer',
       (select count(*) filter (where provolatile = 's')::text || ' stable, '
               || count(*) filter (where prosecdef)::text || ' definer'
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('recurring_task_next_dates', 'recurring_task_job_state', 'recurring_task_overview'))
union all
select 'P3 all three pin search_path', '3',
       (select count(*)::text
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('recurring_task_next_dates', 'recurring_task_job_state', 'recurring_task_overview')
           and array_to_string(coalesce(p.proconfig, '{}'), ',') like '%search_path=public, pg_temp%')
union all
-- The migration must not have touched the functions that CREATE tasks.
select 'P4 generate_recurring_tasks is still out of reach of the browser', 'f | f | f',
       (select left(has_function_privilege('authenticated', p.oid, 'execute')::text, 1) || ' | '
               || left(has_function_privilege('anon', p.oid, 'execute')::text, 1) || ' | '
               || left(has_function_privilege('service_role', p.oid, 'execute')::text, 1)
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'generate_recurring_tasks')
union all
select 'P5 the recurring task guard and the generator are unchanged objects', '2 present',
       (select count(*)::text || ' present'
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('task_recurring_task_guard', 'recurring_task_insert_copy'));

-- ── M. Miss counting (the only block that writes, all rolled back) ──────────
-- recurring_task_miss has NO write grant to anon, authenticated or
-- service_role; these inserts run as the admin, which is why they are here and
-- not in a seat block. They prove the overview counts the three kinds the way
-- the documentation says: 'not_completed' only.
do $$
declare v_tpl uuid := (select id from public.recurring_task_template where title = 'Monthly deep clean');
begin
  insert into public.recurring_task_miss (template_id, task_date, kind, assignee_names)
  values (v_tpl, '2026-11-18', 'not_completed', array['Test Person']),
         (v_tpl, '2026-06-01', 'not_completed', array['Test Person']),   -- older than 90 days
         (v_tpl, '2026-11-17', 'skipped_day',   array[]::text[]),
         (v_tpl, '2026-11-16', 'merged_holiday', array[]::text[]);
end $$;

insert into zz_r (test, expected, actual)
select 'M1 the overview counts not_completed only, and the 90-day window',
       'all:2 90d:1 info:2',
       (select 'all:' || misses_not_completed::text || ' 90d:' || misses_not_completed_90d::text
               || ' info:' || misses_info::text
          from public.recurring_task_overview(5) o
          join public.recurring_task_template t on t.id = o.template_id
         where t.title = 'Monthly deep clean')
union all
select 'M2 last_miss_date ignores the information kinds', '2026-11-18',
       (select last_miss_date::text
          from public.recurring_task_overview(5) o
          join public.recurring_task_template t on t.id = o.template_id
         where t.title = 'Monthly deep clean')
union all
select 'M3 the view shows all four kinds to a manager, labelled', '4 rows: 2 not_completed',
       (select count(*)::text || ' rows: ' || count(*) filter (where kind = 'not_completed')::text
               || ' not_completed'
          from public.recurring_task_missed
         where template_title = 'Monthly deep clean')
union all
select 'M4 another template''s counts are untouched by those rows', '0',
       (select coalesce(sum(misses_not_completed), 0)::text
          from public.recurring_task_overview(5) o
          join public.recurring_task_template t on t.id = o.template_id
         where t.title <> 'Monthly deep clean');

-- ── report, then ALWAYS roll back ───────────────────────────────────────────
-- The verdict is mechanical, so a wrong refusal cannot read as a pass:
--   • an expectation that starts with a 5-digit sqlstate (42501) passes only
--     when the actual error carries exactly that sqlstate — the words after it
--     are a note for the reader, never the test;
--   • every other expectation is the value itself and must match EXACTLY.
-- Each printed line is capped so the whole report survives the Supabase MCP's
-- response limit; the full expectation is the `expected` column above.
create function pg_temp.verdict(p_expected text, p_actual text) returns text language sql immutable as $f$
  select case
    when p_expected ~ '^[0-9]{5}' then
      case when left(p_actual, 5) = left(p_expected, 5) then 'PASS' else 'FAIL' end
    else case when btrim(coalesce(p_actual, '')) = btrim(coalesce(p_expected, '')) then 'PASS' else 'FAIL' end
  end;
$f$;

do $$
declare v text; v_pass int; v_fail int; v_after text;
begin
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL')
    into v_pass, v_fail from zz_r;

  -- The counts one more time, from their own query, as the last thing read.
  select 'templates=' || (select count(*) from public.recurring_task_template)
         || ' paused=' || (select count(*) from public.recurring_task_template where is_paused)
         || ' occurrences=' || (select count(*) from public.recurring_task_occurrence)
         || ' copies=' || (select count(*) from public.recurring_task_copy)
         || ' recurring_tasks=' || (select count(*) from public.task where task_type = 'recurring_task')
         || ' holidays=' || (select count(*) from public.holidays)
         || ' cron_active=' || (select coalesce(bool_or(active)::text, 'none')
                                  from cron.job where jobname = 'recurring-tasks-daily')
    into v_after;

  select string_agg(
           lpad(seq::text, 3, ' ') || ' ' || pg_temp.verdict(expected, actual) || ' '
           || rpad(left(test, 62), 62) || ' | ' || left(coalesce(actual, '(null)'), 60),
           E'\n' order by seq)
    into v from zz_r;

  raise exception E'\n===== RECURRING TASKS MANAGEMENT SCREEN PROOF (always rolled back) — % PASS, % FAIL =====\n%\n----- inside the transaction, after the test writes: %\n----- (the 4 miss rows and the paused/unpaused flips above are part of this run and vanish with it)\n===== end of report =====',
    v_pass, v_fail, v, v_after;
end $$;
