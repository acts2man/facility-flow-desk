-- Recurring Tasks — proof, run on live inside BEGIN … ROLLBACK. Nothing commits.
--
-- How to run (Supabase MCP execute_sql, or the SQL editor), in this order:
--   begin;
--   <the PRE block below>
--   <paste supabase/migrations/20261117180100_recurring_tasks.sql>
--   <this file from "-- ── A." to the end>
--   rollback;
-- The last statement before ROLLBACK returns one JSON value:
--   tests        every check: test, expected, actual, PASS / FAIL
--   A_rows       every task the job would create on the next 10 work days
--   B_*          the 40-work-day window through Thanksgiving / Christmas / New Year
--   C_recipients who receives each role template, and why
-- Signed-in users are simulated with request.jwt.claims; row security is
-- exercised with SET LOCAL ROLE authenticated (not only as the admin).
--
-- WHAT THIS CANNOT TEST (said plainly):
--   • Two generator runs at the SAME moment. One session cannot run two
--     transactions at once. E7 shows the run holds its advisory lock until it
--     ends (so a concurrent run would wait) and E6 / G7 show a second run on the
--     same day creates nothing. A real two-session race is not exercised.
--   • The reminder sweep (edge function task-reminder-sweep). It is Deno code,
--     not SQL; its change is tested by the separate plan in
--     docs/RECURRING_TASKS.md, not here.
--   • The Tasks page itself. E16 / G8 replay the exact writes the page makes
--     (as the signed-in user), not the browser.
--   • The real cron trigger and the real clock: runs are called with fixed
--     dates (p_date / p_as_of).
-- The script contains TRUNCATE / DELETE statements (all inside the rolled-back
-- transaction); the Supabase MCP may ask for confirmation before running it.

-- ── PRE (paste BEFORE the migration) ──────────────────────────────────────
create temp table _cron_before as
select jobid, jobname, schedule, command, active from cron.job;

-- ── A. Seed dry run: next 10 work days from Mon 2026-11-02 ────────────────
create temp table _r (n serial, test text, expected text, actual text);
create temp table _u as
select lower(email) as email, id from public.user_profile
 where lower(email) in ('sophi.3c09@gmail.com', 'tikotikocaesther@gmail.com',
                        'bookkeeping.department02@gmail.com', 'troy@reputationguardians.net',
                        'ninaj1984@gmail.com');

insert into _r (test, expected, actual)
select 'A0 seed templates after the migration: count | paused', '13 | 13',
       count(*)::text || ' | ' || count(*) filter (where is_paused)::text
  from public.recurring_task_template;

-- The migration gives each seed start_date = the day it is applied (today).
-- The pinned windows below replay dates from Mon 2026-11-02 on, so the seeds'
-- start_date is moved back to Nov 1 INSIDE this rolled-back run only;
-- otherwise every pinned check before today would fail for a date reason.
update public.recurring_task_template set start_date = '2026-11-01' where title not like 'ZZ %';

create temp table _a as
select row_number() over (order by p.occurrence_date, p.template_title, p.recipient_name) as n,
       p.action, p.template_title as template, p.recipient_name as recipient,
       p.recipient_reason as why, p.occurrence_date as created_on, p.due_date
  from public.preview_recurring_tasks('2026-11-02', 10, true) p;

insert into _r (test, expected, actual)
select 'A1 total rows, next 10 work days', '116', count(*)::text from _a
union all
select 'A2 rows on a weekend or Nov 26/27, Dec 25, Jan 1 (created or due)', '0', count(*)::text from _a
 where extract(isodow from created_on) > 5 or extract(isodow from due_date) > 5
    or created_on in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
    or due_date   in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
union all
select 'A3 duplicate template+recipient+due date', '0', count(*)::text
  from (select 1 from _a group by template, recipient, due_date having count(*) > 1) z
union all
select 'A4 actions other than "would create"', '0', count(*)::text from _a where action <> 'would create'
union all
select 'A5 count: ' || x.t, x.e::text, (select count(*) from _a where template = x.t)::text
  from (values ('Run and send time reports to the homes', 10),
               ('Update holds and returns from home messages', 10),
               ('Daily office cleaning', 10),
               ('Order office and kitchen replenishments', 2),
               ('Monthly deep clean', 1),
               ('Send SBAs to the homes and follow up on unsigned ones', 40),
               ('Weekly insurance check', 8),
               ('Check the payment box', 20),
               ('Shred everything in the shred basket', 2),
               ('Check the placement bank account', 1),
               ('Pay out placement agents', 0),
               ('Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week', 2),
               ('Empty all trash cans and take the trash to the dumpster', 10)) as x(t, e)
union all
select 'A10 daily office cleaning no longer mentions trash | trash template is office dept', 'no trash | office',
       (select case when instructions ilike '%trash%' then 'STILL MENTIONS TRASH' else 'no trash' end
          from public.recurring_task_template where title = 'Daily office cleaning') || ' | ' ||
       coalesce((select task_department from public.recurring_task_template
                  where title = 'Empty all trash cans and take the trash to the dumpster'), '-')
union all
select 'A11 Esther: copies per work day in the window (daily person + daily role backups)', '6',
       (select (count(*) / 10)::text from _a
         where recipient = 'Esther Waqalala'
           and template in ('Run and send time reports to the homes', 'Update holds and returns from home messages',
                            'Daily office cleaning', 'Empty all trash cans and take the trash to the dumpster',
                            'Send SBAs to the homes and follow up on unsigned ones', 'Check the payment box'))
union all
select 'A9 placement bank account: Sat Nov 14 → created and due Fri Nov 13', '2026-11-13→2026-11-13',
       string_agg(created_on::text || '→' || due_date::text, ', ') from _a where template = 'Check the placement bank account'
union all
select 'A6 shared SBA: one row per recipient on every day (days with 4 distinct recipients)', '10',
       count(*)::text from (select created_on from _a where template = 'Send SBAs to the homes and follow up on unsigned ones'
                             group by created_on having count(distinct recipient) = 4 and count(*) = 4) z;

-- A-next (informational): the same dry run for the 10 work days starting
-- tomorrow (Pacific), i.e. the dates a live run would actually use. Only
-- generic checks here; the counts above are pinned to the fixed Nov 2 window.
create temp table _an as
select row_number() over (order by p.occurrence_date, p.template_title, p.recipient_name) as n,
       p.action, p.template_title as template, p.recipient_name as recipient,
       p.recipient_reason as why, p.occurrence_date as created_on, p.due_date
  from public.preview_recurring_tasks(((now() at time zone 'America/Los_Angeles')::date + 1), 10, true) p;
insert into _r (test, expected, actual)
select 'A7 next 10 work days from tomorrow: rows on a weekend or holiday', '0', count(*)::text from _an
 where extract(isodow from created_on) > 5 or extract(isodow from due_date) > 5
    or created_on in (select holiday_date from public.holidays) or due_date in (select holiday_date from public.holidays)
union all
select 'A8 next 10 work days from tomorrow: duplicate template+recipient+due date', '0', count(*)::text
  from (select 1 from _an group by template, recipient, due_date having count(*) > 1) z;

-- ── B. 40 work days from Mon 2026-11-16 (through Jan 14 2027) ─────────────
create temp table _b as
select p.* from public.preview_recurring_tasks('2026-11-16', 40, true) p;

insert into _r (test, expected, actual)
select 'B1 window rows on a weekend or holiday (created or due)', '0', count(*)::text from _b
 where extract(isodow from occurrence_date) > 5 or extract(isodow from due_date) > 5
    or occurrence_date in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
    or due_date        in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
union all
select 'B2 window: distinct creation days', '40', count(distinct occurrence_date)::text from _b
union all
select 'B3 monthly deep clean (created → due)', '2026-12-01→2026-12-08, 2027-01-04→2027-01-11',
       string_agg(distinct occurrence_date::text || '→' || due_date::text, ', ' order by occurrence_date::text || '→' || due_date::text)
  from _b where template_title = 'Monthly deep clean'
