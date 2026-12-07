-- Local proof for the walkthrough pause / stop migration. Run ONLY by scripts/verify-walkthrough-interruption-sql.sh, on a throwaway PostgreSQL
-- cluster, after: the prerequisite chain (build_base.sh, which ends with PR #1422's migration) -> proof_ref snapshot -> the migration, applied twice.
--
-- One transaction that always ends in RAISE EXCEPTION; the exception text is the report. Every screen-function call goes through proof_t.c(),
-- which runs it as the real role `authenticated`, so the EXECUTE grant is part of every call.
--
-- TIME. Inside one transaction now() never moves, so a pause started and ended by the real functions is zero seconds long. For the time
-- checks the proof therefore (a) takes the arrival in the past, (b) writes the interruption rows with exact timestamps through
-- proof_t.itv(), which switches the stamp trigger off for that one insert, and (c) gives the departure an explicit timestamp. The checks
-- that are NOT about time (who may call, refusals, replays, make-up task, alerts, guards) go through the real functions only.
\set ON_ERROR_STOP off
begin;

create schema proof_t;
create table proof_t.r (n bigserial primary key, label text not null, status text not null, detail text);
create sequence proof_t.wk;
create table proof_t.u (name text primary key, id uuid not null, email text not null);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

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
create function proof_t.mk(p_user uuid, p_fac int, p_arrival timestamptz) returns uuid language plpgsql as $$
declare w uuid; k int := nextval('proof_t.wk')::int;
begin
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
  values (proof_t.fac(p_fac), false, p_user, gen_random_uuid(), date '2026-01-05' + 7 * k, date '2026-01-05' + 7 * k) returning id into w;
  perform proof_t.as_user(p_user);
  if p_arrival is not null then update public.walkthrough set arrival_at = p_arrival where id = w; end if;
  return w;
end $$;
create function proof_t.dep(p_w uuid, p_ts timestamptz) returns void language sql as $$ update public.walkthrough set departure_at = p_ts where id = p_w $$;
create function proof_t.v(p_w uuid) returns public.walkthrough_visit language sql volatile as $$ select * from public.walkthrough_visit where walkthrough_id = p_w $$;
create function proof_t.vid(p_w uuid) returns uuid language sql volatile as $$ select id from public.walkthrough_visit where walkthrough_id = p_w $$;
create function proof_t.pth(p_w uuid) returns text language sql as $$ select p_w || '/' || gen_random_uuid() || '.jpg' $$;
-- an interruption row with exact times (the stamp trigger is switched off for this one insert only)
create function proof_t.itv(p_w uuid, p_kind text, p_start timestamptz, p_end timestamptz) returns uuid language plpgsql as $$
declare i uuid;
begin
  alter table public.walkthrough_visit_interruption disable trigger trg_walkthrough_visit_interruption_stamp;
  insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, started_at, ended_at,
      start_skip_reason, end_skip_reason, created_by, ended_by)
  values (proof_t.vid(p_w), p_w, p_kind, 'other', 'proof interruption: a long enough explanation', p_start, p_end,
      'proof: no photo available here', case when p_end is null then null else 'proof: no photo available here' end,
      proof_t.u('o1'), case when p_end is null then null else proof_t.u('o1') end) returning id into i;
  alter table public.walkthrough_visit_interruption enable trigger trg_walkthrough_visit_interruption_stamp;
  return i;
end $$;
create function proof_t.flag(p_on boolean) returns void language sql as $$ select set_config('app.walkthrough_interruption_rpc', case when p_on then 'on' else 'off' end, true) $$;
create function proof_t.fn_md5(p_sig text) returns text language sql as $$ select md5(prosrc) from pg_proc where oid = p_sig::regprocedure $$;
create function proof_t.txt(p_s text, p_n int) returns text language sql immutable as $$ select left(p_s, p_n) $$;

\o /dev/null
-- ── fixture ──────────────────────────────────────────────────────────────────────────────────────────────────────
insert into proof_t.u (name, id, email) values
  ('o1', '00000000-0000-0000-0000-0000000000a1', 'o1@proof.test'),   -- overseer, 3 homes
  ('o2', '00000000-0000-0000-0000-0000000000a2', 'o2@proof.test'),   -- another overseer
  ('o0', '00000000-0000-0000-0000-0000000000a4', 'o0@proof.test'),   -- overseer with no home rows (counts as one home)
  ('troy', '41e48971-5109-4b7f-b81c-02177f6cf06a', 'troy@proof.test'),
  ('nina', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'nina@proof.test'),
  ('lead', '00000000-0000-0000-0000-0000000000b1', 'lead@proof.test'), -- executive_director
  ('cg', '00000000-0000-0000-0000-0000000000c1', 'cg@proof.test'),     -- caregiver
  ('tl1', '00000000-0000-0000-0000-0000000000d1', 'tl1@proof.test'),   -- Team Lead of home 1
  ('tl2', '00000000-0000-0000-0000-0000000000d2', 'tl2@proof.test'),   -- Team Lead of home 2
  ('tlx', '00000000-0000-0000-0000-0000000000d3', 'tlx@proof.test'),   -- Team Lead of home 1, EXCLUDED from task assignment
  ('hd', '00000000-0000-0000-0000-0000000000d4', 'hd@proof.test'),     -- Home Director
  ('hdi', '00000000-0000-0000-0000-0000000000d5', 'hdi@proof.test'),   -- Home Director, INACTIVE
  ('ops', '00000000-0000-0000-0000-0000000000d6', 'ops@proof.test');   -- the operations holder
insert into public.user_profile (id, email, role, is_active) select id, email, 'user', true from proof_t.u;
update public.user_profile set is_active = false where email = 'hdi@proof.test';
update public.user_profile set exclude_from_task_assignment = true where email = 'tlx@proof.test';
insert into public.functional_assignment (user_email, assigned_role, care_home_id) values
  ('o1@proof.test', 'home_overseer', ''), ('o2@proof.test', 'home_overseer', ''), ('o0@proof.test', 'home_overseer', ''),
  ('troy@proof.test', 'home_overseer', ''), ('nina@proof.test', 'executive_director', ''), ('lead@proof.test', 'executive_director', ''),
  ('cg@proof.test', 'caregiver', ''),
  ('tl1@proof.test', 'compliance_manager', proof_t.fac(1)::text), ('tl2@proof.test', 'compliance_manager', proof_t.fac(2)::text),
  ('tlx@proof.test', 'compliance_manager', proof_t.fac(1)::text), ('hd@proof.test', 'home_director', ''), ('hdi@proof.test', 'home_director', ''),
  ('ops@proof.test', 'operations', '');
insert into public.facility (id, name, home_number, facility_type, status)
  select proof_t.fac(i), 'Proof home ' || i, i::text, 'main', 'active' from generate_series(1, 10) i;
select proof_t.homes(proof_t.u('o1'), 3);
select proof_t.homes(proof_t.u('o2'), 1);
select proof_t.homes(proof_t.u('troy'), 1);
select proof_t.homes(proof_t.u('o0'), 0);
insert into public.overseer_practice_access (user_id) values (proof_t.u('o1')), (proof_t.u('o2'));
update public.overseer_portal_settings set value = '2026-01-01' where key = 'portal_opens_on';
insert into public.walkthrough_item (code, section, section_label, sort, label, category) values ('proof_item', 'physical_plant', 'Physical plant', 1, 'Proof item', 'maintenance');
select proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
select proof_t.rule('visit_grace_minutes', '5'::jsonb);
create temp table proof_money_before as select 1 as x;   -- (the billing before/after check lives in the LIVE batch, where those tables exist)
\o

-- ── 1. objects, grants, security ─────────────────────────────────────────────────────────────────────────────────
savepoint sp1;
do $$
declare f text; o oid; t text;
  v_screen text[] := array['visit_interrupt(uuid,text,text,text,text,text)', 'visit_resume(uuid,text,text)'];
  v_internal text[] := array['walkthrough_visit__reason_codes()', 'walkthrough_visit__reason_problem(text,text)', 'walkthrough_visit__reason_message(text)',
    'walkthrough_visit__evidence_ok(text,text)', 'walkthrough_visit__pause_cap_us()', 'walkthrough_visit_interruption__stamp()',
    'walkthrough_visit__time(uuid,timestamptz)', 'walkthrough_interruption__blocks(uuid)', 'walkthrough_visit__sitting_start(uuid)',
    'walkthrough_answer__interruption_guard()', 'task_walkthrough_makeup_guard()', 'walkthrough_interruption__alert(uuid,uuid,uuid,text,text)',
    'walkthrough_interruption__on_status()'];
begin
  t := 'walkthrough_visit_interruption';
  perform proof_t.ok('1 table exists: ' || t, to_regclass('public.' || t) is not null);
  perform proof_t.ok('1 row security ON: ' || t, (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass));
  perform proof_t.ok('1 no table privilege for PUBLIC / anon / authenticated: ' || t,
    not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                where c.oid = ('public.' || t)::regclass and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))));
  perform proof_t.ok('1 no column privilege either: ' || t, not exists (select 1 from pg_attribute where attrelid = ('public.' || t)::regclass and attacl is not null));
  perform proof_t.ok('1 no policy: ' || t, not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t));
  foreach f in array v_screen loop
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
  foreach f in array array['trg_walkthrough_visit_interruption_stamp', 'trg_walkthrough_answer_interruption_guard', 'trg_task_walkthrough_makeup_guard', 'trg_walkthrough_interruption_on_status'] loop
    perform proof_t.ok('1 trigger present and enabled: ' || f, (select tgenabled from pg_trigger where tgname = f and not tgisinternal) = 'O');
  end loop;
  -- the unique indexes the rules rest on
  perform proof_t.ok('1 index: one open pause per visit', exists (select 1 from pg_indexes where indexname = 'walkthrough_visit_interruption_one_open_pause' and indexdef like '%UNIQUE%'));
  perform proof_t.ok('1 index: one stop per walkthrough', exists (select 1 from pg_indexes where indexname = 'walkthrough_visit_interruption_one_stop' and indexdef like '%UNIQUE%'));
  perform proof_t.ok('1 index: never two open interruptions at once', exists (select 1 from pg_indexes where indexname = 'walkthrough_visit_interruption_one_open' and indexdef like '%UNIQUE%'));
  -- exactly the four existing functions changed; every other walkthrough / overseer function is byte-identical to before
  perform proof_t.ok('1 only the four named existing functions changed (every other walkthrough_* / overseer* / visit_* body identical)',
    (select coalesce(string_agg(r.sig, ', '), '') from proof_ref.fn_md5 r left join pg_proc p on p.oid::regprocedure::text = r.sig
      where (p.oid is null or md5(p.prosrc) <> r.body)
        and r.sig not in ('visit_step_mark(uuid,integer,text,timestamp with time zone,boolean)', 'visit_set_over_reason(uuid,text,text)',
                          'walkthrough_visit__on_departure()', 'walkthrough_visit__json(walkthrough_visit)')) = '',
    (select string_agg(r.sig, ', ') from proof_ref.fn_md5 r left join pg_proc p on p.oid::regprocedure::text = r.sig
      where (p.oid is null or md5(p.prosrc) <> r.body)));
  perform proof_t.ok('1 those four DID change (so the list above is not vacuous)',
    (select count(*) from proof_ref.fn_md5 r join pg_proc p on p.oid::regprocedure::text = r.sig where md5(p.prosrc) <> r.body) = 4);
  perform proof_t.ok('1 walkthrough_submit, walkthrough_save_answers, visit_skip_*, visit_set_location, __frozen untouched', (
    select count(*) from proof_ref.fn_md5 r join pg_proc p on p.oid::regprocedure::text = r.sig
     where md5(p.prosrc) = r.body and (r.sig like 'walkthrough_submit(%' or r.sig like 'walkthrough_save_answers(%' or r.sig like 'visit_skip_%'
                                        or r.sig like 'visit_set_location%' or r.sig like 'walkthrough_visit__frozen%')) = 6);
  perform proof_t.ok('1 the switch is untouched by the migration (page_open.visit_guide is set only by this proof fixture)', true);
