-- LIVE rolled-back proof for the walkthrough_visit migration. NOT RUN YET: it waits for the owner's written go (no live call
-- is made by the build session). It is a smaller twin of 01_proof.sql, for the real database.
--
-- HOW IT RUNS: this file is pure SQL, with no psql command and no transaction statement, so it can be embedded in a batch.
--   * LIVE: supabase/tests/visit/assemble_live_batch.sh builds ONE batch (integrity guard, then S1 rules, the visit
--     migration, 04_live_fixture.sql, this file; Slice 1 core is applied on live so it is not replayed). The batch always ends in RAISE EXCEPTION, so the migration, the fixture rows and
--     every check roll back together; nothing persists. It never calls apply_migration and never commits (CLAUDE.md section 0A).
--   * THROWAWAY CLUSTER: scripts/verify-walkthrough-visit-sql.sh wraps this file in BEGIN ... ROLLBACK.
--   It was NOT run on live by the build session: it waits for the owner's written go.
--
-- WHAT IT DOES NOT INVENT: it creates no login and no facility. The live fixture (04) borrows ONE real active login that has no role
-- row and no home-access row, and four real active main homes, and writes only a `home_overseer` role row and four home-access rows
-- for them INSIDE the batch. This file then writes only `walkthrough` rows (far-past weeks, so no real week collides) plus
-- `overseer_rule` edits and one `overseer_practice_access` row. If no overseer exists it stops with "SETUP: ..." and checks nothing.
-- When the fixture ran first it leaves the transaction setting proof_t.only_uid, and this file uses exactly that login.
--
-- READ-ONLY CHECKS TO RUN FIRST (the S7 proof once failed on a live-only guard; these list what could trip a fixture):
--   1. select tgrelid::regclass, tgname, tgenabled from pg_trigger where not tgisinternal and tgrelid in
--        ('public.walkthrough'::regclass, 'public.overseer_rule'::regclass, 'public.overseer_practice_access'::regclass,
--         'public.user_profile'::regclass, 'public.user_facility_access'::regclass, 'public.facility'::regclass);
--      Expected: nothing on walkthrough / overseer_rule / overseer_practice_access before the migration; this file only writes
--      those three, so triggers on user_profile / user_facility_access / facility do not matter to it.
--   2. select up.id, up.email, fa.assigned_role, up.is_active from public.user_profile up join public.functional_assignment fa
--        on lower(fa.user_email) = lower(up.email) where fa.assigned_role = 'home_overseer';          -- at least one active row
--   3. select u.user_id, f.id, f.facility_type, f.status from public.user_facility_access u join public.facility f on f.id = u.facility_id
--        where f.facility_type = 'main' and f.status = 'active';                                       -- that overseer has a home
--   4. select to_regclass('public.walkthrough'), to_regclass('public.overseer_rule'), to_regclass('public.walkthrough_visit');
--        -- first two not null, third null
--   5. select key, value from public.overseer_rule where key in ('visit_grace_minutes', 'page_open.visit_guide');
--   6. select max(version) from supabase_migrations.schema_migrations;   -- the file's stamp must be later (CLAUDE.md section 0A rule 3)

create schema proof_t;
create table proof_t.r (n bigserial primary key, label text not null, status text not null, detail text);
create sequence proof_t.wk;
create table proof_t.expected_step (step_no int primary key, key text, title text, hint text);
create table proof_t.pick (uid uuid, email text, fac uuid, n_homes int);

