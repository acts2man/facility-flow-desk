-- LIVE PROOF for 20261204017000_past_due_timesheet_tasks. NOT TO BE RUN until the owner says "watching".
-- One batch: Part A (read-only look at live) + the migration text + the export function + Part B (checks) + a final RAISE EXCEPTION, so
-- NOTHING persists. Build the batch with:   bash supabase/tests/past_due_timesheet_tasks/assemble_live_proof.sh
-- (it prints the sha256 of the batch to stderr: that is the hash the second agent regenerates and compares.)
-- Reads real people's emails only to label result lines; nothing here is stored (the batch always rolls back).
-- ==== PART A (read-only, before the migration)
begin;
create temp table chk (n serial, name text, ok boolean, detail text);
create or replace function pg_temp.say(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into chk (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail)
$$;
create temp table fp_before (t text, n bigint, h numeric);
create temp table exp_doc (j jsonb);

do $$
declare v_max text; v_t text; v_n bigint; v_h numeric; v_cj boolean := false;
begin
  if to_regclass('cron.job') is not null then
    execute $q$select exists (select 1 from cron.job where jobname = 'past-due-timesheet-tasks-daily')$q$ into v_cj;
  end if;
  select max(version) into v_max from supabase_migrations.schema_migrations;
  perform pg_temp.say('A1 stamp 20261204017000 is later than the live ledger max', v_max < '20261204017000', 'ledger max=' || coalesce(v_max, 'none'));
  perform pg_temp.say('A2 the reused functions exist',
    to_regprocedure('public.pay_period_outstanding_shifts(uuid,timestamptz)') is not null
    and to_regprocedure('public.overseer__my_homes()') is not null
    and to_regprocedure('public.recurring_task_platform_owner()') is not null
    and to_regprocedure('public.normalize_role(text)') is not null
    and to_regprocedure('public.overseer_lock_applies()') is not null);
  perform pg_temp.say('A3 the generator, its index and its cron job do not exist yet',
    to_regprocedure('public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)') is null
    and to_regprocedure('public.past_due_task_due_date(date)') is null
    and not exists (select 1 from pg_indexes where indexname = 'uq_task_past_due_timesheets_once')
    and not v_cj);
  perform pg_temp.say('A4 no task of the new type exists', not exists (select 1 from public.task where task_type = 'past_due_timesheets'));
  perform pg_temp.say('A5 the task columns the generator writes exist',
    (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'task'
        and column_name in ('task_type','title','description','acceptance_criteria','due_date','priority','source','status','assigned_to','assigned_by',
                            'reviewer_id','source_entity_type','source_entity_id')) = 13);
  -- fingerprints of everything that must not move (task itself is excluded: it is the one table the real run writes)
  for v_t in select unnest(array['user_profile','functional_assignment','user_facility_access','schedule_assignment','timecard','pay_period',
                                 'staff','facility','system_alert','communication_thread','communication_message']) loop
    if to_regclass('public.' || v_t) is null then continue; end if;
    execute format('select count(*), coalesce(sum(hashtextextended(x::text, 0)::numeric), 0) from public.%I x', v_t) into v_n, v_h;
    insert into fp_before values (v_t, v_n, v_h);
  end loop;
end $$;

-- ==== MIGRATION GOES HERE (assemble_live_proof.sh inserts the migration file, then the export function)

-- ==== PART B (after the migration, inside the same rolled-back batch)
create or replace function pg_temp.eligible() returns table (id uuid, email text) language sql as $$
  select up.id, lower(up.email)
    from public.user_profile up
   where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
     and exists (select 1 from public.functional_assignment fa
                  where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;

-- the database's own answer, reached by hand with the REAL reused functions, independent of the generator's assembly
create or replace function pg_temp.expected_ids(p_uid uuid) returns uuid[] language plpgsql as $$
declare v uuid[]; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid)::text, true);
  select coalesce(array_agg(o.schedule_assignment_id order by o.schedule_assignment_id), '{}') into v
    from public.pay_period pp
   cross join lateral public.pay_period_outstanding_shifts(pp.id, now()) o
   where ((pp.status = 'open' and pp.period_start <= v_today) or v_today between pp.period_start and pp.period_end)
     and o.facility_id in (select public.overseer__my_homes());
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

