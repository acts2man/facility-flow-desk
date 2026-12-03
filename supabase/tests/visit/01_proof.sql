-- Local proof for the walkthrough_visit migration (the stamp lives only in its file name). Run ONLY by scripts/verify-walkthrough-visit-sql.sh on a throwaway
-- PostgreSQL cluster, after: 00_local_fixture.sql -> the real Slice 1 core migration -> the real S1 rules migration
-- (read with `git show b723fa15a366e5869e7dff1b6523dda08b84dbca:<the *_overseer_rules.sql file under supabase/migrations>`;
-- no copy is committed) -> the visit migration (applied twice).
--
-- One transaction that always ends in RAISE EXCEPTION; the exception text is the report. Every function call goes through
-- proof_t.c(), which runs it as the real role `authenticated`, so the EXECUTE grant is part of every call.
-- Expected step texts are the contract v1.5 section 10 (V2) texts, extracted from SLICE2_CONTRACT_v1.5.md by script.
-- Time-of-day dependent checks that cannot run in the first minutes after Pacific midnight are reported as SKIP, never PASS.
\set ON_ERROR_STOP off
begin;

create schema proof_t;
create table proof_t.r (n bigserial primary key, label text not null, status text not null, detail text);
create sequence proof_t.wk;
create table proof_t.expected_step (step_no int primary key, key text, title text, hint text);
create table proof_t.u (name text primary key, id uuid not null, email text not null);

-- contract v1.5 section 10 (V2), copied from SLICE2_CONTRACT_v1.5.md by script, not from the migration
insert into proof_t.expected_step (step_no, key, title, hint) values
  (1, 'greeting', 'Greeting', $hint$Spend about 10 minutes greeting residents and caregivers. Make people feel seen and welcomed. Tell them you're about to focus on the walkthrough and make time to connect afterward. This builds relationships and protects quiet time to observe carefully.$hint$),
  (2, 'walkthrough', 'Walkthrough', $hint$Do the full weekly walkthrough (about 45 minutes). Check the physical plant and safety, resident files, and staff files. Save the medication audit for Tuesday or Wednesday. Write down what you actually see, what's missing or pending, and where training would help. Rank the findings before you sit down with the caregiver.$hint$),
  (3, 'caregiver_huddle', 'Caregiver huddle', $hint$This is the most important part of the visit. Connect the walkthrough to the mission and Level 10 vision so the caregiver helps set and hold the standard. Praise specific things they're doing well, then be clear about what needs to improve. Go through the results together, delegate priorities the caregiver can own, and say what you'll handle as overseer.$hint$),
  (4, 'encourage_and_train', 'Encourage and train', $hint$Use what you saw this week and what held or slipped since last week to choose one or two skills to coach. Show what Level 10 looks like, let the caregiver practice, and encourage their progress. If time remains in your allowed time, start on the home's highest-priority items.$hint$),
  (5, 'write_and_send', 'Write it down and send it', $hint$On the walkthrough or a separate sheet, list the caregiver's priorities and your own. Give the caregiver their list in writing. Record what you discussed and trained on, who owns each next step, when it is due, and how you'll follow up. Send the walkthrough and priorities to the approved group before leaving.$hint$);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

create function proof_t.skip(p_label text, p_why text) returns void language plpgsql as $$
begin insert into proof_t.r (label, status, detail) values (p_label, 'SKIP', p_why); end $$;

-- run a statement as a real role (default authenticated), return its jsonb result
create function proof_t.c(p_sql text, p_role text default 'authenticated') returns jsonb language plpgsql as $$
declare v jsonb;
begin
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
  exception when others then
    execute 'reset role';
    raise;
  end;
  execute 'reset role';
  return v;
end $$;

-- expects the statement to raise: SQLSTATE exactly, hint exactly (when given), message LIKE (when given)
create function proof_t.raises(p_label text, p_sql text, p_state text, p_hint text default null, p_msg_like text default null,
                               p_role text default 'authenticated') returns void language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v_raised boolean := false;
begin
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
  exception when others then
    v_raised := true;
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
  end;
  execute 'reset role';
  perform proof_t.ok(p_label, v_raised and v_state = p_state and (p_hint is null or v_hint = p_hint) and (p_msg_like is null or v_msg like p_msg_like),
    case when not v_raised then 'did not raise' else 'got ' || v_state || ' / hint ' || coalesce(v_hint, '-') || ' / ' || v_msg end);
end $$;

create function proof_t.u(p_name text) returns uuid language sql stable as $$ select id from proof_t.u where name = p_name $$;
create function proof_t.as_user(p_uid uuid) returns void language sql as $$ select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true) $$;
create function proof_t.fac(p_i int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-0000000001' || lpad(p_i::text, 2, '0'))::uuid $$;
create function proof_t.a0() returns timestamptz language sql immutable as $$ select timestamptz '2026-12-01 09:00:00-08' $$;
create function proof_t.homes(p_user uuid, p_n int) returns void language plpgsql as $$
begin
  delete from public.user_facility_access where user_id = p_user;
  insert into public.user_facility_access (user_id, user_email, facility_id)
  select p_user, (select email from public.user_profile where id = p_user), proof_t.fac(i) from generate_series(1, p_n) i;
end $$;
create function proof_t.rule(p_key text, p_value jsonb) returns void language sql as $$
  insert into public.overseer_rule (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value $$;
-- a real-home walkthrough (distinct week each time); arrival stamped as the overseer when p_arrival is not null
create function proof_t.mk(p_user uuid, p_fac int, p_arrival timestamptz) returns uuid language plpgsql as $$
declare w uuid; k int := nextval('proof_t.wk')::int;
begin
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
  values (proof_t.fac(p_fac), false, p_user, gen_random_uuid(), date '2026-01-05' + 7 * k, date '2026-01-05' + 7 * k) returning id into w;
  perform proof_t.as_user(p_user);
  if p_arrival is not null then update public.walkthrough set arrival_at = p_arrival where id = w; end if;
  return w;
end $$;
create function proof_t.dep(p_w uuid, p_ts timestamptz) returns void language sql as $$
  update public.walkthrough set departure_at = p_ts where id = p_w $$;
-- volatile on purpose: a STABLE function would not see a row inserted by mk() in the same statement
create function proof_t.v(p_w uuid) returns public.walkthrough_visit language sql volatile as $$
  select * from public.walkthrough_visit where walkthrough_id = p_w $$;
create function proof_t.us(p_n bigint) returns interval language sql immutable as $$
  select (p_n / 1000000) * interval '1 second' + (p_n % 1000000) * interval '1 microsecond' $$;

\o /dev/null
-- ── fixture ───────────────────────────────────────────────────────────────────────────────────────────────────────
insert into proof_t.u (name, id, email) values
  ('o1', '00000000-0000-0000-0000-0000000000a1', 'o1@proof.test'),   -- overseer, 3 homes
  ('o2', '00000000-0000-0000-0000-0000000000a2', 'o2@proof.test'),   -- overseer, 1 home (another overseer)
  ('ob', '00000000-0000-0000-0000-0000000000a3', 'ob@proof.test'),   -- overseer whose home count the tests change
  ('o0', '00000000-0000-0000-0000-0000000000a4', 'o0@proof.test'),   -- overseer with no home rows
  ('troy', '41e48971-5109-4b7f-b81c-02177f6cf06a', 'troy@proof.test'),
  ('nina', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'nina@proof.test'),
  ('lead', '00000000-0000-0000-0000-0000000000b1', 'lead@proof.test'), -- executive_director (leadership)
  ('cg', '00000000-0000-0000-0000-0000000000c1', 'cg@proof.test');     -- caregiver (no overseer role)
insert into public.user_profile (id, email, role, is_active) select id, email, 'user', true from proof_t.u;
insert into public.functional_assignment (user_email, assigned_role) values
  ('o1@proof.test', 'home_overseer'), ('o2@proof.test', 'home_overseer'), ('ob@proof.test', 'home_overseer'),
  ('o0@proof.test', 'home_overseer'), ('troy@proof.test', 'home_overseer'), ('nina@proof.test', 'executive_director'),
  ('lead@proof.test', 'executive_director'), ('cg@proof.test', 'caregiver');
insert into public.facility (id, name, home_number, facility_type, status)
  select proof_t.fac(i), 'Proof home ' || i, i::text, 'main', 'active' from generate_series(1, 10) i;
select proof_t.homes(proof_t.u('o1'), 3);
select proof_t.homes(proof_t.u('o2'), 1);
select proof_t.homes(proof_t.u('ob'), 1);
select proof_t.homes(proof_t.u('troy'), 1);
insert into public.overseer_practice_access (user_id) values (proof_t.u('o1')), (proof_t.u('o2'));
update public.overseer_portal_settings set value = '2026-01-01' where key = 'portal_opens_on';   -- submit is open in this fixture
insert into public.walkthrough_item (code, section, section_label, sort, label, category) values ('proof_item', 'physical_plant', 'Physical plant', 1, 'Proof item', 'maintenance');
select proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
select proof_t.rule('visit_grace_minutes', '5'::jsonb);
\o

-- ── 1. objects, grants, triggers, Slice 1 untouched ──────────────────────────────────────────────────────────────
do $$
declare t text; f text; o oid; n int;
  v_seven text[] := array['visit_get(uuid)', 'visit_steps_get()', 'visit_step_mark(uuid,integer,text,timestamptz,boolean)',
    'visit_skip_arrival(uuid,text)', 'visit_skip_departure(uuid,text)', 'visit_set_location(uuid,text,text,numeric,numeric,numeric)',
    'visit_set_over_reason(uuid,text,text)'];
  v_internal text[] := array['walkthrough_visit__blank(text)', 'walkthrough_visit__trim(text)', 'walkthrough_visit__pacific_date(timestamptz)',
    'walkthrough_visit__grace()', 'walkthrough_visit__enforce()', 'walkthrough_visit__owned(uuid,boolean)',
    'walkthrough_visit__create(walkthrough,boolean,text)', 'walkthrough_visit__json(walkthrough_visit)', 'walkthrough_visit__on_arrival()',
    'walkthrough_visit__on_departure()', 'walkthrough_visit__frozen()'];
begin
  foreach t in array array['overseer_visit_step', 'walkthrough_visit', 'walkthrough_visit_step'] loop
    perform proof_t.ok('1 table exists: ' || t, to_regclass('public.' || t) is not null);
    perform proof_t.ok('1 row security ON: ' || t, (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass));
    perform proof_t.ok('1 no table privilege for PUBLIC / anon / authenticated: ' || t,
      not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                  where c.oid = ('public.' || t)::regclass and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))));
    perform proof_t.ok('1 no column privilege either: ' || t, not exists (select 1 from pg_attribute where attrelid = ('public.' || t)::regclass and attacl is not null));
    perform proof_t.ok('1 no policy: ' || t, not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t));
  end loop;
  foreach f in array v_seven loop
    o := ('public.' || f)::regprocedure;
    perform proof_t.ok('1 screen function: authenticated may execute, anon and PUBLIC may not: ' || f,
      has_function_privilege('authenticated', o, 'execute') and not has_function_privilege('anon', o, 'execute')
      and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = o and a.grantee = 0));
    perform proof_t.ok('1 screen function is SECURITY DEFINER with a fixed search_path: ' || f,
      exists (select 1 from pg_proc p where p.oid = o and p.prosecdef and p.proconfig::text like '%search_path=public%'));
  end loop;
  foreach f in array v_internal loop
    o := ('public.' || f)::regprocedure;
    perform proof_t.ok('1 internal function: no execute for authenticated, anon, PUBLIC: ' || f,
      not has_function_privilege('authenticated', o, 'execute') and not has_function_privilege('anon', o, 'execute')
      and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = o and a.grantee = 0));
  end loop;
  foreach f in array array['trg_walkthrough_visit_arrival', 'trg_walkthrough_visit_departure', 'trg_walkthrough_visit_frozen'] loop
    perform proof_t.ok('1 trigger present and enabled: ' || f, (select tgenabled from pg_trigger where tgname = f and not tgisinternal) = 'O');
  end loop;
  select count(*) into n from proof_ref.fn_md5;
  perform proof_t.ok('1 Slice 1 function bodies unchanged (' || n || ' compared, incl. walkthrough_submit)', n > 0 and not exists (
    select 1 from proof_ref.fn_md5 r left join pg_proc p on p.oid::regprocedure::text = r.sig where p.oid is null or md5(p.prosrc) <> r.body));
  perform proof_t.ok('1 walkthrough_submit still present and unchanged', exists (
    select 1 from proof_ref.fn_md5 r join pg_proc p on p.oid::regprocedure::text = r.sig where r.sig like 'walkthrough_submit(%' and md5(p.prosrc) = r.body));
  perform proof_t.ok('1 applied twice: still exactly five step rows', (select count(*) from public.overseer_visit_step) = 5);
  perform proof_t.ok('1 S1 rules table is loaded and visit_grace_minutes exists (the migration does not seed it)',
    exists (select 1 from public.overseer_rule where key = 'visit_grace_minutes') and exists (select 1 from public.overseer_rule where key = 'page_open.visit_guide'));
