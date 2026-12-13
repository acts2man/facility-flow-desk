-- Overseer "My Reports": ROLLED-BACK proof for the LIVE database.
-- Run as ONE batch DIRECTLY AFTER the text of supabase/migrations/20261212190800_overseer_my_reports.sql (same call; assemble.sh builds it).
-- It always ends in RAISE EXCEPTION, so nothing persists. Never apply_migration, never commit. The report is the exception text.
--
-- THIS IS PROVEN WHEN every line below is PASS:
--   * as overseer A (real role `authenticated`, her own id in the claim): only HER homes' rows come back, and the numbers are the ones
--     computed by hand from the made-up rows (tasks, visits over time, visit minutes);
--   * another overseer's homes return nothing: B asking for A's home gets 42501 and no data; B's all-homes view holds none of A's rows;
--     an overseer with no homes sees empty sections; a caregiver, an executive and anon get 42501;
--   * home 5 is hidden by default and comes back only with p_include_test; a practice walkthrough (no home, no visit row) never appears;
--   * a week before my_reports_start_week and a week that has not started are "not tracked", with the reason, and read no row;
--   * with the guided-visit switch off the two visit sections say so (the switch is changed INSIDE the transaction only);
--   * any overseer assigned to a home reads that home's scorecards through the EXISTING scorecard_list_for_home; one who is not gets 42501;
--   * the function is stable, definer, with PUBLIC / anon revoked, never writes, never names a scorecard table; and the row counts of the
--     touched tables are identical before and after the calls;
--   * page_open.my_reports is still "false" after the migration text ran.
-- Real active logins are borrowed and given test roles / homes INSIDE the transaction only. Run counts.sql before and after (read-only).

create schema proof_m;
create table proof_m.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_m.f (hn text primary key, id uuid);
create table proof_m.snap (phase text, tbl text, n bigint);

create function proof_m.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_m.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

-- the function's answer as a real role, or 'err:<sqlstate>'
create function proof_m.call_as(p_uid uuid, p_role text, p_week date default null, p_fac uuid default null, p_incl boolean default false)
returns text language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute 'set local role ' || quote_ident(p_role);
  begin
    v := public.overseer_my_reports(p_week, p_fac, p_incl);
  exception when others then
    reset role;
    return 'err:' || sqlstate;
  end;
  reset role;
  return v::text;
end $$;

-- the existing scorecard reader as a real role
create function proof_m.sc_as(p_uid uuid, p_fac uuid) returns text language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    v := public.scorecard_list_for_home(p_fac, null, 20);
  exception when others then
    reset role;
    return 'err:' || sqlstate;
  end;
  reset role;
  return v::text;
end $$;

-- titles of THIS PROOF'S tasks (T1.. and B1) in a tasks section, in the order returned. The borrowed real logins can hold real late tasks
-- with no home; those are rightly returned for them and are not what this proof counts, so they are filtered out by title shape.
create function proof_m.titles(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'title', ',' order by o), '') from jsonb_array_elements(j->'tasks'->'rows') with ordinality t(e, o)
   where e->>'title' ~ '^(T[0-9]+-|T[0-9]+$|B1$)'
$$;
-- every home number named anywhere in the answer (tasks, over-time visits, minutes by home, homes in scope), NULL homes left out
create function proof_m.named_homes(j jsonb) returns text[] language sql as $$
  select coalesce(array_agg(distinct e->>'home_number'), '{}') from jsonb_array_elements(
    coalesce(j->'tasks'->'rows', '[]') || coalesce(j->'visits_over'->'rows', '[]') || coalesce(j->'visit_minutes'->'homes', '[]') || coalesce(j->'homes', '[]')) e
   where e->>'home_number' is not null
$$;
-- "home numbers" of an over-time list or a by-home minutes list, in the order returned
create function proof_m.over_homes(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'home_number', ',' order by o), '') from jsonb_array_elements(j->'visits_over'->'rows') with ordinality t(e, o)
$$;
create function proof_m.min_homes(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'home_number', ',' order by o), '') from jsonb_array_elements(j->'visit_minutes'->'homes') with ordinality t(e, o)
$$;

