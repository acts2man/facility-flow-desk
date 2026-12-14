-- Behaviour proof for 20261204017000_past_due_timesheet_tasks, on the throwaway cluster, over 01_fixture.sql.
-- Every check prints one line: "PASS <name>" or "FAIL <name> <detail>". The wrapper script fails on any FAIL line.
create temp table chk (n serial, name text, ok boolean, detail text);
-- The expected due date, written out independently of the helper: next work day (Fri -> Mon, Sat -> Mon, Sun -> Mon).
create or replace function pg_temp.exp_due(p_d date) returns date language sql as $$
  select p_d + (case extract(dow from p_d)::int when 5 then 3 when 6 then 2 else 1 end)
$$;
create or replace function pg_temp.say(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into chk (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail)
$$;

-- Reads a past-due list as the database would reach it by hand: the REAL pay_period_outstanding_shifts over the periods in scope,
-- limited to the homes the REAL overseer__my_homes() returns for that login. Independent of the generator's own assembly.
create or replace function pg_temp.expected_ids(p_uid uuid) returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid)::text, true);
  select coalesce(array_agg(o.schedule_assignment_id order by o.schedule_assignment_id), '{}') into v
    from public.pay_period pp
   cross join lateral public.pay_period_outstanding_shifts(pp.id, now()) o
   where ((pp.status = 'open' and pp.period_start <= public.t_today()) or public.t_today() between pp.period_start and pp.period_end)
     and o.facility_id in (select public.overseer__my_homes());
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create or replace function pg_temp.dry_ids(p_email text) returns uuid[] language sql as $$
  select coalesce(array_agg(g.schedule_assignment_id order by g.schedule_assignment_id), '{}')
    from public.generate_past_due_timesheet_tasks(true) g
   where g.assignee_email = p_email and g.schedule_assignment_id is not null
$$;

-- snapshot of everything that must not move
create temp table before_snap as
select 'schedule_assignment' t, md5(string_agg(x::text, '|' order by x::text)) h from public.schedule_assignment x
union all select 'timecard', md5(string_agg(x::text, '|' order by x::text)) from public.timecard x
union all select 'user_profile', md5(string_agg(x::text, '|' order by x::text)) from public.user_profile x
union all select 'functional_assignment', md5(string_agg(x::text, '|' order by x::text)) from public.functional_assignment x
union all select 'user_facility_access', md5(string_agg(x::text, '|' order by x::text)) from public.user_facility_access x
union all select 'facility', md5(string_agg(x::text, '|' order by x::text)) from public.facility x
union all select 'pay_period', md5(string_agg(x::text, '|' order by x::text)) from public.pay_period x
union all select 'staff', md5(string_agg(x::text, '|' order by x::text)) from public.staff x;

-- ── 1. the dry run writes nothing and is the default ────────────────────────
do $$
declare n_before int; n_after int; r record; v_rows int;
begin
  select count(*) into n_before from public.task;
  select count(*) into v_rows from public.generate_past_due_timesheet_tasks();   -- default = dry run
  select count(*) into n_after from public.task;
  perform pg_temp.say('dry run is the default and writes no task', n_before = n_after and v_rows > 0, 'rows=' || v_rows);
  perform pg_temp.say('dry run writes no task_event', (select count(*) from public.task_event) = 0);
  perform pg_temp.say('dry run restores the caller''s claim',
    coalesce(current_setting('request.jwt.claims', true), '') = '' and coalesce(current_setting('request.jwt.claim.sub', true), '') = '');
end $$;