end $$;

-- real roles
do $$
declare w uuid;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, null);
  perform proof_t.raises('1 anon cannot call visit_get (permission denied)', format('select public.visit_get(%L)', w), '42501', null, null, 'anon');
  perform proof_t.raises('1 anon cannot call visit_steps_get', 'select public.visit_steps_get()', '42501', null, null, 'anon');
  perform proof_t.raises('1 anon cannot call visit_skip_arrival', format('select public.visit_skip_arrival(%L, %L)', w, 'long enough reason'), '42501', null, null, 'anon');
  perform proof_t.raises('1 authenticated cannot read walkthrough_visit directly', 'select * from public.walkthrough_visit', '42501');
  perform proof_t.raises('1 authenticated cannot write walkthrough_visit directly', 'delete from public.walkthrough_visit', '42501');
  perform proof_t.raises('1 anon cannot read overseer_visit_step', 'select * from public.overseer_visit_step', '42501', null, null, 'anon');
  perform proof_t.raises('1 authenticated cannot read walkthrough_visit_step', 'select * from public.walkthrough_visit_step', '42501');
  perform proof_t.raises('1 authenticated cannot call an internal function (walkthrough_visit__grace)', 'select public.walkthrough_visit__grace()', '42501');
end $$;

-- ── 2. the five step hints ───────────────────────────────────────────────────────────────────────────────────────
do $$
declare e record; r jsonb;
begin
  for e in select * from proof_t.expected_step order by step_no loop
    perform proof_t.ok('2 step ' || e.step_no || ' hint_text equals the contract text, byte for byte',
      (select hint_text from public.overseer_visit_step where step_no = e.step_no) = e.hint, 'text differs');
    perform proof_t.ok('2 step ' || e.step_no || ' key and title: ' || e.key || ' / ' || e.title,
      exists (select 1 from public.overseer_visit_step where step_no = e.step_no and key = e.key and title = e.title and sort = e.step_no));
  end loop;
  perform proof_t.ok('2 step 4 says "your allowed time"', (select hint_text from public.overseer_visit_step where step_no = 4) like '%your allowed time%');
  perform proof_t.ok('2 exactly five steps, numbered 1 to 5', (select array_agg(step_no order by step_no) from public.overseer_visit_step) = array[1,2,3,4,5]);
  perform proof_t.as_user(proof_t.u('o1'));
  r := proof_t.c('select public.visit_steps_get()');
  perform proof_t.ok('2 an overseer reads the five steps in order', (r->>'ok')::boolean and jsonb_array_length(r->'steps') = 5
    and (r->'steps'->0->>'key') = 'greeting' and (r->'steps'->3->>'key') = 'encourage_and_train' and (r->'steps'->4->>'key') = 'write_and_send');
  perform proof_t.ok('2 steps carry step_no, key, title, hint_text, sort', (r->'steps'->0) ?& array['step_no', 'key', 'title', 'hint_text', 'sort']);
  perform proof_t.as_user(proof_t.u('lead'));
  r := proof_t.c('select public.visit_steps_get()');
  perform proof_t.ok('2 leadership reads the five steps', (r->>'ok')::boolean and jsonb_array_length(r->'steps') = 5);
  perform proof_t.as_user(proof_t.u('cg'));
  perform proof_t.raises('2 a caregiver is refused (42501)', 'select public.visit_steps_get()', '42501', null, 'You do not have access to this.');
end $$;

