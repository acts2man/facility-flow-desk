-- Recurring tasks: payout templates + every_other_week + "create N work days
-- before" (migration 20261118044356_recurring_tasks_payout_templates.sql).
--
-- How to run (live, rolled back): begin; <the PRE block below>;
--   <paste supabase/migrations/20261118044356_recurring_tasks_payout_templates.sql>;
--   <this file from "-- ── P. Payout templates" to the end>; rollback;
-- The run ends in RAISE EXCEPTION, so nothing is saved.
-- Expected dates come from Team Hub ("Caregiver Payout Dates 2026-2027",
-- "Administrator Payout Dates 2026-2027") with the owner's two decisions
-- (2026-11-18): the Jan 1 2027 caregiver payout moves to Thu Dec 31 2026, and
-- 2027-07-05 is a holiday, so the July 2027 admin payout is Fri Jul 2.
-- Signed-in users are simulated with request.jwt.claims + set local role.

-- ── PRE (paste BEFORE the migration) ──────────────────────────────────────
create temp table _cron_before as
select jobid, jobname, schedule, command, active from cron.job;

-- ── P. Payout templates ────────────────────────────────────────────────────
create temp table _r (n serial, test text, expected text, actual text);
create temp table _t as
select id, title from public.recurring_task_template
 where title in ('Caregiver payout prep', 'Admin payout prep (5th)', 'Admin payout prep (20th)');

insert into _r (test, expected, actual)
select 'P0 the three templates (settings)',
       'Admin payout prep (20th)=role:executive_director/backups:true/shared/monthly_day/wd:-/md:20/anchor:-/previous/before:3/due:2/work_days/normal/paused:true/reviewer:-; '
       || 'Admin payout prep (5th)=role:executive_director/backups:true/shared/monthly_day/wd:-/md:5/anchor:-/previous/before:3/due:2/work_days/normal/paused:true/reviewer:-; '
       || 'Caregiver payout prep=role:executive_director/backups:true/shared/every_other_week/wd:5/md:-/anchor:2026-12-04/previous/before:4/due:2/work_days/normal/paused:true/reviewer:-',
       (select string_agg(t.title || '=role:' || t.recipient_role || '/backups:' || t.include_backups || '/' || t.mode
                || '/' || t.cadence || '/wd:' || coalesce(t.weekday::text, '-') || '/md:' || coalesce(t.month_day::text, '-')
                || '/anchor:' || coalesce(t.anchor_date::text, '-') || '/' || t.non_work_day_rule
                || '/before:' || t.create_work_days_before || '/due:' || t.due_work_days || '/' || t.due_rule
                || '/' || t.priority || '/paused:' || t.is_paused || '/reviewer:' || coalesce(t.reviewer_id::text, '-'),
                '; ' order by t.title)
          from public.recurring_task_template t join _t on _t.id = t.id)
union all
select 'P0b instructions (owner''s words)',
       'Admin payout prep (20th)=Complete any manual adjustments for deductions or bonuses before payout day. | '
       || 'Admin payout prep (5th)=Complete any manual adjustments for deductions or bonuses before payout day. | '
       || 'Caregiver payout prep=Complete payout preview, set up all ACH transfers in banks, and send live check preparations to accountant by 7AM the day before payout.',
       (select string_agg(t.title || '=' || t.instructions, ' | ' order by t.title)
          from public.recurring_task_template t join _t on _t.id = t.id)
union all
select 'P1 recipients (each template)',
       'Javier Castro (main role); Mark Labella (main role); Nina Johnson (main role)',
       (select string_agg(distinct x, ' || ') from (
          select string_agg(rr.full_name || ' (' || rr.reason || ')', '; ' order by rr.full_name) as x
            from _t cross join lateral public.recurring_task_recipients(_t.id) rr group by _t.id) z);

-- Created → due for each template over a window (no start_date / pause filter).
create temp table _d as
select _t.title, d::date as created_on,
       public.recurring_task_due_date(t.due_rule, t.due_work_days, d::date) as due_on,
       public.add_work_days(d::date, t.create_work_days_before) as payout_on
  from _t
  join public.recurring_task_template t on t.id = _t.id
  cross join generate_series('2026-11-23'::date, '2027-12-17'::date, '1 day') d
 where public.recurring_task_creates_on(t, d::date);

