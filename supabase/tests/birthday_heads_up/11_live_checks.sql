-- LIVE PROOF, PART 3 of 3 (runs AFTER the migration text, same transaction). ALWAYS ROLLED BACK: the last statement is a RAISE EXCEPTION.
-- Joined with the other two parts by assemble_live.sh. Output = counts, home numbers, dates and PASS/FAIL. No names, no e-mail addresses.
--
-- The week under test is chosen in part 1 (zz_hu_pick): a Monday where the overseers' homes AND other homes both have birthdays.
-- Every expectation below is computed from the base tables by pg_temp.hu_oracle() / hu_expected(), not by the new functions.

create temp table zz_hu_res (n serial primary key, ok boolean not null, line text not null);

create or replace function pg_temp.hu_rec(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$
  insert into zz_hu_res (ok, line)
  values (coalesce(p_ok, false),
          case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name
          || case when coalesce(p_detail, '') = '' then '' else '  [' || p_detail || ']' end)
$$;

create or replace function pg_temp.hu_info(p_text text) returns void language sql as $$
  insert into zz_hu_res (ok, line) values (true, 'INFO ' || p_text)
$$;

-- What the description of one overseer's task must say, written out independently of the migration.
create or replace function pg_temp.hu_expected(p_user uuid, p_week date) returns text
language plpgsql stable as $$
declare
  m text[] := array['January','February','March','April','May','June','July','August','September','October','November','December'];
  v_lines text;
begin
  select string_agg('Home #' || o.home_number || ' - ' || o.resident_name || ' - '
                    || m[extract(month from o.birthday)::int] || ' ' || extract(day from o.birthday)::int
                    || case when extract(day from o.birthday)::int % 100 between 11 and 13 then 'th'
                            else case extract(day from o.birthday)::int % 10
                                   when 1 then 'st' when 2 then 'nd' when 3 then 'rd' else 'th' end end
                    || ' - turning ' || o.turning,
                    E'\n' order by case when o.home_number ~ '^[0-9]+$' then o.home_number::int end nulls last,
                                   o.home_number, o.birthday, o.resident_name)
    into v_lines
    from pg_temp.hu_oracle(p_week) o
   where o.home_number in (select h.home_number from zz_hu_homes h where h.user_id = p_user and not h.shared);
  if v_lines is null then return null; end if;
  return 'Heads-up for Monday, ' || m[extract(month from p_week)::int] || ' ' || extract(day from p_week)::int
      || ' - Sunday, ' || m[extract(month from p_week + 6)::int] || ' ' || extract(day from p_week + 6)::int
      || ': these residents have a birthday at your homes. Use it to plan ahead. There is nothing to send.'
      || E'\n\n' || v_lines;
end $$;

create or replace function pg_temp.hu_expected_count(p_user uuid, p_week date) returns int
language sql stable as $$
  select count(*)::int from pg_temp.hu_oracle(p_week) o
   where o.home_number in (select h.home_number from zz_hu_homes h where h.user_id = p_user and not h.shared)
$$;

-- === 0. the setup the proof stands on ==============================================================
do $$
declare
  p record;
  v_n int; v_ex int; v_homes int; v_shared int; v_amb int;
begin
  select * into p from zz_hu_pick;
  select count(*), count(*) filter (where excluded) into v_n, v_ex from zz_hu_over;
  select count(distinct facility_id), count(distinct facility_id) filter (where shared) into v_homes, v_shared from zz_hu_homes;
  perform pg_temp.hu_info('overseer logins found: ' || v_n || ' (' || v_ex || ' excluded from task assignment), homes covered: '
                          || v_homes || ' (' || v_shared || ' share a home number with another active home)');
  perform pg_temp.hu_rec('0.1 at least one active overseer login exists', v_n >= 1, v_n::text);
  perform pg_temp.hu_info('tested Monday ' || p.run_monday || ' (Pacific); the report week is ' || p.report_week || ' to ' || (p.report_week + 6));
  perform pg_temp.hu_rec('0.2 that week has birthdays at the overseers'' homes AND at other homes (so "0 from other homes" is not an empty claim)',
                         p.found_both, 'at her homes ' || p.at_her_homes || ', at other homes ' || p.at_other_homes);
  select count(*) into v_amb from (select split_part(resident_key, '|', 1) from pg_temp.hu_oracle(p.report_week)
                                    group by 1 having count(*) > 1) x;
  perform pg_temp.hu_info('residents whose latest placement is a tie between two homes that week: ' || v_amb || ' (should be 0)');
  perform pg_temp.hu_rec('0.3 the new code is present after the migration text',
         (select count(*) from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
           where n.nspname = 'public'
             and pr.proname in ('generate_birthday_heads_up_tasks', 'birthday_heads_up_homes',
                                'birthday_heads_up_lines', 'birthday_heads_up_line')) = 4);
end $$;

-- === 1. the existing report is exactly as it was (compared right after the migration text) ==========
do $$
declare
  p record;
  v_obj text; v_gen text; v_rows text; v_tasks text;
begin
  select * into p from zz_hu_pick;
  select md5(concat_ws('|',
           (select string_agg(md5(pg_get_functiondef(pr.oid)), ',' order by pr.proname)
              from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
             where n.nspname = 'public'
               and pr.proname in ('generate_birthday_report_tasks', 'weekly_birthday_rows', 'get_weekly_birthdays',
                                  'birthday_in_week', 'can_view_birthday_report', 'task_close_birthday_report_siblings')),
           (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_task_close_birthday_report_siblings'),
           (select indexdef from pg_indexes where indexname = 'uq_task_birthday_report_once'),
           (select string_agg(key || '=' || coalesce(value, ''), ';' order by key) from public.app_config where key like 'birthday_report%'),
           (select jobname || ' ' || schedule || ' ' || md5(command) || ' ' || active::text
              from cron.job where jobname = 'birthday-report-tasks-daily')))
    into v_obj;
  select md5(coalesce((select string_agg(concat_ws('~', g.action, g.assignee_email, g.title, g.due_date::text,
                                                   g.report_week_start::text), '#' order by g.assignee_email, g.action)
                         from public.generate_birthday_report_tasks(true, p.run_monday) g), 'none')) into v_gen;
  select md5(coalesce((select string_agg(concat_ws('~', r.llc_id, r.home_number, r.resident_name, r.birthday::text, r.turning::text),
                                         '#' order by r.llc_id, r.home_number, r.birthday, r.resident_name)
                         from public.weekly_birthday_rows(p.report_week) r), 'none')) into v_rows;
  select md5(coalesce((select string_agg(concat_ws('~', t.id::text, t.status, t.assigned_to::text), '#' order by t.id)
                         from public.task t where t.task_type = 'birthday_report'), 'none')) into v_tasks;
  perform pg_temp.hu_rec('1.1 existing report: functions, trigger, index, settings and cron job identical to before the migration',
                         v_obj = (select val from zz_hu_before where item = 'objects'));
  perform pg_temp.hu_rec('1.2 existing report generator dry run for the tested Monday: output identical to before',
                         v_gen = (select val from zz_hu_before where item = 'report_generator_dry_run'));
  perform pg_temp.hu_rec('1.3 existing report page rows for the tested week: identical to before',
                         v_rows = (select val from zz_hu_before where item = 'report_week_rows'));
  perform pg_temp.hu_rec('1.4 existing report tasks (ids, statuses, assignees): identical to before',
                         v_tasks = (select val from zz_hu_before where item = 'report_tasks'));
end $$;

-- === 2. DRY RUN: exactly the eligible residents at each overseer's own homes, 0 from any other home ===
create temp table zz_hu_dry as select * from public.generate_birthday_heads_up_tasks(p_date => (select run_monday from zz_hu_pick));

do $$
declare
  p record; o record; d record;
  v_exp_n int; v_exp_desc text; v_k int := 0;
  v_total_exp int := 0; v_total_got int := 0; v_other int := 0;
  v_tasks_now int;
begin
  select * into p from zz_hu_pick;
  perform pg_temp.hu_rec('2.1 calling with no dry-run argument is a DRY RUN: no heads-up task exists afterwards',
                         (select count(*) from public.task where task_type = 'birthday_heads_up') = 0);
  for o in select z.*, row_number() over (order by z.id) as k from zz_hu_over z order by z.id loop
    v_k := o.k;
    v_exp_n := pg_temp.hu_expected_count(o.id, p.report_week);
    v_exp_desc := pg_temp.hu_expected(o.id, p.report_week);
    select * into d from zz_hu_dry where assignee_email = o.email and action not like 'warning:%' limit 1;
    if o.excluded then
      perform pg_temp.hu_rec('2.2 overseer #' || o.k || ' is excluded from task assignment: skipped', d.action = 'skipped: excluded from task assignment', coalesce(d.action, 'no row'));
    elsif v_exp_n = 0 then
      perform pg_temp.hu_rec('2.2 overseer #' || o.k || ' has no birthdays at her homes that week: no task', d.action = 'skipped: no birthdays at her homes that week', coalesce(d.action, 'no row'));
    else
      v_total_exp := v_total_exp + v_exp_n;
      v_total_got := v_total_got + coalesce(d.birthdays, 0);
      perform pg_temp.hu_rec('2.2 overseer #' || o.k || ': would create one task listing exactly the ' || v_exp_n || ' eligible residents at her homes',
                             d.action = 'would create' and d.birthdays = v_exp_n and md5(d.description) = md5(v_exp_desc),
                             'action=' || coalesce(d.action, 'none') || ', lines=' || coalesce(d.birthdays::text, '-')
                             || ', text matches independent build=' || (md5(coalesce(d.description, '')) = md5(coalesce(v_exp_desc, '~'))));
      -- every printed line names one of HER home numbers
      select count(*) into v_exp_n
        from regexp_split_to_table(d.description, E'\n') as ln
       where ln like 'Home #%'
         and substring(ln from '^Home #([^ ]+) - ') not in (select h.home_number from zz_hu_homes h where h.user_id = o.id and not h.shared);
      v_other := v_other + v_exp_n;
    end if;
  end loop;
  perform pg_temp.hu_rec('2.3 lines from any home that is not hers, across all dry-run tasks: 0', v_other = 0, v_other::text);
  perform pg_temp.hu_rec('2.4 total lines across all tasks = total eligible residents at the overseers'' homes', v_total_exp = v_total_got,
                         v_total_exp || ' expected, ' || v_total_got || ' listed');
  perform pg_temp.hu_info('birthdays that week at homes no overseer covers (correctly absent from every heads-up): '
        || (select count(*) from pg_temp.hu_oracle(p.report_week) x where x.home_number not in (select home_number from zz_hu_homes)));
  select count(*) into v_tasks_now from public.task where task_type = 'birthday_heads_up';
  perform pg_temp.hu_rec('2.5 the dry run wrote nothing to the task table', v_tasks_now = 0, v_tasks_now::text);
end $$;

-- === 3. REAL RUN: at most 1 task per overseer, no e-mail, no named alert, nothing outside task ========
create temp table zz_hu_x1 as
  select schemaname || '.' || relname as t, n_tup_ins as i, n_tup_upd as u, n_tup_del as d
    from pg_stat_xact_user_tables where schemaname not like 'pg\_temp%' and schemaname not like 'pg\_toast%';
create temp table zz_hu_c1 as
  select (select count(*) from public.system_alert) as alerts, (select count(*) from public.task_event) as events,
         (select count(*) from public.communication_thread) as threads, (select count(*) from public.communication_message) as messages;
create temp table zz_hu_run1 as select * from public.generate_birthday_heads_up_tasks(false, (select run_monday from zz_hu_pick));
create temp table zz_hu_x2 as
  select schemaname || '.' || relname as t, n_tup_ins as i, n_tup_upd as u, n_tup_del as d
    from pg_stat_xact_user_tables where schemaname not like 'pg\_temp%' and schemaname not like 'pg\_toast%';
create temp table zz_hu_c2 as
  select (select count(*) from public.system_alert) as alerts, (select count(*) from public.task_event) as events,
         (select count(*) from public.communication_thread) as threads, (select count(*) from public.communication_message) as messages;

do $$
declare
  p record; v_key uuid; v_created int; v_would int; v_bad int; v_other_tables text; v_task_ins bigint;
begin
  select * into p from zz_hu_pick;
  v_key := md5('birthday_heads_up:' || p.report_week::text)::uuid;
  select count(*) into v_created from zz_hu_run1 where action = 'created';
  select count(*) into v_would from zz_hu_dry where action = 'would create';
  perform pg_temp.hu_rec('3.1 the real run created exactly the tasks the dry run promised', v_created = v_would and v_created >= 1,
                         v_created || ' created, ' || v_would || ' promised');
  perform pg_temp.hu_rec('3.2 at most 1 task per overseer (and one in total per created row)',
         (select count(*) from public.task where task_type = 'birthday_heads_up' and source_entity_id = v_key) = v_created
         and not exists (select 1 from public.task where task_type = 'birthday_heads_up' group by assigned_to, source_entity_id having count(*) > 1));
  select count(*) into v_bad from public.task t
   where t.task_type = 'birthday_heads_up'
     and not (t.source = 'auto' and t.priority = 'low' and t.status = 'pending' and t.assigned_to = t.reviewer_id
              and t.due_date = p.run_monday + 4 and t.source_entity_type = 'birthday_heads_up' and t.source_entity_id = v_key
              and t.title = 'Birthday heads-up for next week at your homes'
              and t.acceptance_criteria = 'You have looked at next week''s birthdays at your homes and planned for them.'
              and md5(t.description) = md5(pg_temp.hu_expected(t.assigned_to, p.report_week))
              and t.assigned_to in (select id from zz_hu_over where not excluded));
  perform pg_temp.hu_rec('3.3 every created task has the right type, key, due Friday, low priority, reviewer = assignee, and the exact independent text', v_bad = 0, v_bad || ' wrong');
  perform pg_temp.hu_rec('3.4 no system alert, no task event, no communication thread or message was written',
         (select a.alerts = b.alerts and a.events = b.events and a.threads = b.threads and a.messages = b.messages from zz_hu_c1 a, zz_hu_c2 b),
         (select (b.alerts - a.alerts) || ' alerts, ' || (b.events - a.events) || ' events, ' || (b.threads - a.threads) || ' threads, '
                 || (b.messages - a.messages) || ' messages added' from zz_hu_c1 a, zz_hu_c2 b));
  select string_agg(x.t || ' (+' || (x.i - coalesce(y.i, 0)) || ' ins, +' || (x.u - coalesce(y.u, 0)) || ' upd, +' || (x.d - coalesce(y.d, 0)) || ' del)', ', ')
    into v_other_tables
    from zz_hu_x2 x left join zz_hu_x1 y using (t)
   where x.t <> 'public.task' and (x.i - coalesce(y.i, 0)) + (x.u - coalesce(y.u, 0)) + (x.d - coalesce(y.d, 0)) <> 0;
  perform pg_temp.hu_rec('3.5 the real run wrote to no table except public.task (per-transaction write counters)', v_other_tables is null, coalesce(v_other_tables, 'none'));
  select x.i - coalesce(y.i, 0) into v_task_ins from zz_hu_x2 x left join zz_hu_x1 y using (t) where x.t = 'public.task';
  perform pg_temp.hu_rec('3.6 the write counters are live (task rows inserted = tasks created)', v_task_ins = v_created, coalesce(v_task_ins, 0) || ' vs ' || v_created);
end $$;

-- === 4. running it twice creates no duplicates ========================================================
create temp table zz_hu_run2 as select * from public.generate_birthday_heads_up_tasks(false, (select run_monday from zz_hu_pick));
create temp table zz_hu_dry2 as select * from public.generate_birthday_heads_up_tasks(true, (select run_monday from zz_hu_pick));
do $$
declare
  p record; v_key uuid; v_created int; v_dup boolean := false; v_state text;
begin
  select * into p from zz_hu_pick;
  v_key := md5('birthday_heads_up:' || p.report_week::text)::uuid;
  select count(*) into v_created from zz_hu_run1 where action = 'created';
  perform pg_temp.hu_rec('4.1 second real run: 0 created, every earlier task reported as already created',
         (select count(*) from zz_hu_run2 where action = 'created') = 0
         and (select count(*) from zz_hu_run2 where action = 'skipped: already created') = v_created);
  perform pg_temp.hu_rec('4.2 a later dry run says the same', (select count(*) from zz_hu_dry2 where action = 'would create') = 0);
  perform pg_temp.hu_rec('4.3 the task count is unchanged after the second run',
         (select count(*) from public.task where task_type = 'birthday_heads_up' and source_entity_id = v_key) = v_created);
  begin
    insert into public.task (title, acceptance_criteria, due_date, task_type, assigned_to, source_entity_id)
    select 'zz duplicate', 'zz', p.run_monday + 4, 'birthday_heads_up', t.assigned_to, v_key
      from public.task t where t.task_type = 'birthday_heads_up' and t.source_entity_id = v_key limit 1;
    v_state := 'inserted';
  exception when unique_violation then v_state := 'refused (unique index)';
            when others then v_state := 'other error ' || sqlstate;
  end;
  perform pg_temp.hu_rec('4.4 a direct second insert for the same person and week is refused by the unique index', v_state = 'refused (unique index)', v_state);
end $$;

-- === 5. independence: her finishing leaves the RSC's report task open, and the other way round =======
-- The report tasks for the same week are created for real (inside this transaction) so there is something to leave open.
create temp table zz_hu_rep as select * from public.generate_birthday_report_tasks(false, (select run_monday from zz_hu_pick));
create temp table zz_hu_s0 as select t.id, t.task_type, t.status, t.assigned_to from public.task t
 where t.task_type in ('birthday_report', 'birthday_heads_up');

do $$
declare
  p record; v_key uuid; v_over uuid; v_over_task uuid; v_rep_copies int; v_rows int; v_visible int; v_visible_other int;
  v_rsc uuid; v_rsc_task uuid; v_after_status text;
begin
  select * into p from zz_hu_pick;
  v_key := md5('birthday_heads_up:' || p.report_week::text)::uuid;
  select count(*) into v_rep_copies from zz_hu_s0 where task_type = 'birthday_report' and status = 'pending';
  perform pg_temp.hu_rec('5.1 the existing report generator made its open copies for the same week', v_rep_copies >= 1, v_rep_copies || ' open report copies');

  -- 5.2 an overseer marks HER heads-up done, as herself, under row security
  select t.assigned_to, t.id into v_over, v_over_task from public.task t
   where t.task_type = 'birthday_heads_up' and t.source_entity_id = v_key order by t.assigned_to limit 1;
  perform set_config('request.jwt.claim.sub', v_over::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_over::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_visible from public.task where task_type = 'birthday_heads_up';
  select count(*) into v_visible_other from public.task where task_type = 'birthday_heads_up' and assigned_to <> v_over;
  update public.task set status = 'submitted' where id = v_over_task;
  get diagnostics v_rows = row_count;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);

  perform pg_temp.hu_rec('5.2 an overseer sees her own heads-up through row security and no other overseer''s', v_visible = 1 and v_visible_other = 0,
                         'sees ' || v_visible || ', of which other people''s ' || v_visible_other);
  perform pg_temp.hu_rec('5.3 she can mark it done herself (one row updated)', v_rows = 1, v_rows::text);
  select status into v_after_status from public.task where id = v_over_task;
  perform pg_temp.hu_rec('5.4 her task is closed (approved: she is her own reviewer)', v_after_status = 'approved', coalesce(v_after_status, 'null'));
  perform pg_temp.hu_rec('5.5 EVERY report task is exactly as it was (none closed by her finishing)',
         not exists (select 1 from zz_hu_s0 s join public.task t on t.id = s.id where s.task_type = 'birthday_report' and t.status is distinct from s.status));
  perform pg_temp.hu_rec('5.6 every OTHER overseer''s heads-up is still open',
         not exists (select 1 from zz_hu_s0 s join public.task t on t.id = s.id
                      where s.task_type = 'birthday_heads_up' and s.id <> v_over_task and t.status is distinct from s.status));

  -- 5.7 the other direction: a report copy is finished, the existing logic closes the report copies and nothing else
  create temp table zz_hu_s1 on commit drop as select t.id, t.task_type, t.status from public.task t where t.task_type in ('birthday_report', 'birthday_heads_up');
  select t.assigned_to, t.id into v_rsc, v_rsc_task from public.task t
   where t.task_type = 'birthday_report' and t.status = 'pending' and t.due_date = p.run_monday + 4 order by t.assigned_to limit 1;
  if v_rsc_task is null then
    perform pg_temp.hu_rec('5.7 a report copy could be finished', false, 'no open report copy found');
  else
    perform set_config('request.jwt.claim.sub', v_rsc::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_rsc::text, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update public.task set status = 'submitted' where id = v_rsc_task;
    get diagnostics v_rows = row_count;
    reset role;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.hu_rec('5.7 a report copy was finished by its own assignee (one row)', v_rows = 1, v_rows::text);
    perform pg_temp.hu_rec('5.8 existing behaviour intact: finishing one report copy closed every open report copy for that week',
           not exists (select 1 from public.task t where t.task_type = 'birthday_report' and t.due_date = p.run_monday + 4 and t.status <> 'approved'));
    perform pg_temp.hu_rec('5.9 ... and changed no heads-up task',
           not exists (select 1 from zz_hu_s1 s join public.task t on t.id = s.id
                        where s.task_type = 'birthday_heads_up' and t.status is distinct from s.status));
  end if;
end $$;

-- === 6. grants, cron, and the existing report one last time ===========================================
do $$
declare
  v_open int;
  v_obj text;
begin
  select count(*) into v_open
    from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
    cross join lateral aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) a
   where n.nspname = 'public'
     and pr.proname in ('generate_birthday_heads_up_tasks', 'birthday_heads_up_homes', 'birthday_heads_up_lines', 'birthday_heads_up_line')
     and a.privilege_type = 'EXECUTE'
     and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')));
  perform pg_temp.hu_rec('6.1 PUBLIC, anon and authenticated can execute none of the four new functions', v_open = 0, v_open || ' open grants');
  perform pg_temp.hu_rec('6.2 the new daily job exists, is INACTIVE, and runs only the heads-up generator',
         exists (select 1 from cron.job where jobname = 'birthday-heads-up-daily' and active = false and schedule = '22 15 * * *'
                   and command = 'select public.generate_birthday_heads_up_tasks(false);'));
  perform pg_temp.hu_rec('6.3 the unique index is on (source_entity_id, assigned_to) for heads-up tasks only',
         exists (select 1 from pg_indexes where indexname = 'uq_task_birthday_heads_up_once'
                   and indexdef ilike '%(source_entity_id, assigned_to)%' and indexdef ilike '%birthday_heads_up%'));
  select md5(concat_ws('|',
           (select string_agg(md5(pg_get_functiondef(pr.oid)), ',' order by pr.proname)
              from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
             where n.nspname = 'public'
               and pr.proname in ('generate_birthday_report_tasks', 'weekly_birthday_rows', 'get_weekly_birthdays',
                                  'birthday_in_week', 'can_view_birthday_report', 'task_close_birthday_report_siblings')),
           (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_task_close_birthday_report_siblings'),
           (select indexdef from pg_indexes where indexname = 'uq_task_birthday_report_once'),
           (select string_agg(key || '=' || coalesce(value, ''), ';' order by key) from public.app_config where key like 'birthday_report%'),
           (select jobname || ' ' || schedule || ' ' || md5(command) || ' ' || active::text
              from cron.job where jobname = 'birthday-report-tasks-daily')))
    into v_obj;
  perform pg_temp.hu_rec('6.4 after everything, the existing report functions, trigger, index, settings and cron job are still identical',
                         v_obj = (select val from zz_hu_before where item = 'objects'));
  perform pg_temp.hu_rec('6.5 the existing report page rows for the tested week are still identical',
         (select md5(coalesce(string_agg(concat_ws('~', r.llc_id, r.home_number, r.resident_name, r.birthday::text, r.turning::text),
                                         '#' order by r.llc_id, r.home_number, r.birthday, r.resident_name), 'none'))
            from public.weekly_birthday_rows((select report_week from zz_hu_pick)) r)
         = (select val from zz_hu_before where item = 'report_week_rows'));
end $$;

-- === REPORT: always ends in an exception, so the whole batch is rolled back ==========================
do $$
declare
  v_pass int; v_fail int; v_text text;
begin
  select count(*) filter (where ok and line like 'PASS %'), count(*) filter (where not ok) into v_pass, v_fail from zz_hu_res;
  select string_agg(line, E'\n' order by n) into v_text from zz_hu_res;
  raise exception E'\nBIRTHDAY HEADS-UP LIVE PROOF (rolled back)\n%\nRESULT: % PASS, % FAIL', v_text, v_pass, v_fail;
end $$;