union all
select 'B4 weekly replenishment Tuesdays', '2026-11-17,2026-11-24,2026-12-01,2026-12-08,2026-12-15,2026-12-22,2026-12-29,2027-01-05,2027-01-12',
       string_agg(distinct occurrence_date::text, ',' order by occurrence_date::text)
  from _b where template_title = 'Order office and kitchen replenishments'
union all
select 'B5 weekly insurance (created → due: last work day of the week)',
       '2026-11-16→2026-11-20, 2026-11-23→2026-11-25, 2026-11-30→2026-12-04, 2026-12-07→2026-12-11, 2026-12-14→2026-12-18, 2026-12-21→2026-12-24, 2026-12-28→2026-12-31, 2027-01-04→2027-01-08, 2027-01-11→2027-01-15',
       string_agg(distinct occurrence_date::text || '→' || due_date::text, ', ' order by occurrence_date::text || '→' || due_date::text)
  from _b where template_title = 'Weekly insurance check'
union all
select 'B6 pay out placement agents (1st; business day BEFORE; due +2 work days)',
       '2026-12-01→2026-12-03, 2026-12-31→2027-01-05',
       string_agg(distinct occurrence_date::text || '→' || due_date::text, ', ' order by occurrence_date::text || '→' || due_date::text)
  from _b where template_title = 'Pay out placement agents'
union all
select 'B7 placement bank account (14th; business day BEFORE)', '2026-12-14→2026-12-14, 2027-01-14→2027-01-14',
       string_agg(distinct occurrence_date::text || '→' || due_date::text, ', ' order by occurrence_date::text || '→' || due_date::text)
  from _b where template_title = 'Check the placement bank account'
union all
select 'B8 shred basket Fridays (holiday Friday → next work day)',
       '2026-11-20,2026-11-30,2026-12-04,2026-12-11,2026-12-18,2026-12-28,2027-01-04,2027-01-08',
       string_agg(distinct occurrence_date::text, ',' order by occurrence_date::text)
  from _b where template_title = 'Shred everything in the shred basket'
union all
select 'B9 placement fees Tuesdays (one combined task each)',
       '2026-11-17,2026-11-24,2026-12-01,2026-12-08,2026-12-15,2026-12-22,2026-12-29,2027-01-05,2027-01-12 | rows=9',
       string_agg(distinct occurrence_date::text, ',' order by occurrence_date::text) || ' | rows=' || count(*)
  from _b where template_title = 'Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week';

-- ── C. Who receives each role template today, and why ─────────────────────
create temp table _c as
select t.title, t.recipient_role, r.full_name, r.reason
  from public.recurring_task_template t
  cross join lateral public.recurring_task_recipients(t.id) r
 where t.recipient_kind = 'role';

insert into _r (test, expected, actual)
select 'C1 recipients: ' || x.t, x.e,
       (select string_agg(full_name || ' (' || reason || ')', '; ' order by full_name) from _c where title = x.t)
  from (values
    ('Send SBAs to the homes and follow up on unsigned ones',
     'Desiree Morales (backup (additional role)); Esther Waqalala (backup (additional role)); Nina Johnson (backup (additional role)); Sophia Castro (main role)'),
    ('Weekly insurance check',
     'Desiree Morales (backup (additional role)); Esther Waqalala (backup (additional role)); Nina Johnson (backup (additional role)); Sophia Castro (main role)'),
    ('Check the payment box',
     'Desiree Morales (main role); Esther Waqalala (backup (additional role))')) as x(t, e);

-- ── D. Cadence cases (direct) ─────────────────────────────────────────────
insert into _r (test, expected, actual)
select 'D1 monthly day 31 (Nov 2026 – Mar 2027; capped / moved past weekends)',
       '2026-11-02,2026-11-30,2026-12-31,2027-02-01,2027-03-01,2027-03-31',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-11-01'::date, '2027-03-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('monthly_day', null, 31, d::date)
union all
select 'D2 weekly Thursday across Thanksgiving (Nov 26+27 → Mon Nov 30)',
       '2026-11-05,2026-11-12,2026-11-19,2026-11-30,2026-12-03',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-11-01'::date, '2026-12-06'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('weekly', 4, null, d::date)
union all
select 'D3 weekly Friday across Christmas (Dec 25 → Mon Dec 28)',
       '2026-12-04,2026-12-11,2026-12-18,2026-12-28',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-12-01'::date, '2026-12-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('weekly', 5, null, d::date)
union all
select 'D4 first work day of Jan 2027 (Jan 1 holiday)', '2027-01-04',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2027-01-01'::date, '2027-01-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('monthly_first_work_day', null, null, d::date)
union all
select 'D6 monthly 14th, business day BEFORE (Nov 14 Sat → Fri Nov 13)', '2026-11-13,2026-12-14,2027-01-14',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-11-01'::date, '2027-01-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('monthly_day', null, 14, d::date, 'previous')
union all
select 'D7 monthly 1st, business day BEFORE (Nov 1 Sun → Fri Oct 30; Jan 1 holiday → Thu Dec 31)',
       '2026-10-30,2026-12-01,2026-12-31',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-10-26'::date, '2027-01-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('monthly_day', null, 1, d::date, 'previous')
union all
select 'D8 due 2 work days after Dec 1 | after Dec 31 (Jan 1 holiday, weekend)', '2026-12-03 | 2027-01-05',
       public.recurring_task_due_date('work_days', 2, '2026-12-01')::text || ' | ' ||
       public.recurring_task_due_date('work_days', 2, '2026-12-31')::text
union all
select 'D9 weekly Friday, business day BEFORE (Dec 25 → Thu Dec 24)', '2026-12-04,2026-12-11,2026-12-18,2026-12-24,2026-12-31',
       string_agg(d::date::text, ',' order by d)
  from generate_series('2026-12-01'::date, '2026-12-31'::date, '1 day') g(d)
 where public.recurring_task_occurs_on('weekly', 5, null, d::date, 'previous');

-- ── E. Behaviour with test templates (seeds stay paused here) ─────────────
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, recipient_role, include_backups, mode,
   cadence, weekday, month_day, due_work_days, start_date, end_date, is_paused, priority)
values
  ('ZZ daily Sophia', 'Test daily.', 'person', (select id from _u where email = 'sophi.3c09@gmail.com'), null, true, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ start-end', 'Test window.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'work_day', null, null, 0, '2026-11-03', '2026-11-04', false, 'normal'),
  ('ZZ each accounting', 'Test each.', 'role', null, 'accounting_manager', true, 'each',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ RSC backups off', 'Test backups off.', 'role', null, 'resident_services_coordinator', false, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ nobody', 'Test fallback.', 'role', null, 'zz_nobody_role', true, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ weekly Monday Esther', 'Test weekly.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'weekly', 1, null, 4, '2026-11-01', null, false, 'normal'),
  ('ZZ shared RSC', 'Test shared miss.', 'role', null, 'resident_services_coordinator', true, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ daily switch', 'Test recipient change.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal'),
  ('ZZ daily due+1', 'Test due next day.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'work_day', null, null, 1, '2026-11-01', null, false, 'normal'),
  ('ZZ due change', 'Test skipped day.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'work_day', null, null, 1, '2026-11-01', null, false, 'normal'),
  ('ZZ paused daily', 'Test pause.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, true, 'shared',
   'work_day', null, null, 0, '2026-11-01', null, false, 'normal');
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, weekday, due_rule, start_date, is_paused)
values
  ('ZZ weekly Thu end-of-week', 'Test holiday merge.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'),
   'shared', 'weekly', 4, 'end_of_week', '2026-11-01', false);

-- D5 "last work day of the week" is refused on a daily template
do $$
declare v text;
begin
  begin
    insert into public.recurring_task_template (title, instructions, recipient_kind, recipient_role, cadence, due_rule)
    values ('ZZ bad', 'x', 'role', 'x', 'work_day', 'end_of_week');
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  insert into _r (test, expected, actual)
  values ('D5 daily template with due-by "last work day of the week"',
          '23514: new row for relation "recurring_task_template" violates check constraint "recurring_task_template_cadence_due_rule_check"', v);
end $$;

-- E1 start/end: dry run Nov 2–5
insert into _r (test, expected, actual)
select 'E1 start 2026-11-03 / end 2026-11-04: creation days', '2026-11-03,2026-11-04',
       string_agg(g.occurrence_date::text, ',' order by g.occurrence_date)
  from generate_series('2026-11-02'::date, '2026-11-05'::date, '1 day') s(d)
  cross join lateral public.generate_recurring_tasks(true, s.d::date) g
 where g.template_title = 'ZZ start-end';

-- Live run Mon 2026-11-02 (test templates only; seeds paused)
create temp table _run1 as select * from public.generate_recurring_tasks(false, '2026-11-02');
-- FL1 the schedule flag did not leak out of the run: a non-manager's forbidden
-- write right after it is still refused (it would pass if the flag were left on).
select set_config('test.leak_task', (select task_id::text from _run1 where template_title = 'ZZ start-end' and action = 'created'
                                     union all select task_id::text from _run1 where template_title = 'ZZ daily switch' and action = 'created' limit 1), true);
select set_config('test.leak_label', 'FL1 right after a generator run, a non-manager due-date change is still refused', true);
select set_config('test.claims_saved', coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}'), true);
do $$
declare v text;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from public.user_profile where lower(email) = 'tikotikocaesther@gmail.com'),
                      'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set due_date = due_date + 1 where id = current_setting('test.leak_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values (current_setting('test.leak_label'),
    '42501: Only an executive director or app manager can change a recurring task''s due date.', v);
  perform set_config('request.jwt.claims', current_setting('test.claims_saved'), true);