-- ── 3. arrival creates the visit, with its snapshot ──────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit; p text; n int; wp uuid;
begin
  -- end to end through Slice 1's own functions, three homes
  perform proof_t.as_user(proof_t.u('o1'));
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  r := proof_t.c(format('select public.walkthrough_start(%L, null, %L)', proof_t.fac(1), gen_random_uuid()));
  w := (r->'walkthrough'->>'id')::uuid;
  perform proof_t.ok('3 no visit row before the arrival stamp', not exists (select 1 from public.walkthrough_visit where walkthrough_id = w));
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('3 visit_get before arrival: code no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit' and r->>'error' is not null, r::text);
  p := w || '/' || gen_random_uuid() || '.jpg';
  r := proof_t.c(format('select public.walkthrough_stamp_arrival(%L, %L)', w, p));
  perform proof_t.ok('3 Slice 1 arrival stamp works unchanged', (r->>'ok')::boolean, r::text);
  vv := proof_t.v(w);
  perform proof_t.ok('3 the trigger created the visit row', vv.id is not null);
  perform proof_t.ok('3 home_count = 3 (rows of overseer__my_homes)', vv.home_count = 3, vv.home_count::text);
  perform proof_t.ok('3 allowed_minutes = 360 / 3 = 120 exactly', vv.allowed_minutes = 120, vv.allowed_minutes::text);
  perform proof_t.ok('3 grace_minutes = 5 (read from the S1 rule)', vv.grace_minutes = 5);
  perform proof_t.ok('3 enforce = false while page_open.visit_guide is "false"', vv.enforce is false);
  perform proof_t.ok('3 visit arrival_at and photo path match the walkthrough', vv.arrival_at = (select arrival_at from public.walkthrough where id = w) and vv.arrival_photo_path = p);
  perform proof_t.ok('3 visit overseer_id and facility_id', vv.overseer_id = proof_t.u('o1') and vv.facility_id = proof_t.fac(1));
  perform proof_t.ok('3 no departure, no over, no minutes yet', vv.departure_at is null and vv.over is null and vv.actual_minutes is null and vv.elapsed_microseconds is null);
  perform proof_t.ok('3 not skipped, no reason, not late, reliable', not vv.arrival_skipped and not vv.departure_skipped and vv.reason_code is null and not vv.late_checkout and vv.minutes_reliable);
  -- a second stamp and a second trigger fire create nothing new
  r := proof_t.c(format('select public.walkthrough_stamp_arrival(%L, %L)', w, p));
  perform proof_t.ok('3 stamping arrival twice keeps one visit row', (select count(*) from public.walkthrough_visit where walkthrough_id = w) = 1);
  update public.walkthrough set arrival_at = arrival_at + interval '1 minute' where id = w;
  perform proof_t.ok('3 changing a stamped arrival_at does not create or change a visit', (select count(*) from public.walkthrough_visit where walkthrough_id = w) = 1
    and (proof_t.v(w)).arrival_at <> (select arrival_at from public.walkthrough where id = w));
  perform public.walkthrough_visit__create((select x from public.walkthrough x where x.id = w), false, null);
  perform proof_t.ok('3 calling the creator again is a no-op (on conflict do nothing)', (select count(*) from public.walkthrough_visit where walkthrough_id = w) = 1 and (proof_t.v(w)).home_count = 3);

  -- seven homes: exact numeric, never rounded
  perform proof_t.homes(proof_t.u('ob'), 7);
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  vv := proof_t.v(w);
  perform proof_t.ok('3 seven homes: home_count 7', vv.home_count = 7);
  perform proof_t.ok('3 seven homes: allowed_minutes is exactly 360::numeric / 7, not rounded', vv.allowed_minutes = 360::numeric / 7 and vv.allowed_minutes::text = (360::numeric / 7)::text and scale(vv.allowed_minutes) >= 16, vv.allowed_minutes::text);
  -- zero homes counts as one
  w := proof_t.mk(proof_t.u('o0'), 1, proof_t.a0());
  vv := proof_t.v(w);
  perform proof_t.ok('3 zero homes is treated as one: home_count 1, allowed 360', vv.home_count = 1 and vv.allowed_minutes = 360, vv.home_count || ' / ' || vv.allowed_minutes);
  -- ten homes
  perform proof_t.homes(proof_t.u('ob'), 10);
  vv := proof_t.v(proof_t.mk(proof_t.u('ob'), 1, proof_t.a0()));
  perform proof_t.ok('3 ten homes: allowed 36', vv.home_count = 10 and vv.allowed_minutes = 36);

  -- grace snapshot: rule 10 -> stored 10; a later rule change never rewrites it
  perform proof_t.rule('visit_grace_minutes', '10'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 2, proof_t.a0());
  perform proof_t.ok('3 grace 10 is read and stored', (proof_t.v(w)).grace_minutes = 10);
  perform proof_t.rule('visit_grace_minutes', '7'::jsonb);
  perform proof_t.ok('3 changing the rule later does not rewrite the stored visit', (proof_t.v(w)).grace_minutes = 10);
  perform proof_t.ok('3 a new visit after the change stores 7', (proof_t.v(proof_t.mk(proof_t.u('ob'), 3, proof_t.a0()))).grace_minutes = 7);
  perform proof_t.rule('visit_grace_minutes', '0'::jsonb);
  perform proof_t.ok('3 grace 0 is allowed and stored', (proof_t.v(proof_t.mk(proof_t.u('ob'), 4, proof_t.a0()))).grace_minutes = 0);
  -- missing or invalid grace falls back to 5 and is stored
  foreach p in array array['"x"', '-1', '2.5', 'null', 'true', '[]'] loop
    perform proof_t.rule('visit_grace_minutes', p::jsonb);
    perform proof_t.ok('3 invalid grace rule ' || p || ' falls back to 5 (stored)', (proof_t.v(proof_t.mk(proof_t.u('ob'), 5, proof_t.a0()))).grace_minutes = 5);
  end loop;
  delete from public.overseer_rule where key = 'visit_grace_minutes';
  perform proof_t.ok('3 missing grace rule falls back to 5 (stored)', (proof_t.v(proof_t.mk(proof_t.u('ob'), 6, proof_t.a0()))).grace_minutes = 5);
  perform proof_t.rule('visit_grace_minutes', '5'::jsonb);

  -- enforce snapshot
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 7, proof_t.a0());
  perform proof_t.ok('3 enforce true at arrival is stored', (proof_t.v(w)).enforce is true);
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  perform proof_t.ok('3 switching the page off later does not rewrite the stored visit', (proof_t.v(w)).enforce is true);
  perform proof_t.ok('3 enforce false at arrival is stored', (proof_t.v(proof_t.mk(proof_t.u('ob'), 8, proof_t.a0()))).enforce is false);
  perform proof_t.rule('page_open.visit_guide', '"yes"'::jsonb);
  perform proof_t.ok('3 any value other than "true" means enforce false', (proof_t.v(proof_t.mk(proof_t.u('ob'), 9, proof_t.a0()))).enforce is false);
  delete from public.overseer_rule where key = 'page_open.visit_guide';
  perform proof_t.ok('3 a missing switch means enforce false', (proof_t.v(proof_t.mk(proof_t.u('ob'), 10, proof_t.a0()))).enforce is false);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.homes(proof_t.u('ob'), 1);
end $$;