do $$
declare
  r record; v_exp uuid[]; v_got uuid[]; v_n int; v_before int; v_after int; v_claims text; v_sub text;
  v_alerts_before bigint; v_msgs_before bigint; v_threads_before bigint; v_tasks_before int;
  v_new int; v_first int; v_second int; v_obs text := ''; v_bad int; v_t text; v_cn bigint; v_ch numeric;
  v_uid uuid; v_cron_active boolean; v_cron_cmd text; v_cron_sched text;
begin
  -- B1 shape and privileges
  perform pg_temp.say('B1 the generator is SECURITY DEFINER',
    (select prosecdef from pg_proc where oid = 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)'::regprocedure));
  perform pg_temp.say('B1b anon, authenticated and PUBLIC cannot execute it',
    not has_function_privilege('anon', 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)', 'execute')
    and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     where p.oid = 'public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)'::regprocedure and a.grantee = 0));
  perform pg_temp.say('B1c the due date is the next work day (Fri -> Mon, Sat -> Mon, Sun -> Mon, holidays not skipped) and its function is not callable by anon / authenticated',
    public.past_due_task_due_date(date '2026-12-07') = date '2026-12-08'
    and public.past_due_task_due_date(date '2026-12-10') = date '2026-12-11'
    and public.past_due_task_due_date(date '2026-12-11') = date '2026-12-14'
    and public.past_due_task_due_date(date '2026-12-12') = date '2026-12-14'
    and public.past_due_task_due_date(date '2026-12-13') = date '2026-12-14'
    and public.past_due_task_due_date(date '2026-12-31') = date '2027-01-01'
    and not has_function_privilege('anon', 'public.past_due_task_due_date(date)', 'execute')
    and not has_function_privilege('authenticated', 'public.past_due_task_due_date(date)', 'execute'));
  perform pg_temp.say('B2 the partial unique index exists',
    exists (select 1 from pg_indexes where indexname = 'uq_task_past_due_timesheets_once'
              and indexdef ilike '%unique%' and indexdef ilike '%source_entity_id%assigned_to%' and indexdef ilike '%past_due_timesheets%'));

  -- B3 the cron job
  if to_regclass('cron.job') is null then
    perform pg_temp.say('B3 pg_cron is present', false, 'cron.job missing: the migration skips registration');
  else
    execute $q$select active, command, schedule from cron.job where jobname = 'past-due-timesheet-tasks-daily'$q$ into v_cron_active, v_cron_cmd, v_cron_sched;
    perform pg_temp.say('B3 the cron job is registered INACTIVE, fires at both UTC hours on weekdays, and only runs in the 7 AM Pacific hour',
      v_cron_active = false and v_cron_sched = '0 14,15 * * 1-5' and v_cron_cmd like '%America/Los_Angeles%' and v_cron_cmd like '%= 7%'
      and v_cron_cmd like '%generate_past_due_timesheet_tasks(false)%',
      'active=' || coalesce(v_cron_active::text, 'null') || ' schedule=' || coalesce(v_cron_sched, 'null'));
    perform pg_temp.say('B3b the cron command carries no secret or token', v_cron_cmd !~* '(token|secret|bearer|eyJ)');
  end if;

  -- B4 live auth.uid() honours the claim the generator sets (the whole design rests on this)
  select id into v_uid from pg_temp.eligible() order by email limit 1;
  if v_uid is null then
    perform pg_temp.say('B4 there is at least one eligible overseer', false, 'no active, non-excluded home_overseer login found');
  else
    v_claims := current_setting('request.jwt.claims', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_uid)::text, true);
    perform pg_temp.say('B4 live auth.uid() reads the borrowed claim', auth.uid() = v_uid);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  end if;

  -- B5 the dry run is the default and writes nothing
  select count(*) into v_before from public.task;
  select count(*) into v_n from public.generate_past_due_timesheet_tasks();
  select count(*) into v_after from public.task;
  perform pg_temp.say('B5 the default call is a dry run and writes no task', v_before = v_after, 'rows=' || v_n);
  perform pg_temp.say('B5b a dry run creates no alert, thread or message',
    (select count(*) from public.system_alert) = (select n from fp_before where t = 'system_alert'));

  -- B6 per overseer: the dry run equals the reused database function over her homes
  for r in select * from pg_temp.eligible() order by email loop
    v_exp := pg_temp.expected_ids(r.id);
    select coalesce(array_agg(g.schedule_assignment_id order by g.schedule_assignment_id), '{}') into v_got
      from public.generate_past_due_timesheet_tasks(true) g where g.assignee_email = r.email and g.schedule_assignment_id is not null;
    perform pg_temp.say('B6 dry run = pay_period_outstanding_shifts at her homes: ' || r.email, v_exp = v_got,
      'database=' || cardinality(v_exp) || ' generator=' || cardinality(v_got));
    v_obs := v_obs || r.email || '=' || cardinality(v_got) || '; ';
  end loop;
  perform pg_temp.say('B6b OBSERVED counts per overseer (compare with the owner''s last read: 2 / 1 / 1 / 0)', true, v_obs);

  -- B7 excluded and inactive logins
  perform pg_temp.say('B7 no login flagged exclude_from_task_assignment, and no inactive login, appears in the dry run',
    not exists (select 1 from public.generate_past_due_timesheet_tasks(true) g
                 join public.user_profile up on lower(up.email) = g.assignee_email
                where coalesce(up.exclude_from_task_assignment, false) or not coalesce(up.is_active, false)));
  perform pg_temp.say('B7b home_overseer logins held back by the flag or by being inactive (info)', true,
    (select count(*) from public.user_profile up
      where exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email)
                      and public.normalize_role(fa.assigned_role) = 'home_overseer')
        and (coalesce(up.exclude_from_task_assignment, false) or not coalesce(up.is_active, false)))::text);

  -- the export for the screen-rule comparison, taken BEFORE the real run so every shift is still listed
  insert into exp_doc select pg_temp.export_for_screen_compare();

  -- B8 a real run
  v_claims := coalesce(current_setting('request.jwt.claims', true), '');
  v_sub := coalesce(current_setting('request.jwt.claim.sub', true), '');
  select count(*) into v_alerts_before from public.system_alert;
  select count(*) into v_msgs_before from public.communication_message;
  select count(*) into v_threads_before from public.communication_thread;
  select count(*) into v_tasks_before from public.task;
  select count(distinct g.assignee_email) into v_first from public.generate_past_due_timesheet_tasks(false) g where g.action = 'created';
  select count(*) into v_new from public.task where task_type = 'past_due_timesheets';
  perform pg_temp.say('B8 a real run creates one task per overseer who has someone past due, and no more',
    v_new = v_first and v_new = (select count(distinct g.assignee_email) from public.generate_past_due_timesheet_tasks(true) g where g.schedule_assignment_id is not null)
    and not exists (select 1 from public.task where task_type = 'past_due_timesheets' group by assigned_to having count(*) > 1),
    'created=' || v_first || ' tasks=' || v_new);
  perform pg_temp.say('B8b no system_alert, thread or message was written',
    (select count(*) from public.system_alert) = v_alerts_before and (select count(*) from public.communication_message) = v_msgs_before
    and (select count(*) from public.communication_thread) = v_threads_before);
  perform pg_temp.say('B8c every new task has the agreed shape',
    not exists (select 1 from public.task t where t.task_type = 'past_due_timesheets'
                  and not (t.status = 'pending' and t.source = 'auto' and t.priority = 'normal' and t.reviewer_id is null
                           and t.due_date = public.past_due_task_due_date((now() at time zone 'America/Los_Angeles')::date)
                           and t.title like 'Past-due time reports at your homes (%)' and t.source_entity_type = 'past_due_timesheets'
                           and t.assigned_to is not null and t.assigned_by is not null)));
  -- privacy: no caregiver name outside the description; nothing but name / home / date / shift end inside it
  select count(*) into v_bad
    from public.task t
    join lateral (select distinct g.caregiver_name from public.generate_past_due_timesheet_tasks(true) g where g.caregiver_name is not null) n on true
   where t.task_type = 'past_due_timesheets'
     and (t.title ilike '%' || n.caregiver_name || '%' or t.acceptance_criteria ilike '%' || n.caregiver_name || '%'
          or exists (select 1 from public.task_event e where e.task_id = t.id and e.detail ilike '%' || n.caregiver_name || '%'));
  perform pg_temp.say('B8d no caregiver name appears in a title, acceptance text or task event', v_bad = 0, 'hits=' || v_bad);
  perform pg_temp.say('B8e no phone number, email address or pay wording appears in any description',
    not exists (select 1 from public.task t where t.task_type = 'past_due_timesheets'
                  and (t.description ~ '[0-9]{3}[-. )]+[0-9]{3}[-. ]+[0-9]{4}' or t.description like '%@%' or t.description ~* '(\$|hourly|pay rate|wage)')));
  perform pg_temp.say('B8f the claim the generator borrowed was put back',
    coalesce(current_setting('request.jwt.claims', true), '') = v_claims and coalesce(current_setting('request.jwt.claim.sub', true), '') = v_sub);

  -- B9 a second run the same day
  select count(distinct g.assignee_email) into v_second from public.generate_past_due_timesheet_tasks(false) g where g.action = 'created';
  perform pg_temp.say('B9 a second real run creates nothing and adds no duplicate',
    v_second = 0 and (select count(*) from public.task where task_type = 'past_due_timesheets') = v_new
    and (v_first = 0 or exists (select 1 from public.generate_past_due_timesheet_tasks(true) g where g.action = 'skipped: already created')),
    'second-run created=' || v_second);

  -- B10 nothing else moved
  perform pg_temp.say('B10 the only tasks written are of the new type', (select count(*) from public.task) = v_tasks_before + v_new);
  perform pg_temp.say('B10b no task of the new type belongs to anyone who is not an eligible overseer',
    not exists (select 1 from public.task t where t.task_type = 'past_due_timesheets' and t.assigned_to not in (select id from pg_temp.eligible())));
  for v_t in select t from fp_before order by t loop
    execute format('select count(*), coalesce(sum(hashtextextended(x::text, 0)::numeric), 0) from public.%I x', v_t) into v_cn, v_ch;
    perform pg_temp.say('B10c unchanged: ' || v_t, (select n = v_cn and h = v_ch from fp_before where t = v_t));
  end loop;

  -- B11 info: what else listens on task (any trigger that could email or alert on an insert)
  perform pg_temp.say('B11 INFO non-internal triggers on public.task', true,
    coalesce((select string_agg(tgname || (case when tgtype & 2 = 2 then ' BEFORE' else ' AFTER' end), ', ' order by tgname)
                from pg_trigger where tgrelid = 'public.task'::regclass and not tgisinternal), 'none'));
end $$;

-- ==== FINAL (always raises, so nothing persists)
do $$
declare v_fail int; v_report text;
begin
  select count(*) into v_fail from chk where not ok;
  select string_agg((case when ok then 'PASS ' else 'FAIL ' end) || name || coalesce('   [' || detail || ']', ''), E'\n' order by n) into v_report from chk;
  raise exception E'LIVE PROOF (rolled back; nothing persisted)\n%\nSUMMARY: % pass, % fail\nEXPORT_JSON: %',
    v_report, (select count(*) from chk where ok), v_fail, (select j::text from exp_doc limit 1);
end $$;