end $$;

insert into _r (test, expected, actual)
select 'E2 backups OFF: RSC template goes to main role only', 'Sophia Castro',
       string_agg(recipient_name, ',' order by recipient_name) from _run1 where template_title = 'ZZ RSC backups off'
union all
select 'E3 nobody holds the role: platform owner + routing_warning', 'Troy Johnson | created | routing_warning=1',
       (select string_agg(r.recipient_name || ' | ' || r.action, ',') from _run1 r where r.template_title = 'ZZ nobody')
       || ' | routing_warning=' ||
       (select count(*) from public.task_event e join _run1 r on r.task_id = e.task_id
         where r.template_title = 'ZZ nobody' and e.event = 'routing_warning')::text
union all
select 'E4 each mode: one copy per accounting role holder', 'Desiree Morales,Esther Waqalala',
       string_agg(recipient_name, ',' order by recipient_name) from _run1 where template_title = 'ZZ each accounting';

-- E5 each mode: Desiree finishing does NOT close Esther's copy
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _u where email = 'bookkeeping.department02@gmail.com'), 'role', 'authenticated')::text, true);
update public.task x set status = 'approved', reviewed_at = now(), closed_at = now()
 where x.id = (select task_id from _run1 where template_title = 'ZZ each accounting' and recipient_name = 'Desiree Morales');
insert into _r (test, expected, actual)
select 'E5 each mode: Esther''s copy after Desiree is done', 'pending',
       (select x.status from public.task x
         where x.id = (select task_id from _run1 where template_title = 'ZZ each accounting' and recipient_name = 'Esther Waqalala'))
union all
select 'E5b each mode: Desiree''s open alerts after done (task_id or source_entity link)', '0',
       (select count(*) from public.system_alert a
         where a.resolved_at is null
           and (a.task_id = (select task_id from _run1 where template_title = 'ZZ each accounting' and recipient_name = 'Desiree Morales')
                or (a.source_entity_type = 'task'
                    and a.source_entity_id = (select task_id::text from _run1 where template_title = 'ZZ each accounting' and recipient_name = 'Desiree Morales'))))::text;

-- E6/E7 two runs: the second creates nothing; the run holds the advisory lock
create temp table _run1b as select * from public.generate_recurring_tasks(false, '2026-11-02');
insert into _r (test, expected, actual)
select 'E6 second run same day: rows created', '0', count(*)::text from _run1b where action like 'created%'
union all
select 'E7 generator holds its advisory lock until commit (a concurrent run waits, then skips)', 'true',
       exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted)::text;

-- Before Tuesday: 'ZZ daily switch' moves from Esther to Sophia (Reassign NOT
-- pressed); 'ZZ due change' is shortened from due +1 to same day.
update public.recurring_task_template
   set recipient_user_id = (select id from _u where email = 'sophi.3c09@gmail.com')
 where title = 'ZZ daily switch';
update public.recurring_task_template set due_work_days = 0 where title = 'ZZ due change';
update public.recurring_task_template set is_paused = true where title = 'ZZ paused daily';

-- Live run Tue 2026-11-03: daily copies whose due date passed are replaced
create temp table _run2 as select * from public.generate_recurring_tasks(false, '2026-11-03');
insert into _r (test, expected, actual)
select 'E8 superseded: Sophia''s Monday daily copy', 'cancelled | Not completed — replaced by today''s task | superseded events=1 | open alerts=0',
       (select x.status || ' | ' || x.review_note || ' | superseded events=' ||
               (select count(*) from public.task_event e where e.task_id = x.id and e.event = 'superseded') ||
               ' | open alerts=' ||
               (select count(*) from public.system_alert a where a.resolved_at is null
                  and (a.task_id = x.id or (a.source_entity_type = 'task' and a.source_entity_id = x.id::text)))
          from public.task x
         where x.id = (select task_id from _run1 where template_title = 'ZZ daily Sophia'))
union all
select 'E9 Sophia''s Tuesday daily copy', 'pending',
       (select x.status from public.task x where x.id = (select task_id from _run2 where template_title = 'ZZ daily Sophia' and action = 'created'))
union all
select 'E10 recurring_task_missed: the superseded day', 'ZZ daily Sophia | not_completed | Sophia Castro | 2026-11-02',
       (select string_agg(m.template_title || ' | ' || m.kind || ' | ' || array_to_string(m.assignee_names, ', ') || ' | ' || m.task_date, ',')
          from public.recurring_task_missed m where m.template_title = 'ZZ daily Sophia')
