-- Behaviour proof for 20261204018000_birthday_heads_up_overseers.sql on the throwaway cluster.
-- Every check prints PASS or raises FAIL (psql runs with ON_ERROR_STOP). People and residents are fictional.
\set ON_ERROR_STOP on
\set o1 '''b0000000-0000-0000-0000-000000000011'''
\set o2 '''b0000000-0000-0000-0000-000000000012'''
\set rsc '''b0000000-0000-0000-0000-000000000002'''
\set tl  '''b0000000-0000-0000-0000-000000000003'''

create schema t;
create table t.seen (who text, n int);
grant usage on schema t to authenticated;
grant all on t.seen to authenticated;

create function pg_temp.ok(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_what; end if;
  raise notice 'PASS: %', p_what;
end $$;

-- A digest of everything this feature must NOT change, and the counts of what it must not write.
create function pg_temp.untouched() returns text language sql as $$
  select md5(concat_ws('|',
    (select string_agg(r::text, '|' order by r::text) from public.resident r),
    (select string_agg(a::text, '|' order by a::text) from public.assignment a),
    (select string_agg(f::text, '|' order by f::text) from public.facility f),
    (select string_agg(u::text, '|' order by u::text) from public.user_profile u),
    (select string_agg(u::text, '|' order by u::text) from public.user_facility_access u),
    (select count(*) from public.system_alert)::text, (select count(*) from public.task_event)::text,
    (select count(*) from public.communication_thread)::text, (select count(*) from public.communication_message)::text))
$$;
create temp table s0 as select pg_temp.untouched() as v;

-- -- 1. dry run: exactly her residents, none from any other home ------------------------------
\echo == 1. dry run, Monday 2026-12-07 (list = 12/14 .. 12/20, due Fri 12/11) =========================
create temp table dry as select * from public.generate_birthday_heads_up_tasks(true, date '2026-12-07');

select pg_temp.ok((select count(*) from dry where action = 'would create') = 3
  and (select array_agg(assignee_email order by assignee_email) from dry where action = 'would create')
      = array['o1@example.test', 'o2@example.test', 'o7@example.test'], 'dry run: would create for exactly o1, o2, o7');
select pg_temp.ok((select description from dry where assignee_email = 'o1@example.test' and action = 'would create') =
  E'Heads-up for Monday, December 14 - Sunday, December 20: these residents have a birthday at your homes. Use it to plan ahead. There is nothing to send.\n\n'
  || E'Home #10 - Ann Aldrin - December 14th - turning 86\nHome #11 - Bob Barker - December 20th - turning 91',
  'o1: exactly Aldrin (home 10, Mon 14th, 86) and Barker (home 11 via an email-only access row, Sun 20th, 91), in home order');
select pg_temp.ok((select description from dry where assignee_email = 'o2@example.test' and action = 'would create') =
  E'Heads-up for Monday, December 14 - Sunday, December 20: these residents have a birthday at your homes. Use it to plan ahead. There is nothing to send.\n\n'
  || E'Home #20 - Mia Moss - December 18th - turning 88', 'o2: exactly Moss at home 20');
select pg_temp.ok((select description from dry where assignee_email = 'o7@example.test' and action = 'would create') like '%Home #11 - Bob Barker - December 20th - turning 91'
  and (select birthdays from dry where assignee_email = 'o7@example.test' and action = 'would create') = 1,
  'o7 (her OLDER role row is another role, the newer is home_overseer): her one home, one resident');
select pg_temp.ok((select birthdays from dry where assignee_email = 'o1@example.test' and action = 'would create') = 2
  and (select birthdays from dry where assignee_email = 'o2@example.test' and action = 'would create') = 1, 'the counts match the lists');
select pg_temp.ok(not exists (select 1 from dry d, unnest(array['Carver','Dunn','Evers','Finch','Gray','Holt','Ives','Jett','Kane','Lowe','Nash','Ogden','Ross','Stone','Pratt','Quill']) n
                               where d.description like '%' || n || '%'),
  '0 residents from any other home or excluded group (week edges, bed-lease resident, discharged, soft-deleted, uncovered home, bed-lease home, room-and-board home, closed home, no-number home, shared number, other week, no active assignment)');
select pg_temp.ok(exists (select 1 from dry where assignee_email = 'o3@example.test' and action = 'warning: home #60 shared with another home, left out')
  and exists (select 1 from dry where assignee_email = 'o3@example.test' and action = 'skipped: no birthdays at her homes that week'),
  'o3: her only home shares its number with another active home -> left out with a visible warning; nobody from either home listed');
select pg_temp.ok(exists (select 1 from dry where assignee_email = 'o4@example.test' and action = 'skipped: excluded from task assignment'), 'o4 (exclude_from_task_assignment) is skipped');
select pg_temp.ok(not exists (select 1 from dry where assignee_email = 'o5@example.test'), 'o5 (inactive login) is not considered at all');
select pg_temp.ok(exists (select 1 from dry where assignee_email = 'o6@example.test' and action = 'skipped: no birthdays at her homes that week')
  and exists (select 1 from dry where assignee_email = 'o8@example.test' and action = 'skipped: no birthdays at her homes that week'), 'o6 (no birthdays that week) and o8 (no homes) get no task');
select pg_temp.ok(not exists (select 1 from dry where assignee_email in ('rsc@example.test', 'teamlead@example.test', 'mgr@example.test')), 'nobody who is not an overseer is considered');
select pg_temp.ok(not exists (select 1 from dry where due_date <> date '2026-12-11' or report_week_start <> date '2026-12-14'), 'due Friday 2026-12-11, list week starts Monday 2026-12-14');
select pg_temp.ok((select count(*) from public.task) = 0 and pg_temp.untouched() = (select v from s0), 'a dry run writes nothing at all');

-- -- 2. real run ------------------------------------------------------------------------------
\echo == 2. real run ==========================================================================
select set_config('request.jwt.claim.sub', 'ffffffff-ffff-ffff-ffff-ffffffffffff', false);  -- a pre-existing sign-in claim
create temp table run1 as select * from public.generate_birthday_heads_up_tasks(false, date '2026-12-07');
select pg_temp.ok((select count(*) from run1 where action = 'created') = 3 and (select count(*) from public.task where task_type = 'birthday_heads_up') = 3,
  'real run creates 3 tasks: o1, o2, o7');
select pg_temp.ok((select max(c) from (select count(*) c from public.task where task_type = 'birthday_heads_up' group by assigned_to) x) = 1, 'at most 1 task per overseer');
select pg_temp.ok(not exists (select 1 from public.task t where t.task_type = 'birthday_heads_up' and (
    t.title <> 'Birthday heads-up for next week at your homes' or t.priority <> 'low' or t.source <> 'auto' or t.status <> 'pending'
    or t.source_entity_type <> 'birthday_heads_up' or t.source_entity_id <> md5('birthday_heads_up:2026-12-14')::uuid
    or t.due_date <> date '2026-12-11' or t.reviewer_id <> t.assigned_to or t.assigned_by <> 'b0000000-0000-0000-0000-000000000001'
    or t.acceptance_criteria <> 'You have looked at next week''s birthdays at your homes and planned for them.')),
  'task fields: type, own week key, low priority, due Friday, reviewer = assignee, generic title and done-when text');
select pg_temp.ok((select description from public.task where task_type = 'birthday_heads_up' and assigned_to = :o1)
  = (select description from dry where assignee_email = 'o1@example.test' and action = 'would create'), 'what the dry run showed is exactly what the task says');
select pg_temp.ok(not exists (select 1 from public.task where task_type = 'birthday_heads_up'
  and (title ~ '(Aldrin|Barker|Moss)' or acceptance_criteria ~ '(Aldrin|Barker|Moss)')), 'resident names appear ONLY in the description, never in the title or the done-when line');
select pg_temp.ok(pg_temp.untouched() = (select v from s0), 'no system_alert, task_event or communication row written (no named alert, no email path); residents, assignments, homes, profiles, access rows unchanged');
select pg_temp.ok(current_setting('request.jwt.claim.sub', true) = 'ffffffff-ffff-ffff-ffff-ffffffffffff' and auth.uid() = 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid,
  'the sign-in claim the generator borrowed is put back exactly as it was');

-- -- 3. twice is safe -------------------------------------------------------------------------
\echo == 3. run it again =======================================================================
create temp table run2 as select * from public.generate_birthday_heads_up_tasks(false, date '2026-12-07');
select pg_temp.ok((select count(*) from run2 where action = 'created') = 0 and (select count(*) from run2 where action = 'skipped: already created') = 3
  and (select count(*) from public.task where task_type = 'birthday_heads_up') = 3, 'second real run creates nothing (3 x already created)');
select pg_temp.ok((select count(*) from public.generate_birthday_heads_up_tasks(true, date '2026-12-07') where action = 'would create') = 0, 'a dry run afterwards finds nothing to create');
do $$ begin
  begin
    insert into public.task (title, acceptance_criteria, due_date, task_type, source_entity_id, assigned_to)
    values ('x', 'x', current_date, 'birthday_heads_up', md5('birthday_heads_up:2026-12-14')::uuid, 'b0000000-0000-0000-0000-000000000011');
    raise exception 'FAIL: a duplicate was accepted';
  exception when unique_violation then raise notice 'PASS: the database itself refuses a second copy (unique index, 23505)'; end;
end $$;
select pg_temp.ok((select count(*) from public.generate_birthday_heads_up_tasks(false, date '2026-12-08') where action like 'not a trigger day%') = 1
  and (select count(*) from public.task where task_type = 'birthday_heads_up') = 3, 'a Tuesday run does nothing');

-- -- 4. other weeks ---------------------------------------------------------------------------
\echo == 4. Feb 29, new year, default is a dry run ==============================================
select pg_temp.ok((select description from public.generate_birthday_heads_up_tasks(p_date => date '2027-02-15') where assignee_email = 'o1@example.test' and action = 'would create')
  like '%Home #10 - Pam Pratt - February 28th - turning 83' and (select count(*) from public.task where task_type = 'birthday_heads_up') = 3,
  'called with no dry-run argument it is a DRY RUN (nothing written); a Feb 29 birthday shows on Feb 28 in 2027, turning 83');
select pg_temp.ok((select description from public.generate_birthday_heads_up_tasks(true, date '2026-12-21') where assignee_email = 'o1@example.test' and action = 'would create')
  like '%Home #10 - Quin Quill - January 1st - turning 86', 'a week crossing New Year finds the Jan 1 birthday in the new year');

-- -- 5. the RSC / Team Lead task is separate --------------------------------------------------
\echo == 5. separate from the existing report task =============================================
create temp table rep as select * from public.generate_birthday_report_tasks(false, date '2026-12-07');
select pg_temp.ok((select count(*) from public.task where task_type = 'birthday_report') = 3 and (select count(*) from public.task where task_type = 'birthday_heads_up') = 3,
  'existing generator still makes its 3 (RSC, Team Lead, o1 as an extra assignee); the 3 heads-ups are untouched');
select pg_temp.ok((select min(source_entity_id::text) from public.task where task_type = 'birthday_report') <> (select min(source_entity_id::text) from public.task where task_type = 'birthday_heads_up'),
  'the two kinds use different week keys');

-- (a) o1 finishes her HEADS-UP through row security -> nothing else closes, not even her own report copy.
set role authenticated;
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-000000000011', false);
insert into t.seen select 'o1 sees heads-up', count(*) from public.task where task_type = 'birthday_heads_up';
update public.task set status = 'submitted' where task_type = 'birthday_heads_up' and assigned_to = 'b0000000-0000-0000-0000-000000000011';
reset role;
select set_config('request.jwt.claim.sub', 'ffffffff-ffff-ffff-ffff-ffffffffffff', false);
select pg_temp.ok((select n from t.seen where who = 'o1 sees heads-up') = 1, 'o1 sees only her own heads-up task through row security');
select pg_temp.ok((select status from public.task where task_type = 'birthday_heads_up' and assigned_to = :o1) = 'approved', 'o1 marked hers done: it is approved');
select pg_temp.ok((select count(*) from public.task where task_type = 'birthday_report' and status = 'pending') = 3
  and (select count(*) from public.task where task_type = 'birthday_heads_up' and status = 'pending') = 2,
  '(a) the RSC, Team Lead AND o1''s own report copy are all still OPEN; the other overseers'' heads-ups are still open');
select pg_temp.ok((select count(*) from public.task_event) = 0, '(a) no event written: nobody was auto-closed');

-- (b) the RSC finishes the REPORT -> the other report copies close (existing behaviour) but no heads-up does.
set role authenticated;
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-000000000002', false);
update public.task set status = 'submitted' where task_type = 'birthday_report' and assigned_to = 'b0000000-0000-0000-0000-000000000002';
reset role;
select set_config('request.jwt.claim.sub', 'ffffffff-ffff-ffff-ffff-ffffffffffff', false);
select pg_temp.ok((select count(*) from public.task where task_type = 'birthday_report' and status = 'approved') = 3, '(b) existing behaviour intact: one done still closes all 3 report copies');
select pg_temp.ok((select count(*) from public.task where task_type = 'birthday_heads_up' and status = 'pending') = 2
  and (select count(*) from public.task where task_type = 'birthday_heads_up' and assigned_to = :o1 and status = 'approved') = 1,
  '(b) the heads-up tasks are exactly as before: 2 open, o1''s done');

-- (c) belt and braces: a heads-up that (wrongly) shared the report's week key is still not touched by the report trigger.
insert into public.task (title, acceptance_criteria, due_date, task_type, source_entity_type, source_entity_id, assigned_to, reviewer_id, status)
values ('contrived', 'x', date '2026-12-11', 'birthday_heads_up', 'birthday_heads_up', md5('birthday_report:2026-12-14')::uuid, :tl, :tl, 'pending');
update public.task set status = 'pending', closed_at = null where task_type = 'birthday_report' and assigned_to = :rsc;   -- reopen
update public.task set status = 'approved' where task_type = 'birthday_report' and assigned_to = :rsc;                     -- close again: the trigger fires
select pg_temp.ok((select status from public.task where title = 'contrived') = 'pending', '(c) a heads-up carrying the report''s own week key is still left alone by the sibling trigger');

-- -- 6. the exclusion flag follows the data ---------------------------------------------------
update public.user_profile set exclude_from_task_assignment = false where email = 'o4@example.test';
select pg_temp.ok((select count(*) from public.generate_birthday_heads_up_tasks(true, date '2026-12-07') where assignee_email = 'o4@example.test' and action = 'would create') = 1,
  'clearing the flag makes o4 eligible');
update public.user_profile set exclude_from_task_assignment = true where email = 'o4@example.test';
select pg_temp.ok((select count(*) from public.generate_birthday_heads_up_tasks(true, date '2026-12-07') where assignee_email = 'o4@example.test' and action = 'skipped: excluded from task assignment') = 1, 'flag set again: skipped');

-- -- 7. grants, cron --------------------------------------------------------------------------
\echo == 7. grants and cron ====================================================================
select pg_temp.ok(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where n.nspname = 'public'
       and p.proname in ('generate_birthday_heads_up_tasks', 'birthday_heads_up_homes', 'birthday_heads_up_lines', 'birthday_heads_up_line')
       and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))),
  'no PUBLIC, anon or authenticated EXECUTE on any of the four new functions');
select pg_temp.ok(exists (select 1 from cron.job where jobname = 'birthday-heads-up-daily' and schedule = '22 15 * * *' and active = false
  and command = 'select public.generate_birthday_heads_up_tasks(false);'), 'cron job registered INACTIVE');
update cron.job set active = true where jobname = 'birthday-heads-up-daily';   -- the next step re-applies the migration over this
