-- Walkthrough timing report: proof on a throwaway Postgres built from the live SHAPE (00_local_fixture.sql) with the
-- migration applied. One transaction; the last statement raises on purpose so everything rolls back and the report is the
-- error text. Not run on live.
\set uT '9951dc70-566d-4dca-af54-24f110540de3'
\set uA '00000000-0000-4000-8000-0000000000a1'
\set uB '00000000-0000-4000-8000-0000000000b2'
\set uI '00000000-0000-4000-8000-0000000000c3'
\set uX '00000000-0000-4000-8000-0000000000d4'
\set uH '00000000-0000-4000-8000-0000000000e5'
\set uL '00000000-0000-4000-8000-0000000000f6'
\set uC '00000000-0000-4000-8000-000000000017'
\set uM '00000000-0000-4000-8000-000000000028'
\set uN '00000000-0000-4000-8000-000000000039'
\set uE '00000000-0000-4000-8000-00000000004a'
begin;
\o /dev/null

create temp table zz_out(n int, line text);
grant all on zz_out to authenticated, anon;

create function pg_temp.chk(p_name text, p_ok boolean) returns void language plpgsql as $$
begin insert into zz_out select coalesce(max(n), 0) + 1, case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name from zz_out; end $$;

create function pg_temp.pt(d date, h int, m int default 0) returns timestamptz language sql as
$$ select (d + make_time(h, m, 0)) at time zone 'America/Los_Angeles' $$;

create function pg_temp.claim(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
$$;
-- run the report as a login; returns the jsonb, or {"error": sqlstate}
create function pg_temp.rep(p_uid uuid, p_week date, p_weeks int default 8) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.claim(p_uid);
  set local role authenticated;
  v := public.walkthrough_timing_report(p_week, p_weeks);
  reset role;
  return v;
exception when others then
  reset role;
  return jsonb_build_object('error', sqlstate);
end $$;
create function pg_temp.gate(p_uid uuid) returns boolean language plpgsql as $$
declare v boolean;
begin
  perform pg_temp.claim(p_uid);
  set local role authenticated;
  v := public.can_view_walkthrough_timing();
  reset role;
  return v;
end $$;
create function pg_temp.visit(p jsonb, p_id uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(p -> 'visits') e where (e ->> 'visit_id')::uuid = p_id
$$;

create temp table a as
  select public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) as cur,
         public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) - 7 as wp,
         public.overseer__week_start((now() at time zone 'America/Los_Angeles')::date) - 70 as wold;
grant select on a to authenticated, anon;

-- people
insert into public.user_profile (id, email, first_name, last_name, is_active) values
  (:'uT', 'test.overseer@t.test', 'Test', 'Overseer', true),
  (:'uA', 'ana@t.test', 'Ana', 'Alvarez', true),
  (:'uB', 'ben@t.test', 'Ben', 'Brooks', true),
  (:'uI', 'ivy.inactive@t.test', 'Ivy', 'Gone', false),
  (:'uX', 'exec@t.test', 'Eve', 'Exec', true),
  (:'uH', 'hd@t.test', 'Hal', 'Director', true),
  (:'uL', 'tl@t.test', 'Lee', 'Lead', true),
  (:'uC', 'cg@t.test', 'Cam', 'Caregiver', true),
  (:'uM', 'om@t.test', 'Mo', 'Office', true),
  (:'uN', 'nobody@t.test', 'No', 'Role', true),
  (:'uE', 'exec.gone@t.test', 'Ed', 'Gone', false);
insert into public.functional_assignment (user_email, assigned_role) values
  ('test.overseer@t.test', 'home_overseer'), ('ana@t.test', 'home_overseer'), ('ben@t.test', 'home_overseer'),
  ('ivy.inactive@t.test', 'home_overseer'), ('exec@t.test', 'executive_director'), ('hd@t.test', 'care_home_director'),
  ('tl@t.test', 'compliance_manager'), ('cg@t.test', 'caregiver'), ('om@t.test', 'office_manager'), ('exec.gone@t.test', 'app_manager');

