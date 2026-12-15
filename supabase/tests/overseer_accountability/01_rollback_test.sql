-- Overseer accountability report: proof on a throwaway Postgres built from the live SHAPE (00_local_fixture.sql) with the
-- migration applied. One transaction; the last statement raises on purpose so everything rolls back and the report is the error text.
-- Not run on live (no writes to live); see docs/OVERSEER_ACCOUNTABILITY_REPORT.md for the read-only checks made against live data.
\set uT '9951dc70-566d-4dca-af54-24f110540de3'
\set uA '00000000-0000-4000-8000-0000000000a1'
\set uB '00000000-0000-4000-8000-0000000000b2'
\set uC '00000000-0000-4000-8000-0000000000c3'
\set uI '00000000-0000-4000-8000-0000000000d4'
\set uX '00000000-0000-4000-8000-0000000000e5'
\set uM '00000000-0000-4000-8000-0000000000f6'
\set uR '00000000-0000-4000-8000-000000000017'
\set uE '00000000-0000-4000-8000-000000000028'
\set uN '00000000-0000-4000-8000-000000000039'
\set uO '00000000-0000-4000-8000-00000000004a'
begin;
\o /dev/null

create temp table zz_out(n int, line text);
create temp table zz_r (tag text, overseer_id uuid, overseer_name text, section text, state text, note text, home_number text, home_name text,
  item text, item_date date, days integer, bucket text, outcome text, reason text, detail text, ref_id uuid);
grant all on zz_out, zz_r to authenticated, anon;

create function pg_temp.chk(p_name text, p_ok boolean) returns void language plpgsql as $$
begin insert into zz_out select coalesce(max(n), 0) + 1, case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name from zz_out; end $$;

create function pg_temp.pt(d date, h int default 12) returns timestamptz language sql as
$$ select (d + make_time(h, 0, 0)) at time zone 'America/Los_Angeles' $$;

-- run the report as a login (null = signed out) for a week, keep the rows under a tag
create function pg_temp.run(p_tag text, p_uid uuid, p_week date) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  set local role authenticated;
  insert into zz_r select p_tag, r.* from public.overseer_accountability_report(p_week) r;
  reset role;
end $$;
-- same, but returns the SQLSTATE the call ended with ('ok' when it worked)
create function pg_temp.try(p_uid uuid, p_week date) returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  set local role authenticated;
  perform * from public.overseer_accountability_report(p_week);
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate;
end $$;
create function pg_temp.gate(p_uid uuid) returns boolean language plpgsql as $$
declare v boolean;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  set local role authenticated;
  v := public.can_view_overseer_accountability();
  reset role;
  return v;
end $$;

-- anchors (Pacific): this week, last week (wP), four weeks ago (wQ)
create temp table a as
  select (now() at time zone 'America/Los_Angeles')::date as today,
         public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) as cur,
         public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) - 7 as wp,
         public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) - 28 as wq;

-- people ----------------------------------------------------------------------------------------------------------------------
insert into public.user_profile (id, email, first_name, last_name, is_active) values
  (:'uT', 'test.overseer@t.test', 'Test', 'Overseer', true),
  (:'uA', 'ana@t.test', 'Ana', 'Alvarez', true),
  (:'uB', 'ben@t.test', 'Ben', 'Brooks', true),
  (:'uC', 'cara@t.test', 'Cara', 'Cole', true),
  (:'uI', 'dina.inactive@t.test', 'Dina', 'Inactive', false),
  (:'uX', 'exec@t.test', 'Eve', 'Exec', true),
  (:'uM', 'mgr@t.test', 'Max', 'Manager', true),
  (:'uR', 'rsc@t.test', 'Rae', 'Services', true),
  (:'uE', 'exec.inactive@t.test', 'Ed', 'Gone', false),
  (:'uN', 'nobody@t.test', 'No', 'Role', true),
  (:'uO', 'office@t.test', 'Olive', 'Office', true);
insert into public.functional_assignment (user_email, assigned_role) values
  ('test.overseer@t.test', 'home_overseer'), ('ana@t.test', 'home_overseer'), ('ben@t.test', 'home_overseer'),
  ('cara@t.test', 'home_overseer'), ('dina.inactive@t.test', 'home_overseer'),
  ('exec@t.test', 'executive_director'), ('mgr@t.test', 'app_manager'), ('rsc@t.test', 'resident_services_coordinator'),
  ('exec.inactive@t.test', 'executive_director'), ('office@t.test', 'office_manager');
-- a non-overseer who ALSO has tasks and walkthrough-like rows must not be listed
insert into public.facility (id, name, llc_id, home_number) values
  ('00000000-0000-4000-8000-00000000f005', '#5 Test Home', 'LLC-1', '5'),
  ('00000000-0000-4000-8000-00000000f012', '#12 Twelve Oaks', 'LLC-1', '12'),
  ('00000000-0000-4000-8000-00000000f007', '#7 Seven Pines', 'LLC-1', '7'),
  ('00000000-0000-4000-8000-00000000f009', '#9 Nine Elms', 'LLC-1', '9');
\set f5 '00000000-0000-4000-8000-00000000f005'
\set f12 '00000000-0000-4000-8000-00000000f012'
\set f7 '00000000-0000-4000-8000-00000000f007'
\set f9 '00000000-0000-4000-8000-00000000f009'