-- ── 2. the dry run lists exactly the outstanding-shift rows at each overseer's homes ──
do $$
declare r record; v_exp uuid[]; v_got uuid[];
begin
  for r in select up.id, lower(up.email) as email from public.user_profile up
            where up.email in ('kristine@example.com','diana@example.com','jackee@example.com','lyenna@example.com','edgar@example.com')
            order by up.email loop
    v_exp := pg_temp.expected_ids(r.id);
    v_got := pg_temp.dry_ids(r.email);
    perform pg_temp.say('dry run == pay_period_outstanding_shifts at her homes: ' || r.email, v_exp = v_got,
                        'expected ' || coalesce(array_length(v_exp, 1), 0) || ' got ' || coalesce(array_length(v_got, 1), 0));
  end loop;
  perform pg_temp.say('Kristine has 2 (one current period, one earlier open period)', coalesce(array_length(pg_temp.dry_ids('kristine@example.com'), 1), 0) = 2);
  perform pg_temp.say('Diana has 1',  coalesce(array_length(pg_temp.dry_ids('diana@example.com'), 1), 0) = 1);
  perform pg_temp.say('Jackee has 1', coalesce(array_length(pg_temp.dry_ids('jackee@example.com'), 1), 0) = 1);
  perform pg_temp.say('Lyenna has 0', coalesce(array_length(pg_temp.dry_ids('lyenna@example.com'), 1), 0) = 0);
  -- Edgar: canceled-spelling (E1), card dated another day (E5), plain (E6). NOT: cancelled (E2), card at another home (E3), no caregiver (E4), locked period (E7).
  perform pg_temp.say('Edgar: exactly the three rows the database rule keeps',
    pg_temp.dry_ids('edgar@example.com') = array['d0000000-0000-0000-0000-000000000011','d0000000-0000-0000-0000-000000000015','d0000000-0000-0000-0000-000000000016']::uuid[]);
  perform pg_temp.say('the locked-period shift is never listed',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g where g.schedule_assignment_id = 'd0000000-0000-0000-0000-000000000017'));
  -- who is NOT an overseer or is left out
  perform pg_temp.say('test login (exclude_from_task_assignment) is skipped',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g where g.assignee_email = 'tess@example.com'));
  perform pg_temp.say('inactive overseer is skipped',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g where g.assignee_email = 'ivy@example.com'));
  perform pg_temp.say('only overseers appear (no director / exec / caregiver / owner)',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g
                 where g.assignee_email in ('hank@example.com','eve@example.com','cara@example.com','mgr@example.com')));
  perform pg_temp.say('lease / inactive homes never reach Kristine',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g
                 where g.schedule_assignment_id in ('d0000000-0000-0000-0000-000000000022','d0000000-0000-0000-0000-000000000023')));
  -- a login the lock treats as an overseer is exactly the login the generator treats as one
  declare v_bad int := 0; u record; v_lock boolean; v_has boolean;
  begin
    for u in select up.id, up.email from public.user_profile up where coalesce(up.is_active, false) loop
      perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
      v_lock := public.overseer_lock_applies();
      v_has := exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(u.email)
                        and public.normalize_role(fa.assigned_role) = 'home_overseer');
      if v_lock is distinct from v_has then v_bad := v_bad + 1; end if;
    end loop;
    perform pg_temp.say('overseer_lock_applies() agrees with who the generator treats as an overseer', v_bad = 0, 'disagreements=' || v_bad);
  end;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- ── 3. a real run ───────────────────────────────────────────────────────────