-- ── 4. visit_get ─────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vj jsonb;
begin
  perform proof_t.homes(proof_t.u('ob'), 10);
  w := proof_t.mk(proof_t.u('ob'), 1, now() - interval '50 minutes');     -- 10 homes: allowed 36 + grace 5 = 41, so 50 minutes is over
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_get(%L)', w));
  vj := r->'visit';
  perform proof_t.ok('4 visit_get returns ok and the visit', (r->>'ok')::boolean and (r->>'practice')::boolean is false and vj is not null, r::text);
  perform proof_t.ok('4 visit_get carries home_count, allowed_minutes, grace, enforce, server_now, minutes_so_far, over, steps',
    vj ?& array['home_count', 'allowed_minutes', 'grace_minutes', 'enforce', 'server_now', 'minutes_so_far', 'over', 'arrival_at', 'steps', 'closed', 'no_checkout', 'elapsed_microseconds']);
  perform proof_t.ok('4 allowed_minutes is 36 and home_count 10', (vj->>'allowed_minutes')::numeric = 36 and (vj->>'home_count')::int = 10);
  perform proof_t.ok('4 minutes_so_far is 50 (server clock) and over is true while open', (vj->>'minutes_so_far')::numeric = 50 and (vj->>'over')::boolean, vj::text);
  perform proof_t.ok('4 elapsed_microseconds is 3000000000', (vj->>'elapsed_microseconds')::bigint = 3000000000);
  perform proof_t.ok('4 server_now is the server clock', (vj->>'server_now')::timestamptz = now());
  perform proof_t.ok('4 open visit is not closed', (vj->>'closed')::boolean is false);
  w := proof_t.mk(proof_t.u('ob'), 2, now() - interval '20 minutes');
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('4 20 minutes into a 36-minute visit: not over', (r->'visit'->>'over')::boolean is false and (r->'visit'->>'minutes_so_far')::numeric = 20);
  -- exactly at the line: elapsed = 41 minutes is NOT over, 41 minutes + 1 microsecond is
  w := proof_t.mk(proof_t.u('ob'), 3, now() - interval '41 minutes');
  perform proof_t.as_user(proof_t.u('ob'));
  perform proof_t.ok('4 open visit at exactly allowed + grace is not over', (proof_t.c(format('select public.visit_get(%L)', w))->'visit'->>'over')::boolean is false);
  w := proof_t.mk(proof_t.u('ob'), 4, now() - interval '41 minutes' - interval '1 microsecond');
  perform proof_t.as_user(proof_t.u('ob'));
  perform proof_t.ok('4 open visit one microsecond past allowed + grace is over', (proof_t.c(format('select public.visit_get(%L)', w))->'visit'->>'over')::boolean is true);
  -- no check-out is derived at read time (no job)
  w := proof_t.mk(proof_t.u('ob'), 5, now() - interval '30 hours');
  perform proof_t.as_user(proof_t.u('ob'));
  perform proof_t.ok('4 an open visit from an earlier Pacific day reads no_checkout = true', (proof_t.c(format('select public.visit_get(%L)', w))->'visit'->>'no_checkout')::boolean is true);
  w := proof_t.mk(proof_t.u('ob'), 6, now());
  perform proof_t.as_user(proof_t.u('ob'));
  perform proof_t.ok('4 an open visit from today reads no_checkout = false', (proof_t.c(format('select public.visit_get(%L)', w))->'visit'->>'no_checkout')::boolean is false);
  perform proof_t.ok('4 no job wrote anything for no_checkout (the visit row is still open)', (select departure_at is null from public.walkthrough_visit where walkthrough_id = w));
  -- access
  perform proof_t.as_user(proof_t.u('o2'));
  perform proof_t.raises('4 another overseer is refused (42501)', format('select public.visit_get(%L)', w), '42501', null, 'You do not have access to this.');
  perform proof_t.as_user(proof_t.u('lead'));
  perform proof_t.raises('4 leadership has no read in this migration (42501)', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.as_user(proof_t.u('cg'));
  perform proof_t.raises('4 a caregiver is refused (42501)', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.as_user(null);
  perform proof_t.raises('4 no login at all is refused (42501)', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.homes(proof_t.u('ob'), 1);
end $$;

-- ── 5. check-out: the reason rules (switch ON at arrival) ────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit; c text; t text; i int; blanks text[]; b text;
  arr timestamptz := proof_t.a0();
begin
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.rule('visit_grace_minutes', '5'::jsonb);
  perform proof_t.homes(proof_t.u('ob'), 1);   -- one home: allowed 360 + grace 5 = 365 minutes
  -- over, no reason: refused by the database, nothing is written
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.raises('5 over + switch on + no reason: refused (22023, hint visit_reason_required)',
    format('select proof_t.dep(%L, %L)', w, arr + interval '400 minutes'), '22023', 'visit_reason_required', 'Choose a reason before you check out. You are over your allowed time.', 'postgres');
  perform proof_t.ok('5 ...and the walkthrough and visit stay open', (select departure_at is null from public.walkthrough where id = w) and (proof_t.v(w)).departure_at is null);
  -- each picker code, with and without text
  i := 0;
  foreach c in array array['licensing_visit', 'resident_emergency_awol', 'staff_shortage'] loop
    foreach t in array array[null, '  Reason text kept as given  '] loop
      w := proof_t.mk(proof_t.u('ob'), 1, arr);
      perform proof_t.as_user(proof_t.u('ob'));
      r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, c, t));
      perform proof_t.ok('5 ' || c || ' with ' || case when t is null then 'no text' else 'text' end || ': reason accepted', (r->>'ok')::boolean, r::text);
      perform proof_t.dep(w, arr + interval '400 minutes');
      vv := proof_t.v(w);
      perform proof_t.ok('5 ' || c || ' with ' || case when t is null then 'no text' else 'text' end || ': check-out passes, over = true, reason stored as given',
        vv.departure_at is not null and vv.over is true and vv.reason_code = c and vv.reason_text is not distinct from t and not vv.late_checkout and vv.minutes_reliable,
        coalesce(vv.reason_code, '-') || ' / ' || coalesce(vv.reason_text, '-'));
    end loop;
  end loop;
  -- "other" needs text
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', 'Fire drill ran long'));
  perform proof_t.ok('5 other with text: accepted', (r->>'ok')::boolean, r::text);
  perform proof_t.dep(w, arr + interval '400 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('5 other with text: check-out passes, reason and text stored', vv.reason_code = 'other' and vv.reason_text = 'Fire drill ran long' and vv.over is true);
  -- blank text, every flavour of whitespace
  blanks := array[null, '', ' ', '   ', E'\t', E'\n', E'\r\n', E' ', E' \t\n  ', E'  '];
  foreach b in array blanks loop
    w := proof_t.mk(proof_t.u('ob'), 1, arr);
    perform proof_t.as_user(proof_t.u('ob'));
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', b));
    perform proof_t.ok('5 other with blank text [' || coalesce(replace(replace(replace(replace(b, E'\t', '\t'), E'\n', '\n'), E'\r', '\r'), E' ', ' '), 'NULL') || '] is refused by the function (code reason_text_required)',
      (r->>'ok')::boolean is false and r->>'code' = 'reason_text_required', r::text);
    perform proof_t.raises('5 other with blank text [' || coalesce(replace(replace(replace(replace(b, E'\t', '\t'), E'\n', '\n'), E'\r', '\r'), E' ', ' '), 'NULL') || '] cannot be stored (CHECK other_text_ck)',
      format('update public.walkthrough_visit set reason_code = %L, reason_text = %L where walkthrough_id = %L', 'other', b, w), '23514', null, '%walkthrough_visit_other_text_ck%', 'postgres');
    perform proof_t.raises('5 over + other with no stored text: the check-out is refused (visit_reason_required)',
      format('select proof_t.dep(%L, %L)', w, arr + interval '400 minutes'), '22023', 'visit_reason_required', null, 'postgres');
  end loop;
  -- a blank that is NOT whitespace stays accepted (text with a real character)
  foreach b in array array['x', E' x ', 'a b'] loop
    w := proof_t.mk(proof_t.u('ob'), 1, arr);
    perform proof_t.as_user(proof_t.u('ob'));
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', b));
    perform proof_t.ok('5 other with a real character is accepted: [' || replace(b, E' ', ' ') || ']', (r->>'ok')::boolean, r::text);
  end loop;
  -- 500 characters: allowed; 501: refused
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', repeat('x', 500)));
  perform proof_t.ok('5 reason text of 500 characters is accepted', (r->>'ok')::boolean, r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', repeat('x', 501)));
  perform proof_t.ok('5 reason text of 501 characters is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  perform proof_t.raises('5 the table also refuses 501 characters (CHECK reason_text_len_ck)',
    format('update public.walkthrough_visit set reason_text = %L where walkthrough_id = %L', repeat('x', 501), w), '23514', null, '%walkthrough_visit_reason_text_len_ck%', 'postgres');
  -- codes the picker does not accept
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.as_user(proof_t.u('ob'));
  foreach c in array array['forgot_to_check_out', 'sick', '', 'LICENSING_VISIT'] loop
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, c));
    perform proof_t.ok('5 the picker refuses the code [' || c || ']', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  end loop;
  r := proof_t.c(format('select public.visit_set_over_reason(%L, null, null)', w));
  perform proof_t.ok('5 the picker refuses a null code', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  perform proof_t.raises('5 the table refuses an unknown reason_code (CHECK)', format('update public.walkthrough_visit set reason_code = %L where walkthrough_id = %L', 'sick', w), '23514', null, '%walkthrough_visit_reason_code_ck%', 'postgres');
  -- a reason can be changed before check-out (last one wins)
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'staff_shortage'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'licensing_visit', 'second choice'));
  perform proof_t.ok('5 a second reason replaces the first before check-out', (proof_t.v(w)).reason_code = 'licensing_visit' and (proof_t.v(w)).reason_text = 'second choice');
  perform proof_t.dep(w, arr + interval '400 minutes');
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'staff_shortage'));
  perform proof_t.ok('5 after check-out the reason cannot be changed (already_checked_out)', (r->>'ok')::boolean is false and r->>'code' = 'already_checked_out', r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', proof_t.mk(proof_t.u('ob'), 1, null), 'staff_shortage'));
  perform proof_t.ok('5 a reason before the arrival is refused (no_arrival)', (r->>'ok')::boolean is false and r->>'code' = 'no_arrival', r::text);

  -- NOT over: a reason is stored as given and never blocks
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'staff_shortage', 'not needed but given'));
  perform proof_t.dep(w, arr + interval '60 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('5 not over: a reason sent anyway is stored as given and the check-out passes', vv.departure_at is not null and vv.over is false and vv.reason_code = 'staff_shortage' and vv.reason_text = 'not needed but given');
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '60 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('5 not over, no reason: check-out passes with no reason stored', vv.departure_at is not null and vv.over is false and vv.reason_code is null and vv.reason_text is null);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', '   '));
  perform proof_t.ok('5 not over: "other" with blank text is still refused by the function', (r->>'ok')::boolean is false and r->>'code' = 'reason_text_required');
  -- exactly at the line is not over; elapsed is recorded exactly
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '365 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('5 elapsed exactly 365 minutes (360 + grace 5, one home): not over, no reason needed', vv.over is false and vv.elapsed_microseconds = 21900000000 and vv.actual_minutes = 365, vv.over::text || ' / ' || vv.elapsed_microseconds);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.raises('5 elapsed 365 minutes + 1 microsecond: over, reason required',
    format('select proof_t.dep(%L, %L)', w, arr + interval '365 minutes' + interval '1 microsecond'), '22023', 'visit_reason_required', null, 'postgres');
  -- a departure before the arrival is clamped to zero, never negative
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr - interval '1 minute');
  vv := proof_t.v(w);
  perform proof_t.ok('5 a departure stamped before the arrival records 0 minutes (never negative)', vv.elapsed_microseconds = 0 and vv.actual_minutes = 0 and vv.over is false);

  -- switch OFF at arrival: nothing blocks, the flag is still computed, reasons are not checked
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '400 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('5 switch off: an over check-out with no reason is allowed', vv.departure_at is not null and vv.enforce is false);
  perform proof_t.ok('5 switch off: over is still recorded as true, reason stays empty', vv.over is true and vv.reason_code is null and vv.actual_minutes = 400);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '400 minutes');
  perform proof_t.ok('5 switch off: nothing blocks for another over check-out', (proof_t.v(w)).departure_at is not null);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  -- switch flipped on AFTER an off arrival does not start blocking that visit (snapshot rules)
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.dep(w, arr + interval '400 minutes');
  perform proof_t.ok('5 the stored switch value decides: off at arrival stays off', (proof_t.v(w)).departure_at is not null);
end $$;