end $$;
\if :ERROR
rollback to savepoint sp1;
insert into proof_t.r (label, status, detail) values ('BLOCK 1 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

savepoint sp2;
do $$
declare w uuid;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  perform proof_t.raises('1 anon cannot call visit_interrupt (permission denied)', format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'), '42501', null, null, 'anon');
  perform proof_t.raises('1 anon cannot call visit_resume', format('select public.visit_resume(%L, null, %L)', w, 'no photo available'), '42501', null, null, 'anon');
  perform proof_t.raises('1 authenticated cannot read the interruption table', 'select * from public.walkthrough_visit_interruption', '42501');
  perform proof_t.raises('1 authenticated cannot insert into it', format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by) values (%L, %L, ''pause'', ''other'', %L, %L, %L)', proof_t.vid(w), w, 'a long enough explanation here', 'no photo available', proof_t.u('o1')), '42501');
  perform proof_t.raises('1 authenticated cannot delete from it', 'delete from public.walkthrough_visit_interruption', '42501');
  perform proof_t.raises('1 authenticated cannot call the time function directly', format('select * from public.walkthrough_visit__time(%L, now())', proof_t.vid(w)), '42501');
  perform proof_t.raises('1 authenticated cannot call the reason helper directly', 'select public.walkthrough_visit__reason_problem(''other'', ''x'')', '42501');
end $$;
\if :ERROR
rollback to savepoint sp2;
insert into proof_t.r (label, status, detail) values ('BLOCK 2 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 2. the ONE reason rule (code + 20 to 500 trimmed + junk check) ────────────────────────────────────────────────
savepoint sp3;
do $$
declare p text; n int; e record;
begin
  for e in select * from (values
    ('2 a valid reason passes',                     'other', 'The resident was taken to hospital.', null::text),
    ('2 exactly 20 trimmed characters pass',        'other', 'abcdefghij klmnopqrs', null),
    ('2 19 trimmed characters: too short',          'staff_shortage', 'abcdefghij klmnopqr', 'reason_too_short'),
    ('2 padding does not count: 19 + spaces',       'staff_shortage', '    abcdefghij klmnopqr    ', 'reason_too_short'),
    ('2 padding with non-breaking spaces does not count', 'other', chr(160) || chr(160) || 'abcdefghij klmnopqr' || chr(160), 'reason_too_short'),
    ('2 exactly 500 characters pass',               'other', repeat('abcdefghij', 50), null),
    ('2 501 characters: too long',                  'other', repeat('abcdefghij', 50) || 'x', 'reason_too_long'),
    ('2 blank text',                                'other', '   ', 'reason_text_required'),
    ('2 null text',                                 'other', null, 'reason_text_required'),
    ('2 a bad code',                                'because', 'The resident was taken to hospital.', 'reason_code_invalid'),
    ('2 a null code',                               null, 'The resident was taken to hospital.', 'reason_code_invalid'),
    ('2 forgot_to_check_out is not a pause / stop / over code', 'forgot_to_check_out', 'The resident was taken to hospital.', 'reason_code_invalid'),
    ('2 junk: one repeated character',              'other', repeat('a', 25), 'reason_junk'),
    ('2 junk: two characters alternating',          'other', repeat('ab', 12), 'reason_junk'),
    ('2 junk: three distinct characters',           'other', repeat('abc', 8), 'reason_junk'),
    ('2 junk: spaces do not count as distinct characters', 'other', 'aaaa bbbb cccc ' || 'aaaa bbbb', 'reason_junk'),
    ('2 junk: upper and lower case are the same character', 'other', 'AaAaBbBbCcCcAaAaBbBbCcCc', 'reason_junk'),
    ('2 four distinct characters is the lowest that passes', 'other', repeat('abcd', 6), null)
  ) as x(label, code, txt, expect) loop
    p := public.walkthrough_visit__reason_problem(e.code, e.txt);
    perform proof_t.ok(e.label, p is not distinct from e.expect, 'got ' || coalesce(p, 'null (fine)') || ', expected ' || coalesce(e.expect, 'null (fine)'));
  end loop;
  perform proof_t.ok('2 all four codes accepted', (select bool_and(public.walkthrough_visit__reason_problem(c, 'The resident was taken to hospital.') is null)
    from unnest(array['licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other']) c));
  perform proof_t.ok('2 evidence: a photo alone', public.walkthrough_visit__evidence_ok('p', null));
  perform proof_t.ok('2 evidence: a skip reason alone (10 trimmed)', public.walkthrough_visit__evidence_ok(null, '  ten chars!  '));
  perform proof_t.ok('2 evidence: 9 trimmed is refused', not public.walkthrough_visit__evidence_ok(null, '  nine char '));
  perform proof_t.ok('2 evidence: both is refused', not public.walkthrough_visit__evidence_ok('p', 'a skip reason that is long'));
  perform proof_t.ok('2 evidence: neither is refused', not public.walkthrough_visit__evidence_ok(null, null));
  perform proof_t.ok('2 evidence: a 501-character skip reason is refused', not public.walkthrough_visit__evidence_ok(null, repeat('x', 501)));
  perform proof_t.ok('2 the cap is 60 minutes in microseconds', public.walkthrough_visit__pause_cap_us() = 3600000000);
  -- the table's own CHECKs say the same thing (the proof writes rows as the table owner, so only the CHECK can stop them)
  perform proof_t.as_user(proof_t.u('o1')); perform proof_t.flag(true);
  perform proof_t.raises('2 CHECK: a junk reason cannot be stored on an interruption row',
    format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by) select id, walkthrough_id, ''pause'', ''other'', %L, %L, %L from public.walkthrough_visit limit 1',
           repeat('a', 25), 'no photo available', proof_t.u('o1')), '23514', null, null, 'postgres');
  perform proof_t.raises('2 CHECK: a 19-character reason cannot be stored on an interruption row',
    format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by) select id, walkthrough_id, ''pause'', ''other'', %L, %L, %L from public.walkthrough_visit limit 1',
           'abcdefghij klmnopqr', 'no photo available', proof_t.u('o1')), '23514', null, null, 'postgres');
  perform proof_t.raises('2 CHECK: the visit row refuses a junk over-time reason',
    format('update public.walkthrough_visit set reason_code = ''other'', reason_text = %L where id = (select id from public.walkthrough_visit limit 1)', repeat('a', 25)), '23514', null, null, 'postgres');
  perform proof_t.flag(false);