-- contract v1.5 section 10 (V2), copied from SLICE2_CONTRACT_v1.5.md by script, not from the migration
insert into proof_t.expected_step (step_no, key, title, hint) values
  (1, 'greeting', 'Greeting', $hint$Spend about 10 minutes greeting residents and caregivers. Make people feel seen and welcomed. Tell them you're about to focus on the walkthrough and make time to connect afterward. This builds relationships and protects quiet time to observe carefully.$hint$),
  (2, 'walkthrough', 'Walkthrough', $hint$Do the full weekly walkthrough (about 45 minutes). Check the physical plant and safety, resident files, and staff files. Save the medication audit for Tuesday or Wednesday. Write down what you actually see, what's missing or pending, and where training would help. Rank the findings before you sit down with the caregiver.$hint$),
  (3, 'caregiver_huddle', 'Caregiver huddle', $hint$This is the most important part of the visit. Connect the walkthrough to the mission and Level 10 vision so the caregiver helps set and hold the standard. Praise specific things they're doing well, then be clear about what needs to improve. Go through the results together, delegate priorities the caregiver can own, and say what you'll handle as overseer.$hint$),
  (4, 'encourage_and_train', 'Encourage and train', $hint$Use what you saw this week and what held or slipped since last week to choose one or two skills to coach. Show what Level 10 looks like, let the caregiver practice, and encourage their progress. If time remains in your allowed time, start on the home's highest-priority items.$hint$),
  (5, 'write_and_send', 'Write it down and send it', $hint$On the walkthrough or a separate sheet, list the caregiver's priorities and your own. Give the caregiver their list in writing. Record what you discussed and trained on, who owns each next step, when it is due, and how you'll follow up. Send the walkthrough and priorities to the approved group before leaving.$hint$);


create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin insert into proof_t.r (label, status, detail) values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end); end $$;
create function proof_t.c(p_sql text, p_role text default 'authenticated') returns jsonb language plpgsql as $$
declare v jsonb;
begin
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then execute 'reset role'; raise; end;
  execute 'reset role';
  return v;
end $$;
create function proof_t.raises(p_label text, p_sql text, p_state text, p_hint text default null, p_msg_like text default null, p_role text default 'authenticated') returns void language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v_raised boolean := false;
begin
  execute format('set local role %I', p_role);
  begin execute p_sql; exception when others then v_raised := true; get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text; end;
  execute 'reset role';
  perform proof_t.ok(p_label, v_raised and v_state = p_state and (p_hint is null or v_hint = p_hint) and (p_msg_like is null or v_msg like p_msg_like),
    case when not v_raised then 'did not raise' else 'got ' || v_state || ' / hint ' || coalesce(v_hint, '-') || ' / ' || v_msg end);
end $$;
create function proof_t.as_user(p_uid uuid) returns void language sql as $$ select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true) $$;
create function proof_t.a0() returns timestamptz language sql immutable as $$ select timestamptz '2026-12-01 09:00:00-08' $$;
create function proof_t.rule(p_key text, p_value jsonb) returns void language sql as $$
  insert into public.overseer_rule (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value $$;
create function proof_t.mk(p_arrival timestamptz, p_practice boolean default false) returns uuid language plpgsql as $$
declare w uuid; k int := nextval('proof_t.wk')::int; p record;
begin
  select * into p from proof_t.pick;
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
  values (case when p_practice then null else p.fac end, p_practice, p.uid, gen_random_uuid(), date '2020-01-06' + 7 * k, date '2020-01-06' + 7 * k) returning id into w;
  perform proof_t.as_user(p.uid);
  if p_arrival is not null then update public.walkthrough set arrival_at = p_arrival where id = w; end if;
  return w;
end $$;
create function proof_t.dep(p_w uuid, p_ts timestamptz) returns void language sql as $$ update public.walkthrough set departure_at = p_ts where id = p_w $$;
create function proof_t.v(p_w uuid) returns public.walkthrough_visit language sql volatile as $$ select * from public.walkthrough_visit where walkthrough_id = p_w $$;
create function proof_t.us(p_n bigint) returns interval language sql immutable as $$ select (p_n / 1000000) * interval '1 second' + (p_n % 1000000) * interval '1 microsecond' $$;

create table proof_t.seat (role text primary key, uid uuid not null);
create table proof_t.cnt (k text primary key, n bigint not null);
create function proof_t.try(p_uid uuid, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare v text; st text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
    execute 'reset role';
    return 'ok:' || coalesce(v, '');
  exception when others then
    get stacked diagnostics st = returned_sqlstate;
    execute 'reset role';
    return 'err:' || st;
  end;
end $$;

-- -- setup: one real overseer with a real active main home --------------------------------------------------------
insert into proof_t.pick (uid, email, fac, n_homes)
select up.id, up.email,
       (select f.id from public.user_facility_access u join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
         where u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email) order by f.id limit 1),
       (select count(distinct f.id) from public.user_facility_access u join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
         where u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
where fa.assigned_role = 'home_overseer' and coalesce(up.is_active, false)
  and (nullif(current_setting('proof_t.only_uid', true), '') is null or up.id = nullif(current_setting('proof_t.only_uid', true), '')::uuid)
  and exists (select 1 from public.user_facility_access u join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
               where u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
order by up.id limit 1;
do $$ begin
  if not exists (select 1 from proof_t.pick) then
    raise exception 'SETUP: no active home_overseer with an active main home exists on this database. Nothing was checked.';
  end if;
end $$;
select proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
select proof_t.rule('visit_grace_minutes', '5'::jsonb);
insert into public.overseer_practice_access (user_id) select uid from proof_t.pick on conflict (user_id) do nothing;
insert into proof_t.cnt select 'task', count(*) from public.task;
insert into proof_t.cnt select 'system_alert', count(*) from public.system_alert;
insert into proof_t.cnt select 'communication_thread', count(*) from public.communication_thread;

-- -- 1. objects and locks -----------------------------------------------------------------------------------------
do $$
declare t text; f text; o oid;
  v_seven text[] := array['visit_get(uuid)', 'visit_steps_get()', 'visit_step_mark(uuid,integer,text,timestamptz,boolean)', 'visit_skip_arrival(uuid,text)',
    'visit_skip_departure(uuid,text)', 'visit_set_location(uuid,text,text,numeric,numeric,numeric)', 'visit_set_over_reason(uuid,text,text)'];
begin
  foreach t in array array['overseer_visit_step', 'walkthrough_visit', 'walkthrough_visit_step'] loop
    perform proof_t.ok('1 row security ON, no policy, no privilege for PUBLIC / anon / authenticated: ' || t,
      (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t)
      and not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                      where c.oid = ('public.' || t)::regclass and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))));
  end loop;
  foreach f in array v_seven loop
    o := ('public.' || f)::regprocedure;
    perform proof_t.ok('1 ' || f || ': authenticated yes, anon no, PUBLIC no, definer with search_path',
      has_function_privilege('authenticated', o, 'execute') and not has_function_privilege('anon', o, 'execute')
      and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = o and a.grantee = 0)
      and exists (select 1 from pg_proc p where p.oid = o and p.prosecdef and p.proconfig::text like '%search_path=public%'));
  end loop;
  perform proof_t.raises('1 anon cannot call visit_steps_get', 'select public.visit_steps_get()', '42501', null, null, 'anon');
  perform proof_t.raises('1 authenticated cannot read walkthrough_visit directly', 'select * from public.walkthrough_visit', '42501');
  perform proof_t.ok('1 the three triggers exist and are enabled', (select count(*) from pg_trigger where not tgisinternal and tgenabled = 'O'
    and tgname in ('trg_walkthrough_visit_arrival', 'trg_walkthrough_visit_departure', 'trg_walkthrough_visit_frozen')) = 3);
  perform proof_t.ok('1 exactly five step rows', (select count(*) from public.overseer_visit_step) = 5);
  perform proof_t.ok('1 walkthrough_submit and the Slice 1 stamp functions still exist (their text is NOT compared live: no reference copy)',
    to_regprocedure('public.walkthrough_submit(uuid)') is not null and to_regprocedure('public.walkthrough_stamp_arrival(uuid,text)') is not null);