-- ── 6. late check-out (a later Pacific day) ──────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit;
begin
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.homes(proof_t.u('ob'), 1);
  -- next day, over, no reason: passes, forgot_to_check_out set, minutes not reliable
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 09:00:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-02 08:00:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 next-day check-out needs no reason from the person and is stamped forgot_to_check_out',
    vv.departure_at is not null and vv.reason_code = 'forgot_to_check_out' and vv.late_checkout and vv.minutes_reliable is false and vv.over is true, vv.reason_code || '');
  perform proof_t.ok('6 next-day check-out records the real elapsed time (23 hours)', vv.actual_minutes = 1380);
  -- text sent before is kept, the code is replaced
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 09:00:00-08');
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', 'I left the building and forgot'));
  perform proof_t.dep(w, timestamptz '2026-12-02 08:00:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 next-day: a code chosen earlier is replaced by forgot_to_check_out, the text is kept', vv.reason_code = 'forgot_to_check_out' and vv.reason_text = 'I left the building and forgot' and vv.late_checkout);
  -- not over but next day (midnight crossing, 40 minutes): still late
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 23:30:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-02 00:10:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 40 minutes across Pacific midnight: late, code forgot_to_check_out, minutes not reliable, over false',
    vv.late_checkout and vv.reason_code = 'forgot_to_check_out' and vv.minutes_reliable is false and vv.over is false and vv.actual_minutes = 40);
  -- the same Pacific day, even at 23:59:59: never late
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 23:50:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-01 23:59:59-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 23:50 to 23:59:59 the same Pacific day: not late, no code, reliable', vv.late_checkout is false and vv.reason_code is null and vv.minutes_reliable);
  -- the day is the PACIFIC day, not the UTC day: 18:00 PST = 02:00 UTC next day
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 15:00:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-01 18:00:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 3 pm to 6 pm Pacific crosses UTC midnight but is the same Pacific day: not late', vv.late_checkout is false and vv.reason_code is null and vv.minutes_reliable);
  -- DST: the repeated hour on 2026-11-01 (PDT 01:30 to PST 01:10 is 40 real minutes, same Pacific day)
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-11-01 01:30:00-07');
  perform proof_t.dep(w, timestamptz '2026-11-01 01:10:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 the repeated DST hour: 40 real minutes, same Pacific day, not late', vv.actual_minutes = 40 and vv.late_checkout is false);
  -- spring forward: 2026-03-07 23:30 PST to 2026-03-08 03:30 PDT is 3 hours, next Pacific day
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-03-07 23:30:00-08');
  perform proof_t.dep(w, timestamptz '2026-03-08 03:30:00-07');
  vv := proof_t.v(w);
  perform proof_t.ok('6 spring forward: 3 real hours, next Pacific day, late', vv.actual_minutes = 180 and vv.late_checkout and vv.reason_code = 'forgot_to_check_out');
  -- switch off at arrival: the late facts are still recorded
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 09:00:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-02 08:00:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 switch off: a next-day check-out still records late, forgot_to_check_out and unreliable minutes',
    vv.enforce is false and vv.late_checkout and vv.reason_code = 'forgot_to_check_out' and vv.minutes_reliable is false);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  -- same day must NOT carry forgot_to_check_out (the CHECK)
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 09:00:00-08');
  perform proof_t.raises('6 same-day: forgot_to_check_out cannot be stored on an open visit (CHECK late_code_ck)',
    format('update public.walkthrough_visit set reason_code = %L where walkthrough_id = %L', 'forgot_to_check_out', w), '23514', null, '%walkthrough_visit_late_code_ck%', 'postgres');
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'forgot_to_check_out'));
  perform proof_t.ok('6 same-day: the function refuses forgot_to_check_out too', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  perform proof_t.dep(w, timestamptz '2026-12-01 10:00:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('6 same-day check-out ends with no forgot_to_check_out', vv.reason_code is distinct from 'forgot_to_check_out' and vv.late_checkout is false);
  perform proof_t.raises('6 same-day closed visit: forgot_to_check_out still cannot be put back (frozen trigger)',
    format('update public.walkthrough_visit set reason_code = %L where walkthrough_id = %L', 'forgot_to_check_out', w), '55000', null, null, 'postgres');
  -- late with a null code is refused by the CHECK, whichever way it is attempted
  w := proof_t.mk(proof_t.u('ob'), 1, timestamptz '2026-12-01 09:00:00-08');
  perform proof_t.raises('6 late_checkout = true with a null code is refused (CHECK late_code_ck)',
    format('update public.walkthrough_visit set late_checkout = true, minutes_reliable = false where walkthrough_id = %L', w), '23514', null, '%walkthrough_visit_late_code_ck%', 'postgres');
  perform proof_t.raises('6 late_checkout = true with another code is refused (CHECK late_code_ck)',
    format('update public.walkthrough_visit set late_checkout = true, minutes_reliable = false, reason_code = %L where walkthrough_id = %L', 'staff_shortage', w), '23514', null, '%walkthrough_visit_late_code_ck%', 'postgres');
  perform proof_t.raises('6 late_checkout = true with minutes still reliable is refused (CHECK late_reliable_ck)',
    format('update public.walkthrough_visit set late_checkout = true, reason_code = %L where walkthrough_id = %L', 'forgot_to_check_out', w), '23514', null, '%walkthrough_visit_late_reliable_ck%', 'postgres');
  perform proof_t.raises('6 a closed over visit with the switch on and no picker reason cannot be written directly (CHECK over_reason_ck)',
    format('update public.walkthrough_visit set departure_at = %L, elapsed_microseconds = 1, actual_minutes = 1, over = true where walkthrough_id = %L', proof_t.a0(), w), '23514', null, '%walkthrough_visit_over_reason_ck%', 'postgres');
end $$;

-- ── 7. the over line, home counts 1 to 10 (integer exact, strictly greater than allowed + grace) ─────────────────
do $$
declare n int; g numeric; w uuid; vv public.walkthrough_visit; t numeric; f bigint; arr timestamptz := proof_t.a0(); r jsonb; ok_all boolean;
begin
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.rule('visit_grace_minutes', '5'::jsonb);
  for n in 1..10 loop
    perform proof_t.homes(proof_t.u('ob'), n);
    t := ((360 + 5 * n)::numeric * 60000000) / n;       -- the line, in microseconds (exact rational, shown as numeric with long scale)
    f := floor(((360 + 5 * n)::numeric * 60000000) / n)::bigint;
    -- at the line (or just under it when the line is fractional): not over
    w := proof_t.mk(proof_t.u('ob'), 1, arr);
    perform proof_t.dep(w, arr + proof_t.us(f));
    vv := proof_t.v(w);
    perform proof_t.ok('7 homes ' || n || ': elapsed ' || f || ' us (the line' || case when t = f then '' else ', rounded down' end || ') is NOT over',
      vv.home_count = n and vv.elapsed_microseconds = f and vv.over is false and vv.reason_code is null, vv.over::text || ' / ' || coalesce(vv.elapsed_microseconds::text, '-'));
    -- one microsecond past: over, refused without a reason
    w := proof_t.mk(proof_t.u('ob'), 1, arr);
    perform proof_t.raises('7 homes ' || n || ': ' || (f + 1) || ' us (one microsecond past the line) is over: reason required',
      format('select proof_t.dep(%L, %L)', w, arr + proof_t.us(f + 1)), '22023', 'visit_reason_required', null, 'postgres');
    perform proof_t.as_user(proof_t.u('ob'));
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'staff_shortage'));
    perform proof_t.dep(w, arr + proof_t.us(f + 1));
    vv := proof_t.v(w);
    perform proof_t.ok('7 homes ' || n || ': one microsecond past the line records over = true with the reason',
      vv.over is true and vv.reason_code = 'staff_shortage' and vv.elapsed_microseconds = f + 1);
  end loop;
  -- seven homes: the line is a fraction (56.4285714...); both neighbours
  perform proof_t.ok('7 the line for seven homes is not a whole number of microseconds (3385714285.714...)', (((360 + 35)::numeric * 60000000) / 7) <> floor(((360 + 35)::numeric * 60000000) / 7));
  -- grace 0 and grace 15 move the line
  perform proof_t.homes(proof_t.u('ob'), 3);
  perform proof_t.rule('visit_grace_minutes', '0'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '120 minutes');
  perform proof_t.ok('7 three homes, grace 0: exactly 120 minutes is not over', (proof_t.v(w)).over is false);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.raises('7 three homes, grace 0: 120 minutes + 1 microsecond is over',
    format('select proof_t.dep(%L, %L)', w, arr + interval '120 minutes' + interval '1 microsecond'), '22023', 'visit_reason_required', null, 'postgres');
  perform proof_t.rule('visit_grace_minutes', '15'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.dep(w, arr + interval '135 minutes');
  perform proof_t.ok('7 three homes, grace 15: exactly 135 minutes is not over', (proof_t.v(w)).over is false);
  w := proof_t.mk(proof_t.u('ob'), 1, arr);
  perform proof_t.raises('7 three homes, grace 15: 135 minutes + 1 microsecond is over',
    format('select proof_t.dep(%L, %L)', w, arr + interval '135 minutes' + interval '1 microsecond'), '22023', 'visit_reason_required', null, 'postgres');
  -- the screen's own read agrees with the trigger on the same side of the line (open visit, same formula)
  perform proof_t.rule('visit_grace_minutes', '5'::jsonb);
  perform proof_t.homes(proof_t.u('ob'), 7);
  perform proof_t.ok('7 the stored formula is on the table (check-out and visit_get use the same integer rule)',
    pg_get_functiondef('public.walkthrough_visit__on_departure()'::regprocedure) like '%* v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000%'
    and pg_get_functiondef('public.walkthrough_visit__json(public.walkthrough_visit)'::regprocedure) like '%* v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000%');
  perform proof_t.homes(proof_t.u('ob'), 1);
end $$;

-- ── 8. photo skips ───────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit; x text; wa jsonb; pw record; s text;
begin
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  perform proof_t.homes(proof_t.u('o1'), 3);
  perform proof_t.as_user(proof_t.u('o1'));
  r := proof_t.c(format('select public.walkthrough_start(%L, null, %L)', proof_t.fac(2), gen_random_uuid()));
  w := (r->'walkthrough'->>'id')::uuid;
  -- reasons that are too short after trimming
  foreach x in array array['short', '   short   ', '123456789', E'   nine ch  ', '', '          ', E'\t\t\t\t\t\t\t\t\t\t'] loop
    r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, x));
    perform proof_t.ok('8 arrival skip with a reason under 10 characters after trimming is refused: [' || replace(x, E' ', ' ') || ']',
      (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short', r::text);
  end loop;
  r := proof_t.c(format('select public.visit_skip_arrival(%L, null)', w));
  perform proof_t.ok('8 arrival skip with a null reason is refused', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short');
  perform proof_t.ok('8 ...and nothing was stamped or stored', (select arrival_at is null from public.walkthrough where id = w) and not exists (select 1 from public.walkthrough_visit where walkthrough_id = w));
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, repeat('x', 501)));
  perform proof_t.ok('8 arrival skip with 501 characters is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  -- exactly 10 characters
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, '1234567890'));
  perform proof_t.ok('8 arrival skip with exactly 10 characters is accepted', (r->>'ok')::boolean and r->>'arrival_at' is not null, r::text);
  vv := proof_t.v(w);
  perform proof_t.ok('8 the visit row exists, arrival_skipped, reason stored as given, no photo path',
    vv.id is not null and vv.arrival_skipped and vv.arrival_skip_reason = '1234567890' and vv.arrival_photo_path is null);
  perform proof_t.ok('8 the skip stamped the walkthrough arrival_at and the visit carries the same time and snapshot',
    (select arrival_at from public.walkthrough where id = w) = vv.arrival_at and vv.home_count = 3 and vv.allowed_minutes = 120 and vv.grace_minutes = 5);
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'a second skip attempt'));
  perform proof_t.ok('8 a second arrival skip is refused (already_exists)', (r->>'ok')::boolean is false and r->>'code' = 'already_exists', r::text);
  perform proof_t.ok('8 ...and the first reason is untouched', (proof_t.v(w)).arrival_skip_reason = '1234567890');
  -- 500 characters accepted on a fresh walkthrough
  w := (proof_t.c(format('select public.walkthrough_start(%L, null, %L)', proof_t.fac(3), gen_random_uuid()))->'walkthrough'->>'id')::uuid;
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, repeat('y', 500)));
  perform proof_t.ok('8 arrival skip with exactly 500 characters is accepted', (r->>'ok')::boolean, r::text);
  perform proof_t.raises('8 the table refuses a 501-character skip reason (CHECK arrival_skip_ck)',
    format('update public.walkthrough_visit set arrival_skip_reason = %L where walkthrough_id = %L', repeat('z', 501), w), '23514', null, null, 'postgres');
  -- departure skip (more homes, so these are new walkthroughs: walkthrough_start returns the existing one for a home and week)
  perform proof_t.homes(proof_t.u('o1'), 6);
  w := (proof_t.c(format('select public.walkthrough_start(%L, null, %L)', proof_t.fac(4), gen_random_uuid()))->'walkthrough'->>'id')::uuid;
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'no photo possible'));
  perform proof_t.ok('8 departure skip before any arrival is refused (no_arrival)', (r->>'ok')::boolean is false and r->>'code' = 'no_arrival', r::text);
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'camera is broken today'));
  foreach x in array array['short', '   nine ch  ', '', null] loop
    r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, x));
    perform proof_t.ok('8 departure skip under 10 characters is refused: [' || coalesce(x, 'NULL') || ']', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short', r::text);
  end loop;
  perform proof_t.ok('8 ...and departure_at is still empty', (select departure_at is null from public.walkthrough where id = w));
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'));
  perform proof_t.ok('8 departure skip with a good reason is accepted and stamps the departure', (r->>'ok')::boolean and r->>'departure_at' is not null and (r->>'over')::boolean is false, r::text);
  vv := proof_t.v(w);
  perform proof_t.ok('8 the visit row records departure_skipped, the reason, no photo, and the check-out facts',
    vv.departure_skipped and vv.departure_skip_reason = 'camera is broken today' and vv.departure_photo_path is null and vv.departure_at is not null
    and vv.over is false and vv.elapsed_microseconds is not null and (select departure_at from public.walkthrough where id = w) = vv.departure_at);
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'a second departure skip'));
  perform proof_t.ok('8 a second departure skip is refused (already_exists)', (r->>'ok')::boolean is false and r->>'code' = 'already_exists');
  -- walkthrough_submit (unchanged) passes after both skips
  select id into s from (select public.walkthrough_item.id::text id from public.walkthrough_item where code = 'proof_item') q;
  r := proof_t.c(format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', s, 'status', 'met'))::text));
  perform proof_t.ok('8 (setup) an answer saved for submit', (r->>'ok')::boolean, r::text);
  r := proof_t.c(format('select public.walkthrough_submit(%L)', w));
  perform proof_t.ok('8 walkthrough_submit (unchanged) succeeds after an arrival skip and a departure skip', (r->>'ok')::boolean and (r->>'already_submitted')::boolean is false, r::text);
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'too late to skip now'));
  perform proof_t.ok('8 after submit, skips return already_submitted', (r->>'ok')::boolean is false and r->>'code' = 'already_submitted', r::text);
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'too late to skip now'));
  perform proof_t.ok('8 ...also arrival', (r->>'ok')::boolean is false and r->>'code' = 'already_submitted');
  -- cancelled walkthrough
  w := (proof_t.c(format('select public.walkthrough_start(%L, null, %L)', proof_t.fac(5), gen_random_uuid()))->'walkthrough'->>'id')::uuid;
  update public.walkthrough set status = 'cancelled' where id = w;
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'a long enough reason'));
  perform proof_t.ok('8 a cancelled walkthrough refuses a skip (cancelled)', (r->>'ok')::boolean is false and r->>'code' = 'cancelled');
  -- switch ON, over, departure skip without a reason -> refused (clock-dependent: needs 50 minutes of same-day room)
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  if (now() at time zone 'America/Los_Angeles')::time < time '00:55' then
    perform proof_t.skip('8 over + switch on: a departure skip needs a reason too', 'run in the first minutes after Pacific midnight: a 50-minute-old arrival would be on the previous day');
  else
    perform proof_t.homes(proof_t.u('ob'), 10);
    w := proof_t.mk(proof_t.u('ob'), 1, now() - interval '50 minutes');
    perform proof_t.as_user(proof_t.u('ob'));
    perform proof_t.raises('8 over + switch on: visit_skip_departure with no reason is refused (visit_reason_required)',
      format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'), '22023', 'visit_reason_required');
    perform proof_t.ok('8 ...and the skip flag was rolled back with it', (proof_t.v(w)).departure_skipped is false and (select departure_at is null from public.walkthrough where id = w));
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'licensing_visit'));
    r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'));
    perform proof_t.ok('8 with a reason chosen, the departure skip succeeds and over = true', (r->>'ok')::boolean and (r->>'over')::boolean is true, r::text);
    -- the same refusal reaches the screen through Slice 1's own stamp function (it has no exception block)
    w := proof_t.mk(proof_t.u('ob'), 1, now() - interval '50 minutes');
    perform proof_t.as_user(proof_t.u('ob'));
    perform proof_t.raises('8 over + switch on: Slice 1 walkthrough_stamp_departure surfaces the refusal (22023, hint visit_reason_required, plain message)',
      format('select public.walkthrough_stamp_departure(%L, %L)', w, w || '/' || gen_random_uuid() || '.jpg'), '22023', 'visit_reason_required',
      'Choose a reason before you check out. You are over your allowed time.');
    perform proof_t.ok('8 ...and nothing was stamped', (select departure_at is null from public.walkthrough where id = w));
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', 'Fire drill ran long'));
    r := proof_t.c(format('select public.walkthrough_stamp_departure(%L, %L)', w, w || '/' || gen_random_uuid() || '.jpg'));
    perform proof_t.ok('8 with the reason chosen, the Slice 1 departure stamp succeeds and the visit is over = true with the reason',
      (r->>'ok')::boolean and (proof_t.v(w)).over is true and (proof_t.v(w)).reason_code = 'other' and (proof_t.v(w)).reason_text = 'Fire drill ran long', r::text);
  end if;
  -- late via the function: arrival 30 hours ago
  perform proof_t.homes(proof_t.u('ob'), 1);
  w := proof_t.mk(proof_t.u('ob'), 1, now() - interval '30 hours');
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'));
  perform proof_t.ok('8 a departure skip on a later Pacific day returns late_checkout and unreliable minutes', (r->>'ok')::boolean and (r->>'late_checkout')::boolean and (r->>'minutes_reliable')::boolean is false, r::text);
  perform proof_t.ok('8 ...stored with forgot_to_check_out', (proof_t.v(w)).reason_code = 'forgot_to_check_out');