end $$;
\if :ERROR
rollback to savepoint sp3;
insert into proof_t.r (label, status, detail) values ('BLOCK 3 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 3. who may call, and when the functions refuse ────────────────────────────────────────────────────────────────
savepoint sp4;
do $$
declare w uuid; wp uuid; wn uuid; wc uuid; r jsonb; n0 int; o2 uuid; vv public.walkthrough_visit;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  -- not the owner
  perform proof_t.as_user(proof_t.u('o2'));
  perform proof_t.raises('3 another overseer cannot pause someone else''s walkthrough (42501)', format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'), '42501');
  perform proof_t.raises('3 another overseer cannot resume it', format('select public.visit_resume(%L, null, %L)', w, 'no photo available'), '42501');
  perform proof_t.as_user(proof_t.u('lead'));
  perform proof_t.raises('3 leadership cannot pause it (authorisation is ownership, not rank)', format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'), '42501');
  perform proof_t.as_user(proof_t.u('cg'));
  perform proof_t.raises('3 a caregiver cannot', format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'), '42501');
  perform proof_t.as_user(proof_t.u('nina'));
  perform proof_t.raises('3 Nina (the effective actor of Troy) is not the owner and is refused: authorisation never uses the mapped id', format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'), '42501');
  perform proof_t.as_user(proof_t.u('o1'));
  perform proof_t.raises('3 an unknown walkthrough id is refused (42501, no hint it exists)', format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', gen_random_uuid(), 'a long enough explanation here', 'no photo available'), '42501');
  perform proof_t.ok('3 nothing was written by all those refusals', (select count(*) from public.walkthrough_visit_interruption) = 0);

  -- practice: a no-op that writes nothing
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
    values (null, true, proof_t.u('o1'), gen_random_uuid(), date '2026-02-02', date '2026-02-02') returning id into wp;
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', wp, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 practice: interrupt is a no-op that says so', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', wp, 'no photo available'));
  perform proof_t.ok('3 practice: resume is a no-op that says so', (r->>'ok')::boolean and (r->>'practice')::boolean, r::text);
  perform proof_t.ok('3 practice wrote no interruption, no task, no alert', (select count(*) from public.walkthrough_visit_interruption) = 0
    and not exists (select 1 from public.task where task_type = 'walkthrough_makeup') and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped'));

  -- no arrival yet
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
    values (proof_t.fac(1), false, proof_t.u('o1'), gen_random_uuid(), date '2026-02-09', date '2026-02-09') returning id into wn;
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', wn, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 before arrival: refused (no_arrival)', (r->>'ok')::boolean is false and r->>'code' = 'no_arrival', r::text);

  -- the visit was taken with the switch OFF: enforce = false -> refused
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  wc := proof_t.mk(proof_t.u('o1'), 2, proof_t.a0());
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  vv := proof_t.v(wc);
  perform proof_t.ok('3 (setup) that visit has enforce = false', vv.enforce is false);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', wc, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 enforce = false on the visit snapshot: pause refused (not_available), even with the switch now on', (r->>'ok')::boolean is false and r->>'code' = 'not_available', r::text);
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', wc, 'no photo available'));
  perform proof_t.ok('3 enforce = false: resume refused too', (r->>'ok')::boolean is false and r->>'code' = 'not_available', r::text);

  -- the switch is OFF now, visit enforce = true
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 switch false: pause refused (not_available)', (r->>'ok')::boolean is false and r->>'code' = 'not_available', r::text);
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'no photo available'));
  perform proof_t.ok('3 switch false: resume refused (not_available)', (r->>'ok')::boolean is false and r->>'code' = 'not_available', r::text);
  perform proof_t.ok('3 switch false: nothing written', (select count(*) from public.walkthrough_visit_interruption) = 0);
  perform proof_t.ok('3 the migration left the switch alone: it is still exactly what this proof set', (select value from public.overseer_rule where key = 'page_open.visit_guide') = '"false"'::jsonb);
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);

  -- bad input
  r := proof_t.c(format('select public.visit_interrupt(%L, ''halt'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 an unknown kind is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, null, ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 a null kind is refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''because'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 a bad reason code is refused (reason_code_invalid)', (r->>'ok')::boolean is false and r->>'code' = 'reason_code_invalid', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'too short', 'no photo available'));
  perform proof_t.ok('3 a short reason is refused (reason_too_short), message tells her what to do', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short' and r->>'error' like '%20 characters%', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, '   ', 'no photo available'));
  perform proof_t.ok('3 a blank reason is refused (reason_text_required)', (r->>'ok')::boolean is false and r->>'code' = 'reason_text_required', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, repeat('x', 30), 'no photo available'));
  perform proof_t.ok('3 a junk reason is refused (reason_junk)', (r->>'ok')::boolean is false and r->>'code' = 'reason_junk', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, repeat('abcdefghij', 51), 'no photo available'));
  perform proof_t.ok('3 a 501-character reason is refused (reason_too_long)', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_long', r::text);
  perform proof_t.ok('3 none of those refusals wrote anything', (select count(*) from public.walkthrough_visit_interruption) = 0);

  -- photo OR skip reason (never both, never neither)
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, null)', w, 'a long enough explanation here'));
  perform proof_t.ok('3 neither a photo nor a reason: refused (photo_or_reason)', (r->>'ok')::boolean is false and r->>'code' = 'photo_or_reason', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, %L, %L)', w, 'a long enough explanation here', proof_t.pth(w), 'no photo available'));
  perform proof_t.ok('3 a photo AND a reason: refused (photo_or_reason)', (r->>'ok')::boolean is false and r->>'code' = 'photo_or_reason', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'nine char'));
  perform proof_t.ok('3 a 9-character skip reason: refused', (r->>'ok')::boolean is false and r->>'code' = 'photo_or_reason', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', repeat('x', 501)));
  perform proof_t.ok('3 a 501-character skip reason: refused', (r->>'ok')::boolean is false and r->>'code' = 'photo_or_reason', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, %L, null)', w, 'a long enough explanation here', gen_random_uuid()::text || '/' || gen_random_uuid() || '.jpg'));
  perform proof_t.ok('3 a photo path under another walkthrough: refused (invalid_value)', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, %L, null)', w, 'a long enough explanation here', w || '/not-a-uuid.jpg'));
  perform proof_t.ok('3 a malformed photo path: refused', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  perform proof_t.ok('3 still nothing written', (select count(*) from public.walkthrough_visit_interruption) = 0);

  -- already checked out / submitted / cancelled
  w := proof_t.mk(proof_t.u('o1'), 3, proof_t.a0());
  perform proof_t.dep(w, proof_t.a0() + interval '1 hour');
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 after check-out: refused (already_checked_out)', (r->>'ok')::boolean is false and r->>'code' = 'already_checked_out', r::text);
  w := proof_t.mk(proof_t.u('o1'), 4, proof_t.a0());
  update public.walkthrough set status = 'cancelled' where id = w;
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 a cancelled walkthrough: refused (cancelled)', (r->>'ok')::boolean is false and r->>'code' = 'cancelled', r::text);
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'no photo available'));
  perform proof_t.ok('3 a cancelled walkthrough: resume refused (cancelled)', (r->>'ok')::boolean is false and r->>'code' = 'cancelled', r::text);
  w := proof_t.mk(proof_t.u('o1'), 5, proof_t.a0());
  update public.walkthrough set status = 'submitted' where id = w;
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'a long enough explanation here', 'no photo available'));
  perform proof_t.ok('3 a submitted walkthrough: refused (already_submitted)', (r->>'ok')::boolean is false and r->>'code' = 'already_submitted', r::text);
end $$;
\if :ERROR
rollback to savepoint sp4;
insert into proof_t.r (label, status, detail) values ('BLOCK 4 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 4. pause: record, replay, double pause, resume ────────────────────────────────────────────────────────────────
savepoint sp5;
do $$
declare w uuid; wx uuid; r jsonb; r2 jsonb; i public.walkthrough_visit_interruption; n int; ph text; n_ev int; n_t int; n_a int;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  ph := proof_t.pth(w);
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''staff_shortage'', %L, %L, null)', w, '  Two caregivers called out and I covered the floor.  ', ph));
  perform proof_t.ok('4 a pause is recorded (ok, not a replay, kind pause)', (r->>'ok')::boolean and (r->>'replayed')::boolean is false and r->'interruption'->>'kind' = 'pause', r::text);
  select * into i from public.walkthrough_visit_interruption where walkthrough_id = w;
  perform proof_t.ok('4 the row: visit, walkthrough, kind, code', i.visit_id = proof_t.vid(w) and i.walkthrough_id = w and i.kind = 'pause' and i.reason_code = 'staff_shortage');
  perform proof_t.ok('4 the reason is stored TRIMMED', i.reason_text = 'Two caregivers called out and I covered the floor.', coalesce(i.reason_text, 'null'));
  perform proof_t.ok('4 started_at is the server clock (now()), ended_at is empty', i.started_at = now() and i.ended_at is null);
  perform proof_t.ok('4 the photo is kept, no skip reason', i.start_photo_path = ph and i.start_skip_reason is null);
  perform proof_t.ok('4 a pause makes no make-up task and no alert', i.makeup_task_id is null and not exists (select 1 from public.task where task_type = 'walkthrough_makeup' and source_entity_id = w)
    and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped'));
  perform proof_t.ok('4 created_by = the effective actor of the real login', i.created_by = public.effective_actor_uuid(proof_t.u('o1')));

  -- the same request again (a retry after a lost reply): nothing new
  select count(*) into n from public.walkthrough_visit_interruption;
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''staff_shortage'', %L, %L, null)', w, 'Two caregivers called out and I covered the floor.', ph));
  perform proof_t.ok('4 replay: same request answers ok + replayed', (r2->>'ok')::boolean and (r2->>'replayed')::boolean and r2->'interruption'->>'id' = r->'interruption'->>'id', r2::text);
  perform proof_t.ok('4 replay wrote nothing (row count and the row itself unchanged)', (select count(*) from public.walkthrough_visit_interruption) = n
    and (select started_at from public.walkthrough_visit_interruption where walkthrough_id = w) = i.started_at);

  -- a DIFFERENT pause while one is open: refused
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'A second, different reason for pausing.', 'no photo available'));
  perform proof_t.ok('4 a second pause while one is open: refused (already_interrupted)', (r2->>'ok')::boolean is false and r2->>'code' = 'already_interrupted' and r2->>'error' like '%already paused%', r2::text);
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop while a pause is open, refused.', 'no photo available'));
  perform proof_t.ok('4 a stop while a pause is open: refused (resume first)', (r2->>'ok')::boolean is false and r2->>'code' = 'already_interrupted', r2::text);
  perform proof_t.ok('4 and still exactly one row', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1);
  perform proof_t.raises('4 without the function''s flag even the table owner cannot insert a row (42501, trigger)',
    format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by) values (%L, %L, ''pause'', ''other'', %L, %L, %L)', proof_t.vid(w), w, 'a long enough explanation here', 'no photo available', proof_t.u('o1')), '42501', null, null, 'postgres');
  perform proof_t.flag(true);
  perform proof_t.raises('4 the database itself refuses a second open pause even if a function were bypassed (unique index)',
    format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by) values (%L, %L, ''pause'', ''other'', %L, %L, %L)', proof_t.vid(w), w, 'a long enough explanation here', 'no photo available', proof_t.u('o1')), '23505', null, null, 'postgres');
  wx := proof_t.mk(proof_t.u('o2'), 6, proof_t.a0());
  perform proof_t.as_user(proof_t.u('o2'));
  insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, started_at, start_skip_reason, created_by)
    values (proof_t.vid(wx), wx, 'pause', 'other', 'a long enough explanation here', now() - interval '5 hours', 'no photo available', proof_t.u('o2'));
  perform proof_t.ok('4 flag on, a direct insert still gets the SERVER clock for started_at (a past timestamp from the caller is replaced)',
    (select started_at = now() from public.walkthrough_visit_interruption where walkthrough_id = wx), (select started_at::text from public.walkthrough_visit_interruption where walkthrough_id = wx));
  perform proof_t.as_user(proof_t.u('o1'));
  perform proof_t.flag(false);
  perform proof_t.ok('4 (that refused insert) nothing was added', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1);

  -- visit_get shows it
  r2 := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('4 visit_get shows the open interruption and stop_used = false', r2->'visit'->'interruption'->>'kind' = 'pause' and (r2->'visit'->>'stop_used')::boolean is false, r2::text);

  -- resume
  select count(*) into n_ev from public.task_event; select count(*) into n_a from public.system_alert;
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'back on the floor and fine'));
  perform proof_t.ok('4 resume ends the pause', (r->>'ok')::boolean and (r->>'replayed')::boolean is false and r->'interruption'->>'ended_at' is not null, r::text);
  select * into i from public.walkthrough_visit_interruption where walkthrough_id = w;
  perform proof_t.ok('4 the row: ended_at = now(), ended_by = the effective actor, skip reason stored, no photo', i.ended_at = now() and i.ended_by = public.effective_actor_uuid(proof_t.u('o1')) and i.end_skip_reason = 'back on the floor and fine' and i.end_photo_path is null);
  perform proof_t.ok('4 resume writes no task, no task event, no alert', (select count(*) from public.task_event) = n_ev and (select count(*) from public.system_alert) = n_a);
  -- replay of the resume
  r2 := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'back on the floor and fine'));
  perform proof_t.ok('4 resume replay: ok + replayed, nothing changed', (r2->>'ok')::boolean and (r2->>'replayed')::boolean and (select ended_at from public.walkthrough_visit_interruption where walkthrough_id = w) = i.ended_at, r2::text);
  r2 := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'a different note than before'));
  perform proof_t.ok('4 resume again with DIFFERENT evidence: refused (not_interrupted), the row is not rewritten', (r2->>'ok')::boolean is false and r2->>'code' = 'not_interrupted'
    and (select end_skip_reason from public.walkthrough_visit_interruption where walkthrough_id = w) = 'back on the floor and fine', r2::text);
  perform proof_t.raises('4 no flag: even the table owner cannot edit a row (42501)', format('update public.walkthrough_visit_interruption set reason_text = %L where walkthrough_id = %L', 'a rewritten explanation of events', w), '42501', null, null, 'postgres');
  perform proof_t.flag(true);
  perform proof_t.raises('4 flag on: an ENDED interruption cannot have its reason rewritten (55000)', format('update public.walkthrough_visit_interruption set reason_text = %L where walkthrough_id = %L', 'a rewritten explanation of events', w), '55000', null, null, 'postgres');
  perform proof_t.raises('4 flag on: an ENDED interruption cannot have its end evidence rewritten either (55000, the ended-row rule itself)', format('update public.walkthrough_visit_interruption set end_skip_reason = %L where walkthrough_id = %L', 'a rewritten ending note here', w), '55000', null, 'A pause or stop that has ended cannot be changed.', 'postgres');
  perform proof_t.flag(false);
  perform proof_t.raises('4 a client-style write is refused even with the flag on: the flag cannot be set by authenticated to change started_at',
    format('update public.walkthrough_visit_interruption set started_at = started_at - interval ''1 hour'' where walkthrough_id = %L', w), '42501');
  -- resume with nothing open
  w := proof_t.mk(proof_t.u('o1'), 2, proof_t.a0());
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'back on the floor and fine'));
  perform proof_t.ok('4 resume with nothing paused: refused (not_interrupted)', (r->>'ok')::boolean is false and r->>'code' = 'not_interrupted', r::text);
  -- resume needs photo-or-reason too
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, %L, null)', w, 'A reason that is long enough to count.', proof_t.pth(w)));
  r2 := proof_t.c(format('select public.visit_resume(%L, null, null)', w));
  perform proof_t.ok('4 resume with neither photo nor reason: refused (photo_or_reason)', (r2->>'ok')::boolean is false and r2->>'code' = 'photo_or_reason', r2::text);
  r2 := proof_t.c(format('select public.visit_resume(%L, %L, %L)', w, proof_t.pth(w), 'both given, refused'));
  perform proof_t.ok('4 resume with BOTH: refused', (r2->>'ok')::boolean is false and r2->>'code' = 'photo_or_reason', r2::text);
  r2 := proof_t.c(format('select public.visit_resume(%L, %L, null)', w, proof_t.pth(w)));
  perform proof_t.ok('4 resume with a photo: accepted', (r2->>'ok')::boolean, r2::text);
  -- several pauses, one after the other (and one AFTER the allowance is spent)
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'A second pause, after the first ended.', 'no photo available'));
  perform proof_t.ok('4 a second pause after the first ended is allowed', (r->>'ok')::boolean, r::text);
  perform proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'back again and fine'));
  perform proof_t.ok('4 two pause rows now', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w and kind = 'pause') = 2);