create function proof_m.mk_task(p_to uuid, p_fac uuid, p_title text, p_due date, p_status text, p_sub timestamptz default null, p_closed timestamptz default null)
returns uuid language plpgsql as $$
declare i uuid := gen_random_uuid();
begin
  insert into public.task (id, title, acceptance_criteria, due_date, assigned_to, facility_id, status, first_submitted_at, closed_at)
  values (i, p_title, 'proof', p_due, p_to, p_fac, p_status, p_sub, p_closed);
  return i;
end $$;

-- one walkthrough + one visit, built to satisfy walkthrough_visit's own CHECKs (closed_ck, late_code_ck, late_reliable_ck, over_reason_ck,
-- reason_rule_ck). p_actual null = never checked out (departure, over, minutes, elapsed all NULL). p_code is the over-time reason code.
create function proof_m.mk_visit(p_over uuid, p_fac uuid, p_ws date, p_in timestamp, p_actual numeric, p_allowed numeric, p_is_over boolean, p_reliable boolean, p_code text default 'staff_shortage')
returns uuid language plpgsql as $$
declare w uuid := gen_random_uuid(); v uuid := gen_random_uuid(); closed boolean := p_actual is not null;
begin
  insert into public.walkthrough (id, facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status)
  values (w, p_fac, false, p_over, gen_random_uuid(), p_ws, p_ws, 'draft');
  insert into public.walkthrough_visit (id, walkthrough_id, overseer_id, facility_id, arrival_at, home_count, allowed_minutes, grace_minutes, enforce,
                                        actual_minutes, "over", reason_code, reason_text, late_checkout, minutes_reliable, departure_at, elapsed_microseconds)
  values (v, w, p_over, p_fac, p_in at time zone 'America/Los_Angeles', 1, p_allowed, 5, true,
          p_actual, case when closed then p_is_over end,
          case when closed and p_is_over then p_code end,
          case when closed and p_is_over then 'proof reason - extra people were needed that afternoon' end,
          closed and p_is_over and p_code = 'forgot_to_check_out', p_reliable,
          case when closed then (p_in + (p_actual::text || ' minutes')::interval) at time zone 'America/Los_Angeles' end,
          case when closed then (p_actual * 60 * 1000000)::bigint end);
  return v;
end $$;

create function proof_m.counts(p_phase text) returns void language plpgsql as $$
begin
  insert into proof_m.snap select p_phase, 'task', count(*) from public.task;
  insert into proof_m.snap select p_phase, 'walkthrough', count(*) from public.walkthrough;
  insert into proof_m.snap select p_phase, 'walkthrough_visit', count(*) from public.walkthrough_visit;
  insert into proof_m.snap select p_phase, 'scorecard', count(*) from public.scorecard;
  insert into proof_m.snap select p_phase, 'overseer_rule', count(*) from public.overseer_rule;
  insert into proof_m.snap select p_phase, 'facility', count(*) from public.facility;
  insert into proof_m.snap select p_phase, 'user_facility_access', count(*) from public.user_facility_access;
  insert into proof_m.snap select p_phase, 'functional_assignment', count(*) from public.functional_assignment;
  insert into proof_m.snap select p_phase, 'system_alert', count(*) from public.system_alert;
end $$;