union all
select 'N1 shared miss: ONE row for the day, listing all 4 assignees', '1 | Desiree Morales, Esther Waqalala, Nina Johnson, Sophia Castro',
       (select count(*) || ' | ' ||
               coalesce((select string_agg(n, ', ' order by n) from unnest(min(m.assignee_names)) n), '-')
          from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ shared RSC' and m.task_date = '2026-11-02' and m.kind = 'not_completed')
union all
select 'N2 shared miss: the 4 Monday copies cancelled, 4 superseded events', 'cancelled x4 | superseded=4',
       (select string_agg(distinct x.status, ',') || ' x' || count(*) || ' | superseded=' ||
               (select count(*) from public.task_event e join _run1 r on r.task_id = e.task_id
                 where r.template_title = 'ZZ shared RSC' and e.event = 'superseded')
          from public.task x join _run1 r on r.task_id = x.id where r.template_title = 'ZZ shared RSC')
union all
select 'N3 former recipient''s copy: status | note | superseded events | miss rows', 'cancelled | Not completed — recipient changed | 0 | 0',
       (select x.status || ' | ' || x.review_note || ' | ' ||
               (select count(*) from public.task_event e where e.task_id = x.id and e.event = 'superseded') || ' | ' ||
               (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
                 where t.title = 'ZZ daily switch')
          from public.task x where x.id = (select task_id from _run1 where template_title = 'ZZ daily switch'))
union all
select 'N3b new recipient got Tuesday''s copy', 'Sophia Castro',
       (select string_agg(recipient_name, ',') from _run2 where template_title = 'ZZ daily switch' and action = 'created')
union all
select 'N4 daily due +1: Monday copy (due Tue) still open on Tuesday', 'pending',
       (select x.status from public.task x where x.id = (select task_id from _run1 where template_title = 'ZZ daily due+1'))
union all
select 'N5 due-by shortened: Tuesday skipped and recorded as skipped_day', '1 | 0',
       (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ due change' and m.kind = 'skipped_day' and m.task_date = '2026-11-03')::text || ' | ' ||
       (select count(*) from public.recurring_task_occurrence o join public.recurring_task_template t on t.id = o.template_id
         where t.title = 'ZZ due change' and o.occurrence_date = '2026-11-03')::text
union all
select 'N6 each mode miss lists only who did not finish', 'Esther Waqalala',
       (select array_to_string(m.assignee_names, ', ')
          from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ each accounting' and m.task_date = '2026-11-02');

insert into _r (test, expected, actual)
select 'P1 paused daily template: Monday copy | note | miss rows', 'cancelled | Template paused | 0',
       (select x.status || ' | ' || x.review_note || ' | ' ||
               (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
                 where t.title = 'ZZ paused daily')
          from public.task x where x.id = (select task_id from _run1 where template_title = 'ZZ paused daily'));

-- ── Guard on recurring copies, as signed-in users ─────────────────────────
-- Ids travel in settings; no temp table is read while the role is switched.
select set_config('test.gd_task',
  (select task_id::text from _run2 where template_title = 'ZZ daily due+1' and action = 'created'), true);
select set_config('test.hm_task',
  (select task_id::text from _run2 where template_title = 'ZZ daily Sophia' and action = 'created'), true);
select set_config('test.nina', (select id::text from _u where email = 'ninaj1984@gmail.com'), true);
select set_config('test.esther', (select id::text from _u where email = 'tikotikocaesther@gmail.com'), true);
select set_config('test.zz_tpl', (select id::text from public.recurring_task_template where title = 'ZZ due change'), true);
select set_config('test.cx_task', (select task_id::text from _run1 where template_title = 'ZZ each accounting' and recipient_name = 'Esther Waqalala'), true);
-- An ordinary task of Esther's, for GD12 (re-typing into a recurring task).
insert into public.task (title, acceptance_criteria, due_date, status, task_type, source, assigned_to)
values ('ZZ ordinary task', 'x', '2026-11-04', 'pending', 'task', 'manual', (select id from _u where email = 'tikotikocaesther@gmail.com'));
select set_config('test.plain_task', (select id::text from public.task where title = 'ZZ ordinary task'), true);
do $$
declare v text; n int;
begin
  -- Esther: assignee, not a manager, not the Operations token holder
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.esther'), 'role', 'authenticated')::text, true);

  begin
    execute 'set local role authenticated';
    update public.task set due_date = due_date + 7 where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD1 assignee moves the due date of her own copy',
    '42501: Only an executive director or app manager can change a recurring task''s due date.', v);

  begin
    execute 'set local role authenticated';
    update public.task set assigned_to = current_setting('test.nina')::uuid where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD2 assignee hands her copy to someone else',
    '42501: Only an executive director, app manager or Operations can change a recurring task''s assignee.', v);

  begin
    execute 'set local role authenticated';
    update public.task set status = 'submitted', submitted_at = now() where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD3 assignee submits a copy that has no reviewer',
    '42501: A recurring task can be submitted for review only when it already has a reviewer; with no reviewer, use Mark done.', v);

  begin
    execute 'set local role authenticated';
    update public.task set status = 'cancelled' where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD9 assignee cancels her own copy',
    '42501: Only an executive director or app manager can cancel a recurring task.', v);

  begin
    execute 'set local role authenticated';
    update public.task set reviewer_id = current_setting('test.nina')::uuid, status = 'submitted', submitted_at = now()
     where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD10 assignee sets a reviewer and submits in one save',
    '42501: Only an executive director or app manager can change a recurring task''s reviewer.', v);

  begin
    execute 'set local role authenticated';
    update public.task set task_type = 'task' where id = current_setting('test.gd_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD11 assignee re-types her copy into an ordinary task',
    '42501: A recurring task cannot be re-typed or re-linked.', v);

  begin
    execute 'set local role authenticated';
    update public.task set task_type = 'recurring_task' where id = current_setting('test.plain_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD12 assignee re-types an ordinary task into a recurring one',
    '42501: A recurring task cannot be re-typed or re-linked.', v);

  begin
    execute 'set local role authenticated';
    update public.task set status = 'approved', reviewed_at = now() where id = current_setting('test.cx_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD14 assignee turns her superseded (missed) copy into done',
    '42501: Only an executive director or app manager can reopen a closed recurring task.', v);

  begin
    execute 'set local role authenticated';
    update public.task set priority = 'high' where id = current_setting('test.gd_task')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD4 assignee edits another field (priority) — still allowed', 'allowed, rows=1', v);

  -- The reminder sweep's own updates (service_role, no signed-in user)
  perform set_config('request.jwt.claims', '{}', true);
  begin
    execute 'set local role service_role';
    update public.task
       set reminder_stage = 'due', last_reminder_at = now(),
           escalated_at = now(), escalated_to = current_setting('test.nina')::uuid
     where id = current_setting('test.gd_task')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD5 reminder sweep (service_role) updates reminder / escalation fields', 'allowed, rows=1', v);
  update public.task set reminder_stage = null, last_reminder_at = null, escalated_at = null, escalated_to = null, priority = 'normal'
   where id = current_setting('test.gd_task')::uuid;

  begin
    execute 'set local role service_role';
    insert into public.recurring_task_miss (template_id, task_date, kind)
    values (current_setting('test.zz_tpl')::uuid, '2026-11-05', 'skipped_day');
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD6 service_role writes a miss row',
    '42501: permission denied for table recurring_task_miss', v);

  -- Troy (manager) moves Sophia's Tuesday daily copy to Nina by hand
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from public.user_profile where lower(email) = 'troy@reputationguardians.net'),
                      'role', 'authenticated')::text, true);   -- looked up as the admin, before the role switch
  begin
    execute 'set local role authenticated';
    update public.task set assigned_to = current_setting('test.nina')::uuid where id = current_setting('test.hm_task')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD7 manager moves a daily copy by hand', 'allowed, rows=1', v);
end $$;

-- Live run Wed 2026-11-04
create temp table _run2w as select * from public.generate_recurring_tasks(false, '2026-11-04');
insert into _r (test, expected, actual)
select 'GD8 hand-moved copy (Sophia → Nina) not done: note | miss counted for', 'Not completed — replaced by today''s task | Sophia Castro',
       (select x.review_note from public.task x where x.id = current_setting('test.hm_task')::uuid) || ' | ' ||
       (select array_to_string(m.assignee_names, ', ')
          from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ daily Sophia' and m.task_date = '2026-11-03' and m.kind = 'not_completed');
insert into _r (test, expected, actual)
select 'N7 daily due +1 on Wednesday: Monday copy | Tuesday copy', 'cancelled | pending',
       (select x.status from public.task x where x.id = (select task_id from _run1 where template_title = 'ZZ daily due+1'))
       || ' | ' ||
       (select x.status from public.task x where x.id = (select task_id from _run2 where template_title = 'ZZ daily due+1' and action = 'created'));

-- Live run Mon 2026-11-09: weekly copies are NOT superseded
create temp table _run3 as select * from public.generate_recurring_tasks(false, '2026-11-09');
insert into _r (test, expected, actual)
select 'P2 ended daily template (end Nov 4): Nov 4 copy | note | counted', 'cancelled | Template ended | 0',
       (select x.status || ' | ' || x.review_note || ' | ' ||
               (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
                 where t.title = 'ZZ start-end' and m.task_date = '2026-11-04')
          from public.task x where x.id = (select task_id from _run2w where template_title = 'ZZ start-end' and action = 'created'));
insert into _r (test, expected, actual)
select 'E11 weekly: Nov 2 copy still open after Nov 9 copy created', 'pending,pending',
       string_agg(x.status, ',' order by o.occurrence_date)
  from public.task x join public.recurring_task_occurrence o on o.id = x.source_entity_id
  join public.recurring_task_template t on t.id = o.template_id
 where t.title = 'ZZ weekly Monday Esther';

-- E12 reassign (move) on Wednesday Nov 11 for the weekly task created Monday Nov 9
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _u where email = 'troy@reputationguardians.net'), 'role', 'authenticated')::text, true);
update public.recurring_task_template
   set recipient_user_id = (select id from _u where email = 'sophi.3c09@gmail.com')
 where title = 'ZZ weekly Monday Esther';