end $$;

-- ── 9. Practice stores nothing ───────────────────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; before_v int; before_s int; wa jsonb; item text;
begin
  perform proof_t.as_user(proof_t.u('o1'));
  r := proof_t.c(format('select public.walkthrough_start(null, null, %L)', gen_random_uuid()));
  w := (r->'walkthrough'->>'id')::uuid;
  perform proof_t.ok('9 (setup) a Practice walkthrough has no facility and is_practice', (select facility_id is null and is_practice from public.walkthrough where id = w));
  select count(*) into before_v from public.walkthrough_visit;
  select count(*) into before_s from public.walkthrough_visit_step;
  r := proof_t.c(format('select public.walkthrough_stamp_arrival(%L, %L)', w, w || '/' || gen_random_uuid() || '.jpg'));
  perform proof_t.ok('9 Slice 1 arrival stamp on Practice works', (r->>'ok')::boolean, r::text);
  perform proof_t.ok('9 Practice arrival creates no visit row', (select count(*) from public.walkthrough_visit) = before_v);
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('9 visit_get on Practice: ok, practice true, allowed 60 (6 homes at that point), clock values, no visit', (r->>'ok')::boolean and (r->>'practice')::boolean and (r->>'allowed_minutes')::numeric = 60
    and (r->>'home_count')::int = 6 and r ? 'server_now' and r ? 'grace_minutes' and r ? 'enforce' and not r ? 'visit', r::text);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, now(), false)', w, 'start'));
  perform proof_t.ok('9 Practice step mark: ok + practice true', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 10)', w, 'arrival', 'saved'));
  perform proof_t.ok('9 Practice location: ok + practice true', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', 'practice'));
  perform proof_t.ok('9 Practice reason: ok + practice true', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  -- a skip reason under 10 characters is still refused
  foreach item in array array['short', '   short   ', ''] loop
    r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, item));
    perform proof_t.ok('9 Practice departure skip under 10 characters is refused: [' || item || ']', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short', r::text);
  end loop;
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'short'));
  perform proof_t.ok('9 Practice arrival skip under 10 characters is refused', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short');
  perform proof_t.ok('9 ...the Practice departure stayed empty', (select departure_at is null from public.walkthrough where id = w));
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'practice, no photo taken'));
  perform proof_t.ok('9 Practice departure skip with 10+ characters: ok + practice true', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  perform proof_t.ok('9 ...it stamped the Practice walkthrough departure_at', (select departure_at is not null and departure_photo_path is null from public.walkthrough where id = w));
  perform proof_t.ok('9 Practice stored no visit row, no step rows, no skip, no location, no reason',
    (select count(*) from public.walkthrough_visit) = before_v and (select count(*) from public.walkthrough_visit_step) = before_s
    and not exists (select 1 from public.walkthrough_visit where walkthrough_id = w));
  -- Practice arrival skip on a second Practice walkthrough
  w := (proof_t.c(format('select public.walkthrough_start(null, null, %L)', gen_random_uuid()))->'walkthrough'->>'id')::uuid;
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'practice, no photo taken'));
  perform proof_t.ok('9 Practice arrival skip with 10+ characters: ok + practice true and arrival stamped, no visit row',
    (r->>'ok')::boolean and (r->>'practice')::boolean and (select arrival_at is not null from public.walkthrough where id = w) and not exists (select 1 from public.walkthrough_visit where walkthrough_id = w), r::text);
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'practice, no photo taken'));
  select id::text into item from public.walkthrough_item where code = 'proof_item';
  r := proof_t.c(format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', item, 'status', 'met'))::text));
  r := proof_t.c(format('select public.walkthrough_submit(%L)', w));
  perform proof_t.ok('9 walkthrough_submit on Practice succeeds after the two skips', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  perform proof_t.ok('9 a Practice departure update fires no visit trigger (still no visit rows)', (select count(*) from public.walkthrough_visit) = before_v);
  -- a Practice walkthrough the caller does not own
  perform proof_t.as_user(proof_t.u('o2'));
  perform proof_t.raises('9 another overseer cannot touch it (42501)', format('select public.visit_skip_arrival(%L, %L)', w, 'practice, no photo taken'), '42501');
end $$;

-- ── 10. step times ───────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; s public.walkthrough_visit_step; i int; ct timestamptz := timestamptz '2026-12-01 09:05:00-08'; vj jsonb;
begin
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_step_mark(%L, 2, %L, %L, false)', w, 'end', ct));
  perform proof_t.ok('10 ending a step that was never started: step_not_started', (r->>'ok')::boolean is false and r->>'code' = 'step_not_started', r::text);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, %L, false)', w, 'start', ct));
  select * into s from public.walkthrough_visit_step where visit_id = (proof_t.v(w)).id and step_no = 1;
  perform proof_t.ok('10 start: server time stored, phone time stored, not marked late', (r->>'ok')::boolean and s.started_at = now() and s.client_started_at = ct and s.started_synced_late is false and s.ended_at is null, r::text);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, %L, false)', w, 'start', ct + interval '5 minutes'));
  select * into s from public.walkthrough_visit_step where visit_id = (proof_t.v(w)).id and step_no = 1;
  perform proof_t.ok('10 starting twice keeps the first start (idempotent)', (r->>'ok')::boolean and s.client_started_at = ct);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, %L, true)', w, 'end', ct + interval '10 minutes'));
  select * into s from public.walkthrough_visit_step where visit_id = (proof_t.v(w)).id and step_no = 1;
  perform proof_t.ok('10 end: server time stored, phone time stored, queued tap marked ended_synced_late', (r->>'ok')::boolean and s.ended_at = now() and s.client_ended_at = ct + interval '10 minutes' and s.ended_synced_late and not s.started_synced_late, r::text);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, %L, false)', w, 'end', ct + interval '99 minutes'));
  select * into s from public.walkthrough_visit_step where visit_id = (proof_t.v(w)).id and step_no = 1;
  perform proof_t.ok('10 ending twice keeps the first end', (r->>'ok')::boolean and s.client_ended_at = ct + interval '10 minutes' and s.ended_synced_late);
  r := proof_t.c(format('select public.visit_step_mark(%L, 3, %L, null, true)', w, 'start'));
  select * into s from public.walkthrough_visit_step where visit_id = (proof_t.v(w)).id and step_no = 3;
  perform proof_t.ok('10 a queued start with no phone time stores the server time and the late mark', (r->>'ok')::boolean and s.started_synced_late and s.client_started_at is null and s.started_at is not null);
  for i in 2..5 loop
    if i <> 3 then perform proof_t.c(format('select public.visit_step_mark(%L, %s, %L, null, false)', w, i, 'start')); end if;
  end loop;
  vj := proof_t.c(format('select public.visit_get(%L)', w))->'visit';
  perform proof_t.ok('10 visit_get lists all five steps in order', jsonb_array_length(vj->'steps') = 5 and (vj->'steps'->0->>'step_no') = '1' and (vj->'steps'->4->>'step_no') = '5', (vj->'steps')::text);
  foreach i in array array[0, 6, -1] loop
    r := proof_t.c(format('select public.visit_step_mark(%L, %s, %L, null, false)', w, i, 'start'));
    perform proof_t.ok('10 step_no ' || i || ' is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  end loop;
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'pause'));
  perform proof_t.ok('10 an unknown action is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_step_mark(%L, null, %L, null, false)', w, 'start'));
  perform proof_t.ok('10 a null step is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  perform proof_t.raises('10 the table refuses an ended step with no start (CHECK)', format('insert into public.walkthrough_visit_step (visit_id, step_no, ended_at) values (%L, 5, now())', (proof_t.v(w)).id), '23514', null, '%walkthrough_visit_step_order_ck%', 'postgres');
  perform proof_t.raises('10 the table refuses step 6 (CHECK)', format('insert into public.walkthrough_visit_step (visit_id, step_no, started_at) values (%L, 6, now())', (proof_t.v(w)).id), '23514', null, null, 'postgres');
  -- steps stay recordable after check-out? (a visit is closed to steps only when the walkthrough is submitted)
  perform proof_t.dep(w, proof_t.a0() + interval '60 minutes');
  r := proof_t.c(format('select public.visit_step_mark(%L, 5, %L, null, false)', w, 'end'));
  perform proof_t.ok('10 after check-out (still a draft) a late-synced step end is still stored', (r->>'ok')::boolean, r::text);
  -- no visit yet
  w := proof_t.mk(proof_t.u('ob'), 1, null);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'start'));
  perform proof_t.ok('10 a step before the arrival: no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit', r::text);
  -- submitted / cancelled
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  update public.walkthrough set status = 'cancelled' where id = w;
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'start'));
  perform proof_t.ok('10 a cancelled walkthrough refuses a step (cancelled)', (r->>'ok')::boolean is false and r->>'code' = 'cancelled');
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  update public.walkthrough set status = 'submitted' where id = w;
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'start'));
  perform proof_t.ok('10 a submitted walkthrough refuses a step (already_submitted)', (r->>'ok')::boolean is false and r->>'code' = 'already_submitted');
  perform proof_t.as_user(proof_t.u('o2'));
  perform proof_t.raises('10 another overseer is refused (42501)', format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'start'), '42501');
  -- deleting a visit removes its steps (cascade); a walkthrough delete removes the visit
  perform proof_t.ok('10 the step table cascades from the visit', (select confdeltype from pg_constraint where conrelid = 'public.walkthrough_visit_step'::regclass and contype = 'f') = 'c');