do $proof$
declare
  ids uuid[]; ems text[];
  ws date := public.overseer__week_start((public.overseer__rule('my_reports_start_week') #>> '{}')::date);  -- the test week = the start week
  today date := public.overseer__today();
  uA uuid; uB uuid; uC uuid; uCg uuid; uEx uuid; llc text;
  fid uuid; hh text; f5 uuid; j text; jj jsonb; fn_src text; at0 timestamp; v_open text;
begin
  -- ---- borrow five real active logins; their role rows and home rows are replaced INSIDE this transaction only
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 5) s;
  perform proof_m.ok('setup: five borrowed logins', cardinality(ids) = 5, 'only ' || coalesce(cardinality(ids), 0));
  uA := ids[1]; uB := ids[2]; uC := ids[3]; uCg := ids[4]; uEx := ids[5];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'home_overseer'), (ems[4], 'caregiver'), (ems[5], 'executive_director');
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);

  -- ---- six made-up homes (real llc, home numbers 9101-9106; no real home has one) and the real home 5
  select llc_id into llc from public.facility where llc_id is not null limit 1;
  perform proof_m.ok('setup: no real home uses 9101-9106', not exists (select 1 from public.facility where home_number ~ '^\d+$' and home_number::int between 9101 and 9106));
  foreach hh in array array['9101', '9102', '9103', '9104', '9105', '9106'] loop
    insert into public.facility (name, llc_id, status, facility_type, home_number) values ('#' || hh || ' Test Home ' || hh, llc, 'active', 'main', hh) returning id into fid;
    insert into proof_m.f values (hh, fid);
  end loop;
  select id into f5 from public.facility where home_number = '5' and facility_type = 'main' and status = 'active' limit 1;
  if f5 is null then
    insert into public.facility (name, llc_id, status, facility_type, home_number) values ('#5 Test Home five', llc, 'active', 'main', '5') returning id into f5;
  end if;
  insert into proof_m.f values ('5', f5) on conflict do nothing;
  -- A: 9101 9102 9105 9106 + home 5.  B: 9103 9104.  C: 9101 only (a second overseer on the same home).  Nobody else: no homes.
  insert into public.user_facility_access (user_id, user_email, facility_id) select uA, ems[1], id from proof_m.f where hn in ('9101', '9102', '9105', '9106', '5');
  insert into public.user_facility_access (user_id, user_email, facility_id) select uB, ems[2], id from proof_m.f where hn in ('9103', '9104');
  insert into public.user_facility_access (user_id, user_email, facility_id) select uC, ems[3], id from proof_m.f where hn = '9101';

  perform proof_m.ok('the test week is a Monday on or after the start week and not in the future',
                     extract(isodow from ws) = 1 and ws <= public.overseer__week_start(today), ws::text);
  perform proof_m.ok('the test week has passed far enough that a task due ws+1 is late today', today > ws + 1, today::text || ' vs ' || (ws + 1)::text);

  -- ---- A's tasks (due dates inside the test week)
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T1', ws + 1, 'pending');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9102'), 'T2', ws + 1, 'pending');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9103'), 'T3-other-overseers-home', ws + 1, 'pending');
  perform proof_m.mk_task(uA, f5, 'T4-home5', ws + 1, 'pending');
  perform proof_m.mk_task(uA, null, 'T5-no-home', ws + 1, 'pending');
  perform proof_m.mk_task(uB, (select id from proof_m.f where hn = '9101'), 'T6-B-task-on-A-home', ws + 1, 'pending');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T7-done-late', ws + 2, 'approved', null, ((ws + 4)::timestamp + interval '12 hours') at time zone 'America/Los_Angeles');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T8-submitted-late', ws + 1, 'submitted', ((ws + 2)::timestamp + interval '12 hours') at time zone 'America/Los_Angeles', null);
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T9-cancelled', ws + 1, 'cancelled');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T10-last-week', ws - 3, 'pending');
  perform proof_m.mk_task(uA, (select id from proof_m.f where hn = '9101'), 'T11-on-time', ws + 2, 'approved', null, ((ws + 2)::timestamp + interval '12 hours') at time zone 'America/Los_Angeles');
  perform proof_m.mk_task(uB, (select id from proof_m.f where hn = '9103'), 'B1', ws + 1, 'pending');

  -- ---- visits (one walkthrough each; one per home per week). Arrival ws+1 at 10:00 Pacific, a minute apart so the order is fixed.
  at0 := (ws + 1)::timestamp + interval '10 hours';
  perform proof_m.mk_visit(uA, (select id from proof_m.f where hn = '9101'), ws, at0,                         70,   45, true,  true);                          -- over, counted
  perform proof_m.mk_visit(uA, (select id from proof_m.f where hn = '9102'), ws, at0 + interval '1 minute',  30,   45, false, true);                          -- normal, counted
  perform proof_m.mk_visit(uA, (select id from proof_m.f where hn = '9105'), ws, at0 + interval '2 minutes', null, 45, false, true);                          -- never checked out: not counted
  perform proof_m.mk_visit(uA, (select id from proof_m.f where hn = '9106'), ws, at0 + interval '3 minutes', 90,   45, true,  false, 'forgot_to_check_out'); -- over, late check-out: listed, minutes not reliable, not counted
  perform proof_m.mk_visit(uA, f5, ws, at0 + interval '4 minutes', 60, 45, true, true);                                                                     -- home 5: hidden by default
  perform proof_m.mk_visit(uA, (select id from proof_m.f where hn = '9101'), ws - 7, at0 - interval '7 days', 80, 45, true, true);                           -- LAST week: not this week
  perform proof_m.mk_visit(uB, (select id from proof_m.f where hn = '9103'), ws, at0, 99, 45, true, true);                                                   -- B's own visit
  perform proof_m.mk_visit(uB, (select id from proof_m.f where hn = '9104'), ws, at0, 40, 45, false, true);                                                  -- B's own visit

  perform proof_m.counts('before');

  -- ================= A: all homes, test week =================
  j := proof_m.call_as(uA, 'authenticated', ws); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('A: the call answers ok', (jj->>'ok')::boolean is true, j);
  perform proof_m.ok('A: week_start is the test Monday and week_end the Sunday', jj->>'week_start' = ws::text and jj->>'week_end' = (ws + 6)::text, jj->>'week_start');
  perform proof_m.ok('A: homes in scope = her four real homes, home 5 left out', (select string_agg(e->>'home_number', ',' order by (e->>'home_number')::int) from jsonb_array_elements(jj->'homes') e) = '9101,9102,9105,9106',
                     (select string_agg(e->>'home_number', ',') from jsonb_array_elements(jj->'homes') e));
  perform proof_m.ok('A: tasks section holds rows', jj->'tasks'->>'state' = 'rows', jj->'tasks'->>'state');
  perform proof_m.ok('A: late tasks = T1 T2 T5 T8 T7 (due order); not T3, T4, T6, T9, T10, T11, not B''s', proof_m.titles(jj) = 'T1,T2,T5-no-home,T8-submitted-late,T7-done-late', proof_m.titles(jj));
  perform proof_m.ok('A: T1 days late = today minus due', (select (e->>'days_late')::int from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' = 'T1') = today - (ws + 1),
                     (select e->>'days_late' from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' = 'T1'));
  perform proof_m.ok('A: T1 outcome Not done, T7 Done late (2 days), T8 Submitted late (1 day, counting stopped at her submit)',
    (select e->>'outcome' from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' = 'T1') = 'Not done'
    and (select e->>'outcome' || ':' || (e->>'days_late') from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' = 'T7-done-late') = 'Done late:2'
    and (select e->>'outcome' || ':' || (e->>'days_late') from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' = 'T8-submitted-late') = 'Submitted late, waiting on review:1',
    'outcome/days text of T1, T7, T8 did not match');
  perform proof_m.ok('A: over-time visits = 9101 (70 min) and 9106 (90 min); not 9102, 9105, last week, home 5, B''s', proof_m.over_homes(jj) = '9101,9106', proof_m.over_homes(jj));
  perform proof_m.ok('A: the 9101 over-time row carries her reason and the stay / allowed numbers',
    (select e->>'reason' like 'Staff shortage - proof reason%' and (e->>'stayed_minutes')::int = 70 and (e->>'allowed_minutes')::int = 45
       from jsonb_array_elements(jj->'visits_over'->'rows') e where e->>'home_number' = '9101'),
    jj->'visits_over'->>'rows');
  perform proof_m.ok('A: the 9106 row says its minutes are not reliable', (select e->>'detail' like '%minutes not reliable%' from jsonb_array_elements(jj->'visits_over'->'rows') e where e->>'home_number' = '9106'));
  perform proof_m.ok('A: visit minutes: 2 visits counted (9101 70 + 9102 30 = 100 stayed, 45 + 45 = 90 allowed)',
    (jj->'visit_minutes'->>'visits_counted')::int = 2 and (jj->'visit_minutes'->>'stayed_minutes')::int = 100 and (jj->'visit_minutes'->>'allowed_minutes')::int = 90,
    jj->'visit_minutes'->>'visits_counted' || '/' || (jj->'visit_minutes'->>'stayed_minutes') || '/' || (jj->'visit_minutes'->>'allowed_minutes'));
  perform proof_m.ok('A: 2 visits not counted (9105 no check-out, 9106 unreliable) and kept out of the total', (jj->'visit_minutes'->>'visits_not_counted')::int = 2);
  perform proof_m.ok('A: minutes by home lists her four homes in home-number order, no home 5', proof_m.min_homes(jj) = '9101,9102,9105,9106', proof_m.min_homes(jj));
  perform proof_m.ok('A: the by-home minutes add up to the total',
    (select sum((e->>'stayed_minutes')::int) from jsonb_array_elements(jj->'visit_minutes'->'homes') e) = (jj->'visit_minutes'->>'stayed_minutes')::int);
  perform proof_m.ok('A: every home named anywhere in the answer is one of her four real homes (nothing else, whatever the real data holds)',
    proof_m.named_homes(jj) <@ array['9101', '9102', '9105', '9106'], array_to_string(proof_m.named_homes(jj), ','));

  -- ================= A: one home chosen =================
  j := proof_m.call_as(uA, 'authenticated', ws, (select id from proof_m.f where hn = '9101')); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('A at 9101: tasks = T1 T8 T7 only (T5 has no home, T2 is another of her homes)', proof_m.titles(jj) = 'T1,T8-submitted-late,T7-done-late', proof_m.titles(jj));
  perform proof_m.ok('A at 9101: over-time = 9101 only; minutes = 1 visit, 70 stayed', proof_m.over_homes(jj) = '9101' and (jj->'visit_minutes'->>'visits_counted')::int = 1 and (jj->'visit_minutes'->>'stayed_minutes')::int = 70,
                     proof_m.over_homes(jj) || '/' || (jj->'visit_minutes'->>'stayed_minutes'));
  perform proof_m.ok('A at 9101: no task without a home is returned when one home is chosen', not exists (select 1 from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'home_number' is null));

  -- ================= A: home 5 =================
  j := proof_m.call_as(uA, 'authenticated', ws, f5); perform proof_m.ok('A asking for home 5 without the test switch: 42501, no data', j = 'err:42501', j);
  j := proof_m.call_as(uA, 'authenticated', ws, f5, true); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('A asking for home 5 WITH the test switch: her home 5 task and visit appear', proof_m.titles(jj) = 'T4-home5' and proof_m.over_homes(jj) = '5', j);
  j := proof_m.call_as(uA, 'authenticated', ws, null, true); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('A with the test switch, all homes: + T4 (home 5) in tasks', proof_m.titles(jj) = 'T1,T2,T4-home5,T5-no-home,T8-submitted-late,T7-done-late', proof_m.titles(jj));
  perform proof_m.ok('A with the test switch: over-time adds home 5 (after 9106, arrival order)', proof_m.over_homes(jj) = '9101,9106,5', proof_m.over_homes(jj));
  perform proof_m.ok('A with the test switch: minutes add the home 5 visit (3 counted, 160 stayed)', (jj->'visit_minutes'->>'visits_counted')::int = 3 and (jj->'visit_minutes'->>'stayed_minutes')::int = 160,
                     (jj->'visit_minutes'->>'visits_counted') || '/' || (jj->'visit_minutes'->>'stayed_minutes'));
  perform proof_m.ok('practice walkthroughs cannot reach a visit row (visit facility_id is NOT NULL; no practice visit exists)',
    (select is_nullable = 'NO' from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name = 'facility_id')
    and not exists (select 1 from public.walkthrough_visit vi join public.walkthrough w on w.id = vi.walkthrough_id where w.is_practice));

  -- ================= B and C: another overseer's homes return nothing =================
  j := proof_m.call_as(uB, 'authenticated', ws, (select id from proof_m.f where hn = '9101')); perform proof_m.ok('B asking for A''s home 9101: 42501, no data', j = 'err:42501', j);
  j := proof_m.call_as(uB, 'authenticated', ws); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('B all homes: only B1 and her 9103 over-time visit, nothing of A''s', proof_m.titles(jj) = 'B1' and proof_m.over_homes(jj) = '9103' and proof_m.min_homes(jj) = '9103,9104', proof_m.titles(jj) || '|' || proof_m.over_homes(jj) || '|' || proof_m.min_homes(jj));
  perform proof_m.ok('B: every home named anywhere in the answer is 9103 or 9104', proof_m.named_homes(jj) <@ array['9103', '9104'], array_to_string(proof_m.named_homes(jj), ','));
  perform proof_m.ok('B: homes in scope = 9103, 9104 only', (select string_agg(e->>'home_number', ',' order by e->>'home_number') from jsonb_array_elements(jj->'homes') e) = '9103,9104');
  perform proof_m.ok('B: A''s T6-style rows never leak (B''s own task on A''s home 9101 is not B''s home, so it is not listed)', not exists (select 1 from jsonb_array_elements(jj->'tasks'->'rows') e where e->>'title' like 'T6%'), 'T6 leaked');
  j := proof_m.call_as(uC, 'authenticated', ws); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('C (one home 9101, no test rows of her own): none of the proof''s tasks, no visit, nothing of A''s although she shares the home',
    proof_m.titles(jj) = '' and jj->'visits_over'->>'state' = 'none' and jj->'visit_minutes'->>'state' = 'none' and (jj->'visit_minutes'->>'visits_counted')::int = 0
    and proof_m.named_homes(jj) <@ array['9101'], 'C answer differs');
  j := proof_m.call_as(uC, 'authenticated', ws, (select id from proof_m.f where hn = '9102')); perform proof_m.ok('C asking for 9102 (not hers): 42501', j = 'err:42501', j);

  -- ================= nobody else gets anything =================
  j := proof_m.call_as(uCg, 'authenticated', ws); perform proof_m.ok('caregiver: 42501, no data', j = 'err:42501', j);
  j := proof_m.call_as(uEx, 'authenticated', ws); perform proof_m.ok('executive director: 42501, no data (no executive view in stage 1)', j = 'err:42501', j);
  j := proof_m.call_as(null, 'anon', ws);         perform proof_m.ok('anon: 42501, no data', j = 'err:42501', j);
  j := proof_m.call_as(gen_random_uuid(), 'authenticated', ws); perform proof_m.ok('a login with no role row: 42501, no data', j = 'err:42501', j);

  -- ================= range: "this week forward" =================
  j := proof_m.call_as(uA, 'authenticated', ws - 7); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('a week before the start week: all three sections not_tracked, with the reason, no rows',
    jj->'tasks'->>'state' = 'not_tracked' and jj->'visits_over'->>'state' = 'not_tracked' and jj->'visit_minutes'->>'state' = 'not_tracked'
    and jj->'tasks'->>'note' like 'My Reports starts from the week of %' and jsonb_array_length(jj->'tasks'->'rows') = 0 and jsonb_array_length(jj->'visits_over'->'rows') = 0, 'not_tracked shape differs');
  j := proof_m.call_as(uA, 'authenticated', public.overseer__week_start(today) + 7); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('next week: not_tracked, "has not started yet", no rows', jj->'tasks'->>'state' = 'not_tracked' and jj->'tasks'->>'note' = 'This week has not started yet.' and jsonb_array_length(jj->'tasks'->'rows') = 0, 'next-week shape differs');
  j := proof_m.call_as(uA, 'authenticated', 'infinity'::date); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('week = infinity: all three sections not_tracked ("has not started yet"), real dates, no rows, never "none"',
    jj->'tasks'->>'state' = 'not_tracked' and jj->'visits_over'->>'state' = 'not_tracked' and jj->'visit_minutes'->>'state' = 'not_tracked'
    and jj->'tasks'->>'note' = 'This week has not started yet.' and jj->>'week_start' is not null
    and jsonb_array_length(jj->'tasks'->'rows') = 0 and jsonb_array_length(jj->'visits_over'->'rows') = 0 and (jj->'visit_minutes'->>'visits_counted')::int = 0, coalesce(j, 'null'));
  j := proof_m.call_as(uA, 'authenticated', '-infinity'::date); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('week = -infinity: all three sections not_tracked ("starts from the week of"), real dates, no rows, never "none"',
    jj->'tasks'->>'state' = 'not_tracked' and jj->'visits_over'->>'state' = 'not_tracked' and jj->'visit_minutes'->>'state' = 'not_tracked'
    and jj->'tasks'->>'note' like 'My Reports starts from the week of %' and jj->>'week_start' is not null
    and jsonb_array_length(jj->'tasks'->'rows') = 0 and jsonb_array_length(jj->'visits_over'->'rows') = 0 and (jj->'visit_minutes'->>'visits_counted')::int = 0, coalesce(j, 'null'));
  j := proof_m.call_as(uB, 'authenticated', 'infinity'::date, (select id from proof_m.f where hn = '9101')); perform proof_m.ok('infinity with a home that is not hers is still refused 42501 (the scope check comes first)', j = 'err:42501', j);
  j := proof_m.call_as(uA, 'authenticated', ws + 3); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('a mid-week date reads the whole Monday week', jj->>'week_start' = ws::text and jj->'tasks'->>'state' = 'rows', jj->>'week_start');

  -- ================= visit guide switched off (inside this transaction only) =================
  select value #>> '{}' into v_open from public.overseer_rule where key = 'page_open.visit_guide';
  update public.overseer_rule set value = '"false"'::jsonb where key = 'page_open.visit_guide';
  j := proof_m.call_as(uA, 'authenticated', ws); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_m.ok('guided visit off: the two visit sections are not_tracked with the reason; tasks still read',
    jj->'visits_over'->>'state' = 'not_tracked' and jj->'visit_minutes'->>'state' = 'not_tracked' and jj->'visits_over'->>'note' like 'The guided visit is not switched on yet%' and jj->'tasks'->>'state' = 'rows', 'guide-off shape differs');
  update public.overseer_rule set value = to_jsonb(coalesce(v_open, 'false')) where key = 'page_open.visit_guide';

  -- ================= scorecards: the EXISTING reader, any overseer assigned to the home =================
  j := proof_m.sc_as(uA, (select id from proof_m.f where hn = '9101')); perform proof_m.ok('scorecards: A reads her home 9101 through scorecard_list_for_home', j not like 'err:%' and (j::jsonb->>'ok')::boolean is true and jsonb_typeof(j::jsonb->'scorecards') = 'array', j);
  j := proof_m.sc_as(uC, (select id from proof_m.f where hn = '9101')); perform proof_m.ok('scorecards: C, another overseer on the same home, reads them too (they belong to the home)', j not like 'err:%' and (j::jsonb->>'ok')::boolean is true, j);
  j := proof_m.sc_as(uB, (select id from proof_m.f where hn = '9101')); perform proof_m.ok('scorecards: B, not assigned to 9101, is refused 42501', j = 'err:42501', j);

  -- ================= shape of the function itself =================
  select prosrc into fn_src from pg_proc where oid = 'public.overseer_my_reports(date, uuid, boolean)'::regprocedure;
  perform proof_m.ok('function is stable (read-only), security definer, with a fixed search_path',
    (select provolatile = 's' and prosecdef and exists (select 1 from unnest(proconfig) c where c like 'search_path=%') from pg_proc where oid = 'public.overseer_my_reports(date, uuid, boolean)'::regprocedure));
  perform proof_m.ok('PUBLIC and anon cannot execute; authenticated can',
    not has_function_privilege('anon', 'public.overseer_my_reports(date, uuid, boolean)', 'execute') and has_function_privilege('authenticated', 'public.overseer_my_reports(date, uuid, boolean)', 'execute')
    and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x where p.oid = 'public.overseer_my_reports(date, uuid, boolean)'::regprocedure and x.grantee = 0));
  perform proof_m.ok('source never writes (no insert / update / delete / truncate)', fn_src !~* '\m(insert|update|delete|truncate)\M');
  perform proof_m.ok('source never names a scorecard table', fn_src !~* 'scorecard');
  perform proof_m.ok('the page switch page_open.my_reports is still "false" after the migration text ran', (select value from public.overseer_rule where key = 'page_open.my_reports') = '"false"'::jsonb);
  perform proof_m.ok('the start-week rule exists and is a Monday string', (select value #>> '{}' ~ '^\d{4}-\d{2}-\d{2}$' from public.overseer_rule where key = 'my_reports_start_week'));

  perform proof_m.counts('after');
  perform proof_m.ok('read-only: row counts of the touched tables identical before and after the calls',
    not exists (select 1 from proof_m.snap b join proof_m.snap a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and a.n <> b.n)
    and (select count(*) from proof_m.snap where phase = 'after') = 9,
    (select string_agg(b.tbl || ' ' || b.n || '->' || a.n, '; ') from proof_m.snap b join proof_m.snap a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and a.n <> b.n));
end $proof$;

do $report$
declare p int; f int; t text;
begin
  select count(*) filter (where status = 'PASS'), count(*) filter (where status = 'FAIL') into p, f from proof_m.r;
  select string_agg(status || '  ' || label || coalesce('  [' || detail || ']', ''), E'\n' order by n) into t from proof_m.r;
  raise exception E'ROLLED BACK PROOF: % PASS, % FAIL\n%', p, f, t;
end $report$;