-- Give the Nov 9 copy the old assignee's state, to prove the move resets it.
select set_config('test.wk_task', (select task_id::text from _run3 where template_title = 'ZZ weekly Monday Esther' and action = 'created'), true);
update public.task
   set acknowledged_at = now(), acknowledged_by = (select id from _u where email = 'tikotikocaesther@gmail.com'),
       reminder_stage = 'due', last_reminder_at = now(),
       escalated_at = now(), escalated_to = (select id from _u where email = 'troy@reputationguardians.net'),
       snoozed_until = '2026-11-20', question_pending_since = now()
 where id = current_setting('test.wk_task')::uuid;
create temp table _re1 as
select * from public.recurring_task_reassign_open(
  (select id from public.recurring_task_template where title = 'ZZ weekly Monday Esther'), '2026-11-11');
select set_config('test.leak_task', (select task_id::text from _run3 where template_title = 'ZZ daily due+1' and action = 'created'), true);
select set_config('test.leak_label', 'FL2 right after Reassign, a non-manager due-date change is still refused', true);
select set_config('test.claims_saved', coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}'), true);
do $$
declare v text;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from public.user_profile where lower(email) = 'tikotikocaesther@gmail.com'),
                      'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set due_date = due_date + 1 where id = current_setting('test.leak_task')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values (current_setting('test.leak_label'),
    '42501: Only an executive director or app manager can change a recurring task''s due date.', v);
  perform set_config('request.jwt.claims', current_setting('test.claims_saved'), true);
end $$;
insert into _r (test, expected, actual)
select 'E12 reassign Wednesday: every open weekly copy (Nov 2 and Nov 9) moves', 'moved → Sophia Castro, moved → Sophia Castro',
       string_agg(action || ' → ' || coalesce(recipient_name, '-'), ', ') from _re1
union all
select 'E13 moved Nov 9 copy: assignee | open alerts | alert owner', 'Sophia Castro | 1 | Sophia Castro',
       (select public.recurring_task_person_name(x.assigned_to) || ' | ' ||
               (select count(*) from public.system_alert a where a.resolved_at is null and a.task_id = x.id) || ' | ' ||
               (select public.recurring_task_person_name(a.assigned_to_user_id::uuid) from public.system_alert a
                 where a.resolved_at is null and a.task_id = x.id)
          from public.task x where x.id = current_setting('test.wk_task')::uuid)
union all
select 'E13b moved copy: acknowledge / reminder / escalation / snooze / question fields reset', 'all null',
       (select case when acknowledged_at is null and acknowledged_by is null and reminder_stage is null
                         and last_reminder_at is null and escalated_at is null and escalated_to is null
                         and snoozed_until is null and question_pending_since is null
                    then 'all null' else 'NOT reset' end
          from public.task where id = current_setting('test.wk_task')::uuid);

-- N8 a daily template's earlier copy is never moved (it is about to be replaced)
update public.recurring_task_template
   set recipient_user_id = (select id from _u where email = 'sophi.3c09@gmail.com')
 where title = 'ZZ daily due+1';
create temp table _re0 as
select * from public.recurring_task_reassign_open(
  (select id from public.recurring_task_template where title = 'ZZ daily due+1'), '2026-11-10');
insert into _r (test, expected, actual)
select 'N8 daily template, no copy created today: Reassign result | Nov 9 copy still held by',
       'nothing to reassign: no open task created today for this template | Esther Waqalala',
       (select string_agg(action, ', ') from _re0) || ' | ' ||
       (select public.recurring_task_person_name(x.assigned_to) from public.task x
         where x.id = (select task_id from _run3 where template_title = 'ZZ daily due+1' and action = 'created'));

-- E14 reassign cancel: "each accounting" with backups OFF → Esther's Nov 9 copy cancelled
update public.recurring_task_template set include_backups = false where title = 'ZZ each accounting';
create temp table _re2 as
select * from public.recurring_task_reassign_open(
  (select id from public.recurring_task_template where title = 'ZZ each accounting'), '2026-11-09');
insert into _r (test, expected, actual)
select 'E14 reassign with backups OFF: result', 'cancelled → Esther Waqalala',
       string_agg(action || ' → ' || coalesce(recipient_name, '-'), ', ') from _re2;

-- E15 reassign when the template resolves to nobody → platform owner, not cancelled
update public.recurring_task_template set recipient_role = 'zz_nobody_role' where title = 'ZZ RSC backups off';
create temp table _re3 as
select * from public.recurring_task_reassign_open(
  (select id from public.recurring_task_template where title = 'ZZ RSC backups off'), '2026-11-09');
insert into _r (test, expected, actual)
select 'E15 reassign to nobody: result + routing_warning', 'moved → Troy Johnson | routing_warning=1',
       (select string_agg(action || ' → ' || coalesce(recipient_name, '-'), ', ') from _re3) || ' | routing_warning=' ||
       (select count(*) from public.task_event e where e.task_id = (select task_id from _re3 limit 1) and e.event = 'routing_warning')::text;

-- E16 "Mark done" exactly as the Tasks page does it, as the signed-in assignee,
-- on a copy with NO reviewer (Tasks.jsx submitMutation, no-reviewer branch):
-- task update → two task_event rows → resolve the task's alerts.
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _u where email = 'sophi.3c09@gmail.com'), 'role', 'authenticated')::text, true);
-- The task id travels in a setting, so the signed-in part touches no temp table.
select set_config('test.md_task',
  (select task_id::text from _run3 where template_title = 'ZZ daily Sophia' and action = 'created'), true);
set local role authenticated;
update public.task
   set status = 'approved', reviewed_at = now(), closed_at = now(), last_activity_at = now(),
       first_submitted_at = coalesce(first_submitted_at, now()), snoozed_until = null
 where id = current_setting('test.md_task')::uuid;
insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
values (current_setting('test.md_task')::uuid, 'submitted', 'pending', 'approved', auth.uid(), 'self-closed (no reviewer)');
insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
values (current_setting('test.md_task')::uuid, 'approved', 'pending', 'approved', auth.uid(), 'self-closed (no reviewer)');
update public.system_alert
   set resolved_at = now(), resolved_by = 'sophi.3c09@gmail.com'
 where source_entity_type = 'task' and source_entity_id = current_setting('test.md_task') and resolved_at is null;
reset role;
insert into _r (test, expected, actual)
select 'E16 Mark done (guard in place), no reviewer, as signed-in assignee: status | completed_flag | reviewer | open alerts',
       'approved | true | none | 0',
       (select x.status || ' | ' || x.completed_flag || ' | ' || coalesce(x.reviewer_id::text, 'none') || ' | ' ||
               (select count(*) from public.system_alert a where a.resolved_at is null
                  and (a.task_id = x.id or (a.source_entity_type = 'task' and a.source_entity_id = x.id::text)))
          from public.task x where x.id = current_setting('test.md_task')::uuid);