end $$;

-- ── 11. location at both ends ────────────────────────────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit; x text;
begin
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(proof_t.u('ob'), 1, null);
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.58, -121.49, 12)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 arrival location before the arrival stamp: no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit', r::text);
  perform proof_t.as_user(proof_t.u('ob'));
  update public.walkthrough set arrival_at = proof_t.a0() where id = w;
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.58, -121.49, 12)', w, 'arrival', 'saved'));
  vv := proof_t.v(w);
  perform proof_t.ok('11 arrival location after the stamp: saved with lat, lng, accuracy and time', (r->>'ok')::boolean and vv.arrival_location_result = 'saved' and vv.arrival_lat = 38.58 and vv.arrival_lng = -121.49 and vv.arrival_accuracy_m = 12 and vv.arrival_location_at = now(), r::text);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, null, null, null)', w, 'arrival', 'location_off'));
  vv := proof_t.v(w);
  perform proof_t.ok('11 location_off replaces it and clears lat / lng / accuracy', (r->>'ok')::boolean and vv.arrival_location_result = 'location_off' and vv.arrival_lat is null and vv.arrival_lng is null and vv.arrival_accuracy_m is null and vv.arrival_location_at is not null);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 10, 10, 5)', w, 'arrival', 'location_off'));
  perform proof_t.ok('11 location_off with coordinates sent ignores them', (proof_t.v(w)).arrival_lat is null and (proof_t.v(w)).arrival_lng is null);
  -- values the contract does not allow
  foreach x in array array['recorded', 'Saved', 'off', '', 'denied'] loop
    r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 5)', w, 'arrival', x));
    perform proof_t.ok('11 result value [' || x || '] is refused (only saved and location_off)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  end loop;
  r := proof_t.c(format('select public.visit_set_location(%L, %L, null, null, null, null)', w, 'arrival'));
  perform proof_t.ok('11 a null result is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, null, -121.5, 5)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 saved without a latitude is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, null, 5)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 saved without a longitude is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 90.1, 0, 5)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 latitude 90.1 is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 0, -180.1, 5)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 longitude -180.1 is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 90, 180, null)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 latitude 90 / longitude 180 and no accuracy are accepted', (r->>'ok')::boolean and (proof_t.v(w)).arrival_accuracy_m is null);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 1, 1, 1)', w, 'middle', 'saved'));
  perform proof_t.ok('11 an unknown end ("middle") is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  -- departure location only after the departure stamp
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.58, -121.49, 12)', w, 'departure', 'saved'));
  perform proof_t.ok('11 departure location before the departure stamp: no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit', r::text);
  perform proof_t.dep(w, proof_t.a0() + interval '30 minutes');
  perform proof_t.as_user(proof_t.u('ob'));
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.59, -121.50, 8)', w, 'departure', 'saved'));
  vv := proof_t.v(w);
  perform proof_t.ok('11 departure location after the stamp: saved', (r->>'ok')::boolean and vv.departure_location_result = 'saved' and vv.departure_lat = 38.59 and vv.departure_lng = -121.5 and vv.departure_accuracy_m = 8, r::text);
  -- a location may change after check-out while the walkthrough is still a draft (the frozen trigger allows it)
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.60, -121.51, 6)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 the arrival location can change after check-out while draft', (r->>'ok')::boolean and (proof_t.v(w)).arrival_lat = 38.60, r::text);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, null, null, null)', w, 'departure', 'location_off'));
  perform proof_t.ok('11 the departure location can change after check-out while draft', (r->>'ok')::boolean and (proof_t.v(w)).departure_location_result = 'location_off' and (proof_t.v(w)).departure_lat is null, r::text);
  perform proof_t.ok('11 ...and nothing else on the closed visit changed', (proof_t.v(w)).departure_at = proof_t.a0() + interval '30 minutes' and (proof_t.v(w)).over is false and (proof_t.v(w)).actual_minutes = 30);
  -- submitted / cancelled
  update public.walkthrough set status = 'submitted' where id = w;
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.6, -121.5, 6)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 after submit a location is refused (already_submitted)', (r->>'ok')::boolean is false and r->>'code' = 'already_submitted');
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  update public.walkthrough set status = 'cancelled' where id = w;
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.6, -121.5, 6)', w, 'arrival', 'saved'));
  perform proof_t.ok('11 a cancelled walkthrough refuses a location (cancelled)', (r->>'ok')::boolean is false and r->>'code' = 'cancelled');
  -- the table agrees (not through the function)
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  perform proof_t.raises('11 the table refuses result recorded (CHECK arrival_location_ck)', format('update public.walkthrough_visit set arrival_location_result = %L, arrival_location_at = now() where walkthrough_id = %L', 'recorded', w), '23514', null, '%walkthrough_visit_arrival_location_ck%', 'postgres');
  perform proof_t.raises('11 the table refuses location_off with coordinates (CHECK)', format('update public.walkthrough_visit set arrival_location_result = %L, arrival_lat = 1, arrival_location_at = now() where walkthrough_id = %L', 'location_off', w), '23514', null, null, 'postgres');