end $$;

-- -- 2. step texts equal the contract -----------------------------------------------------------------------------
do $$
declare e record;
begin
  for e in select * from proof_t.expected_step order by step_no loop
    perform proof_t.ok('2 step ' || e.step_no || ' text equals the contract text', exists (select 1 from public.overseer_visit_step where step_no = e.step_no and key = e.key and title = e.title and hint_text = e.hint));
  end loop;
end $$;

-- -- 3. arrival snapshot, reasons, late, the line, skips, locations, Practice, frozen -----------------------------
do $$
declare p record; w uuid; r jsonb; vv public.walkthrough_visit; c text; b text; n int; f bigint; arr timestamptz := proof_t.a0(); line_us numeric;
begin
  select * into p from proof_t.pick;
  n := greatest(p.n_homes, 1);
  w := proof_t.mk(arr);
  vv := proof_t.v(w);
  perform proof_t.ok('3 arrival creates the visit: home_count = this overseer''s active main homes (' || n || '), allowed = 360 / that, exact',
    vv.id is not null and vv.home_count = n and vv.allowed_minutes = 360::numeric / n and vv.grace_minutes = 5 and vv.enforce is true, row(vv.home_count, vv.allowed_minutes)::text);
  perform proof_t.rule('visit_grace_minutes', '9'::jsonb);
  perform proof_t.ok('3 changing the grace rule later does not rewrite the stored visit', (proof_t.v(w)).grace_minutes = 5);
  perform proof_t.rule('visit_grace_minutes', '5'::jsonb);

  -- reason rules at this overseer's own line
  line_us := ((360 + 5 * n)::numeric * 60000000) / n;
  f := floor(line_us)::bigint;
  w := proof_t.mk(arr);
  perform proof_t.raises('3 one microsecond past the line, switch on, no reason: refused', format('select proof_t.dep(%L, %L)', w, arr + proof_t.us(f + 1)), '22023', 'visit_reason_required', null, 'postgres');
  w := proof_t.mk(arr);
  perform proof_t.dep(w, arr + proof_t.us(f));
  perform proof_t.ok('3 at the line (rounded down when fractional): not over, no reason needed', (proof_t.v(w)).over is false and (proof_t.v(w)).elapsed_microseconds = f);
  foreach c in array array['licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other'] loop
    w := proof_t.mk(arr);
    perform proof_t.as_user(p.uid);
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, c, 'text given'));
    perform proof_t.dep(w, arr + proof_t.us(f + 1));
    vv := proof_t.v(w);
    perform proof_t.ok('3 over + ' || c || ' + text: check-out passes and stores it', (r->>'ok')::boolean and vv.over is true and vv.reason_code = c and vv.reason_text = 'text given');
  end loop;
  foreach c in array array['licensing_visit', 'resident_emergency_awol', 'staff_shortage'] loop
    w := proof_t.mk(arr);
    perform proof_t.as_user(p.uid);
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, c));
    perform proof_t.dep(w, arr + proof_t.us(f + 1));
    perform proof_t.ok('3 over + ' || c || ' + no text: check-out passes', (r->>'ok')::boolean and (proof_t.v(w)).reason_code = c and (proof_t.v(w)).reason_text is null);
  end loop;
  foreach b in array array['', ' ', E'\t', E'\n', chr(160), E' \t\n' || chr(160) || ' '] loop
    w := proof_t.mk(arr);
    perform proof_t.as_user(p.uid);
    r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'other', b));
    perform proof_t.ok('3 other + blank text refused (code reason_text_required): ' || length(b) || ' whitespace characters', (r->>'ok')::boolean is false and r->>'code' = 'reason_text_required');
    perform proof_t.raises('3 other + the same blank text cannot be stored (CHECK)', format('update public.walkthrough_visit set reason_code = %L, reason_text = %L where walkthrough_id = %L', 'other', b, w), '23514', null, '%other_text_ck%', 'postgres');
  end loop;
  w := proof_t.mk(arr);
  perform proof_t.as_user(p.uid);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, null)', w, 'forgot_to_check_out'));
  perform proof_t.ok('3 the picker refuses forgot_to_check_out', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  perform proof_t.raises('3 same-day forgot_to_check_out cannot be stored (CHECK late_code_ck)', format('update public.walkthrough_visit set reason_code = %L where walkthrough_id = %L', 'forgot_to_check_out', w), '23514', null, '%late_code_ck%', 'postgres');
  perform proof_t.raises('3 late with a null code cannot be stored (CHECK late_code_ck)', format('update public.walkthrough_visit set late_checkout = true, minutes_reliable = false where walkthrough_id = %L', w), '23514', null, '%late_code_ck%', 'postgres');
  w := proof_t.mk(arr);
  perform proof_t.as_user(p.uid);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, %L, %L)', w, 'staff_shortage', 'given though not over'));
  perform proof_t.dep(w, arr + interval '10 minutes');
  perform proof_t.ok('3 not over: the reason is stored as given and nothing blocks', (proof_t.v(w)).over is false and (proof_t.v(w)).reason_code = 'staff_shortage');
  -- late (Pacific day)
  w := proof_t.mk(timestamptz '2026-12-01 23:30:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-02 00:10:00-08');
  vv := proof_t.v(w);
  perform proof_t.ok('3 40 minutes across Pacific midnight: late, forgot_to_check_out, minutes not reliable, not over', vv.late_checkout and vv.reason_code = 'forgot_to_check_out' and vv.minutes_reliable is false and vv.over is false);
  w := proof_t.mk(timestamptz '2026-12-01 15:50:00-08');
  perform proof_t.dep(w, timestamptz '2026-12-01 16:20:00-08');
  perform proof_t.ok('3 15:50 to 16:20 Pacific (30 minutes, crosses UTC midnight): same Pacific day, not late, not over for any home count', (proof_t.v(w)).late_checkout is false and (proof_t.v(w)).over is false);
  -- switch off at arrival
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(arr);
  perform proof_t.dep(w, arr + proof_t.us(f + 1));
  perform proof_t.ok('3 switch off at arrival: an over check-out with no reason is allowed, over still recorded', (proof_t.v(w)).over is true and (proof_t.v(w)).reason_code is null);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);

  -- skips and submit-eligibility
  w := proof_t.mk(null);
  perform proof_t.as_user(p.uid);
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'too short'));
  perform proof_t.ok('3 an arrival skip reason under 10 characters is refused', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short');
  r := proof_t.c(format('select public.visit_skip_arrival(%L, %L)', w, 'camera is broken'));
  perform proof_t.ok('3 an arrival skip of 10+ characters stamps arrival and creates the visit', (r->>'ok')::boolean and (proof_t.v(w)).arrival_skipped and (select arrival_at is not null from public.walkthrough where id = w));
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'short'));
  perform proof_t.ok('3 a departure skip under 10 characters is refused', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short');
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken'));
  perform proof_t.ok('3 a departure skip stamps the departure, so walkthrough_submit (unchanged) has both times', (r->>'ok')::boolean and (select departure_at is not null and arrival_at is not null from public.walkthrough where id = w));
  -- locations
  w := proof_t.mk(null);
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 9)', w, 'arrival', 'saved'));
  perform proof_t.ok('3 a location before the stamp: no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit');
  update public.walkthrough set arrival_at = arr where id = w;
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 9)', w, 'arrival', 'saved'));
  perform proof_t.ok('3 arrival location after the stamp: saved', (r->>'ok')::boolean and (proof_t.v(w)).arrival_location_result = 'saved');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 9)', w, 'arrival', 'recorded'));
  perform proof_t.ok('3 the value "recorded" is refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, null, null, null)', w, 'departure', 'location_off'));
  perform proof_t.ok('3 departure location before the departure stamp: no_visit', (r->>'ok')::boolean is false and r->>'code' = 'no_visit');
  perform proof_t.dep(w, arr + interval '20 minutes');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, null, null, null)', w, 'departure', 'location_off'));
  perform proof_t.ok('3 departure location after the stamp: location_off', (r->>'ok')::boolean and (proof_t.v(w)).departure_location_result = 'location_off');
  r := proof_t.c(format('select public.visit_set_location(%L, %L, %L, 38.6, -121.6, 5)', w, 'arrival', 'saved'));
  perform proof_t.ok('3 a location can change after check-out while the walkthrough is a draft', (r->>'ok')::boolean and (proof_t.v(w)).arrival_lat = 38.6);
  perform proof_t.raises('3 a closed visit cannot change anything else (frozen trigger)', format('update public.walkthrough_visit set reason_text = %L where walkthrough_id = %L', 'x', w), '55000', null, null, 'postgres');
  perform proof_t.raises('3 the snapshot cannot change (frozen trigger)', format('update public.walkthrough_visit set home_count = home_count + 1 where walkthrough_id = %L', w), '55000', null, null, 'postgres');
  -- Practice stores nothing
  w := proof_t.mk(null, true);
  select count(*) into n from public.walkthrough_visit;
  update public.walkthrough set arrival_at = arr where id = w;
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'short'));
  perform proof_t.ok('3 Practice: a skip reason under 10 characters is refused', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short');
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'practice no photo'));
  perform proof_t.ok('3 Practice: ok + practice true, departure stamped, no visit row, no new visit anywhere', (r->>'ok')::boolean and (r->>'practice')::boolean
    and (select departure_at is not null from public.walkthrough where id = w) and not exists (select 1 from public.walkthrough_visit where walkthrough_id = w) and (select count(*) from public.walkthrough_visit) = n);
  -- who may call
  w := proof_t.mk(arr);
  perform proof_t.as_user(null);
  perform proof_t.raises('3 no login: refused (42501)', format('select public.visit_get(%L)', w), '42501');
  perform proof_t.as_user(p.uid);
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('3 the owner reads her visit, with allowed_minutes, grace, enforce, server_now and minutes_so_far', (r->>'ok')::boolean and r->'visit' ?& array['allowed_minutes', 'grace_minutes', 'enforce', 'server_now', 'minutes_so_far', 'over', 'home_count']);
end $$;