-- ── F. Row security as the signed-in role ─────────────────────────────────
-- Non-manager (Sophia) — every write refused, reads empty except holidays.
do $$
declare
  v text; n int; o int;
  v_task uuid := (select task_id from _run3 where template_title = 'ZZ daily Sophia' and action = 'created');
  v_occ  uuid := (select id from public.recurring_task_occurrence limit 1);
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from _u where email = 'sophi.3c09@gmail.com'), 'role', 'authenticated')::text, true);

  execute 'set local role authenticated';
  select count(*) into n from public.recurring_task_template;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F1 non-manager sees templates', '0', n::text);

  execute 'set local role authenticated';
  select count(*) into n from public.recurring_task_occurrence;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F2 non-manager sees occurrences', '0', n::text);

  -- F3: count as the database owner first (row security does not apply), then
  -- as the signed-in non-manager. Same number = they can read every holiday;
  -- the owner count must also be at least 10, so an empty table cannot pass.
  select count(*) into o from public.holidays;
  execute 'set local role authenticated';
  select count(*) into n from public.holidays;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F3 non-manager can read holidays (same count as the owner; owner count >= 10)',
    o::text || ' | owner count >= 10: true', n::text || ' | owner count >= 10: ' || (o >= 10)::text);

  begin
    execute 'set local role authenticated';
    insert into public.holidays (holiday_date, name) values ('2026-11-11', 'x');
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F4 non-manager insert holiday', '42501', v);

  execute 'set local role authenticated';
  delete from public.holidays where holiday_date = '2026-12-25';
  get diagnostics n = row_count;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F5 non-manager delete holiday: rows', '0', n::text);

  begin
    execute 'set local role authenticated';
    execute 'truncate public.holidays';
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F6 non-manager truncate holidays', '42501', v);

  begin
    execute 'set local role authenticated';
    insert into public.recurring_task_template (title, instructions, recipient_kind, recipient_role, cadence)
    values ('x', 'x', 'role', 'x', 'work_day');
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F7 non-manager insert template', '42501', v);

  begin
    execute 'set local role authenticated';
    update public.recurring_task_occurrence set due_date = due_date + 1 where id = v_occ;
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F8 signed-in update occurrence', '42501', v);

  begin
    execute 'set local role authenticated';
    insert into public.task (task_type, source, title, acceptance_criteria, due_date, status, assigned_to,
                             source_entity_type, source_entity_id)
    values ('recurring_task', 'auto', 'forged', 'x', '2026-11-09', 'pending', auth.uid(),
            'recurring_task_occurrence', v_occ);
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F9 signed-in forge a recurring_task row',
    '42501: Recurring tasks are created by the recurring task schedule, not by hand.', v);

  begin
    execute 'set local role authenticated';
    update public.task set source_entity_id = gen_random_uuid() where id = v_task;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F10 assignee re-links own recurring copy',
    '42501: A recurring task cannot be re-typed or re-linked.', v);

  begin
    execute 'set local role authenticated';
    perform * from public.generate_recurring_tasks(true, '2026-11-02');
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F11 signed-in call generator', '42501', v);

  begin
    execute 'set local role authenticated';
    perform * from public.preview_recurring_tasks('2026-11-02', 1, true);
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F12 non-manager preview', '42501', v);

  begin
    execute 'set local role authenticated';
    perform * from public.recurring_task_reassign_open((select id from public.recurring_task_template limit 1));
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F13 non-manager reassign', '42501', v);

  execute 'set local role authenticated';
  select count(*) into n from public.recurring_task_miss;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F17 non-manager sees misses', '0', n::text);

  -- A forged 'superseded' event on her own copy: the insert itself succeeds
  -- (task_event allows it), and the miss record must not change. Fails if the
  -- insert is refused (then the check proves nothing) or if any miss appears.
  select count(*) into n from public.recurring_task_miss;
  begin
    execute 'set local role authenticated';
    insert into public.task_event (task_id, event, detail) values (v_task, 'superseded', 'forged');
    v := 'insert allowed';
  exception when others then v := 'insert refused: ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual)
  values ('F18 forged superseded event: insert | miss record', 'insert allowed | misses unchanged',
          v || ' | ' || case when (select count(*) from public.recurring_task_miss) = n
                             then 'misses unchanged' else 'misses CHANGED' end);

  begin
    execute 'set local role authenticated';
    perform public.add_work_days('2026-11-02', 100000);
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F19 add_work_days with a huge count', '22023', v);
end $$;

-- Manager (Troy) — templates visible, holiday editable, preview allowed.
do $$
declare
  v text; n int;
  -- looked up as the admin, BEFORE any role switch, so a temp-table permission
  -- error can never be mistaken for the refusal being tested
  v_copy uuid := (select task_id from _run1 where template_title = 'ZZ shared RSC' limit 1);
  v_tpl  uuid := (select id from public.recurring_task_template limit 1);
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from _u where email = 'troy@reputationguardians.net'), 'role', 'authenticated')::text, true);

  execute 'set local role authenticated';
  select count(*) into n from public.recurring_task_template;
  execute 'reset role';
  insert into _r (test, expected, actual)
  values ('F14 manager sees every template', (select count(*) from public.recurring_task_template)::text, n::text);

  begin
    execute 'set local role authenticated';
    insert into public.holidays (holiday_date, name) values ('2026-11-11', 'Veterans Day (test)');
    v := 'allowed';
  exception when others then v := sqlstate;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual)
  values ('F15 manager adds a holiday; it stops being a work day; created_by stamped',
          'allowed | false | Troy Johnson',
          v || ' | ' || public.is_work_day('2026-11-11')::text || ' | ' ||
          coalesce((select public.recurring_task_person_name(created_by) from public.holidays where holiday_date = '2026-11-11'), '-'));

  execute 'set local role authenticated';
  delete from public.holidays where holiday_date = '2026-11-11';
  get diagnostics n = row_count;
  v := n::text;
  select count(*) into n from public.preview_recurring_tasks('2026-11-02', 1, true);
  execute 'reset role';
  insert into _r (test, expected, actual)
  values ('F16 manager deletes the holiday again (rows) | can preview (rows > 0)', '1 | true', v || ' | ' || (n > 0)::text);

  execute 'set local role authenticated';
  select count(*) into n from public.recurring_task_missed;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F20 manager can read the misses (rows > 0)', 'true', (n > 0)::text);

  begin
    execute 'set local role authenticated';
    insert into public.recurring_task_miss (template_id, task_date, kind)
    values (v_tpl, '2026-11-05', 'skipped_day');
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F21 manager insert into misses',
    '42501: permission denied for table recurring_task_miss', v);

  begin
    execute 'set local role authenticated';
    delete from public.recurring_task_miss;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F22 manager delete misses',
    '42501: permission denied for table recurring_task_miss', v);

  begin
    execute 'set local role authenticated';
    delete from public.task where id = v_copy;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('F23 manager deletes a recurring copy',
    '42501: A recurring task cannot be deleted; cancel it instead.', v);
end $$;

-- ── M. Weekly task merged by a holiday (Thursday, due end of week) ─────────
-- Thu Nov 26 is Thanksgiving → that week's task is created Mon Nov 30, due
-- Fri Dec 4. Thu Dec 3's task would also be due Dec 4 → merged, not a miss.
update public.recurring_task_template set is_paused = true
 where title like 'ZZ %' and title <> 'ZZ weekly Thu end-of-week';
create temp table _m1 as select * from public.generate_recurring_tasks(false, '2026-11-30');
create temp table _m2 as select * from public.generate_recurring_tasks(false, '2026-12-03');
insert into _r (test, expected, actual)
select 'M1 holiday-moved weekly task: created Nov 30, due', 'created | 2026-12-04',
       (select action || ' | ' || due_date from _m1 where template_title = 'ZZ weekly Thu end-of-week')
union all
select 'M2 Dec 3: result', 'merged with the holiday-moved task created 2026-11-30 (due 2026-12-04)',
       (select action from _m2 where template_title = 'ZZ weekly Thu end-of-week')
union all
select 'M3 Dec 3: logged merged_holiday | counted misses', '1 | 0',
       (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ weekly Thu end-of-week' and m.kind = 'merged_holiday')::text || ' | ' ||
       (select count(*) from public.recurring_task_miss m join public.recurring_task_template t on t.id = m.template_id
         where t.title = 'ZZ weekly Thu end-of-week' and m.kind = 'not_completed')::text;

-- ── R. resolve_alert_tasks() must not cancel a recurring copy ─────────────
-- The Tasks page resolves a copy's task_id-linked alert when it reassigns,
-- submits or (tries to) delete it. Then the 15:45 UTC job runs
-- resolve_alert_tasks(). Each copy must stay open and no miss may change.
-- A control ordinary task proves every other task type is still cancelled.
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, reviewer_id, cadence, is_paused)
values
  ('ZZ resolve', 'Test resolve.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'), null, 'work_day', true),
  ('ZZ reviewer', 'Test reviewer.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'),
   (select id from _u where email = 'sophi.3c09@gmail.com'), 'work_day', true);
insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
select md5('zz-occ:' || t.title)::uuid, t.id, '2026-12-07', '2026-12-07'
  from public.recurring_task_template t where t.title in ('ZZ resolve', 'ZZ reviewer');
select set_config('test.ra', public.recurring_task_insert_copy(t, md5('zz-occ:ZZ resolve')::uuid, '2026-12-07',
                  (select id from _u where email = 'sophi.3c09@gmail.com'), 'test', false)::text, true)
  from public.recurring_task_template t where t.title = 'ZZ resolve';