insert into _r (test, expected, actual)
select 'P2 Caregiver payout prep: created → due (Nov 30 2026 – Sep 2027)',
       '2026-11-30→2026-12-02, 2026-12-14→2026-12-16, 2026-12-24→2026-12-29, 2027-01-11→2027-01-13, 2027-01-25→2027-01-27, '
       || '2027-02-08→2027-02-10, 2027-02-22→2027-02-24, 2027-03-08→2027-03-10, 2027-03-22→2027-03-24, 2027-04-05→2027-04-07, '
       || '2027-04-19→2027-04-21, 2027-05-03→2027-05-05, 2027-05-17→2027-05-19, 2027-05-31→2027-06-02, 2027-06-14→2027-06-16, '
       || '2027-06-28→2027-06-30, 2027-07-12→2027-07-14, 2027-07-26→2027-07-28, 2027-08-09→2027-08-11, 2027-08-23→2027-08-25, '
       || '2027-09-06→2027-09-08, 2027-09-20→2027-09-22',
       (select string_agg(created_on || '→' || due_on, ', ' order by created_on) from _d
         where title = 'Caregiver payout prep' and created_on <= '2027-09-22')
union all
select 'P3 Caregiver payout dates = Team Hub (Jan 1 → Thu Dec 31)',
       '2026-12-04,2026-12-18,2026-12-31,2027-01-15,2027-01-29,2027-02-12,2027-02-26,2027-03-12,2027-03-26,2027-04-09,'
       || '2027-04-23,2027-05-07,2027-05-21,2027-06-04,2027-06-18,2027-07-02,2027-07-16,2027-07-30,2027-08-13,2027-08-27,'
       || '2027-09-10,2027-09-24',
       (select string_agg(payout_on::text, ',' order by created_on) from _d
         where title = 'Caregiver payout prep' and created_on <= '2027-09-22')
union all
select 'P4 Admin payout prep (5th): created → due (Dec 2026 – Dec 2027)',
       '2026-12-01→2026-12-03, 2026-12-30→2027-01-04, 2027-02-02→2027-02-04, 2027-03-02→2027-03-04, 2027-03-31→2027-04-02, '
       || '2027-04-30→2027-05-04, 2027-06-01→2027-06-03, 2027-06-29→2027-07-01, 2027-08-02→2027-08-04, 2027-08-31→2027-09-02, '
       || '2027-09-30→2027-10-04, 2027-11-02→2027-11-04, 2027-11-30→2027-12-02',
       (select string_agg(created_on || '→' || due_on, ', ' order by created_on) from _d where title = 'Admin payout prep (5th)')
union all
select 'P5 Admin payout prep (20th): created → due (Dec 2026 – Dec 2027)',
       '2026-12-15→2026-12-17, 2027-01-15→2027-01-19, 2027-02-16→2027-02-18, 2027-03-16→2027-03-18, 2027-04-15→2027-04-19, '
       || '2027-05-17→2027-05-19, 2027-06-15→2027-06-17, 2027-07-15→2027-07-19, 2027-08-17→2027-08-19, 2027-09-15→2027-09-17, '
       || '2027-10-15→2027-10-19, 2027-11-16→2027-11-18, 2027-12-15→2027-12-17',
       (select string_agg(created_on || '→' || due_on, ', ' order by created_on) from _d where title = 'Admin payout prep (20th)')
union all
select 'P6 Admin (5th) payout dates = Team Hub (Jul 5 2027 → Fri Jul 2)',
       '2026-12-04,2027-01-05,2027-02-05,2027-03-05,2027-04-05,2027-05-05,2027-06-04,2027-07-02,2027-08-05,2027-09-03,'
       || '2027-10-05,2027-11-05,2027-12-03',
       (select string_agg(payout_on::text, ',' order by created_on) from _d where title = 'Admin payout prep (5th)')
union all
select 'P7 Admin (20th) payout dates = Team Hub',
       '2026-12-18,2027-01-20,2027-02-19,2027-03-19,2027-04-20,2027-05-20,2027-06-18,2027-07-20,2027-08-20,2027-09-20,'
       || '2027-10-20,2027-11-19,2027-12-20',
       (select string_agg(payout_on::text, ',' order by created_on) from _d where title = 'Admin payout prep (20th)')
union all
select 'P8 holiday 2027-07-05 added, not a work day',
       'Independence Day (observed) | false',
       (select name from public.holidays where holiday_date = '2027-07-05') || ' | '
       || public.is_work_day('2027-07-05')::text