-- rules: late counting started long ago; guided visit OFF (as on live today)
update public.overseer_rule set value = '"2000-01-03"' where key = 'walkthrough_late_start_week';
insert into public.holidays (holiday_date, name) select wp, 'Test Monday holiday' from a;   -- Monday of last week -> due Tuesday

-- section 1 data: walkthroughs (week_start = wP unless noted) ----------------------------------------------------------------
insert into public.walkthrough (id, facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
select v.id::uuid, v.fac::uuid, v.prac, v.who::uuid, gen_random_uuid(), (select wp from a) + v.dd, (select wp from a) + v.wk, v.st,
       case when v.arr then pg_temp.pt((select wp from a) + 2, 9) end, case when v.dep then pg_temp.pt((select wp from a) + 2, 11) end
from (values
  ('00000000-0000-4000-8000-0000000001a1', :'f12', false, :'uA', 2, 0, 'draft', true, false),        -- A: unfinished draft, listed
  ('00000000-0000-4000-8000-0000000001a2', :'f5',  false, :'uA', 2, 0, 'draft', false, false),       -- A at home 5: never
  ('00000000-0000-4000-8000-0000000001a3', null,   true,  :'uA', 2, 0, 'draft', false, false),       -- A practice: never
  ('00000000-0000-4000-8000-0000000001b4', :'f7',  false, :'uB', 2, 0, 'submitted', true, true),     -- B submitted: not a draft
  ('00000000-0000-4000-8000-0000000001b5', :'f9',  false, :'uB', 2, 0, 'cancelled', false, false),   -- B cancelled
  ('00000000-0000-4000-8000-0000000001e6', :'f5',  false, :'uT', 2, 0, 'draft', true, false),        -- test login at home 5
  ('00000000-0000-4000-8000-0000000001e7', :'f12', false, :'uT', 2, 0, 'draft', false, false),       -- test login at a REAL home: still never
  ('00000000-0000-4000-8000-0000000001d8', :'f7',  false, :'uI', 2, 0, 'draft', false, false),       -- inactive overseer
  ('00000000-0000-4000-8000-0000000001a9', :'f9',  false, :'uA', 2, -7, 'draft', false, false),      -- A, a different week
  ('00000000-0000-4000-8000-0000000001aa', :'f7',  false, :'uA', 2, 7, 'draft', false, false)        -- A, the CURRENT week (listed only if its due date is before today)
) as v(id, fac, prac, who, dd, wk, st, arr, dep);
-- the current-week draft must carry week_start = cur and a date in the current week
update public.walkthrough set week_start = (select cur from a), walkthrough_date = (select cur from a) where id = '00000000-0000-4000-8000-0000000001aa';

-- section 2 data: visits (each on its own submitted walkthrough so section 1 is unaffected) ------------------------------------
insert into public.walkthrough (id, facility_id, overseer_id, client_key, walkthrough_date, week_start, status, is_practice)
select ('00000000-0000-4000-8000-00000000' || lpad(v.n::text, 4, '0'))::uuid,
       case when v.prac then null else v.fac::uuid end, v.who::uuid, gen_random_uuid(),
       (select wp from a) + 1, (select wp from a), 'submitted', v.prac
from (values (1, :'f12', :'uA', false), (2, :'f12', :'uA', false), (3, :'f7', :'uB', false), (4, :'f7', :'uB', false),
             (5, :'f5', :'uA', false), (6, :'f12', :'uT', false), (7, :'f12', :'uA', false), (8, :'f12', :'uA', false),
             (9, null, :'uA', true), (10, :'f7', :'uI', false)) as v(n, fac, who, prac);

insert into public.walkthrough_visit (id, walkthrough_id, overseer_id, facility_id, arrival_at, departure_at, home_count, allowed_minutes,
  grace_minutes, enforce, actual_minutes, over, reason_code, reason_text, arrival_skipped, arrival_skip_reason, departure_skipped,
  departure_skip_reason, minutes_reliable)
select ('00000000-0000-4000-8000-0000000002' || lpad(v.n::text, 2, '0'))::uuid, ('00000000-0000-4000-8000-00000000' || lpad(v.n::text, 4, '0'))::uuid,
       v.who::uuid, v.fac::uuid, pg_temp.pt((select wp from a) + v.day, 10),
       case when v.closed then pg_temp.pt((select wp from a) + v.day, 17) end, 1, 360, 5, true,
       case when v.closed then v.mins end, case when v.closed then v.over end, v.rc, v.rt, v.askip, v.arsn, v.dskip, v.drsn, true
from (values
  (1, :'f12', :'uA', 1, true, 400, true,  'licensing_visit', 'State inspector on site', false, null, false, null),   -- over, reason given
  (2, :'f12', :'uA', 2, true, 300, false, null, null, true, 'phone died at the door', false, null),                    -- arrival skipped
  (3, :'f7',  :'uB', 3, true, 410, true,  null, null, false, null, true, 'left in a hurry, no photo'),                -- over, NO reason, departure skipped
  (4, :'f7',  :'uB', 3, true, 200, false, null, null, false, null, false, null),                                       -- normal
  (5, :'f5',  :'uA', 1, true, 500, true,  'staff_shortage', null, false, null, false, null),                           -- over at home 5
  (6, :'f12', :'uT', 1, true, 500, true,  'staff_shortage', null, false, null, false, null),                           -- over, test login
  (7, :'f12', :'uA', 1, false, null, null, null, null, false, null, false, null),                                       -- open visit
  (8, :'f12', :'uA', -6, true, 450, true, 'other', 'water leak', false, null, false, null),                            -- over, in the PREVIOUS week
  (9, :'f12', :'uA', 1, true, 500, true,  'staff_shortage', null, false, null, false, null),                           -- visit row on a PRACTICE walkthrough
  (10, :'f7', :'uI', 1, true, 500, true,  'staff_shortage', null, false, null, false, null)                            -- inactive overseer
) as v(n, fac, who, day, closed, mins, over, rc, rt, askip, arsn, dskip, drsn);

-- section 3 data: tasks (week wQ) ------------------------------------------------------------------------------------------------
insert into public.task (id, title, due_date, acceptance_criteria, assigned_to, status, facility_id, first_submitted_at, closed_at)
select ('00000000-0000-4000-8000-0000000003' || lpad(v.n::text, 2, '0'))::uuid, v.title, (select wq from a) + v.due, 'x', v.who::uuid, v.st,
       v.fac::uuid,
       case when v.sub is not null then pg_temp.pt((select wq from a) + v.sub) end,
       case when v.clo is not null then pg_temp.pt((select wq from a) + v.clo) end
from (values
  (1,  'late 1 day',            0, 1,    null, 'approved',  :'uA', null),
  (2,  'late 7 days',           0, 7,    null, 'approved',  :'uA', null),
  (3,  'late 8 days',           1, 9,    null, 'approved',  :'uA', null),
  (4,  'late 14 days',          1, 15,   null, 'approved',  :'uA', null),
  (5,  'late 15 days',          2, 17,   null, 'approved',  :'uA', null),
  (6,  'late 30 days',          2, 32,   null, 'approved',  :'uA', null),
  (7,  'on time',               3, 3,    null, 'approved',  :'uA', null),
  (8,  'never done',            3, null, null, 'pending',   :'uA', null),
  (9,  'cancelled late',        0, 9,    null, 'cancelled', :'uA', null),
  (10, 'late at home 5',        0, 3,    null, 'approved',  :'uA', :'f5'),
  (11, 'late at home 12',       0, 3,    null, 'approved',  :'uA', :'f12'),
  (12, 'late, other week',      7, 12,   null, 'approved',  :'uA', null),
  (13, 'review delay only',     4, 12,   4,    'approved',  :'uA', null),   -- she submitted on time; reviewer closed 8 days later
  (14, 'submitted late, closed',4, 20,   6,    'approved',  :'uA', null),   -- counted to her submit (2), not to the close (16)
  (15, 'submitted late, waiting',5, null, 14,  'submitted', :'uA', null),   -- counted to her submit (9), not to today
  (16, 'rework, on time',       5, null, 5,    'rework',    :'uA', null),
  (17, 'rework, submitted late',5, null, 8,    'rework',    :'uA', null),
  (18, 'ben late',              0, 2,    null, 'approved',  :'uB', null),
  (19, 'test login late',       0, 5,    null, 'approved',  :'uT', null),
  (20, 'not an overseer late',  0, 5,    null, 'approved',  :'uR', null),
  (21, 'inactive overseer late',0, 5,    null, 'approved',  :'uI', null),
  (22, 'late, EARLIER week',   -9, 2,    null, 'approved',  :'uA', null)
) as v(n, title, due, clo, sub, st, who, fac);

-- ========================================================== 1. GATE =======================================================================
select pg_temp.chk('gate: executive_director passes', pg_temp.gate(:'uX'::uuid));
select pg_temp.chk('gate: app_manager passes', pg_temp.gate(:'uM'::uuid));
select pg_temp.chk('gate: resident_services_coordinator refused', not pg_temp.gate(:'uR'::uuid));
select pg_temp.chk('gate: INACTIVE executive refused', not pg_temp.gate(:'uE'::uuid));
select pg_temp.chk('gate: office_manager refused (executives only for now)', not pg_temp.gate(:'uO'::uuid));
select pg_temp.chk('gate: an overseer refused', not pg_temp.gate(:'uA'::uuid));
select pg_temp.chk('gate: a login with no role refused', not pg_temp.gate(:'uN'::uuid));
select pg_temp.chk('gate: signed out refused', not pg_temp.gate(null));
select pg_temp.chk('report refuses a non-executive with 42501', pg_temp.try(:'uR'::uuid, null) = '42501');
select pg_temp.chk('report refuses an overseer with 42501', pg_temp.try(:'uA'::uuid, null) = '42501');
select pg_temp.chk('report refuses signed out', pg_temp.try(null, null) = '42501');
select pg_temp.chk('report works for an executive', pg_temp.try(:'uX'::uuid, (select wp from a)) = 'ok');
select pg_temp.chk('anon has no EXECUTE on the report', not has_function_privilege('anon', 'public.overseer_accountability_report(date)', 'execute'));
select pg_temp.chk('anon has no EXECUTE on the gate', not has_function_privilege('anon', 'public.can_view_overseer_accountability()', 'execute'));
select pg_temp.chk('authenticated has no EXECUTE on the overseer helper', not has_function_privilege('authenticated', 'public.overseer_accountability__overseers()', 'execute'));
select pg_temp.chk('PUBLIC has no EXECUTE on any of the three',
  (select count(*) = 0 from pg_proc p, lateral aclexplode(p.proacl) x
    where p.proname in ('overseer_accountability_report', 'can_view_overseer_accountability', 'overseer_accountability__overseers') and x.grantee = 0)
  and (select bool_and(p.proacl is not null) from pg_proc p where p.proname in ('overseer_accountability_report', 'can_view_overseer_accountability', 'overseer_accountability__overseers')));
select pg_temp.chk('the report is STABLE (read-only: Postgres refuses a write inside it)',
  (select provolatile = 's' from pg_proc where proname = 'overseer_accountability_report'));
select pg_temp.chk('the report is SECURITY DEFINER and tables stay closed to the caller',
  (select prosecdef from pg_proc where proname = 'overseer_accountability_report')
  and not has_table_privilege('authenticated', 'public.walkthrough', 'select')
  and not has_table_privilege('authenticated', 'public.walkthrough_visit', 'select'));

-- ====================================== 2. ROSTER, WEEK A (last week), guide OFF, extension table absent =============================
select pg_temp.run('p', :'uX'::uuid, (select wp from a));
select pg_temp.chk('roster: exactly Ana, Ben, Cara',
  (select array_agg(distinct overseer_name order by overseer_name) from zz_r where tag = 'p') = array['Ana Alvarez', 'Ben Brooks', 'Cara Cole']);
select pg_temp.chk('roster: the test login 9951dc70 never appears', not exists (select 1 from zz_r where tag = 'p' and overseer_id = :'uT'::uuid or overseer_name = 'Test Overseer'));
select pg_temp.chk('roster: an inactive overseer and a non-overseer never appear', not exists (select 1 from zz_r where tag = 'p' and overseer_id in (:'uI'::uuid, :'uR'::uuid, :'uX'::uuid)));
select pg_temp.chk('every overseer has exactly the four sections',
  (select bool_and(c = 4) and count(*) = 3 from (select overseer_id, count(distinct section) c from zz_r where tag = 'p' group by 1) s));
select pg_temp.chk('the sections are walkthroughs, visits, tasks, extensions',
  (select array_agg(distinct section order by section) from zz_r where tag = 'p') = array['extensions', 'tasks', 'visits', 'walkthroughs']);

-- section 1 ----------------------------------------------------------------------------------------------------------------------
select pg_temp.chk('walkthroughs: Ana has exactly one listed draft (the home 12 one)',
  (select count(*) = 1 from zz_r where tag = 'p' and section = 'walkthroughs' and overseer_id = :'uA'::uuid and state = 'rows')
  and (select bool_and(home_number = '12') from zz_r where tag = 'p' and section = 'walkthroughs' and overseer_id = :'uA'::uuid and state = 'rows'));
select pg_temp.chk('walkthroughs: due date moved off the Monday holiday to Tuesday (rule rhythm.walkthrough, next work day)',
  (select bool_and(item_date = (select wp + 1 from a)) from zz_r where tag = 'p' and section = 'walkthroughs' and state = 'rows'));
select pg_temp.chk('walkthroughs: days = calendar days past due',
  (select bool_and(days = (select today - (wp + 1) from a)) from zz_r where tag = 'p' and section = 'walkthroughs' and state = 'rows'));
select pg_temp.chk('walkthroughs: reason says "Not recorded" (the table has no reason column)',
  (select bool_and(reason = 'Not recorded') from zz_r where tag = 'p' and section = 'walkthroughs' and state = 'rows'));
select pg_temp.chk('walkthroughs: a home 5 draft is never listed', not exists (select 1 from zz_r where tag = 'p' and home_number = '5'));
select pg_temp.chk('walkthroughs: a Practice draft is never listed', not exists (select 1 from zz_r where tag = 'p' and ref_id = '00000000-0000-4000-8000-0000000001a3'));
select pg_temp.chk('walkthroughs: submitted and cancelled walkthroughs are not drafts',
  not exists (select 1 from zz_r where tag = 'p' and ref_id in ('00000000-0000-4000-8000-0000000001b4', '00000000-0000-4000-8000-0000000001b5')));
select pg_temp.chk('walkthroughs: the test login draft at a REAL home is never listed', not exists (select 1 from zz_r where tag = 'p' and ref_id = '00000000-0000-4000-8000-0000000001e7'));
select pg_temp.chk('walkthroughs: a draft of another week is not in this week',
  not exists (select 1 from zz_r where tag = 'p' and ref_id = '00000000-0000-4000-8000-0000000001a9'));
select pg_temp.chk('walkthroughs: Ben and Cara (nothing unfinished) get "none", not rows',
  (select bool_and(state = 'none') and count(*) = 2 from zz_r where tag = 'p' and section = 'walkthroughs' and overseer_id in (:'uB'::uuid, :'uC'::uuid)));

-- section 2 (switch is OFF here) -------------------------------------------------------------------------------------------------
select pg_temp.chk('visits: "Not tracked yet" while the guided visit is off, for every overseer, even though over-time rows are stored',
  (select bool_and(state = 'not_tracked') and count(*) = 3 from zz_r where tag = 'p' and section = 'visits')
  and exists (select 1 from public.walkthrough_visit where over));
select pg_temp.chk('visits: the not-tracked row says why', (select bool_and(note like '%not switched on yet%') from zz_r where tag = 'p' and section = 'visits'));
-- section 4 (table absent)
select pg_temp.chk('extensions: "Not tracked yet - extension requests are not live" while the table does not exist',
  (select bool_and(state = 'not_tracked' and note = 'Extension requests are not live.') and count(*) = 3 from zz_r where tag = 'p' and section = 'extensions'));

-- the never-a-misleading-zero rule, over EVERY row of the run
select pg_temp.chk('a not-tracked row carries no item, no count, no date',
  not exists (select 1 from zz_r where state = 'not_tracked' and (item is not null or ref_id is not null or days is not null or item_date is not null or home_number is not null)));
select pg_temp.chk('a not-tracked row always says why', not exists (select 1 from zz_r where state = 'not_tracked' and coalesce(btrim(note), '') = ''));
select pg_temp.chk('only a tracked section can be "none"; "none" says what was checked and has no item',
  not exists (select 1 from zz_r where state = 'none' and (item is not null or ref_id is not null or coalesce(btrim(note), '') = '')));
select pg_temp.chk('"rows" always have an item and an id', not exists (select 1 from zz_r where state = 'rows' and (item is null or ref_id is null)));

-- ======================================== 3. VISITS, switch ON (live since 60 days ago) ==========================================
update public.overseer_rule set value = '"true"', updated_at = now() - interval '60 days' where key = 'page_open.visit_guide';
select pg_temp.run('v', :'uX'::uuid, (select wp from a));
select pg_temp.chk('visits: tracked once the guided visit is on', (select bool_and(state <> 'not_tracked') from zz_r where tag = 'v' and section = 'visits'));
select pg_temp.chk('visits: Ana has exactly two (over time; arrival skipped)',
  (select count(*) = 2 from zz_r where tag = 'v' and section = 'visits' and overseer_id = :'uA'::uuid and state = 'rows'));
select pg_temp.chk('visits: over-time row shows its reason and minutes',
  (select outcome = 'Over allowed time' and reason like '%Licensing visit - State inspector on site%' and detail like 'Stayed 400 min, allowed 360 (+5 grace)%'
     from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000201'));
select pg_temp.chk('visits: arrival-skipped row shows the skip reason, not "over"',
  (select outcome = 'Arrival photo skipped' and reason like '%phone died at the door%' from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000202'));
select pg_temp.chk('visits: over time with no reason says "Not recorded", plus the departure skip',
  (select outcome = 'Over allowed time; Departure photo skipped' and reason like 'Over time: Not recorded%' and reason like '%Departure skipped: left in a hurry%'
     from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000203'));
select pg_temp.chk('visits: a normal visit and an open visit are not listed',
  not exists (select 1 from zz_r where tag = 'v' and ref_id in ('00000000-0000-4000-8000-000000000204', '00000000-0000-4000-8000-000000000207')));
select pg_temp.chk('visits: home 5 never appears', not exists (select 1 from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000205'));
select pg_temp.chk('visits: the test login never appears', not exists (select 1 from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000206'));
select pg_temp.chk('visits: another week is not in this week', not exists (select 1 from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000208'));
select pg_temp.chk('visits: a visit on a Practice walkthrough never appears', not exists (select 1 from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000209'));
select pg_temp.chk('visits: an inactive overseer never appears', not exists (select 1 from zz_r where tag = 'v' and ref_id = '00000000-0000-4000-8000-000000000210'));
select pg_temp.chk('visits: Cara (no visits, tracked) gets "none"', (select state = 'none' from zz_r where tag = 'v' and section = 'visits' and overseer_id = :'uC'::uuid));
-- previous week's own visit shows in its week
select pg_temp.run('v2', :'uX'::uuid, (select wp - 7 from a));
select pg_temp.chk('visits: the earlier-week visit shows in ITS week', exists (select 1 from zz_r where tag = 'v2' and ref_id = '00000000-0000-4000-8000-000000000208' and reason like '%Other - water leak%'));
-- a week that ends before the switch last changed is not tracked
update public.overseer_rule set updated_at = now() where key = 'page_open.visit_guide';
select pg_temp.run('v3', :'uX'::uuid, (select wp from a));
select pg_temp.chk('visits: a week before the guided visit went live is "Not tracked yet", with the date, no rows',
  (select bool_and(state = 'not_tracked' and note like 'The guided visit went live on %') and count(*) = 3 from zz_r where tag = 'v3' and section = 'visits')
  and not exists (select 1 from zz_r where tag = 'v3' and section = 'visits' and ref_id is not null));
update public.overseer_rule set updated_at = now() - interval '60 days' where key = 'page_open.visit_guide';

-- ======================================== 4. TASKS (week wQ) ======================================================================
select pg_temp.run('t', :'uX'::uuid, (select wq from a));
create temp view tv as select * from zz_r where tag = 't' and section = 'tasks' and state = 'rows';
select pg_temp.chk('tasks: buckets at the edges (1,7 -> first week; 8,14 -> second week; 15,30 -> later)',
  (select count(*) = 6 from tv where overseer_id = :'uA'::uuid and ((item = 'late 1 day' and days = 1 and bucket like '1-7%') or (item = 'late 7 days' and days = 7 and bucket like '1-7%')
     or (item = 'late 8 days' and days = 8 and bucket like '8-14%') or (item = 'late 14 days' and days = 14 and bucket like '8-14%')
     or (item = 'late 15 days' and days = 15 and bucket like '15+%') or (item = 'late 30 days' and days = 30 and bucket like '15+%'))));
select pg_temp.chk('tasks: on time (0 days late) is not listed', not exists (select 1 from tv where item = 'on time'));
select pg_temp.chk('tasks: never done is counted to today, bucket 15+, outcome "Not done"',
  (select days = (select today - (wq + 3) from a) and bucket like '15+%' and outcome = 'Not done' from tv where item = 'never done'));
select pg_temp.chk('tasks: cancelled is not listed', not exists (select 1 from tv where item = 'cancelled late'));
select pg_temp.chk('tasks: home 5 is not listed, home 12 is', not exists (select 1 from tv where item = 'late at home 5') and exists (select 1 from tv where item = 'late at home 12' and home_number = '12'));
select pg_temp.chk('tasks: a task due in another week (later or earlier) is not in this week', not exists (select 1 from tv where item in ('late, other week', 'late, EARLIER week')));
select pg_temp.chk('tasks: REVIEW DELAY is not blamed on her (submitted on time, reviewer closed 8 days later)',
  not exists (select 1 from tv where item = 'review delay only')
  and (select days_late = 8 from public.v_task_metrics where title = 'review delay only'));
select pg_temp.chk('tasks: late days stop at her submit (16 days late at close, 2 at submit)',
  (select days = 2 and bucket like '1-7%' and outcome = 'Done late' from tv where item = 'submitted late, closed')
  and (select days_late = 16 from public.v_task_metrics where title = 'submitted late, closed'));
select pg_temp.chk('tasks: submitted late and still waiting stops at the submit, not at today',
  (select days = 9 and bucket like '8-14%' and outcome = 'Submitted late, waiting on review' from tv where item = 'submitted late, waiting'));
select pg_temp.chk('tasks: sent back after an on-time submit is not late', not exists (select 1 from tv where item = 'rework, on time'));
select pg_temp.chk('tasks: sent back after a late submit counts to her submit',
  (select days = 3 and outcome = 'Submitted late, sent back' from tv where item = 'rework, submitted late'));
select pg_temp.chk('tasks: Ben has his own late task; the test login, a non-overseer and an inactive overseer have none shown',
  exists (select 1 from tv where overseer_id = :'uB'::uuid and item = 'ben late')
  and not exists (select 1 from zz_r where tag = 't' and item in ('test login late', 'not an overseer late', 'inactive overseer late')));
select pg_temp.chk('tasks: Cara (nothing late, tracked) gets "none"', (select state = 'none' from zz_r where tag = 't' and section = 'tasks' and overseer_id = :'uC'::uuid));
select pg_temp.chk('tasks: the detail says where counting stopped',
  (select detail like '%her submit on%' from tv where item = 'submitted late, closed') and (select detail like '%close on%' from tv where item = 'late 1 day')
  and (select detail like '%today' from tv where item = 'never done'));

-- the week is Monday-based and any day in it works; default = this week
select pg_temp.run('mid', :'uX'::uuid, (select wp + 3 from a));
select pg_temp.chk('a mid-week date gives the same week as its Monday',
  (select count(*) from zz_r where tag = 'mid' and section in ('walkthroughs', 'tasks', 'extensions')) = (select count(*) from zz_r where tag = 'p' and section in ('walkthroughs', 'tasks', 'extensions'))
  and not exists (select 1 from (select overseer_id, section, state, ref_id from zz_r where tag = 'mid' and section in ('walkthroughs', 'tasks', 'extensions')
                                 except select overseer_id, section, state, ref_id from zz_r where tag = 'p' and section in ('walkthroughs', 'tasks', 'extensions')) d));
select pg_temp.run('def', :'uX'::uuid, null);
select pg_temp.chk('no date = the current week: the current-week draft is listed exactly when its due date is before today',
  (select count(*) from zz_r where tag = 'def' and ref_id = '00000000-0000-4000-8000-0000000001aa')
   = (select (public.next_work_day_on_or_after(cur) < today)::int from a));
select pg_temp.run('fut', :'uX'::uuid, (select cur + 7 from a));
select pg_temp.chk('a future week: every section is "Not tracked yet - this week has not started", no rows',
  (select bool_and(state = 'not_tracked' and note = 'This week has not started yet.' and ref_id is null) and count(*) = 12 from zz_r where tag = 'fut'));

-- ======================================== 5. WALKTHROUGH START-WEEK RULE ==========================================================
update public.overseer_rule set value = '"2099-01-05"' where key = 'walkthrough_late_start_week';
select pg_temp.run('early', :'uX'::uuid, (select wp from a));
select pg_temp.chk('walkthroughs: a week before walkthrough_late_start_week is "Not tracked yet", with the date, and the stored draft is NOT listed',
  (select bool_and(state = 'not_tracked' and note like 'A missed walkthrough counts only from the week of Jan 5, 2099.') and count(*) = 3 from zz_r where tag = 'early' and section = 'walkthroughs')
  and not exists (select 1 from zz_r where tag = 'early' and section = 'walkthroughs' and ref_id is not null)
  and exists (select 1 from public.walkthrough where id = '00000000-0000-4000-8000-0000000001a1' and status = 'draft'));
select pg_temp.chk('the start-week rule leaves the other three sections alone',
  (select bool_and(state <> 'not_tracked') from zz_r where tag = 'early' and section in ('visits', 'tasks')));
update public.overseer_rule set value = '"2000-01-03"' where key = 'walkthrough_late_start_week';

-- ======================================== 6. EXTENSIONS: table present (real DDL of draft PR #1422) ================================
create table public.task_extension_request (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references public.task(id) on delete cascade,
  requested_by        uuid not null references public.user_profile(id),
  requested_due_date  date not null,
  previous_due_date   date not null,
  reason              text not null,
  kind                text not null,
  status              text not null default 'pending',
  approval_task_id    uuid references public.task(id) on delete set null,
  requested_at        timestamptz not null default now(),
  resolved_by         uuid references public.user_profile(id),
  resolved_at         timestamptz,
  resolution_note     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint task_extension_request_kind_check check (kind in ('self_service', 'approval')),
  constraint task_extension_request_status_check check (status in ('pending', 'applied', 'approved', 'declined')),
  constraint task_extension_request_kind_status_check
    check ((kind = 'self_service' and status = 'applied') or (kind = 'approval' and status in ('pending', 'approved', 'declined'))),
  constraint task_extension_request_reason_check check (char_length(btrim(reason)) between 20 and 500),
  constraint task_extension_request_later_check check (requested_due_date > previous_due_date),
  constraint task_extension_request_self_service_limit_check check (kind <> 'self_service' or requested_due_date <= previous_due_date + 7),
  constraint task_extension_request_resolved_check check ((status = 'pending') = (resolved_at is null and resolved_by is null)),
  constraint task_extension_request_decline_note_check check (status <> 'declined' or char_length(btrim(coalesce(resolution_note, ''))) > 0));
insert into public.task (id, title, due_date, acceptance_criteria, assigned_to, status, facility_id) values
  ('00000000-0000-4000-8000-0000000004a1', 'ext task A12', (select wp from a) + 5, 'x', :'uA', 'pending', :'f12'),
  ('00000000-0000-4000-8000-0000000004a2', 'ext task A5',  (select wp from a) + 5, 'x', :'uA', 'pending', :'f5'),
  ('00000000-0000-4000-8000-0000000004b3', 'ext task B7',  (select wp from a) + 5, 'x', :'uB', 'pending', :'f7'),
  ('00000000-0000-4000-8000-0000000004e4', 'ext task T',   (select wp from a) + 5, 'x', :'uT', 'pending', :'f12'),
  ('00000000-0000-4000-8000-0000000004a5', 'ext task A12 old', (select wp from a) + 5, 'x', :'uA', 'pending', :'f12');
insert into public.task_extension_request (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, requested_at, resolved_by, resolved_at)
values
  ('00000000-0000-4000-8000-0000000005a1', '00000000-0000-4000-8000-0000000004a1', :'uA', (select wp + 8 from a), (select wp + 5 from a), 'The roof repair vendor reschedules to next week.', 'self_service', 'applied', pg_temp.pt((select wp + 2 from a), 10), :'uA', pg_temp.pt((select wp + 2 from a), 10)),
  ('00000000-0000-4000-8000-0000000005a2', '00000000-0000-4000-8000-0000000004a2', :'uA', (select wp + 8 from a), (select wp + 5 from a), 'Home 5 test extension reason typed here.',  'self_service', 'applied', pg_temp.pt((select wp + 2 from a), 10), :'uA', pg_temp.pt((select wp + 2 from a), 10)),
  ('00000000-0000-4000-8000-0000000005b3', '00000000-0000-4000-8000-0000000004b3', :'uB', (select wp + 25 from a), (select wp + 5 from a), 'Waiting on the inspector, need three more weeks.', 'approval', 'pending', pg_temp.pt((select wp + 3 from a), 10), null, null),
  ('00000000-0000-4000-8000-0000000005e4', '00000000-0000-4000-8000-0000000004e4', :'uT', (select wp + 8 from a), (select wp + 5 from a), 'Test login extension reason typed here.',  'self_service', 'applied', pg_temp.pt((select wp + 2 from a), 10), :'uT', pg_temp.pt((select wp + 2 from a), 10)),
  ('00000000-0000-4000-8000-0000000005a5', '00000000-0000-4000-8000-0000000004a5', :'uA', (select wp + 8 from a), (select wp + 5 from a), 'An old request from the previous week.',  'self_service', 'applied', pg_temp.pt((select wp - 5 from a), 10), :'uA', pg_temp.pt((select wp - 5 from a), 10));
select pg_temp.run('x', :'uX'::uuid, (select wp from a));
select pg_temp.chk('extensions: tracked once the table exists (no "not live" note)', not exists (select 1 from zz_r where tag = 'x' and section = 'extensions' and state = 'not_tracked'));
select pg_temp.chk('extensions: Ana self-service request shows, with the dates and her reason',
  (select outcome = 'Moved by her (first extension)' and days = 3 and reason like 'The roof repair%' and detail = 'Due ' || to_char((select wp + 5 from a), 'FMMon FMDD') || ' to ' || to_char((select wp + 8 from a), 'FMMon FMDD') and home_number = '12'
     from zz_r where tag = 'x' and ref_id = '00000000-0000-4000-8000-0000000005a1'));
select pg_temp.chk('extensions: Ben pending approval request shows as waiting',
  (select outcome = 'Waiting for an approver' and days = 20 from zz_r where tag = 'x' and ref_id = '00000000-0000-4000-8000-0000000005b3'));
select pg_temp.chk('extensions: home 5, the test login and another week never appear',
  not exists (select 1 from zz_r where tag = 'x' and ref_id in ('00000000-0000-4000-8000-0000000005a2', '00000000-0000-4000-8000-0000000005e4', '00000000-0000-4000-8000-0000000005a5')));
select pg_temp.chk('extensions: Cara (tracked, none) gets "none"', (select state = 'none' from zz_r where tag = 'x' and section = 'extensions' and overseer_id = :'uC'::uuid));
-- a request that exists in a week that has not started yet is not shown: the section is "not tracked", not a row
insert into public.task_extension_request (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, requested_at, resolved_by, resolved_at)
values ('00000000-0000-4000-8000-0000000005f9', '00000000-0000-4000-8000-0000000004a1', :'uA', (select cur + 15 from a), (select cur + 10 from a), 'A request dated in the future week for the test.', 'self_service', 'applied', pg_temp.pt((select cur + 8 from a), 10), :'uA', pg_temp.pt((select cur + 8 from a), 10));
select pg_temp.run('xf', :'uX'::uuid, (select cur + 7 from a));
select pg_temp.chk('extensions: a request dated in a week that has not started is never listed (that week is "Not tracked yet")',
  not exists (select 1 from zz_r where tag = 'xf' and ref_id is not null)
  and (select bool_and(state = 'not_tracked') and count(*) = 12 from zz_r where tag = 'xf'));
delete from public.task_extension_request where id = '00000000-0000-4000-8000-0000000005f9';
-- shape changed under us: never an error, never a fake zero
alter table public.task_extension_request rename column reason to reason_moved;
select pg_temp.run('xb', :'uX'::uuid, (select wp from a));
select pg_temp.chk('extensions: a table that cannot be read becomes "Not tracked yet" (with the SQLSTATE), not an error and not zero',
  (select bool_and(state = 'not_tracked' and note like 'Extension requests exist but could not be read (%') and count(*) = 3 from zz_r where tag = 'xb' and section = 'extensions')
  and (select count(distinct (overseer_id, section)) = 12 from zz_r where tag = 'xb'));
alter table public.task_extension_request rename column reason_moved to reason;

-- AFTER the extension PR: original_due_date exists and v_task_metrics counts days_late from it. The section reads days_late as it is.
alter table public.task add column original_due_date date;
create or replace view public.v_task_metrics with (security_invoker = true) as
 SELECT id AS task_id, title, assigned_to AS assignee, reviewer_id AS reviewer, assigned_by, priority, status, due_date, created_at,
    first_submitted_at, closed_at, last_activity_at, COALESCE(rework_count, 0) AS rework_count,
    CASE WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_first_submit,
    CASE WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_close,
    CASE WHEN due_date IS NULL THEN 0
         WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date))
         ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date)) END AS days_late,
    CASE WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date) ELSE NULL::integer END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type, error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
    CASE WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) ELSE NULL::text END AS closed_month
   FROM task t;
-- an extended task: original date wQ+1, moved to wQ+8 (next week), closed wQ+10 -> the view says 9 days late
insert into public.task (id, title, due_date, original_due_date, acceptance_criteria, assigned_to, status, closed_at) values
  ('00000000-0000-4000-8000-0000000006a1', 'extended once', (select wq + 8 from a), (select wq + 1 from a), 'x', :'uA', 'approved', pg_temp.pt((select wq + 10 from a)));
select pg_temp.run('after', :'uX'::uuid, (select wq from a));
select pg_temp.run('after2', :'uX'::uuid, (select wq + 7 from a));
select pg_temp.chk('AFTER #1422: the week-wQ results are unchanged (same items, same days)',
  (select count(*) from zz_r where tag = 'after' and section = 'tasks' and state = 'rows') = (select count(*) from tv)
  and (select days = 3 from zz_r where tag = 'after' and item = 'rework, submitted late'));
select pg_temp.chk('AFTER #1422: the extended task sits in the week of its NEW due date and its days come from the view (9, from the original date)',
  (select days = 9 and bucket like '8-14%' and outcome = 'Done late' from zz_r where tag = 'after2' and item = 'extended once')
  and not exists (select 1 from zz_r where tag = 'after' and item = 'extended once'));
-- put the LIVE view back (today's definition, from the fixture) before the column goes away
create or replace view public.v_task_metrics with (security_invoker = true) as
 SELECT id AS task_id, title, assigned_to AS assignee, reviewer_id AS reviewer, assigned_by, priority, status, due_date, created_at,
    first_submitted_at, closed_at, last_activity_at, COALESCE(rework_count, 0) AS rework_count,
    CASE WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_first_submit,
    CASE WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_close,
    CASE WHEN due_date IS NULL THEN 0
         WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
         ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date) END AS days_late,
    CASE WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date) ELSE NULL::integer END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type, error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
    CASE WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) ELSE NULL::text END AS closed_month
   FROM task t;
alter table public.task drop column original_due_date;
drop table public.task_extension_request;
select pg_temp.run('gone', :'uX'::uuid, (select wp from a));
select pg_temp.chk('BEFORE #1422 again (table dropped): back to "Not tracked yet - not live"',
  (select bool_and(state = 'not_tracked' and note = 'Extension requests are not live.') and count(*) = 3 from zz_r where tag = 'gone' and section = 'extensions'));

-- ============================================== result =============================================================================
do $$
declare v_pass int; v_fail int; v_lines text;
begin
  select count(*) filter (where line like 'PASS %'), count(*) filter (where line like 'FAIL %'),
         string_agg(line, E'\n' order by n) into v_pass, v_fail, v_lines from zz_out;
  raise exception E'RESULT: % PASS, % FAIL\n%', v_pass, v_fail, v_lines;
end $$;