-- homes
insert into public.facility (id, name, llc_id, home_number) values
  ('10000000-0000-4000-8000-000000000001', '#1 Oak House', 'LLC-0001', '1'),
  ('10000000-0000-4000-8000-000000000002', '#2 Elm House', 'LLC-0001', '2'),
  ('10000000-0000-4000-8000-000000000005', '#5 Test House', 'LLC-0001', '5');

-- walkthroughs (one per visit)
insert into public.walkthrough (id, facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status)
select w.id::uuid, w.f::uuid, w.prac, w.o::uuid, gen_random_uuid(), w.d, public.overseer__week_start(w.d), 'submitted'
from a, lateral (values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', false, :'uA', a.cur),        -- v1 counted
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', false, :'uA', a.cur),        -- v2 home 5
  ('20000000-0000-4000-8000-000000000003', null,                                   true,  :'uB', a.cur),        -- v3 practice
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', false, :'uT', a.cur),        -- v4 test login
  ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000002', false, :'uI', a.cur),        -- v5 inactive
  ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000002', false, :'uB', a.wp + 1),     -- v6 last week
  ('20000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000002', false, :'uB', a.wold + 2),   -- v7 10 weeks ago
  ('20000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000002', false, :'uA', a.cur + 7)     -- v8 next week
) w(id, f, prac, o, d);

-- visits. v1: 9:00-10:30, wall 90, excused pause 5, stopped 0, active 85, allowed 60 -> over (staff shortage)
insert into public.walkthrough_visit (id, walkthrough_id, overseer_id, facility_id, arrival_at, departure_at, home_count, allowed_minutes,
  grace_minutes, enforce, wall_microseconds, excused_pause_microseconds, stopped_microseconds, elapsed_microseconds, actual_minutes, over,
  reason_code, reason_text)
select '30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', :'uA', '10000000-0000-4000-8000-000000000001',
  pg_temp.pt(a.cur, 9), pg_temp.pt(a.cur, 10, 30), 1, 60, 10, true,
  90 * 60000000::bigint, 5 * 60000000::bigint, 0, 85 * 60000000::bigint, 85, true, 'staff_shortage', 'Two caregivers called out this morning'
from a;
-- the excluded ones share one shape
insert into public.walkthrough_visit (id, walkthrough_id, overseer_id, facility_id, arrival_at, departure_at, home_count, allowed_minutes,
  grace_minutes, enforce, wall_microseconds, excused_pause_microseconds, stopped_microseconds, elapsed_microseconds, actual_minutes, over)
select v.id::uuid, v.w::uuid, v.o::uuid, v.f::uuid, pg_temp.pt(v.d, 9), pg_temp.pt(v.d, 10), 1, 60, 10, true,
  60 * 60000000::bigint, 0, 0, 60 * 60000000::bigint, 60, false
from a, lateral (values
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', :'uA', '10000000-0000-4000-8000-000000000005', a.cur),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', :'uB', '10000000-0000-4000-8000-000000000002', a.cur),
  ('30000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000004', :'uT', '10000000-0000-4000-8000-000000000001', a.cur),
  ('30000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000005', :'uI', '10000000-0000-4000-8000-000000000002', a.cur),
  ('30000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000007', :'uB', '10000000-0000-4000-8000-000000000002', a.wold + 2),
  ('30000000-0000-4000-8000-000000000008', '20000000-0000-4000-8000-000000000008', :'uA', '10000000-0000-4000-8000-000000000002', a.cur + 7)
) v(id, w, o, f, d);
-- v6: last week Tuesday 10:00, still on site (no departure), a 30 minute stop and a pause still open
insert into public.walkthrough_visit (id, walkthrough_id, overseer_id, facility_id, arrival_at, home_count, allowed_minutes, grace_minutes, enforce)
select '30000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', :'uB', '10000000-0000-4000-8000-000000000002',
  pg_temp.pt(a.wp + 1, 10), 2, 45, 10, true from a;

insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, started_at, ended_at,
  start_photo_path, start_skip_reason, end_photo_path, end_skip_reason, created_by, ended_by)