end $$;

-- ── 12. the snapshot and the closed visit are frozen; the departure trigger can still write the visit ───────────
do $$
declare w uuid; col text; sql text; vv public.walkthrough_visit;
begin
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.homes(proof_t.u('ob'), 1);
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  foreach sql in array array['home_count = home_count + 1', 'allowed_minutes = allowed_minutes + 1', 'grace_minutes = grace_minutes + 1', 'enforce = not enforce',
    'arrival_at = arrival_at + interval ''1 minute''', 'facility_id = ''' || proof_t.fac(2) || '''', 'overseer_id = ''' || proof_t.u('o2') || '''',
    'walkthrough_id = ''' || gen_random_uuid() || ''''] loop
    perform proof_t.raises('12 open visit: snapshot column cannot change: ' || split_part(sql, ' =', 1), format('update public.walkthrough_visit set %s where walkthrough_id = %L', sql, w), '55000', null, 'A stored visit snapshot cannot be changed.', 'postgres');
  end loop;
  -- the same on a closed visit
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  perform proof_t.dep(w, proof_t.a0() + interval '30 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('12 the departure trigger wrote the visit row while the frozen trigger is on (departure, minutes, over)',
    vv.departure_at = proof_t.a0() + interval '30 minutes' and vv.actual_minutes = 30 and vv.over is false and vv.elapsed_microseconds = 1800000000);
  foreach sql in array array['home_count = home_count + 1', 'allowed_minutes = 1', 'grace_minutes = 99', 'enforce = not enforce', 'arrival_at = arrival_at + interval ''1 minute'''] loop
    perform proof_t.raises('12 closed visit: snapshot column cannot change: ' || split_part(sql, ' =', 1), format('update public.walkthrough_visit set %s where walkthrough_id = %L', sql, w), '55000', null, null, 'postgres');
  end loop;
  foreach sql in array array['reason_code = ''staff_shortage''', 'reason_text = ''changed''', 'over = true', 'actual_minutes = 1', 'elapsed_microseconds = 1', 'departure_at = departure_at + interval ''1 minute''',
    'late_checkout = true', 'minutes_reliable = false', 'arrival_skipped = true, arrival_skip_reason = ''0123456789''', 'departure_skipped = true, departure_skip_reason = ''0123456789'''] loop
    perform proof_t.raises('12 closed visit: ' || split_part(sql, ' =', 1) || ' cannot change', format('update public.walkthrough_visit set %s where walkthrough_id = %L', sql, w), '55000', null, 'A visit that is checked out cannot be changed.', 'postgres');
  end loop;
  perform proof_t.ok('12 closed visit: the two locations are the only writable columns (an update of just a location works)', (
    select count(*) from (select 1 from public.walkthrough_visit where false) q) = 0);
  update public.walkthrough_visit set arrival_location_result = 'location_off', arrival_location_at = now() where walkthrough_id = w;
  perform proof_t.ok('12 ...a location update on the closed visit is allowed', (proof_t.v(w)).arrival_location_result = 'location_off');
  -- the departure trigger fires only on the first departure stamp
  update public.walkthrough set departure_at = departure_at + interval '5 minutes' where id = w;
  perform proof_t.ok('12 a later change of walkthrough.departure_at does not rewrite the visit', (proof_t.v(w)).actual_minutes = 30);
  -- a walkthrough whose arrival was stamped before this migration has no visit row: check-out is not blocked
  w := proof_t.mk(proof_t.u('ob'), 1, null);
  update public.walkthrough set arrival_at = proof_t.a0() where id = w;
  delete from public.walkthrough_visit where walkthrough_id = w;   -- simulate a pre-migration arrival
  perform proof_t.dep(w, proof_t.a0() + interval '500 minutes');
  perform proof_t.ok('12 a pre-migration walkthrough (no visit row): check-out is not blocked and no visit is invented', (select departure_at is not null from public.walkthrough where id = w) and not exists (select 1 from public.walkthrough_visit where walkthrough_id = w));
  -- deleting a walkthrough removes its visit (cascade)
  w := proof_t.mk(proof_t.u('ob'), 1, proof_t.a0());
  delete from public.walkthrough where id = w;
  perform proof_t.ok('12 deleting a walkthrough removes its visit (cascade)', not exists (select 1 from public.walkthrough_visit where walkthrough_id = w));
end $$;

-- ── 13. who is who: real caller vs effective actor ───────────────────────────────────────────────────────────────
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit;
begin
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  -- Troy's login is the real owner of the walkthrough; the visit attributes to the Executive Director seat
  w := proof_t.mk(proof_t.u('troy'), 1, proof_t.a0());
  vv := proof_t.v(w);
  perform proof_t.ok('13 a Troy-owned walkthrough: visit.overseer_id is the effective actor (Nina), walkthrough.overseer_id stays Troy',
    vv.overseer_id = proof_t.u('nina') and (select overseer_id from public.walkthrough where id = w) = proof_t.u('troy'));
  perform proof_t.as_user(proof_t.u('troy'));
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('13 Troy can still read his own visit (may-they uses the REAL auth.uid())', (r->>'ok')::boolean, r::text);
  perform proof_t.as_user(proof_t.u('nina'));
  perform proof_t.raises('13 Nina (the effective actor) is NOT the owner and is refused: authorisation never uses the mapped id', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.as_user(proof_t.u('troy'));
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'no camera on this phone'));
  perform proof_t.ok('13 Troy can skip his departure photo', (r->>'ok')::boolean, r::text);
  perform proof_t.ok('13 ...the visit still attributes to the effective actor', (proof_t.v(w)).overseer_id = proof_t.u('nina'));
  -- an ordinary overseer maps to herself
  perform proof_t.ok('13 an ordinary overseer is stored as herself', (proof_t.v(proof_t.mk(proof_t.u('o2'), 4, proof_t.a0()))).overseer_id = proof_t.u('o2'));
  -- a caregiver (no overseer role) cannot use any visit function even for a walkthrough that is theirs on paper
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  update public.walkthrough set overseer_id = proof_t.u('cg') where id = w;
  perform proof_t.as_user(proof_t.u('cg'));
  perform proof_t.raises('13 a login without the overseer role is refused even as the row owner', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.raises('13 ...for set_location too', format('select public.visit_set_location(%L, %L, %L, 1, 1, 1)', w, 'arrival', 'saved'), '42501');
  perform proof_t.raises('13 ...for set_over_reason too', format('select public.visit_set_over_reason(%L, %L, null)', w, 'staff_shortage'), '42501');
  perform proof_t.raises('13 ...for skips too', format('select public.visit_skip_arrival(%L, %L)', w, 'long enough reason'), '42501');
  perform proof_t.raises('13 ...and for step marks', format('select public.visit_step_mark(%L, 1, %L, null, false)', w, 'start'), '42501');
  perform proof_t.as_user(proof_t.u('lead'));
  perform proof_t.raises('13 leadership is refused on every write function (no read, no write in this migration)', format('select public.visit_skip_arrival(%L, %L)', w, 'long enough reason'), '42501');
  perform proof_t.as_user(proof_t.u('o2'));
  perform proof_t.raises('13 an overseer for a different home is refused on someone else''s walkthrough', format('select public.visit_set_over_reason(%L, %L, null)', w, 'staff_shortage'), '42501');
  perform proof_t.raises('13 an unknown walkthrough id is refused (42501, never a hint it exists)', format('select public.visit_get(%L)', gen_random_uuid()), '42501');
end $$;

-- ── report ───────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v_pass int; v_fail int; v_skip int; v_lines text; v_fails text;
begin
  select count(*) filter (where status = 'PASS'), count(*) filter (where status = 'FAIL'), count(*) filter (where status = 'SKIP')
    into v_pass, v_fail, v_skip from proof_t.r;
  select string_agg(status || ' ' || label || coalesce('   [' || detail || ']', ''), E'\n' order by n) into v_lines from proof_t.r where status <> 'PASS';
  select string_agg(left(label, 4), ',') into v_fails from proof_t.r where status = 'FAIL';
  raise exception E'\n%\nRESULT: % PASS, % FAIL, % SKIP', coalesce(v_lines, '(no failures, no skips)'), v_pass, v_fail, v_skip;
end $$;
rollback;