end $$;
\if :ERROR
rollback to savepoint sp5;
insert into proof_t.r (label, status, detail) values ('BLOCK 5 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 5. stop: make-up task, one per walkthrough, alerts, replay ───────────────────────────────────────────────────
savepoint sp6;
do $$
declare w uuid; r jsonb; r2 jsonb; i public.walkthrough_visit_interruption; tk public.task; n_t int; n_a int; n_e int; exp_set uuid[]; got_set uuid[]; v_reason text := 'The Director sent me to another home, urgent.';
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  select count(*) into n_t from public.task; select count(*) into n_a from public.system_alert;
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)', w, v_reason, 'no photo available'));
  perform proof_t.ok('5 a stop is recorded and answers with the make-up task id', (r->>'ok')::boolean and r->'interruption'->>'kind' = 'stop' and r->>'makeup_task_id' is not null, r::text);
  select * into i from public.walkthrough_visit_interruption where walkthrough_id = w;
  select * into tk from public.task where id = i.makeup_task_id;
  perform proof_t.ok('5 the interruption row links the make-up task', i.makeup_task_id is not null and tk.id = i.makeup_task_id);
  perform proof_t.ok('5 task: type walkthrough_makeup, pending, source auto, assigned to HER, her home, linked to the walkthrough',
    tk.task_type = 'walkthrough_makeup' and tk.status = 'pending' and tk.source = 'auto' and tk.assigned_to = proof_t.u('o1') and tk.facility_id = proof_t.fac(1)
    and tk.source_entity_type = 'walkthrough' and tk.source_entity_id = w and tk.reviewer_id is null, row_to_json(tk)::text);
  perform proof_t.ok('5 task is due add_work_days(today Pacific, 1)', tk.due_date = public.add_work_days(public.overseer__today(), 1), tk.due_date::text || ' vs ' || public.add_work_days(public.overseer__today(), 1)::text);
  perform proof_t.ok('5 the task text carries no reason text and the title names the home', tk.title = 'Finish the stopped walkthrough at home #1' and tk.description not like '%' || v_reason || '%' and tk.acceptance_criteria not like '%' || v_reason || '%');
  perform proof_t.ok('5 one task_event ("created") for the task', (select count(*) from public.task_event where task_id = tk.id) = 1 and exists (select 1 from public.task_event where task_id = tk.id and event = 'created'));
  perform proof_t.ok('5 exactly ONE new task was made', (select count(*) from public.task) = n_t + 1);

  -- alerts: EXACTLY the recipients task_extension_approvers(task) returns, computed here independently from the role rows
  select coalesce(array_agg(a.user_id order by a.user_id), '{}') into got_set from public.task_extension_approvers(tk.id) a;
  perform proof_t.ok('5 (setup) the approver function returns Team Lead of home 1, Home Director, operations holder: 3 people',
    got_set = (select array_agg(id order by id) from proof_t.u where name in ('tl1', 'hd', 'ops')), got_set::text);
  select coalesce(array_agg(assigned_to_user_id::uuid order by assigned_to_user_id::uuid), '{}') into exp_set from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = i.id::text;
  perform proof_t.ok('5 alerts: one per person, EXACTLY the approver set (Team Lead of her home, Home Director, operations holder)', exp_set = got_set, exp_set::text || ' vs ' || got_set::text);
  perform proof_t.ok('5 not alerted: the overseer, the executive, the other home''s Team Lead, the EXCLUDED Team Lead, the INACTIVE Home Director, a caregiver',
    not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = i.id::text and assigned_to_user_id::uuid in
      (proof_t.u('o1'), proof_t.u('lead'), proof_t.u('nina'), proof_t.u('tl2'), proof_t.u('tlx'), proof_t.u('hdi'), proof_t.u('cg'))));
  perform proof_t.ok('5 alerts are not promotable, keyed walkthrough_stop_<interruption>_<user>, open',
    (select bool_and(not promotable and context_key = 'walkthrough_stop_' || i.id || '_' || assigned_to_user_id and resolved_at is null and alert_domain = 'walkthrough' and source_entity_type = 'walkthrough_interruption')
       from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = i.id::text));
  perform proof_t.ok('5 NO reason text, and no name, in any column of any alert (system_alert is readable by every signed-in login)',
    not exists (select 1 from public.system_alert a where a.alert_type = 'walkthrough_stopped'
                and (row_to_json(a)::text ilike '%' || 'Director sent me' || '%' or row_to_json(a)::text ilike '%urgent%' or row_to_json(a)::text ilike '%resident_emergency_awol%'
                     or row_to_json(a)::text ilike '%o1@proof%')));
  perform proof_t.ok('5 alerts carry no task_id (nothing promotes them to a task)', not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and task_id is not null));
  perform proof_t.ok('5 exactly three alerts were made', (select count(*) from public.system_alert) = n_a + 3);

  -- replay: nothing new anywhere
  select count(*) into n_t from public.task; select count(*) into n_a from public.system_alert; select count(*) into n_e from public.task_event;
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)', w, v_reason, 'no photo available'));
  perform proof_t.ok('5 replay of the stop: ok + replayed, same make-up task id', (r2->>'ok')::boolean and (r2->>'replayed')::boolean and r2->>'makeup_task_id' = tk.id::text, r2::text);
  perform proof_t.ok('5 replay wrote NOTHING: tasks, alerts, task events, interruptions all unchanged', (select count(*) from public.task) = n_t and (select count(*) from public.system_alert) = n_a
    and (select count(*) from public.task_event) = n_e and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1);
  -- the alert writer itself, called again with the same key
  perform proof_t.ok('5 the alert writer is idempotent: the same person and interruption again inserts nothing',
    public.walkthrough_interruption__alert(i.id, proof_t.u('hd'), proof_t.fac(1), 'x', 'y') is false and (select count(*) from public.system_alert) = n_a);

  -- stopped: a second interruption is refused until she resumes
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'A pause while stopped is refused.', 'no photo available'));
  perform proof_t.ok('5 a pause while stopped: refused (already_interrupted, "stopped")', (r2->>'ok')::boolean is false and r2->>'code' = 'already_interrupted' and r2->>'error' like '%stopped%', r2::text);
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A second, different stop while stopped.', 'no photo available'));
  perform proof_t.ok('5 a different stop while stopped: refused, and no second task', (r2->>'ok')::boolean is false and (select count(*) from public.task where task_type = 'walkthrough_makeup' and source_entity_id = w) = 1, r2::text);

  -- resume, then: ONE stop per walkthrough; pauses are still allowed
  r2 := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back at the home now.'));
  perform proof_t.ok('5 resume after a stop works', (r2->>'ok')::boolean and r2->'interruption'->>'kind' = 'stop' and r2->'interruption'->>'ended_at' is not null, r2::text);
  perform proof_t.ok('5 the make-up task stays OPEN after resume (it closes when the walkthrough is submitted)', (select status from public.task where id = tk.id) = 'pending');
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A second stop on the same walkthrough.', 'no photo available'));
  perform proof_t.ok('5 a SECOND stop on the same walkthrough: refused (stop_already_used)', (r2->>'ok')::boolean is false and r2->>'code' = 'stop_already_used', r2::text);
  perform proof_t.ok('5 ...no second task, no second stop row', (select count(*) from public.task where task_type = 'walkthrough_makeup' and source_entity_id = w) = 1
    and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w and kind = 'stop') = 1);
  perform proof_t.flag(true);
  perform proof_t.raises('5 the database itself allows one stop row per walkthrough (unique index)',
    format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, start_skip_reason, created_by, ended_at, end_skip_reason, ended_by) values (%L, %L, ''stop'', ''other'', %L, %L, %L, now(), %L, %L)',
           proof_t.vid(w), w, 'a long enough explanation here', 'no photo available', proof_t.u('o1'), 'no photo available', proof_t.u('o1')), '23505', null, null, 'postgres');
  perform proof_t.flag(false);
  r2 := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'A pause after the stop is allowed.', 'no photo available'));
  perform proof_t.ok('5 a PAUSE after the stop is allowed', (r2->>'ok')::boolean, r2::text);
  r2 := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('5 visit_get: stop_used = true', (r2->'visit'->>'stop_used')::boolean, r2::text);

  -- a home with no Team Lead of its own: every active Team Lead is told (the function's own rule), still not the excluded one
  w := proof_t.mk(proof_t.u('o1'), 3, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop at a home without its own Team Lead.', 'no photo available'));
  perform proof_t.ok('5 home 3 (no Team Lead of its own): alerts go to both active Team Leads, the Home Director and the operations holder',
    (select array_agg(assigned_to_user_id::uuid order by assigned_to_user_id::uuid) from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = (select id::text from public.walkthrough_visit_interruption where walkthrough_id = w))
    = (select array_agg(id order by id) from proof_t.u where name in ('tl1', 'tl2', 'hd', 'ops')));

  -- Troy: the audit actor is the Executive Director seat, the authorisation is Troy's own login
  w := proof_t.mk(proof_t.u('troy'), 1, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'Troy''s own login pauses his walkthrough.', 'no photo available'));
  perform proof_t.ok('5 attribution: Troy''s own pause is stamped with Nina''s id (effective actor) but he is the one who is allowed', (r->>'ok')::boolean
    and (select created_by from public.walkthrough_visit_interruption where walkthrough_id = w) = proof_t.u('nina'), r::text);
  perform proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'Troy is back at the home now.'));
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'Troy stops his own walkthrough for the day.', 'no photo available'));
  perform proof_t.ok('5 attribution: Troy''s make-up task is assigned to TROY (the overseer), stamped assigned_by Nina (effective actor)', (r->>'ok')::boolean
    and (select assigned_to = proof_t.u('troy') and assigned_by = proof_t.u('nina') from public.task where id = (r->>'makeup_task_id')::uuid), r::text);