select '30000000-0000-4000-8000-000000000001'::uuid, '20000000-0000-4000-8000-000000000001'::uuid, 'pause', 'other', 'Family member arrived to talk',
  pg_temp.pt(a.cur, 9, 20), pg_temp.pt(a.cur, 9, 25), 'p/1.jpg', null::text, null::text, 'Camera would not open', :'uA'::uuid, :'uA'::uuid from a
union all
select '30000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', 'stop', 'resident_emergency_awol', 'Resident left the home on foot',
  pg_temp.pt(a.wp + 1, 10, 15), pg_temp.pt(a.wp + 1, 10, 45), 'p/2.jpg', null, 'p/3.jpg', null, :'uB', :'uB' from a
union all
select '30000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000006', 'pause', 'licensing_visit', 'Licensing analyst came by unannounced',
  pg_temp.pt(a.wp + 1, 11), null, null, 'No phone signal', null, null, :'uB', null from a;

insert into public.walkthrough_visit_step (visit_id, step_no, started_at, ended_at, ended_synced_late)
select '30000000-0000-4000-8000-000000000001'::uuid, 1, pg_temp.pt(a.cur, 9), pg_temp.pt(a.cur, 9, 5), false from a
union all select '30000000-0000-4000-8000-000000000001', 2, pg_temp.pt(a.cur, 9, 5), pg_temp.pt(a.cur, 9, 50), true from a
union all select '30000000-0000-4000-8000-000000000001', 3, pg_temp.pt(a.cur, 9, 50), null, false from a;

-- CHECKS -----------------------------------------------------------------------------------------------------------------------
-- gate: who opens it
select pg_temp.chk('gate: executive director allowed', pg_temp.gate(:'uX'));
select pg_temp.chk('gate: home director (legacy care_home_director) allowed', pg_temp.gate(:'uH'));
select pg_temp.chk('gate: team lead allowed', pg_temp.gate(:'uL'));
select pg_temp.chk('gate: overseer refused', not pg_temp.gate(:'uA'));
select pg_temp.chk('gate: caregiver refused', not pg_temp.gate(:'uC'));
select pg_temp.chk('gate: office manager refused', not pg_temp.gate(:'uM'));
select pg_temp.chk('gate: login with no role refused', not pg_temp.gate(:'uN'));
select pg_temp.chk('gate: inactive app manager refused', not pg_temp.gate(:'uE'));
select pg_temp.chk('gate: signed out refused', not pg_temp.gate(null));

-- report: refusals are 42501
select pg_temp.chk('report: overseer gets 42501', pg_temp.rep(:'uA', null) ->> 'error' = '42501');
select pg_temp.chk('report: caregiver gets 42501', pg_temp.rep(:'uC', null) ->> 'error' = '42501');
select pg_temp.chk('report: office manager gets 42501', pg_temp.rep(:'uM', null) ->> 'error' = '42501');
select pg_temp.chk('report: signed out gets 42501', pg_temp.rep(null, null) ->> 'error' = '42501');

-- grants
select pg_temp.chk('grant: anon cannot run the report', not has_function_privilege('anon', 'public.walkthrough_timing_report(date, integer)', 'execute'));
select pg_temp.chk('grant: anon cannot run the gate', not has_function_privilege('anon', 'public.can_view_walkthrough_timing()', 'execute'));
select pg_temp.chk('grant: PUBLIC holds no execute on the report',
  not exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.proname = 'walkthrough_timing_report' and x.grantee = 0));
select pg_temp.chk('grant: signed-in role can run the report', has_function_privilege('authenticated', 'public.walkthrough_timing_report(date, integer)', 'execute'));
select pg_temp.chk('report is read only (STABLE)', (select provolatile = 's' from pg_proc where proname = 'walkthrough_timing_report'));
select pg_temp.chk('report search_path ends with pg_temp',
  (select proconfig::text like '%pg_temp%' from pg_proc where proname = 'walkthrough_timing_report'));