do $$
declare v_names text[];
begin
  update public.tripwire set hits = 0;
  perform * from public.generate_past_due_timesheet_tasks(false);   -- the real run (one result row per shift)
  perform pg_temp.say('real run created one task for each overseer with something past due (4)',
    (select count(*) from public.task where task_type = 'past_due_timesheets') = 4);
  perform pg_temp.say('at most one task per overseer',
    not exists (select 1 from public.task where task_type = 'past_due_timesheets' group by assigned_to having count(*) > 1));
  perform pg_temp.say('Lyenna (nothing past due) and Nora (no homes) get none',
    not exists (select 1 from public.task t join public.user_profile u on u.id = t.assigned_to
                 where t.task_type = 'past_due_timesheets' and u.email in ('lyenna@example.com','nora@example.com','tess@example.com','ivy@example.com')));
  perform pg_temp.say('nobody else gets one (director, exec, caregiver, owner)',
    not exists (select 1 from public.task t join public.user_profile u on u.id = t.assigned_to
                 where t.task_type = 'past_due_timesheets' and u.email in ('hank@example.com','eve@example.com','cara@example.com','mgr@example.com')));

  perform pg_temp.say('no system_alert written (tripwire)', (select hits from public.tripwire where name = 'system_alert') = 0);
  perform pg_temp.say('no system_alert rows at all', (select count(*) from public.system_alert) = 0);
  perform pg_temp.say('no outbound message written (tripwire)', (select hits from public.tripwire where name = 'communication_message') = 0);

  -- the shape of each task
  perform pg_temp.say('task fields: type, source, status, due the next work day, key, creator by role, no reviewer',
    not exists (select 1 from public.task t
                 where t.task_type = 'past_due_timesheets'
                   and not (t.source = 'auto' and t.status = 'pending' and t.due_date = pg_temp.exp_due(public.t_today())
                            and t.priority = 'normal' and t.source_entity_type = 'past_due_timesheets'
                            and t.source_entity_id = md5('past_due_timesheets:' || t.assigned_to::text || ':' || public.t_today()::text)::uuid
                            and t.assigned_by = 'a0000000-0000-0000-0000-000000000001' and t.reviewer_id is null)));

  -- privacy: names ONLY in the description
  select array_agg(x) into v_names from (select first_name x from public.staff union select last_name from public.staff) q where x is not null;
  perform pg_temp.say('no caregiver name in any title',
    not exists (select 1 from public.task t, unnest(v_names) n where t.task_type = 'past_due_timesheets' and t.title ilike '%' || n || '%'));
  perform pg_temp.say('no caregiver name in any acceptance criteria',
    not exists (select 1 from public.task t, unnest(v_names) n where t.task_type = 'past_due_timesheets' and t.acceptance_criteria ilike '%' || n || '%'));
  perform pg_temp.say('no caregiver name in any task_event',
    not exists (select 1 from public.task_event e, unnest(v_names) n where e.detail ilike '%' || n || '%'));
  perform pg_temp.say('descriptions carry the names',
    (select count(*) from public.task t where t.task_type = 'past_due_timesheets' and t.description ~ '[A-Z][a-z]+ [A-Z][a-z]+: shift on') = 4);
  perform pg_temp.say('description holds no email, phone, hours or pay',
    not exists (select 1 from public.task t where t.task_type = 'past_due_timesheets'
                 and (t.description ~ '@' or t.description ~ '\d{3}[-. )]\s?\d{3,4}' or t.description ~* '\m(hours?|pay|rate)\M' or t.description ~ '\$')));
  perform pg_temp.say('Kristine''s description names her two caregivers and her homes, nobody else''s',
    (select t.description from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets') ~ 'Amara Okafor'
    and (select t.description from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets') ~ 'Benito Silva'
    and (select t.description from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets') ~ '#11 Alder House'
    and (select t.description from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets') ~ '#12 Birch House'
    and (select t.description from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets') !~ 'Esi Mensah|Farid Karimi');
  perform pg_temp.say('one "created" event per task, generic text',
    (select count(*) from public.task_event e join public.task t on t.id = e.task_id where e.event = 'created' and t.task_type = 'past_due_timesheets') = 4
    and not exists (select 1 from public.task_event e where e.detail !~ '^Created automatically: \d+ past-due time reports? at \d+ homes?\.$'));
end $$;

-- ── 4. running twice in a day creates nothing new ───────────────────────────
do $$
declare n1 int; n2 int; e1 int; a int; skipped int;
begin
  select count(*) into n1 from public.task where task_type = 'past_due_timesheets';
  select count(*) into e1 from public.task_event;
  select count(*) into skipped from public.generate_past_due_timesheet_tasks(false) g where g.action = 'skipped: already created';
  select count(*) into n2 from public.task where task_type = 'past_due_timesheets';
  perform pg_temp.say('second real run the same day: no new task', n1 = n2 and n2 = 4, n1 || ' -> ' || n2);
  perform pg_temp.say('second real run: no new task_event', e1 = (select count(*) from public.task_event));
  perform pg_temp.say('second real run reports "skipped: already created"', skipped > 0);
  perform pg_temp.say('second run: still no alert, no message',
    (select count(*) from public.system_alert) = 0 and (select hits from public.tripwire where name = 'system_alert') = 0
    and (select hits from public.tripwire where name = 'communication_message') = 0);
  begin
    insert into public.task (title, acceptance_criteria, due_date, task_type, assigned_to, source_entity_id)
    select 'dup', 'dup', public.t_today(), 'past_due_timesheets', t.assigned_to, t.source_entity_id
      from public.task t where t.task_type = 'past_due_timesheets' limit 1;
    perform pg_temp.say('unique index refuses a second task for the same overseer and day', false);
  exception when unique_violation then
    perform pg_temp.say('unique index refuses a second task for the same overseer and day', true);
  end;
end $$;

-- ── 5. yesterday's list is replaced; nobody-past-due closes the earlier task ──
do $$
declare v_old uuid; v_k uuid := 'a0000000-0000-0000-0000-000000000011'; v_l uuid := 'a0000000-0000-0000-0000-000000000014';
        v_d uuid := 'a0000000-0000-0000-0000-000000000012'; v_n uuid := 'a0000000-0000-0000-0000-000000000018';
        v_open_before int; v_ev int;
begin
  -- Pretend every existing task was created yesterday.
  update public.task set source_entity_id = md5('past_due_timesheets:' || assigned_to::text || ':' || (public.t_today() - 1)::text)::uuid,
                         due_date = public.t_today() - 1
   where task_type = 'past_due_timesheets';
  -- Lyenna and Nora had an open task from before, with nothing past due now.
  insert into public.task (title, acceptance_criteria, due_date, task_type, source, assigned_to, assigned_by, status, source_entity_type, source_entity_id)
  select 'old', 'old', public.t_today() - 1, 'past_due_timesheets', 'auto', u, 'a0000000-0000-0000-0000-000000000001', 'pending', 'past_due_timesheets',
         md5('past_due_timesheets:' || u::text || ':' || (public.t_today() - 1)::text)::uuid
    from unnest(array[v_l, v_n]) u;

  perform * from public.generate_past_due_timesheet_tasks(false);

  perform pg_temp.say('Kristine: yesterday''s task closed as replaced, today''s open',
    (select status from public.task where assigned_to = v_k and task_type = 'past_due_timesheets' and due_date = public.t_today() - 1) = 'cancelled'
    and (select review_note from public.task where assigned_to = v_k and task_type = 'past_due_timesheets' and due_date = public.t_today() - 1) = 'Replaced by today''s list.'
    and (select count(*) from public.task where assigned_to = v_k and task_type = 'past_due_timesheets' and status = 'pending' and due_date = pg_temp.exp_due(public.t_today())) = 1);
  perform pg_temp.say('Lyenna and Nora: earlier task closed, nothing new created',
    (select count(*) from public.task where assigned_to in (v_l, v_n) and task_type = 'past_due_timesheets' and status = 'cancelled'
        and review_note = 'Nothing is past due at your homes any more.') = 2
    and (select count(*) from public.task where assigned_to in (v_l, v_n) and task_type = 'past_due_timesheets' and status in ('pending','rework','submitted')) = 0
    and (select count(*) from public.task where assigned_to in (v_l, v_n) and task_type = 'past_due_timesheets' and status = 'pending') = 0);
  perform pg_temp.say('at most one OPEN task per overseer after replacement',
    not exists (select 1 from public.task where task_type = 'past_due_timesheets' and status in ('pending','rework','submitted') group by assigned_to having count(*) > 1));
  perform pg_temp.say('a "superseded" event is written for each closed task',
    (select count(*) from public.task_event e where e.event = 'superseded' and e.to_status = 'cancelled') = (select count(*) from public.task where task_type = 'past_due_timesheets' and status = 'cancelled'));
  perform pg_temp.say('replacement still writes no alert and no message',
    (select count(*) from public.system_alert) = 0 and (select hits from public.tripwire where name = 'system_alert') = 0
    and (select hits from public.tripwire where name = 'communication_message') = 0);

  -- Diana's caregiver files her time report mid-morning, then the job runs again: her open task for today closes too.
  insert into public.timecard (staff_id, facility_id, work_date, schedule_assignment_id)
  select sa.staff_id, sa.facility_id, sa.service_date, sa.id from public.schedule_assignment sa where sa.id = 'd0000000-0000-0000-0000-000000000005';
  perform * from public.generate_past_due_timesheet_tasks(false);
  perform pg_temp.say('everyone caught up: her open task closes, no new one',
    (select count(*) from public.task where assigned_to = v_d and task_type = 'past_due_timesheets' and status in ('pending','rework','submitted')) = 0
    and (select status from public.task where assigned_to = v_d and task_type = 'past_due_timesheets' and due_date = pg_temp.exp_due(public.t_today())) = 'cancelled');
  delete from public.timecard where schedule_assignment_id = 'd0000000-0000-0000-0000-000000000005';
end $$;

-- ── 6. nothing else moved ───────────────────────────────────────────────────
do $$
declare bad text;
begin
  select string_agg(a.t, ', ') into bad
    from before_snap a
    join (
      select 'schedule_assignment' t, md5(string_agg(x::text, '|' order by x::text)) h from public.schedule_assignment x
      union all select 'timecard', md5(string_agg(x::text, '|' order by x::text)) from public.timecard x
      union all select 'user_profile', md5(string_agg(x::text, '|' order by x::text)) from public.user_profile x
      union all select 'functional_assignment', md5(string_agg(x::text, '|' order by x::text)) from public.functional_assignment x
      union all select 'user_facility_access', md5(string_agg(x::text, '|' order by x::text)) from public.user_facility_access x
      union all select 'facility', md5(string_agg(x::text, '|' order by x::text)) from public.facility x
      union all select 'pay_period', md5(string_agg(x::text, '|' order by x::text)) from public.pay_period x
      union all select 'staff', md5(string_agg(x::text, '|' order by x::text)) from public.staff x
    ) b on b.t = a.t
   where a.h is distinct from b.h;
  perform pg_temp.say('no schedule / timecard / people / home / pay-period row changed', bad is null, bad);
  perform pg_temp.say('only past_due_timesheets tasks exist (non-overseers untouched)',
    not exists (select 1 from public.task where task_type is distinct from 'past_due_timesheets'));
end $$;

-- ── 7. the claim is put back, even when the caller already had one ──────────
do $$
declare v_after text; v_sub text;
begin
  perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000099","role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000099', true);
  perform count(*) from public.generate_past_due_timesheet_tasks(true);
  v_after := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  perform pg_temp.say('an existing claim is restored exactly', v_after = '{"sub":"a0000000-0000-0000-0000-000000000099","role":"authenticated"}' and v_sub = 'a0000000-0000-0000-0000-000000000099', v_after || ' / ' || v_sub);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- ── 8. guards ───────────────────────────────────────────────────────────────
do $$
begin
  begin
    perform * from public.generate_past_due_timesheet_tasks(false, null, now());
    perform pg_temp.say('a real run refuses p_now', false);
  exception when sqlstate '22023' then perform pg_temp.say('a real run refuses p_now', true); end;
  begin
    perform * from public.generate_past_due_timesheet_tasks(false, public.t_today());
    perform pg_temp.say('a real run refuses p_date', false);
  exception when sqlstate '22023' then perform pg_temp.say('a real run refuses p_date', true); end;
  perform pg_temp.say('anon, authenticated and PUBLIC cannot execute it',
    not has_function_privilege('anon', 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)', 'execute')
    and not has_function_privilege('service_role', 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)', 'execute'));
end $$;

-- ── 9. a long list is capped, not unbounded ─────────────────────────────────
do $$
declare v_desc text; v_lines int := -1; v_err text; v_more boolean := false;
begin
  begin
    delete from public.task where task_type = 'past_due_timesheets';
    insert into public.schedule_assignment (staff_id, facility_id, service_date, shift_start, shift_end, status)
    select 'c0000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', public.t_today() - 3,
           now() - interval '3 days' - make_interval(mins => g), now() - interval '2 days' - make_interval(mins => g), 'scheduled'
      from generate_series(1, 70) g;
    perform * from public.generate_past_due_timesheet_tasks(false);
    select t.description into v_desc from public.task t where t.assigned_to = 'a0000000-0000-0000-0000-000000000011' and t.task_type = 'past_due_timesheets';
    select count(*) into v_lines from regexp_matches(v_desc, 'shift on', 'g');
    v_more := v_desc ~ 'and 12 more';
    raise exception 'rollback_cap_test';
  exception when others then
    v_err := sqlerrm;
  end;
  perform pg_temp.say('the cap test ran to its rollback', v_err = 'rollback_cap_test', v_err);
  perform pg_temp.say('a long list stops at 60 lines and says how many more', v_lines = 60 and v_more, 'lines=' || v_lines);
end $$;

-- ── 11. the due date is the next work day, for every day of the week ────────
do $$
declare r record; bad text := '';
begin
  for r in select * from (values
      (date '2026-12-07', date '2026-12-08', 'Mon -> Tue'),
      (date '2026-12-08', date '2026-12-09', 'Tue -> Wed'),
      (date '2026-12-09', date '2026-12-10', 'Wed -> Thu'),
      (date '2026-12-10', date '2026-12-11', 'Thu -> Fri'),
      (date '2026-12-11', date '2026-12-14', 'Fri -> Mon'),
      (date '2026-12-12', date '2026-12-14', 'Sat -> Mon'),
      (date '2026-12-13', date '2026-12-14', 'Sun -> Mon'),
      (date '2026-10-30', date '2026-11-02', 'Fri -> Mon across a month end'),
      (date '2026-12-31', date '2027-01-01', 'Thu -> Fri across a year end; a holiday is NOT skipped'),
      (date '2027-01-01', date '2027-01-04', 'Fri -> Mon across a year start')) v(d, want, label) loop
    if public.past_due_task_due_date(r.d) is distinct from r.want then
      bad := bad || r.label || ' got ' || coalesce(public.past_due_task_due_date(r.d)::text, 'null') || '; ';
    end if;
  end loop;
  perform pg_temp.say('due date = next work day (Fri -> Mon), month/year ends, holidays not skipped', bad = '', bad);
  perform pg_temp.say('the due-date helper is not callable by anon, authenticated or PUBLIC',
    not has_function_privilege('anon', 'public.past_due_task_due_date(date)', 'execute')
    and not has_function_privilege('authenticated', 'public.past_due_task_due_date(date)', 'execute')
    and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     where p.oid = 'public.past_due_task_due_date(date)'::regprocedure and a.grantee = 0));
  -- the tasks the generator wrote are due exactly where the helper says (today's key, so a task made today)
  perform pg_temp.say('a task made today is due public.past_due_task_due_date(today), and never today itself',
    not exists (select 1 from public.task t where t.task_type = 'past_due_timesheets' and t.status = 'pending'
                  and (t.due_date is distinct from public.past_due_task_due_date(public.t_today()) or t.due_date <= public.t_today())));
end $$;

-- ── 10. the cron command's hour guard really skips the call ─────────────────
create temp table bumps (n int);
create or replace function pg_temp.bump() returns int language sql as $$ insert into bumps values (1) returning 1 $$;
do $$
declare n_off int; n_on int;
begin
  perform 1 from (select pg_temp.bump() where extract(hour from (now() at time zone 'America/Los_Angeles')) = 99) q;
  select count(*) into n_off from bumps;
  perform pg_temp.say('"select f() where <wrong hour>" does not call f()', n_off = 0);
end $$;

select case when ok then 'PASS ' else 'FAIL ' end || name || coalesce('   [' || detail || ']', '') as result from chk order by n;
select 'SUMMARY: ' || count(*) filter (where ok) || ' pass, ' || count(*) filter (where not ok) || ' fail' from chk;