select set_config('test.rd', public.recurring_task_insert_copy(t, md5('zz-occ:ZZ resolve')::uuid, '2026-12-07',
                  (select id from _u where email = 'tikotikocaesther@gmail.com'), 'test', false)::text, true)
  from public.recurring_task_template t where t.title = 'ZZ resolve';
select set_config('test.rb', public.recurring_task_insert_copy(t, md5('zz-occ:ZZ reviewer')::uuid, '2026-12-07',
                  (select id from _u where email = 'tikotikocaesther@gmail.com'), 'test', false)::text, true)
  from public.recurring_task_template t where t.title = 'ZZ reviewer';
-- Control: an ordinary task with a task_id-linked alert.
insert into public.task (title, acceptance_criteria, due_date, status, task_type, source, assigned_to)
values ('ZZ control task', 'x', '2026-12-07', 'pending', 'task', 'manual', (select id from _u where email = 'tikotikocaesther@gmail.com'));
select set_config('test.rc', (select id::text from public.task where title = 'ZZ control task'), true);
insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, description,
                                 action_url, context_key, source_entity_type, source_entity_id, task_id, escalation_status)
values ('test_alert', 'task', 'info', (select id::text from _u where email = 'tikotikocaesther@gmail.com'), 'ZZ control', 'x',
        '/tasks', 'zz_control_' || current_setting('test.rc'), 'task', current_setting('test.rc'),
        current_setting('test.rc')::uuid, 'none');
select set_config('test.miss_before', (select count(*)::text || '/' || coalesce(sum(cardinality(assignee_ids)), 0)::text
                                          from public.recurring_task_miss), true);

do $$
declare v text; n int;
begin
  -- R1 reassign path (Troy, manager): resolve the copy's alerts, add the
  -- client's own alert (no task_id), move the copy to Nina.
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from public.user_profile where lower(email) = 'troy@reputationguardians.net'),
                      'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.system_alert set resolved_at = now(), resolved_by = 'troy'
     where source_entity_type = 'task' and source_entity_id = current_setting('test.ra') and resolved_at is null;
    insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, description,
                                     action_url, context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status)
    values ('task_reassigned', 'task', 'info', current_setting('test.nina'), 'Reassigned to you', 'x',
            '/tasks?task=' || current_setting('test.ra'), 'task_reassigned_' || current_setting('test.ra'),
            'task', current_setting('test.ra'), 'task_module', 'none');
    update public.task set assigned_to = current_setting('test.nina')::uuid where id = current_setting('test.ra')::uuid;
    get diagnostics n = row_count;
    v := 'done, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('R1a manager reassigns a copy the Tasks-page way (alerts, then move)', 'done, rows=1', v);

  -- AP1 assignee tries to approve a copy that has a separate reviewer → refused
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.esther'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set status = 'approved', reviewed_at = now(), closed_at = now() where id = current_setting('test.rb')::uuid;
    v := 'allowed';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('AP1 assignee approves a copy that has a separate reviewer',
    '42501: A recurring task is closed by its assignee (Mark done, when it has no reviewer) or by its reviewer after it is submitted.', v);

  -- R2 submit path (Esther): submit (reviewer set, unchanged) → allowed;
  -- then the Tasks page resolves her alerts.
  begin
    execute 'set local role authenticated';
    update public.task set status = 'submitted', submitted_at = now() where id = current_setting('test.rb')::uuid;
    get diagnostics n = row_count;
    update public.system_alert set resolved_at = now(), resolved_by = 'esther'
     where source_entity_type = 'task' and source_entity_id = current_setting('test.rb') and resolved_at is null;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('AP2 assignee submits a copy that has a reviewer', 'allowed, rows=1', v);

  -- R3 delete path (Esther): alerts resolved first, then the delete is refused.
  begin
    execute 'set local role authenticated';
    update public.system_alert set resolved_at = now(), resolved_by = 'esther'
     where source_entity_type = 'task' and source_entity_id = current_setting('test.rd') and resolved_at is null;
    begin
      delete from public.task where id = current_setting('test.rd')::uuid;
      v := 'deleted';
    exception when others then v := sqlstate || ': ' || sqlerrm;
    end;
  exception when others then v := 'alert step failed: ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('R3a the Tasks-page delete of a copy is refused by the guard',
    '42501: A recurring task cannot be deleted; cancel it instead.', v);
end $$;

-- Control alert resolved, then the job runs.
update public.system_alert set resolved_at = now(), resolved_by = 'test' where context_key = 'zz_control_' || current_setting('test.rc');
create temp table _rat as select public.resolve_alert_tasks() as closed;

insert into _r (test, expected, actual)
select 'R0 the copies'' task_id-linked alerts were resolved before the job ran', '0',
       (select count(*) from public.system_alert a
         where a.task_id in (current_setting('test.ra')::uuid, current_setting('test.rb')::uuid, current_setting('test.rd')::uuid)
           and a.resolved_at is null)::text
union all
select 'R1 reassigned copy after resolve_alert_tasks(): status | holder', 'pending | Nina Johnson',
       (select status || ' | ' || public.recurring_task_person_name(assigned_to) from public.task where id = current_setting('test.ra')::uuid)
union all
select 'R2 submitted copy after resolve_alert_tasks()', 'submitted',
       (select status from public.task where id = current_setting('test.rb')::uuid)
union all
select 'R3 copy whose delete was refused, after resolve_alert_tasks()', 'pending',
       (select status from public.task where id = current_setting('test.rd')::uuid)
union all
select 'R4 control ordinary task with a resolved task_id alert IS still cancelled', 'cancelled',
       (select status from public.task where id = current_setting('test.rc')::uuid)
union all
select 'R5 miss record (rows / names) unchanged by the job', current_setting('test.miss_before'),
       (select count(*)::text || '/' || coalesce(sum(cardinality(assignee_ids)), 0)::text from public.recurring_task_miss);

-- AP3 the reviewer approves the submitted copy → allowed
do $$
declare v text; n int;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', (select id from public.user_profile where lower(email) = 'sophi.3c09@gmail.com'),
                      'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set status = 'approved', reviewed_at = now(), closed_at = now() where id = current_setting('test.rb')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('AP3 reviewer approves the submitted copy', 'allowed, rows=1', v);
end $$;

-- GD13 a copy whose reviewer is its assignee: 'submitted' self-approves
-- (Rule 1), so only the assignee may do it. The template's creator (Desiree,
-- not a manager) can see and update the copy as its assigned_by.
select set_config('request.jwt.claims', '{}', true);
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, reviewer_id, cadence, is_paused, created_by)
values ('ZZ self review', 'Test self review.', 'person', (select id from _u where email = 'tikotikocaesther@gmail.com'),
        (select id from _u where email = 'tikotikocaesther@gmail.com'), 'work_day', true,
        (select id from _u where email = 'bookkeeping.department02@gmail.com'));
insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
select md5('zz-occ:ZZ self review')::uuid, t.id, '2026-12-07', '2026-12-07'
  from public.recurring_task_template t where t.title = 'ZZ self review';
select set_config('test.sr', public.recurring_task_insert_copy(t, md5('zz-occ:ZZ self review')::uuid, '2026-12-07',
                  (select id from _u where email = 'tikotikocaesther@gmail.com'), 'test', false)::text, true)
  from public.recurring_task_template t where t.title = 'ZZ self review';
select set_config('test.desiree', (select id::text from _u where email = 'bookkeeping.department02@gmail.com'), true);
do $$
declare v text; n int;
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.desiree'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set status = 'submitted', submitted_at = now() where id = current_setting('test.sr')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD13a creator (not the assignee) submits a reviewer = assignee copy',
    '42501: A recurring task is closed by its assignee (Mark done, when it has no reviewer) or by its reviewer after it is submitted.', v);

  perform set_config('request.jwt.claims',
    json_build_object('sub', current_setting('test.esther'), 'role', 'authenticated')::text, true);
  begin
    execute 'set local role authenticated';
    update public.task set status = 'submitted', submitted_at = now() where id = current_setting('test.sr')::uuid;
    get diagnostics n = row_count;
    v := 'allowed, rows=' || n;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  execute 'reset role';
  insert into _r (test, expected, actual) values ('GD13b the assignee submits it (closes via Rule 1): result | status',
    'allowed, rows=1 | approved', v || ' | ' || (select status from public.task where id = current_setting('test.sr')::uuid));