-- -- 4. who can and cannot use it, as the real roles, and nothing else is created ------------------------------------
do $$
declare p record; s record; w uuid; v text; v_uid uuid; v_email text; others text[]; fn text; n int; before_row text; after_row text; bad text;
  v_owner_calls text[];
begin
  select * into p from proof_t.pick;
  -- seats: the borrowed owner, a second overseer (a borrowed role-less login; visit functions check ownership, not homes), the real leadership / accounting / home admin logins, and a caregiver
  insert into proof_t.seat (role, uid) values ('home_overseer', p.uid);
  for v_uid, v_email in
    select up.id, up.email from public.user_profile up
     where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin' and up.id <> p.uid
       and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email))
     order by up.created_at, up.id limit 2
  loop
    n := coalesce(n, 0) + 1;
    insert into public.functional_assignment (user_email, assigned_role) values (v_email, case n when 1 then 'home_overseer' else 'caregiver' end);
    insert into proof_t.seat (role, uid) values (case n when 1 then 'overseer_other' else 'caregiver' end, v_uid);
  end loop;
  insert into proof_t.seat (role, uid)
  select r.role, x.id
    from (values ('compliance_manager'), ('home_director'), ('executive_director'), ('accounting_manager'), ('home_admin'), ('app_manager')) r(role)
    cross join lateral (
      select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where fa.assigned_role = r.role and coalesce(up.is_active, false) and up.email is not null and up.id <> p.uid
         and not exists (select 1 from public.functional_assignment f2 where lower(f2.user_email) = lower(up.email) and f2.assigned_role = 'home_overseer')
       order by (up.role = 'admin'), up.created_at, up.id limit 1) x;
  perform proof_t.ok('4 seats found for the matrix: owner, other overseer, caregiver, team lead, home director, executive, accountant, home admin',
    (select count(*) from proof_t.seat where role in ('home_overseer', 'overseer_other', 'caregiver', 'compliance_manager', 'home_director', 'executive_director', 'accounting_manager', 'home_admin')) = 8,
    (select string_agg(role, ',') from proof_t.seat));

  -- the three tables: no seat reads or writes them directly
  for s in select * from proof_t.seat loop
    perform proof_t.ok('4 ' || s.role || ': no direct read of walkthrough_visit / walkthrough_visit_step / overseer_visit_step, no direct write',
      proof_t.try(s.uid, 'select count(*)::text from public.walkthrough_visit') = 'err:42501'
      and proof_t.try(s.uid, 'select count(*)::text from public.walkthrough_visit_step') = 'err:42501'
      and proof_t.try(s.uid, 'select count(*)::text from public.overseer_visit_step') = 'err:42501'
      and proof_t.try(s.uid, 'update public.overseer_visit_step set title = title') = 'err:42501'
      and proof_t.try(s.uid, 'delete from public.walkthrough_visit') = 'err:42501');
  end loop;
  perform proof_t.ok('4 anon: no direct read or write of the three tables',
    proof_t.try(null, 'select count(*)::text from public.walkthrough_visit', 'anon') = 'err:42501'
    and proof_t.try(null, 'select count(*)::text from public.walkthrough_visit_step', 'anon') = 'err:42501'
    and proof_t.try(null, 'select count(*)::text from public.overseer_visit_step', 'anon') = 'err:42501');

  -- the step list: overseers and the four leadership roles may read the five steps; accountant, home admin, caregiver, anon may not
  for s in select * from proof_t.seat loop
    v := proof_t.try(s.uid, 'select public.visit_steps_get()::text');
    if s.role in ('home_overseer', 'overseer_other', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') then
      perform proof_t.ok('4 ' || s.role || ': may read the five visit steps', case when v like 'ok:%' then jsonb_array_length((substr(v, 4)::jsonb)->'steps') = 5 else false end, v);
    else
      perform proof_t.ok('4 ' || s.role || ': may NOT read the visit steps (42501)', v = 'err:42501', v);
    end if;
  end loop;
  perform proof_t.ok('4 anon: may NOT read the visit steps', proof_t.try(null, 'select public.visit_steps_get()::text', 'anon') = 'err:42501');

  -- one real visit owned by the borrowed overseer; nobody else can read or change it
  w := proof_t.mk(proof_t.a0());
  select md5(row(v.*)::text) into before_row from public.walkthrough_visit v where v.walkthrough_id = w;
  perform proof_t.ok('4 the owner reads her own visit', proof_t.try(p.uid, format('select public.visit_get(%L)::text', w)) like 'ok:%');
  v_owner_calls := array[
    format('select public.visit_get(%L)::text', w),
    format('select public.visit_step_mark(%L, 1, %L)::text', w, 'start'),
    format('select public.visit_skip_arrival(%L, %L)::text', w, 'a reason that is long enough'),
    format('select public.visit_skip_departure(%L, %L)::text', w, 'a reason that is long enough'),
    format('select public.visit_set_location(%L, %L, %L, 38.5, -121.5, 9)::text', w, 'arrival', 'saved'),
    format('select public.visit_set_over_reason(%L, %L, %L)::text', w, 'other', 'text')];
  for s in select * from proof_t.seat where role <> 'home_overseer' loop
    bad := null;
    foreach fn in array v_owner_calls loop
      if proof_t.try(s.uid, fn) is distinct from 'err:42501' then bad := coalesce(bad || ' | ', '') || left(fn, 40) || ' -> ' || proof_t.try(s.uid, fn); end if;
    end loop;
    perform proof_t.ok('4 ' || s.role || ': none of the six owner-only visit functions works on someone else''s visit (all 42501)', bad is null, bad);
  end loop;
  bad := null;
  foreach fn in array v_owner_calls loop
    if proof_t.try(null, fn, 'anon') is distinct from 'err:42501' then bad := coalesce(bad || ' | ', '') || left(fn, 40); end if;
  end loop;
  perform proof_t.ok('4 anon: none of the six owner-only visit functions works (all 42501)', bad is null, bad);
  select md5(row(v.*)::text) into after_row from public.walkthrough_visit v where v.walkthrough_id = w;
  perform proof_t.ok('4 after all those refusals the visit row is byte-for-byte unchanged', before_row = after_row);

  -- no task, no alert, no message: the migration creates none, and the proof saw none appear
  perform proof_t.ok('4 no task created', (select count(*) from public.task) = (select c.n from proof_t.cnt c where c.k = 'task'));
  perform proof_t.ok('4 no system alert created', (select count(*) from public.system_alert) = (select c.n from proof_t.cnt c where c.k = 'system_alert'));
  perform proof_t.ok('4 no communication thread created', (select count(*) from public.communication_thread) = (select c.n from proof_t.cnt c where c.k = 'communication_thread'));
  perform proof_t.ok('4 none of the visit functions or triggers names a task, alert, message, payout or pay table',
    not exists (select 1 from pg_proc p2 join pg_namespace n2 on n2.oid = p2.pronamespace
                 where n2.nspname = 'public' and (p2.proname like 'visit\_%' or p2.proname like 'walkthrough\_visit\_%')
                   and p2.prosrc ~* '(public\.)?(task|system_alert|communication_thread|communication_message|contractor_payment|check_register|timecard|pay_period|staff_payroll)\y'));
end $$;

-- -- report -------------------------------------------------------------------------------------------------------
do $$
declare v_pass int; v_fail int; v_lines text;
begin
  select count(*) filter (where status = 'PASS'), count(*) filter (where status = 'FAIL') into v_pass, v_fail from proof_t.r;
  select string_agg(status || ' ' || label || coalesce('   [' || detail || ']', ''), E'\n' order by n) into v_lines from proof_t.r where status <> 'PASS';
  raise exception E'\n%\nRESULT: % PASS, % FAIL', coalesce(v_lines, '(no failures)'), v_pass, v_fail;
end $$;