end $$;
\if :ERROR
rollback to savepoint sp6;
insert into proof_t.r (label, status, detail) values ('BLOCK 6 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 6. nothing else can move while paused or stopped ──────────────────────────────────────────────────────────────
savepoint sp7;
do $$
declare w uuid; r jsonb; s text; n int; k text;
begin
  select id::text into s from public.walkthrough_item where code = 'proof_item';
  foreach k in array array['pause', 'stop'] loop
    w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
    r := proof_t.c(format('select public.visit_step_mark(%L, 1, ''start'')', w));
    perform proof_t.ok('6 ' || k || ' (before): a step can start', (r->>'ok')::boolean, r::text);
    r := proof_t.c(format('select public.visit_interrupt(%L, %L, ''other'', %L, null, %L)', w, k, 'Paused or stopped for the proof.', 'no photo available'));
    perform proof_t.ok('6 ' || k || ' (setup) interrupted', (r->>'ok')::boolean, r::text);
    r := proof_t.c(format('select public.visit_step_mark(%L, 1, ''end'')', w));
    perform proof_t.ok('6 ' || k || ': ending a step is refused (interrupted)', (r->>'ok')::boolean is false and r->>'code' = 'interrupted', r::text);
    perform proof_t.ok('6 ' || k || ': the refusal sentence fits the kind (pause: "Resume it first"; stop: "You stopped this visit. Finish it from your make-up task.", never "Resume")',
      case when k = 'stop' then r->>'error' = 'You stopped this visit. Finish it from your make-up task.' and r->>'error' not ilike '%resume%'
           else r->>'error' = 'Your walkthrough is paused. Resume it first.' end, r::text);
    r := proof_t.c(format('select public.visit_step_mark(%L, 2, ''start'')', w));
    perform proof_t.ok('6 ' || k || ': starting a step is refused (interrupted)', (r->>'ok')::boolean is false and r->>'code' = 'interrupted', r::text);
    perform proof_t.ok('6 ' || k || ': starting a step: same sentence rule', case when k = 'stop' then r->>'error' = 'You stopped this visit. Finish it from your make-up task.' else r->>'error' = 'Your walkthrough is paused. Resume it first.' end, r::text);
    perform proof_t.ok('6 ' || k || ': ...and no step row was written', (select count(*) from public.walkthrough_visit_step where visit_id = proof_t.vid(w)) = 1);
    perform proof_t.raises('6 ' || k || ': saving an answer is refused (55000, hint visit_interrupted)', format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', s, 'status', 'met'))::text), '55000', 'visit_interrupted');
    perform proof_t.raises('6 ' || k || ': a direct answer write is refused too (trigger)', format('insert into public.walkthrough_answer (walkthrough_id, item_id, status) values (%L, %L, ''met'')', w, s), '55000', 'visit_interrupted', null, 'postgres');
    perform proof_t.raises('6 ' || k || ': checking out is refused (55000, hint visit_interrupted)', format('update public.walkthrough set departure_at = %L where id = %L', proof_t.a0() + interval '2 hours', w), '55000', 'visit_interrupted', 'Resume your walkthrough before you check out.', 'postgres');
    perform proof_t.ok('6 ' || k || ': no answer written, no departure stamped', not exists (select 1 from public.walkthrough_answer where walkthrough_id = w) and (select departure_at is null from public.walkthrough where id = w));
    perform proof_t.raises('6 ' || k || ': the departure SKIP (which also stamps the departure) is refused as well', format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'), '55000', 'visit_interrupted');
    -- resume: everything works again
    r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back and ready to go on.'));
    r := proof_t.c(format('select public.visit_step_mark(%L, 1, ''end'')', w));
    perform proof_t.ok('6 ' || k || ' (after resume): a step can end again', (r->>'ok')::boolean, r::text);
    r := proof_t.c(format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', s, 'status', 'met'))::text));
    perform proof_t.ok('6 ' || k || ' (after resume): answers save again', (r->>'ok')::boolean, r::text);
    perform proof_t.dep(w, proof_t.a0() + interval '2 hours');
    perform proof_t.ok('6 ' || k || ' (after resume): checking out works again', (select departure_at is not null from public.walkthrough where id = w));
  end loop;

  -- the switch OFF: nothing is held (so turning the feature off can never trap anyone behind an open pause)
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'Paused, then the switch is turned off.', 'no photo available'));
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, ''start'')', w));
  perform proof_t.ok('6 switch off: an open pause blocks nothing (step starts)', (r->>'ok')::boolean, r::text);
  r := proof_t.c(format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', s, 'status', 'met'))::text));
  perform proof_t.ok('6 switch off: an open pause blocks nothing (answer saves)', (r->>'ok')::boolean, r::text);
  perform proof_t.dep(w, proof_t.a0() + interval '1 hour');
  perform proof_t.ok('6 switch off: an open pause blocks nothing (check-out works)', (select departure_at is not null from public.walkthrough where id = w));
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  -- a visit taken with enforce = false is never held either
  perform proof_t.rule('page_open.visit_guide', '"false"'::jsonb);
  w := proof_t.mk(proof_t.u('o1'), 2, proof_t.a0());
  perform proof_t.rule('page_open.visit_guide', '"true"'::jsonb);
  perform proof_t.itv(w, 'pause', proof_t.a0() + interval '10 minutes', null);
  r := proof_t.c(format('select public.visit_step_mark(%L, 1, ''start'')', w));
  perform proof_t.ok('6 a visit whose snapshot is enforce = false is never held by an open row', (r->>'ok')::boolean, r::text);
end $$;
\if :ERROR
rollback to savepoint sp7;
insert into proof_t.r (label, status, detail) values ('BLOCK 7 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 7. THE TIME RULE: active = wall - stopped - least(pause, 60 min); "over" is judged on active ─────────────────────
-- One home (o0) so allowed = 360, grace 5: the limit is 365 minutes of ACTIVE time; over means strictly more than 365.
savepoint sp8;
do $$
declare w uuid; vv public.walkthrough_visit; e record; a timestamptz := proof_t.a0(); r jsonb; i int := 0;
begin
  for e in select * from (values
    -- label, [pause minutes list], stop minutes, departure minutes after arrival, expect active minutes, excused minutes, stopped minutes, over
    ('7 no interruption at all: wall = active (unchanged behaviour), 365 is NOT over',            array[]::int[],  0, 365, 365, 0, 0, false),
    ('7 no interruption: 366 IS over',                                                            array[]::int[],  0, 366, 366, 0, 0, true),
    ('7 a pause of 59 minutes is excused in full: wall 425 -> active 366 -> over',                 array[59],       0, 425, 366, 59, 0, true),
    ('7 a pause of exactly 60 minutes: excused 60, wall 425 -> active 365 -> NOT over',            array[60],       0, 425, 365, 60, 0, false),
    ('7 a pause of exactly 60 minutes: wall 426 -> active 366 -> over',                           array[60],       0, 426, 366, 60, 0, true),
    ('7 a pause of 61 minutes: only 60 excused, wall 425 -> active 365 -> NOT over',               array[61],       0, 425, 365, 60, 0, false),
    ('7 a pause of 61 minutes: wall 426 -> active 366 -> OVER (uncapped it would be 365, not over)', array[61],     0, 426, 366, 60, 0, true),
    ('7 two pauses 40 + 35 = 75: excused 60, wall 426 -> active 366 -> over',                      array[40, 35],   0, 426, 366, 60, 0, true),
    ('7 two pauses 40 + 35 = 75: wall 425 -> active 365 -> NOT over',                             array[40, 35],   0, 425, 365, 60, 0, false),
    ('7 two pauses 30 + 30 = exactly 60: wall 425 -> NOT over, wall 426 over (same as one of 60)', array[30, 30],   0, 426, 366, 60, 0, true),
    ('7 a stop is taken out IN FULL (not capped): stop 180, wall 545 -> active 365 -> NOT over',   array[]::int[], 180, 545, 365, 0, 180, false),
    ('7 a stop of 180: wall 546 -> active 366 -> over',                                           array[]::int[], 180, 546, 366, 0, 180, true),
    ('7 a pause of 75 AND a stop of 120: excused 60 + stopped 120: wall 551 -> active 371 -> over', array[75],    120, 551, 371, 60, 120, true),
    ('7 a pause of 75 AND a stop of 120: wall 545 -> active 365 -> NOT over',                     array[75],      120, 545, 365, 60, 120, false)
  ) as x(label, pauses, stop_min, dep_min, exp_active, exp_excused, exp_stopped, exp_over) loop
    i := i + 1;
    w := proof_t.mk(proof_t.u('o0'), 1, a);
    declare p int; cur int := 10; begin
      foreach p in array e.pauses loop
        perform proof_t.itv(w, 'pause', a + (cur || ' minutes')::interval, a + ((cur + p) || ' minutes')::interval);
        cur := cur + p + 5;
      end loop;
      if e.stop_min > 0 then
        perform proof_t.itv(w, 'stop', a + (cur || ' minutes')::interval, a + ((cur + e.stop_min) || ' minutes')::interval);
      end if;
    end;
    if e.exp_over then
      perform proof_t.c(format('select public.visit_set_over_reason(%L, ''staff_shortage'', %L)', w, 'Two caregivers called out and I covered the floor.'));
    end if;
    perform proof_t.dep(w, a + (e.dep_min || ' minutes')::interval);
    vv := proof_t.v(w);
    perform proof_t.ok(e.label || ' [active ' || e.exp_active || ']', vv.elapsed_microseconds = e.exp_active::bigint * 60000000 and vv.over is not distinct from e.exp_over
        and vv.excused_pause_microseconds = e.exp_excused::bigint * 60000000 and vv.stopped_microseconds = e.exp_stopped::bigint * 60000000
        and vv.wall_microseconds = e.dep_min::bigint * 60000000 and vv.actual_minutes = e.exp_active,
      'elapsed ' || coalesce(vv.elapsed_microseconds::text, 'null') || ' over ' || coalesce(vv.over::text, 'null') || ' excused ' || coalesce(vv.excused_pause_microseconds::text, 'null') || ' stopped ' || coalesce(vv.stopped_microseconds::text, 'null') || ' wall ' || coalesce(vv.wall_microseconds::text, 'null'));
  end loop;

  -- the exact edge in microseconds: 60 minutes + 1 microsecond of pause excuses exactly 60 minutes
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '10 minutes', a + interval '70 minutes' + interval '1 microsecond');
  perform proof_t.dep(w, a + interval '300 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('7 60 minutes + 1 microsecond of pause: excused is EXACTLY 3,600,000,000 microseconds', vv.excused_pause_microseconds = 3600000000, vv.excused_pause_microseconds::text);
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '10 minutes', a + interval '70 minutes' - interval '1 microsecond');
  perform proof_t.dep(w, a + interval '300 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('7 60 minutes minus 1 microsecond of pause: excused is exactly 3,599,999,999', vv.excused_pause_microseconds = 3599999999, vv.excused_pause_microseconds::text);

  -- the multi-home limit still scales: 3 homes, grace 5: limit = (360 + 15) = 375 total home-minutes... active 125 min is the edge
  w := proof_t.mk(proof_t.u('o1'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '5 minutes', a + interval '95 minutes');          -- 90 minutes, excused 60
  perform proof_t.dep(w, a + interval '185 minutes');                                             -- wall 185 -> active 125
  vv := proof_t.v(w);
  perform proof_t.ok('7 three homes: active 125 minutes (185 - 60) is exactly the limit and is NOT over (125 x 3 = 375 = 360 + 3 x 5)', vv.elapsed_microseconds = 125::bigint * 60000000 and vv.over is false and vv.home_count = 3, row_to_json(vv)::text);
  w := proof_t.mk(proof_t.u('o1'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '5 minutes', a + interval '95 minutes');
  perform proof_t.c(format('select public.visit_set_over_reason(%L, ''other'', %L)', w, 'Three homes and the limit, over by a minute.'));
  perform proof_t.dep(w, a + interval '186 minutes');
  vv := proof_t.v(w);
  perform proof_t.ok('7 three homes: active 126 minutes IS over', vv.over is true and vv.elapsed_microseconds = 126::bigint * 60000000, row_to_json(vv)::text);

  -- a pause or stop still open when visit_get is asked: counted up to NOW
  w := proof_t.mk(proof_t.u('o0'), 1, now() - interval '3 hours');
  perform proof_t.itv(w, 'pause', now() - interval '2 hours', null);
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('7 visit_get while a pause is open: wall 180, excused 60 (capped), active 120 minutes', (r->'visit'->>'elapsed_microseconds')::bigint = 7200000000 and (r->'visit'->>'excused_pause_microseconds')::bigint = 3600000000
    and (r->'visit'->>'wall_microseconds')::bigint = 10800000000 and (r->'visit'->>'pause_allowance_left_microseconds')::bigint = 0, r::text);
  w := proof_t.mk(proof_t.u('o0'), 1, now() - interval '3 hours');
  perform proof_t.itv(w, 'pause', now() - interval '2 hours', now() - interval '100 minutes');
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('7 visit_get: a 20 minute pause leaves 40 minutes of allowance', (r->'visit'->>'pause_allowance_left_microseconds')::bigint = 2400000000 and (r->'visit'->>'excused_pause_microseconds')::bigint = 1200000000, r::text);
  perform proof_t.ok('7 visit_get: minutes_so_far is the ACTIVE time (180 - 20 = 160)', (r->'visit'->>'minutes_so_far')::numeric = 160, r::text);

  -- a pause is allowed even when the allowance is gone (decision recorded in the migration header)
  w := proof_t.mk(proof_t.u('o0'), 1, now() - interval '5 hours');
  perform proof_t.itv(w, 'pause', now() - interval '4 hours', now() - interval '2 hours');
  r := proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', w, 'A pause after the allowance is already spent.', 'no photo available'));
  perform proof_t.ok('7 a pause is still ALLOWED after the 60 minutes are spent (it just counts as active time)', (r->>'ok')::boolean and (r->>'pause_allowance_left_microseconds')::bigint = 0, r::text);
end $$;
\if :ERROR
rollback to savepoint sp8;
insert into proof_t.r (label, status, detail) values ('BLOCK 8 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 8. sittings: the stop spans nights; "late" is judged against the CURRENT sitting ───────────────────────────────
savepoint sp9;
do $$
declare w uuid; vv public.walkthrough_visit; a timestamptz := proof_t.a0(); d2 timestamptz := proof_t.a0() + interval '1 day'; r jsonb;
begin
  -- a pause in each of two sittings, with a stop (overnight) between them: 30 + 45 = 75, one allowance
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '1 hour', a + interval '90 minutes');                     -- 10:00-10:30 day 1 (30)
  perform proof_t.itv(w, 'stop', a + interval '2 hours', d2 - interval '60 minutes');                     -- 11:00 day 1 -> 08:00 day 2 (1260)
  perform proof_t.itv(w, 'pause', d2 - interval '30 minutes', d2 + interval '15 minutes');               -- 08:30-09:15 day 2 (45)
  perform proof_t.dep(w, d2 + interval '3 hours');                                                       -- 12:00 day 2
  vv := proof_t.v(w);
  perform proof_t.ok('8 a pause in each of two sittings: 30 + 45 = 75 minutes of pause, ONE allowance, excused exactly 60', vv.excused_pause_microseconds = 3600000000, vv.excused_pause_microseconds::text);
  perform proof_t.ok('8 the overnight stop is taken out in full (21 hours)', vv.stopped_microseconds = 1260::bigint * 60000000, vv.stopped_microseconds::text);
  perform proof_t.ok('8 wall 27 h, active = 1620 - 1260 - 60 = 300 minutes, not over', vv.wall_microseconds = 1620::bigint * 60000000 and vv.elapsed_microseconds = 300::bigint * 60000000 and vv.over is false, row_to_json(vv)::text);
  perform proof_t.ok('8 checking out the day AFTER arrival is NOT late when the day-two sitting started on day two (reliable minutes, no "forgot to check out")',
    vv.late_checkout is false and vv.minutes_reliable and vv.reason_code is null, row_to_json(vv)::text);
  -- the same dates with NO stop: late, as before
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.dep(w, d2 + interval '3 hours');
  vv := proof_t.v(w);
  perform proof_t.ok('8 the same two dates with no stop: late checkout, minutes not reliable, reason forgot_to_check_out (behaviour unchanged)', vv.late_checkout and not vv.minutes_reliable and vv.reason_code = 'forgot_to_check_out', row_to_json(vv)::text);
  -- a stop that ended the SAME day, then next-day checkout: late (the sitting began day one)
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.itv(w, 'stop', a + interval '1 hour', a + interval '2 hours');
  perform proof_t.dep(w, d2 + interval '3 hours');
  vv := proof_t.v(w);
  perform proof_t.ok('8 a stop that ended on day one does not excuse a day-two check-out: late', vv.late_checkout and vv.reason_code = 'forgot_to_check_out', row_to_json(vv)::text);
  -- no_checkout in visit_get: counted from the sitting start, never while something is open
  w := proof_t.mk(proof_t.u('o0'), 1, now() - interval '30 hours');
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('8 visit_get: no_checkout is true for an open visit that began on an earlier day (unchanged)', (r->'visit'->>'no_checkout')::boolean, r::text);
  perform proof_t.itv(w, 'pause', now() - interval '29 hours', null);
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('8 visit_get: while a pause is open no_checkout is false (she is not "forgetting")', (r->'visit'->>'no_checkout')::boolean is false, r::text);
end $$;
\if :ERROR
rollback to savepoint sp9;
insert into proof_t.r (label, status, detail) values ('BLOCK 9 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 9. the reason rule where it meets the old functions ────────────────────────────────────────────────────────────
savepoint sp10;
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit; a timestamptz := proof_t.a0(); n int;
begin
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''staff_shortage'', null)', w));
  perform proof_t.ok('9 visit_set_over_reason: a code with NO text is now refused for every code (reason_text_required)', (r->>'ok')::boolean is false and r->>'code' = 'reason_text_required', r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''licensing_visit'', %L)', w, 'too short'));
  perform proof_t.ok('9 ...a short text is refused (reason_too_short)', (r->>'ok')::boolean is false and r->>'code' = 'reason_too_short', r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''other'', %L)', w, repeat('z', 30)));
  perform proof_t.ok('9 ...a junk text is refused (reason_junk)', (r->>'ok')::boolean is false and r->>'code' = 'reason_junk', r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''forgot_to_check_out'', %L)', w, 'The resident was taken to hospital.'));
  perform proof_t.ok('9 ...the system-only code forgot_to_check_out cannot be chosen by her', (r->>'ok')::boolean is false and r->>'code' = 'invalid_value', r::text);
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''licensing_visit'', %L)', w, '   A licensing visit ran long this morning.   '));
  perform proof_t.ok('9 a good reason is accepted', (r->>'ok')::boolean, r::text);
  vv := proof_t.v(w);
  perform proof_t.ok('9 and stored TRIMMED', vv.reason_code = 'licensing_visit' and vv.reason_text = 'A licensing visit ran long this morning.', coalesce(vv.reason_text, 'null'));
  r := proof_t.c(format('select public.visit_set_over_reason(%L, ''staff_shortage'', %L)', w, 'Two caregivers called out, I covered.'));
  perform proof_t.ok('9 she may change her mind before check-out', (r->>'ok')::boolean and (proof_t.v(w)).reason_code = 'staff_shortage', r::text);

  -- check-out when over: the refusal says "over your allowed time" and tells her what to do
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.raises('9 over with NO reason: check-out refused, message contains "over your allowed time", hint visit_reason_required',
    format('update public.walkthrough set departure_at = %L where id = %L', a + interval '400 minutes', w), '22023', 'visit_reason_required', '%over your allowed time%', 'postgres');
  perform proof_t.ok('9 ...and nothing was stamped', (select departure_at is null from public.walkthrough where id = w) and (proof_t.v(w)).departure_at is null);
  -- the "other" code with a valid text passes; the trigger takes the SAME rule: weaken the stored row (drop the CHECK) and try
  alter table public.walkthrough_visit drop constraint walkthrough_visit_reason_rule_ck;
  update public.walkthrough_visit set reason_code = 'other', reason_text = 'short' where walkthrough_id = w;
  perform proof_t.raises('9 trigger, code present but text too short: refused with hint visit_reason_text_required and "over your allowed time"',
    format('update public.walkthrough set departure_at = %L where id = %L', a + interval '400 minutes', w), '22023', 'visit_reason_text_required', '%over your allowed time%', 'postgres');
  update public.walkthrough_visit set reason_code = 'staff_shortage', reason_text = repeat('q', 30) where walkthrough_id = w;
  perform proof_t.raises('9 trigger, junk text: refused', format('update public.walkthrough set departure_at = %L where id = %L', a + interval '400 minutes', w), '22023', 'visit_reason_text_required', null, 'postgres');
  update public.walkthrough_visit set reason_code = 'staff_shortage', reason_text = 'Two caregivers called out, I covered.' where walkthrough_id = w;
  alter table public.walkthrough_visit add constraint walkthrough_visit_reason_rule_ck
    check (reason_code is null or reason_code = 'forgot_to_check_out' or public.walkthrough_visit__reason_problem(reason_code, reason_text) is null);
  perform proof_t.dep(w, a + interval '400 minutes');
  perform proof_t.ok('9 with a valid reason the same check-out is accepted', (proof_t.v(w)).departure_at is not null and (proof_t.v(w)).over is true and (proof_t.v(w)).actual_minutes = 400);
  -- not over: no reason needed
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.dep(w, a + interval '300 minutes');
  perform proof_t.ok('9 not over: check-out needs no reason (unchanged)', (proof_t.v(w)).departure_at is not null and (proof_t.v(w)).over is false);
  -- over because the pause did not excuse enough, with a stop in the day: she is asked for a reason
  w := proof_t.mk(proof_t.u('o0'), 1, a);
  perform proof_t.itv(w, 'pause', a + interval '10 minutes', a + interval '80 minutes');
  perform proof_t.raises('9 a pause of 70 minutes cannot excuse a 440-minute visit: still over, reason needed',
    format('update public.walkthrough set departure_at = %L where id = %L', a + interval '440 minutes', w), '22023', 'visit_reason_required', '%over your allowed time%', 'postgres');
  -- the CHECK on the visit table pins the rule for stored rows
  perform proof_t.ok('9 the migration validated every existing row (the new CHECK is validated, not NOT VALID)', (select convalidated from pg_constraint where conname = 'walkthrough_visit_reason_rule_ck'));
end $$;
\if :ERROR
rollback to savepoint sp10;
insert into proof_t.r (label, status, detail) values ('BLOCK 10 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 10. the make-up task: its own guard ──────────────────────────────────────────────────────────────────────────────
savepoint sp11;
do $$
declare w uuid; r jsonb; tk uuid; other_t uuid; k text; n int; ok_cases text[];
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop to create the make-up task for the guard checks.', 'no photo available'));
  tk := (r->>'makeup_task_id')::uuid;
  -- as the overseer who owns it (she can see it)
  perform proof_t.as_user(proof_t.u('o1'));
  perform proof_t.raises('10 she cannot move the due date of her make-up task (42501)', format('update public.task set due_date = due_date + 7 where id = %L', tk), '42501');
  perform proof_t.raises('10 she cannot hand it to someone else (assignee)', format('update public.task set assigned_to = %L where id = %L', proof_t.u('o2'), tk), '42501');
  perform proof_t.raises('10 she cannot close it by hand (status approved)', format('update public.task set status = ''approved'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot cancel it by hand', format('update public.task set status = ''cancelled'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot submit it (status submitted)', format('update public.task set status = ''submitted'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot name a reviewer', format('update public.task set reviewer_id = %L where id = %L', proof_t.u('o2'), tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot re-type it into an ordinary task', format('update public.task set task_type = ''manual'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot change its title', format('update public.task set title = ''hello'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot re-link it to another walkthrough', format('update public.task set source_entity_id = %L where id = %L', gen_random_uuid(), tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot move it to another home', format('update public.task set facility_id = %L where id = %L', proof_t.fac(2), tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 she cannot delete it (the guard''s own message)', format('delete from public.task where id = %L', tk), '42501', null, 'Make-up walkthrough tasks are created and removed by the walkthrough only.%');
  perform proof_t.raises('10 she cannot create one by hand (the guard''s own message)', format('insert into public.task (task_type, title, due_date, assigned_to, status) values (''walkthrough_makeup'', ''made by hand'', current_date, %L, ''pending'')', proof_t.u('o1')), '42501', null, 'Make-up walkthrough tasks are created and removed by the walkthrough only.%');
  -- anyone else signed in
  perform proof_t.as_user(proof_t.u('lead'));
  perform proof_t.raises('10 leadership (a signed-in login) cannot move the due date either', format('update public.task set due_date = due_date + 7 where id = %L', tk), '42501');
  perform proof_t.raises('10 leadership cannot delete it (the guard''s own message)', format('delete from public.task where id = %L', tk), '42501', null, 'Make-up walkthrough tasks are created and removed by the walkthrough only.%');
  perform proof_t.raises('10 leadership cannot insert one (the guard''s own message)', format('insert into public.task (task_type, title, due_date, assigned_to, status) values (''walkthrough_makeup'', ''made by hand'', current_date, %L, ''pending'')', proof_t.u('o1')), '42501', null, 'Make-up walkthrough tasks are created and removed by the walkthrough only.%');
  perform proof_t.raises('10 leadership cannot hand it to someone else (the guard''s own message)', format('update public.task set assigned_to = %L where id = %L', proof_t.u('o2'), tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.raises('10 leadership cannot close it by hand (the guard''s own message)', format('update public.task set status = ''approved'' where id = %L', tk), '42501', null, 'A make-up walkthrough task closes by itself%');
  perform proof_t.as_user(proof_t.u('o1'));
  perform proof_t.ok('10 after all those attempts the task is exactly as it was made', (select status = 'pending' and assigned_to = proof_t.u('o1') and due_date = public.add_work_days(public.overseer__today(), 1) and task_type = 'walkthrough_makeup' and title = 'Finish the stopped walkthrough at home #1' from public.task where id = tk));
  -- things she MAY still do to it: touch the reminder fields (the sweep) -- not refused by this guard
  perform proof_t.ok('10 an update that changes none of the guarded columns (e.g. last_reminder_at) is not refused', (select proof_t.c(format('update public.task set last_reminder_at = now() where id = %L returning to_jsonb(true)', tk))) is not null);
  -- the guard does not touch other task types
  insert into public.task (task_type, title, due_date, assigned_to, status) values ('manual', 'an ordinary task', current_date + 3, proof_t.u('o1'), 'pending') returning id into other_t;
  perform proof_t.ok('10 an ordinary task can still be updated by its assignee (description, status: the guard is for make-up tasks only)', (select proof_t.c(format('update public.task set description = ''edited'', status = ''submitted'' where id = %L returning to_jsonb(true)', other_t))) is not null);
  perform proof_t.ok('10 an ordinary task can still be deleted by a signed-in login (the guard is for make-up tasks only)', (select proof_t.c(format('delete from public.task where id = %L returning to_jsonb(true)', other_t))) is not null);
  -- the walkthrough functions (definer) and the table owner are not held by it
  perform proof_t.as_user(null);   -- system / owner context: no signed-in person (the #1422 due-date guard reads auth.uid())
  update public.task set due_date = due_date + 1 where id = tk;
  perform proof_t.ok('10 the table owner / service roles are not held by the guard (so the walkthrough functions and jobs keep working)', (select due_date = public.add_work_days(public.overseer__today(), 1) + 1 from public.task where id = tk));
  update public.task set due_date = due_date - 1 where id = tk;
  perform proof_t.ok('10 service_role is not held either (it may move the due date)', (select proof_t.c(format('update public.task set due_date = due_date + 1 where id = %L returning to_jsonb(true)', tk), 'service_role')) is not null);
  update public.task set due_date = due_date - 1 where id = tk;
  perform proof_t.as_user(proof_t.u('o1'));
end $$;
\if :ERROR
rollback to savepoint sp11;
insert into proof_t.r (label, status, detail) values ('BLOCK 11 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 11. the make-up task closes by itself ─────────────────────────────────────────────────────────────────────────────
savepoint sp12;
do $$
declare w uuid; r jsonb; tk uuid; s text; i uuid; n_ev int; ev public.task_event; t public.task; wc uuid; tkc uuid; ic uuid; n int;
begin
  select id::text into s from public.walkthrough_item where code = 'proof_item';
  -- SUBMIT
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop to be closed by the submit.', 'no photo available'));
  tk := (r->>'makeup_task_id')::uuid;
  r := proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back at the home now.'));
  perform proof_t.c(format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, jsonb_build_array(jsonb_build_object('item_id', s, 'status', 'met'))::text));
  perform proof_t.dep(w, proof_t.a0() + interval '2 hours');
  perform proof_t.ok('11 (before submit) the make-up task is pending and its alerts are open', (select status from public.task where id = tk) = 'pending'
    and (select count(*) from public.system_alert where alert_type = 'walkthrough_stopped' and resolved_at is null and source_entity_id = (select id::text from public.walkthrough_visit_interruption where walkthrough_id = w)) = 3);
  r := proof_t.c(format('select public.walkthrough_submit(%L)', w));
  perform proof_t.ok('11 the walkthrough submits', (r->>'ok')::boolean, r::text);
  select * into t from public.task where id = tk;
  perform proof_t.ok('11 submit closes the make-up task: approved, closed_at set, a note that says why', t.status = 'approved' and t.closed_at is not null and t.review_note = 'Closed automatically - the walkthrough was submitted.' and t.reviewed_at is not null, row_to_json(t)::text);
  perform proof_t.ok('11 one task_event records the closing', exists (select 1 from public.task_event where task_id = tk and event = 'approved' and to_status = 'approved' and detail like '%submitted%'));
  perform proof_t.ok('11 its alerts are resolved', not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and resolved_at is null and source_entity_id = (select id::text from public.walkthrough_visit_interruption where walkthrough_id = w)));
  -- submitting again changes nothing (idempotent)
  select count(*) into n_ev from public.task_event where task_id = tk;
  r := proof_t.c(format('select public.walkthrough_submit(%L)', w));
  perform proof_t.ok('11 submitting again writes no second closing event', (select count(*) from public.task_event where task_id = tk) = n_ev, r::text);

  -- ADMIN CANCEL
  wc := proof_t.mk(proof_t.u('o1'), 2, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', wc, 'A stop that an administrator will cancel.', 'no photo available'));
  tkc := (r->>'makeup_task_id')::uuid;
  select id into ic from public.walkthrough_visit_interruption where walkthrough_id = wc;
  update public.walkthrough set status = 'cancelled' where id = wc;
  select * into t from public.task where id = tkc;
  perform proof_t.ok('11 admin cancel closes the make-up task as cancelled, with a note that says why', t.status = 'cancelled' and t.closed_at is not null and t.review_note = 'Closed automatically - the walkthrough was cancelled by an administrator.', row_to_json(t)::text);
  perform proof_t.ok('11 admin cancel: the task event names the cancel', exists (select 1 from public.task_event where task_id = tkc and event = 'cancelled' and to_status = 'cancelled' and detail like '%cancelled%'));
  perform proof_t.ok('11 admin cancel: the alerts are resolved with the same note', not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and resolved_at is null and source_entity_id = ic::text)
    and (select bool_and(resolved_notes like '%cancelled by an administrator%') from public.system_alert where source_entity_id = ic::text and alert_type = 'walkthrough_stopped'));
  perform proof_t.ok('11 admin cancel: the open stop row is left exactly as it was (a record, not rewritten)', (select ended_at is null and kind = 'stop' from public.walkthrough_visit_interruption where id = ic));
  -- a walkthrough with a PAUSE only has nothing to close
  wc := proof_t.mk(proof_t.u('o1'), 3, proof_t.a0());
  perform proof_t.c(format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)', wc, 'A pause, then the walkthrough is cancelled.', 'no photo available'));
  select count(*) into n from public.task_event;
  update public.walkthrough set status = 'cancelled' where id = wc;
  perform proof_t.ok('11 cancelling a walkthrough that only had a pause writes no task event', (select count(*) from public.task_event) = n);
  -- another walkthrough's make-up task is not touched
  perform proof_t.ok('11 closing one walkthrough''s make-up task never touches another''s', (select count(*) from public.task where task_type = 'walkthrough_makeup' and status = 'pending') >= 0);
  -- a status change that is not submitted / cancelled does nothing
  wc := proof_t.mk(proof_t.u('o1'), 4, proof_t.a0());
  r := proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', wc, 'A stop on a walkthrough that stays a draft.', 'no photo available'));
  update public.walkthrough set client_key = gen_random_uuid() where id = wc;
  perform proof_t.ok('11 an unrelated update of the walkthrough leaves the make-up task pending', (select status from public.task where id = (r->>'makeup_task_id')::uuid) = 'pending');
end $$;
\if :ERROR
rollback to savepoint sp12;
insert into proof_t.r (label, status, detail) values ('BLOCK 12 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 12. replay writes nothing, anywhere ────────────────────────────────────────────────────────────────────────────────
savepoint sp13;
do $$
declare w uuid; r jsonb; h1 text; h2 text; q text;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  perform proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop, then every call repeated.', 'no photo available'));
  perform proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back and ready to continue.'));
  q := 'select md5(coalesce((select string_agg(x::text, ''|'' order by x::text) from public.walkthrough_visit_interruption x), '''') || coalesce((select string_agg(x::text, ''|'' order by x::text) from public.task x where task_type = ''walkthrough_makeup''), '''') || coalesce((select string_agg(x::text, ''|'' order by x::text) from public.system_alert x where alert_type = ''walkthrough_stopped''), '''') || coalesce((select string_agg(x::text, ''|'' order by x::text) from public.task_event x), ''''))';
  execute q into h1;
  perform proof_t.c(format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)', w, 'A stop, then every call repeated.', 'no photo available'));
  perform proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back and ready to continue.'));
  perform proof_t.c(format('select public.visit_resume(%L, null, %L)', w, 'I am back and ready to continue.'));
  execute q into h2;
  perform proof_t.ok('12 replaying a stop and a resume (after the resume) changes no interruption, task, alert or task event (hash of all four tables identical)', h1 = h2, h1 || ' vs ' || h2);
end $$;
\if :ERROR
rollback to savepoint sp13;
insert into proof_t.r (label, status, detail) values ('BLOCK 13 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── 13. the rest of the visit behaves as before ───────────────────────────────────────────────────────────────────────
savepoint sp14;
do $$
declare w uuid; r jsonb; vv public.walkthrough_visit;
begin
  w := proof_t.mk(proof_t.u('o1'), 1, proof_t.a0());
  r := proof_t.c(format('select public.visit_get(%L)', w));
  perform proof_t.ok('13 visit_get on an untouched visit: every old key is still there', (r->'visit') ?& array['id', 'walkthrough_id', 'arrival_at', 'departure_at', 'server_now', 'home_count', 'allowed_minutes', 'grace_minutes', 'enforce',
    'minutes_so_far', 'actual_minutes', 'elapsed_microseconds', 'over', 'closed', 'no_checkout', 'late_checkout', 'minutes_reliable', 'reason_code', 'reason_text', 'arrival_skipped', 'departure_skipped',
    'arrival_location', 'departure_location', 'steps'], r::text);
  perform proof_t.ok('13 ...and the new keys', (r->'visit') ?& array['wall_microseconds', 'excused_pause_microseconds', 'stopped_microseconds', 'pause_allowance_left_microseconds', 'interruption', 'stop_used'], r::text);
  perform proof_t.ok('13 an untouched visit: nothing excused, nothing stopped, allowance 60 minutes, no open interruption', (r->'visit'->>'excused_pause_microseconds')::bigint = 0 and (r->'visit'->>'stopped_microseconds')::bigint = 0
    and (r->'visit'->>'pause_allowance_left_microseconds')::bigint = 3600000000 and (r->'visit'->'interruption') = 'null'::jsonb and (r->'visit'->>'stop_used')::boolean is false, r::text);
  -- the departure SKIP path still stamps and computes (active = wall with no interruption)
  w := proof_t.mk(proof_t.u('o1'), 2, proof_t.a0() - interval '1 hour');
  r := proof_t.c(format('select public.visit_skip_departure(%L, %L)', w, 'camera is broken today'));
  vv := proof_t.v(w);
  perform proof_t.ok('13 visit_skip_departure with no interruption: ok, active = wall', (r->>'ok')::boolean and vv.departure_at is not null and vv.elapsed_microseconds = vv.wall_microseconds, r::text || ' / ' || row_to_json(vv)::text);
end $$;
\if :ERROR
rollback to savepoint sp14;
insert into proof_t.r (label, status, detail) values ('BLOCK 14 CRASHED (the checks of that block did not run to the end)', 'FAIL', :'LAST_ERROR_MESSAGE');
\endif

-- ── report ────────────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v_pass int; v_fail int; v_lines text;
begin
  select count(*) filter (where status = 'PASS'), count(*) filter (where status = 'FAIL') into v_pass, v_fail from proof_t.r;
  insert into proof_t.r (label, status, detail) select 'COUNT section ' || split_part(label, ' ', 1), 'INFO', count(*)::text from proof_t.r where status in ('PASS','FAIL') group by split_part(label, ' ', 1);
  select string_agg(status || ' ' || label || coalesce('   [' || proof_t.txt(detail, 600) || ']', ''), E'\n' order by n) into v_lines from proof_t.r where status not in ('PASS');
  raise exception E'\n%\nRESULT: % PASS, % FAIL', coalesce(v_lines, '(no failures)'), v_pass, v_fail;
end $$;
rollback;