-- content, as the executive, default 8 weeks ending this week
create temp table r as select pg_temp.rep(:'uX', null) as j;
grant select on r to authenticated;
select pg_temp.chk('exec: no error', (select not (j ? 'error') from r));
select pg_temp.chk('exec: exactly the 2 counted visits (v1 this week, v6 last week)',
  (select jsonb_array_length(j -> 'visits') = 2 from r)
  and (select pg_temp.visit(j, '30000000-0000-4000-8000-000000000001') is not null from r)
  and (select pg_temp.visit(j, '30000000-0000-4000-8000-000000000006') is not null from r));
select pg_temp.chk('exec: home 5, practice, test login, inactive overseer, 10-weeks-ago and next week all left out',
  (select count(*) = 0 from r, jsonb_array_elements(j -> 'visits') e
   where (e ->> 'visit_id') in ('30000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000004',
                                '30000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000007', '30000000-0000-4000-8000-000000000008')));
select pg_temp.chk('exec: weeks = 8, last_week = this Monday, first_week 7 weeks earlier',
  (select (j ->> 'weeks')::int = 8 and (j ->> 'last_week')::date = a.cur and (j ->> 'first_week')::date = a.cur - 49 from r, a));
select pg_temp.chk('exec: tracked_since = Pacific day the visit switch changed',
  (select (j ->> 'tracked_since')::date = ((now() - interval '20 days') at time zone 'America/Los_Angeles')::date from r));
select pg_temp.chk('exec: five step titles in order',
  (select j -> 'steps' -> 0 ->> 'title' = 'Greeting' and j -> 'steps' -> 4 ->> 'title' = 'Write it down and send it'
          and jsonb_array_length(j -> 'steps') = 5 from r));
select pg_temp.chk('exec: visits oldest first', (select (j -> 'visits' -> 0 ->> 'visit_id') = '30000000-0000-4000-8000-000000000006' from r));

-- v1 detail
create temp table v1 as select pg_temp.visit(j, '30000000-0000-4000-8000-000000000001') as v from r;
select pg_temp.chk('v1: overseer name and home (prefix stripped)',
  (select v ->> 'overseer_name' = 'Ana Alvarez' and v ->> 'home_number' = '1' and v ->> 'home_name' = 'Oak House' from v1));
select pg_temp.chk('v1: week_start and visit_date', (select (v ->> 'week_start')::date = a.cur and (v ->> 'visit_date')::date = a.cur from v1, a));
select pg_temp.chk('v1: wall 90, active 85, excused pause 5, stopped 0',
  (select (v ->> 'wall_minutes')::numeric = 90 and (v ->> 'active_minutes')::numeric = 85
      and (v ->> 'excused_pause_minutes')::numeric = 5 and (v ->> 'stopped_minutes')::numeric = 0 from v1));
select pg_temp.chk('v1: over with label and the reason text',
  (select (v ->> 'over')::boolean and v ->> 'over_reason' = 'Staff shortage - Two caregivers called out this morning' from v1));
select pg_temp.chk('v1: checked out, allowed 60, grace 10',
  (select (v ->> 'checked_out')::boolean and (v ->> 'allowed_minutes')::numeric = 60 and (v ->> 'grace_minutes')::numeric = 10 from v1));
select pg_temp.chk('v1: one pause of 5 minutes, labelled Other, with its text, photo at start, skipped at end',
  (select jsonb_array_length(v -> 'interruptions') = 1
      and v -> 'interruptions' -> 0 ->> 'kind' = 'pause'
      and v -> 'interruptions' -> 0 ->> 'reason' = 'Other'
      and v -> 'interruptions' -> 0 ->> 'reason_text' = 'Family member arrived to talk'
      and (v -> 'interruptions' -> 0 ->> 'minutes')::numeric = 5
      and not (v -> 'interruptions' -> 0 ->> 'open')::boolean
      and (v -> 'interruptions' -> 0 ->> 'start_photo')::boolean
      and not (v -> 'interruptions' -> 0 ->> 'end_photo')::boolean from v1));