union all
select 'P9 the 13 existing templates: new rule = old rule on every day Nov 2026 – Dec 2027 (differences)',
       '0',
       (select count(*) from public.recurring_task_template t
          cross join generate_series('2026-11-01'::date, '2027-12-31'::date, '1 day') d
         where t.id not in (select id from _t) and t.title not like 'ZZ %'
           and public.recurring_task_creates_on(t, d::date)
               is distinct from public.recurring_task_occurs_on(t.cadence, t.weekday, t.month_day, d::date, t.non_work_day_rule))::text
union all
select 'P9b the 13 existing templates: count | create_work_days_before ≠ 0 | anchor set',
       '13 | 0 | 0',
       (select count(*) || ' | ' || count(*) filter (where create_work_days_before <> 0) || ' | '
               || count(*) filter (where anchor_date is not null)
          from public.recurring_task_template where id not in (select id from _t) and title not like 'ZZ %')
union all
select 'P10 the four named checks exist on the template table',
       'recurring_task_template_cadence_check, recurring_task_template_cadence_fields_check, recurring_task_template_create_before_range, recurring_task_template_due_days_check',
       (select string_agg(conname, ', ' order by conname) from pg_constraint
         where conrelid = 'public.recurring_task_template'::regclass
           and conname in ('recurring_task_template_cadence_check', 'recurring_task_template_cadence_fields_check',
                           'recurring_task_template_create_before_range', 'recurring_task_template_due_days_check'));

-- P11 bad templates are refused (each inside its own sub-block, rolled back)
do $$
declare v1 text; v2 text; v3 text;
begin
  begin
    insert into public.recurring_task_template (title, instructions, recipient_kind, recipient_role, cadence, weekday, anchor_date)
    values ('ZZ bad anchor', 'x', 'role', 'executive_director', 'every_other_week', 5, '2026-12-03');
    v1 := 'allowed';
  exception when others then v1 := sqlstate || ': ' || sqlerrm;
  end;
  begin
    insert into public.recurring_task_template (title, instructions, recipient_kind, recipient_role, cadence, weekday)
    values ('ZZ no anchor', 'x', 'role', 'executive_director', 'every_other_week', 5);
    v2 := 'allowed';
  exception when others then v2 := sqlstate || ': ' || sqlerrm;
  end;
  begin
    insert into public.recurring_task_template (title, instructions, recipient_kind, recipient_role, cadence, weekday, create_work_days_before)
    values ('ZZ too early', 'x', 'role', 'executive_director', 'weekly', 5, 11);
    v3 := 'allowed';
  exception when others then v3 := sqlstate || ': ' || sqlerrm;
  end;
  insert into _r (test, expected, actual) values
    ('P11a every_other_week with an anchor that is not its weekday',
     '23514: new row for relation "recurring_task_template" violates check constraint "recurring_task_template_cadence_fields_check"', v1),
    ('P11b every_other_week with no anchor',
     '23514: new row for relation "recurring_task_template" violates check constraint "recurring_task_template_cadence_fields_check"', v2),
    ('P11c create 11 work days before',
     '23514: new row for relation "recurring_task_template" violates check constraint "recurring_task_template_create_before_range"', v3);
end $$;

-- P12 the generator's dry run (paused templates included) on chosen days
create temp table _p as
select d::date as run_on, g.*
  from (values ('2026-11-30'::date), ('2026-12-01'), ('2026-12-04'), ('2026-12-24'), ('2026-12-30'), ('2027-06-29')) v(d)
  cross join lateral public.generate_recurring_tasks(true, v.d, true) g
 where g.template_title in (select title from _t);

insert into _r (test, expected, actual)
select 'P12 dry runs: day → template × recipients → due',
       '2026-11-30 Caregiver payout prep ×3 due 2026-12-02; 2026-12-01 Admin payout prep (5th) ×3 due 2026-12-03; '
       || '2026-12-24 Caregiver payout prep ×3 due 2026-12-29; 2026-12-30 Admin payout prep (5th) ×3 due 2027-01-04; '
       || '2027-06-29 Admin payout prep (5th) ×3 due 2027-07-01',
       (select string_agg(x, '; ' order by x) from (
          select run_on || ' ' || template_title || ' ×' || count(*) || ' due ' || min(due_date) as x
            from _p where action = 'would create' group by run_on, template_title) z)