end $$;

-- GX the guard exists (this line FAILS if the guard triggers are missing or
-- disabled; GD1–GD3, GD9–GD12, F9, F10, F23 and AP1 also fail without it)
insert into _r (test, expected, actual)
select 'GX guard triggers present and enabled on task', '3',
       (select count(*) from pg_trigger
         where tgrelid = 'public.task'::regclass and not tgisinternal and tgenabled <> 'D'
           and tgname in ('trg_task_recurring_task_guard_ins', 'trg_task_recurring_task_guard_upd',
                          'trg_task_recurring_task_guard_del')
           and tgfoid = 'public.task_recurring_task_guard'::regproc)::text;

-- ── G. Seeds, live, then compared with the dry run ────────────────────────
update public.recurring_task_template set is_paused = true  where title like 'ZZ %';
update public.recurring_task_template set is_paused = false where title not like 'ZZ %';

create temp table _g1 as select * from public.generate_recurring_tasks(false, '2026-11-02');

insert into _r (test, expected, actual)
select 'G1 live run Nov 2 vs dry run Nov 2: rows only in one of them', '0',
       ((select count(*) from (
          select template, recipient, due_date from _a where created_on = '2026-11-02'
          except
          select template_title, recipient_name, due_date from _g1 where action = 'created') z)
      + (select count(*) from (
          select template_title, recipient_name, due_date from _g1 where action = 'created'
          except
          select template, recipient, due_date from _a where created_on = '2026-11-02') z))::text
union all
select 'G2 live run Nov 2: copies created (= dry-run rows for Nov 2)',
       (select count(*) from _a where created_on = '2026-11-02')::text,
       count(*)::text from _g1 where action = 'created'
union all
select 'G3 one task_assigned alert per created copy', (select count(*) from _g1 where action = 'created')::text,
       (select count(*) from public.system_alert a join _g1 g on g.task_id = a.task_id
         where a.alert_type = 'task_assigned' and a.resolved_at is null)::text
union all
select 'G4 created copies with a reviewer', '0',
       (select count(*) from public.task x join _g1 g on g.task_id = x.id where x.reviewer_id is not null)::text
union all
select 'G5 acceptance_criteria starting with "Done when"', '0',
       (select count(*) from public.task x where x.task_type = 'recurring_task' and x.acceptance_criteria ilike 'done when%')::text
union all
select 'G6b seed templates: priority / due-by / non-work-day rule (direct)',
       'Check the payment box=normal/work_days/next; Check the placement bank account=normal/work_days/previous; Daily office cleaning=low/work_days/next; Empty all trash cans and take the trash to the dumpster=normal/work_days/next; Monthly deep clean=low/work_days/next; Order office and kitchen replenishments=low/work_days/next; Pay out placement agents=normal/work_days/previous; Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week=normal/work_days/next; Run and send time reports to the homes=normal/work_days/next; Send SBAs to the homes and follow up on unsigned ones=normal/work_days/next; Shred everything in the shred basket=normal/work_days/next; Update holds and returns from home messages=normal/work_days/next; Weekly insurance check=normal/end_of_week/next',
       (select string_agg(title || '=' || priority || '/' || due_rule || '/' || non_work_day_rule, '; ' order by title)
          from public.recurring_task_template where title not like 'ZZ %')
union all
select 'G6 priorities on the Nov 2 copies (low = cleaning, deep clean)',
       'Check the payment box=normal; Daily office cleaning=low; Empty all trash cans and take the trash to the dumpster=normal; Monthly deep clean=low; Run and send time reports to the homes=normal; Send SBAs to the homes and follow up on unsigned ones=normal; Update holds and returns from home messages=normal; Weekly insurance check=normal',
       (select string_agg(distinct x.title || '=' || x.priority, '; ' order by x.title || '=' || x.priority)
          from public.task x join _g1 g on g.task_id = x.id);

create temp table _g2 as select * from public.generate_recurring_tasks(false, '2026-11-02');
insert into _r (test, expected, actual)
select 'G7 seeds: second run same day creates nothing', '0', count(*)::text from _g2 where action like 'created%';

-- G8 shared: Sophia marks her SBA copy done (Tasks-page path, signed in) → the 3 others close
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from _u where email = 'sophi.3c09@gmail.com'), 'role', 'authenticated')::text, true);
select set_config('test.sb_task',
  (select task_id::text from _g1
    where template_title = 'Send SBAs to the homes and follow up on unsigned ones' and recipient_name = 'Sophia Castro'), true);
set local role authenticated;
update public.task set status = 'approved', reviewed_at = now(), closed_at = now(), last_activity_at = now()
 where id = current_setting('test.sb_task')::uuid;
update public.system_alert set resolved_at = now(), resolved_by = 'sophi.3c09@gmail.com'
 where source_entity_type = 'task' and source_entity_id = current_setting('test.sb_task') and resolved_at is null;
reset role;
insert into _r (test, expected, actual)
select 'G8 shared SBA after Sophia is done: statuses of the 4 copies', 'approved,approved,approved,approved',
       string_agg(x.status, ',') from public.task x join _g1 g on g.task_id = x.id
 where g.template_title = 'Send SBAs to the homes and follow up on unsigned ones'
union all
select 'G9 sibling note', 'Closed automatically - done by Sophia Castro on …',
       (select regexp_replace(min(x.review_note), ' on .*$', ' on …') from public.task x join _g1 g on g.task_id = x.id
         where g.template_title = 'Send SBAs to the homes and follow up on unsigned ones' and g.recipient_name <> 'Sophia Castro')
union all
select 'G10 open alerts left on the 4 SBA copies', '0',
       (select count(*) from public.system_alert a join _g1 g on g.task_id = a.task_id
         where g.template_title = 'Send SBAs to the homes and follow up on unsigned ones' and a.resolved_at is null)::text;

-- ── H. Cron ───────────────────────────────────────────────────────────────
insert into _r (test, expected, actual)
select 'H1 other cron jobs changed, added or removed', '0',
       ((select count(*) from (select * from _cron_before where jobname <> 'recurring-tasks-daily' except
                                select jobid, jobname, schedule, command, active from cron.job where jobname <> 'recurring-tasks-daily') z)
      + (select count(*) from (select jobid, jobname, schedule, command, active from cron.job where jobname <> 'recurring-tasks-daily'
                                except select * from _cron_before) z))::text
union all
select 'H2 recurring-tasks-daily', '7 14 * * 1-5 | active=false',
       (select schedule || ' | active=' || active from cron.job where jobname = 'recurring-tasks-daily');

-- ── Result ────────────────────────────────────────────────────────────────
select json_build_object(
  'summary', (select json_build_object('tests', count(*),
                                       'pass', count(*) filter (where expected = actual),
                                       'fail', count(*) filter (where expected is distinct from actual)) from _r),
  'tests', (select json_agg(json_build_object(
                     'n', n, 'test', test, 'expected', expected, 'actual', actual,
                     'result', case when expected = actual then 'PASS' else 'FAIL' end) order by n) from _r),
  'A_rows', (select json_agg(json_build_object('n', n, 'template', template, 'recipient', recipient,
                                               'why', why, 'created_on', created_on, 'due', due_date) order by n) from _a),
  'A_next_rows', (select json_agg(json_build_object('n', n, 'template', template, 'recipient', recipient,
                                                    'why', why, 'created_on', created_on, 'due', due_date) order by n) from _an),
  'B_rows_per_day', (select json_object_agg(d, c order by d) from (
                       select occurrence_date::text || ' ' || to_char(occurrence_date, 'Dy') d, count(*) c
                         from _b group by occurrence_date) z),
  'B_per_template', (select json_object_agg(template_title, c) from (
                       select template_title, count(*) c from _b group by 1) z),
  'C_recipients', (select json_agg(json_build_object('template', title, 'role', recipient_role,
                                                     'person', full_name, 'why', reason) order by title, reason, full_name) from _c)
);