select pg_temp.chk('v1: step 1 = 5 min, step 2 = 45 min (synced late), step 3 still running (no minutes)',
  (select (v -> 'steps' -> 0 ->> 'minutes')::numeric = 5 and (v -> 'steps' -> 1 ->> 'minutes')::numeric = 45
      and (v -> 'steps' -> 1 ->> 'synced_late')::boolean and (v -> 'steps' -> 2 ->> 'minutes') is null
      and jsonb_array_length(v -> 'steps') = 3 from v1));
select pg_temp.chk('v1: no photo paths or locations leave the function',
  (select not (v ? 'arrival_photo_path') and not (v ? 'arrival_lat') and not (v -> 'interruptions' -> 0 ? 'start_photo_path') from v1));

-- v6 detail
create temp table v6 as select pg_temp.visit(j, '30000000-0000-4000-8000-000000000006') as v from r;
select pg_temp.chk('v6: still on site (not checked out, no minutes, no over reason)',
  (select not (v ->> 'checked_out')::boolean and (v ->> 'active_minutes') is null and (v ->> 'over_reason') is null from v6));
select pg_temp.chk('v6: a 30 minute stop then a pause still open',
  (select jsonb_array_length(v -> 'interruptions') = 2
      and v -> 'interruptions' -> 0 ->> 'kind' = 'stop' and (v -> 'interruptions' -> 0 ->> 'minutes')::numeric = 30
      and v -> 'interruptions' -> 0 ->> 'reason' = 'Resident emergency or AWOL'
      and v -> 'interruptions' -> 1 ->> 'kind' = 'pause' and (v -> 'interruptions' -> 1 ->> 'open')::boolean
      and (v -> 'interruptions' -> 1 ->> 'minutes') is null
      and v -> 'interruptions' -> 1 ->> 'reason' = 'Licensing visit' from v6));
select pg_temp.chk('v6: week_start = last Monday', (select (v ->> 'week_start')::date = a.wp from v6, a));

-- range
select pg_temp.chk('range: 12 weeks also brings in the visit from 10 weeks ago',
  jsonb_array_length(pg_temp.rep(:'uX', null, 12) -> 'visits') = 3);
select pg_temp.chk('range: 0 weeks is read as 1 (this week only: v1)',
  (select (x ->> 'weeks')::int = 1 and jsonb_array_length(x -> 'visits') = 1 from (select pg_temp.rep(:'uX', null, 0) x) s));
select pg_temp.chk('range: 100 weeks is capped at 26', (pg_temp.rep(:'uX', null, 100) ->> 'weeks')::int = 26);
select pg_temp.chk('range: a mid-week date picks that whole week (last week, 1 week: v6 only)',
  (select jsonb_array_length(x -> 'visits') = 1 and x -> 'visits' -> 0 ->> 'visit_id' = '30000000-0000-4000-8000-000000000006'
   from a, lateral (select pg_temp.rep(:'uX', a.wp + 3, 1) x) s));
select pg_temp.chk('range: next week (1 week) shows the next-week visit',
  (select jsonb_array_length(pg_temp.rep(:'uX', a.cur + 7, 1) -> 'visits') = 1 from a));
select pg_temp.chk('team lead and home director get the same visits as the executive',
  (select (pg_temp.rep(:'uL', null) -> 'visits') = (j -> 'visits') and (pg_temp.rep(:'uH', null) -> 'visits') = (j -> 'visits') from r));

-- nothing was written by the report
select pg_temp.chk('report writes nothing (row counts unchanged)',
  (select count(*) from public.walkthrough_visit) = 8 and (select count(*) from public.walkthrough_visit_interruption) = 3
  and (select count(*) from public.walkthrough_visit_step) = 3);

\o
do $$
declare v_pass int; v_fail int; v_lines text;
begin
  select count(*) filter (where line like 'PASS %'), count(*) filter (where line like 'FAIL %'), string_agg(line, E'\n' order by n)
    into v_pass, v_fail, v_lines from zz_out;
  raise exception E'%\nRESULT: % PASS, % FAIL', v_lines, v_pass, v_fail;
end $$;
rollback;