union all
select 'P12b nothing created on the payout Friday itself (Dec 4)', '0',
       (select count(*) from _p where run_on = '2026-12-04')::text;

-- P13 live run on Mon Nov 30 with only the three payout templates unpaused
update public.recurring_task_template set is_paused = true where id not in (select id from _t);
update public.recurring_task_template set is_paused = false where id in (select id from _t);
create temp table _g as select * from public.generate_recurring_tasks(false, '2026-11-30');

insert into _r (test, expected, actual)
select 'P13 Nov 30 live run: copies created (template / recipient / due)',
       'Caregiver payout prep / Javier Castro / 2026-12-02; Caregiver payout prep / Mark Labella / 2026-12-02; Caregiver payout prep / Nina Johnson / 2026-12-02',
       (select string_agg(template_title || ' / ' || recipient_name || ' / ' || due_date, '; ' order by recipient_name)
          from _g where action = 'created')
union all
select 'P13b the copies: type / title / priority / reviewer / done-when = instructions',
       'recurring_task / Caregiver payout prep / normal / none / yes ×3',
       (select string_agg(distinct x.task_type || ' / ' || x.title || ' / ' || x.priority || ' / '
                 || coalesce(x.reviewer_id::text, 'none') || ' / '
                 || case when x.acceptance_criteria = 'Complete payout preview, set up all ACH transfers in banks, and send live check preparations to accountant by 7AM the day before payout.'
                         then 'yes' else 'no' end, '') || ' ×' || count(*)
          from public.task x join _g on _g.task_id = x.id)
union all
select 'P13c one open task_assigned alert per copy', '3',
       (select count(*) from public.system_alert a join _g on _g.task_id = a.task_id
         where a.alert_type = 'task_assigned' and a.resolved_at is null)::text;

create temp table _g2 as select * from public.generate_recurring_tasks(false, '2026-11-30');
insert into _r (test, expected, actual)
select 'P14 second run the same day creates nothing', '0', count(*)::text from _g2 where action like 'created%';

-- P15 shared: Nina marks her copy done on the Tasks page (signed in) → the other two close
select set_config('test.nina_task', (select task_id::text from _g where recipient_name = 'Nina Johnson'), true);
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from public.user_profile where lower(email) = 'ninaj1984@gmail.com'), 'role', 'authenticated')::text, true);
set local role authenticated;
update public.task set status = 'approved', reviewed_at = now(), closed_at = now(), last_activity_at = now()
 where id = current_setting('test.nina_task')::uuid;
reset role;
insert into _r (test, expected, actual)
select 'P15 shared: after Nina''s Mark done, the three copies', 'approved,approved,approved',
       (select string_agg(x.status, ',') from public.task x join _g on _g.task_id = x.id)
union all
select 'P15b the other two carry the sibling note', 'Closed automatically - done by Nina Johnson on … ×2',
       (select regexp_replace(min(x.review_note), ' on .*$', ' on …') || ' ×' || count(*)
          from public.task x join _g on _g.task_id = x.id where _g.recipient_name <> 'Nina Johnson');

-- P16 Delete is refused, even for an executive director
do $$
declare v text;
begin
  begin
    execute 'set local role authenticated';
    delete from public.task where id = current_setting('test.nina_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('P16 delete a payout copy as an executive director',
    '42501: A recurring task cannot be deleted; cancel it instead.', v);
end $$;
select set_config('request.jwt.claims', '{}', true);

-- ── H. Cron ────────────────────────────────────────────────────────────────
insert into _r (test, expected, actual)
select 'H1 cron jobs changed, added or removed', '0',
       ((select count(*) from (select * from _cron_before except select jobid, jobname, schedule, command, active from cron.job) z)
      + (select count(*) from (select jobid, jobname, schedule, command, active from cron.job except select * from _cron_before) z))::text
union all
select 'H2 recurring-tasks-daily', '7 14 * * 1-5 | active=false',
       (select schedule || ' | active=' || active from cron.job where jobname = 'recurring-tasks-daily');

-- ── Result ─────────────────────────────────────────────────────────────────
select json_build_object(
  'summary', (select json_build_object('tests', count(*), 'pass', count(*) filter (where expected = actual),
                                       'fail', count(*) filter (where expected is distinct from actual)) from _r),
  'tests', (select json_agg(json_build_object('n', n, 'test', test, 'expected', expected, 'actual', actual,
                     'result', case when expected = actual then 'PASS' else 'FAIL' end) order by n) from _r));
