-- Overseer rules (S1): ROLLED-BACK proof for the LIVE database, by real role.
-- THIS IS PROVEN WHEN: on live, inside one transaction that always ends in RAISE EXCEPTION, the overseer_rule table and its three functions
--   (a) exist with row security on, no policy and no grant for anon / signed-in logins / PUBLIC,
--   (b) refuse every role that is not meant to use them (accountant, home admin, caregiver, anon) with 42501,
--   (c) answer the pilot overseer, team lead, home director, executive and administrator exactly as the matrix below says,
--   (d) leave every page_open.* switch at "false", and
--   (e) leave nothing behind after the rollback (checked by separate read-only selects: table gone, ledger unchanged, row counts unchanged).
-- Run as ONE batch built by guard_build.py (commit guard, lock/statement timeouts, md5 of every segment checked inside the database):
--   segments in order: s1 = the overseer rules migration (ASCII-folded), proof = this file. Never apply_migration, never commit.
-- This file is pure SQL (no psql command, no transaction statement) so it can be embedded in that batch. Results come back in the
-- exception text; every line is PASS or FAIL. It prints no name and no email.
--
-- WHO IT ACTS AS: real active logins, chosen by their PRIMARY functional role (read-only select), acting through the real `authenticated`
-- role with request.jwt.claims set. The one role that live may not have, caregiver, borrows a real active login that has no role row and
-- gives it a caregiver role row INSIDE the transaction (one insert, rolled back). No row is updated or deleted.
--
-- MATRIX (from overseer__is_overseer / overseer__is_leadership / is_role_admin on main):
--   overseer_rules_public : home_overseer, compliance_manager, home_director, executive_director, app_manager   -> allowed; others 42501
--   overseer_rule_get     : compliance_manager, home_director, executive_director, app_manager                  -> allowed; others 42501
--   overseer_rule_set     : administrators only (platform admin or primary app_manager)                         -> allowed; others 42501
--   table select          : nobody (42501), anon included

create schema proof_t;
create table proof_t.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_t.seat (role text primary key, uid uuid not null, email text not null, is_admin boolean not null default false);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

create function proof_t.as_user(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true),
         set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$$;

-- runs one statement as a real role; returns 'ok:<first column>' or 'err:<sqlstate>'
create function proof_t.try(p_uid uuid, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare v text; st text;
begin
  perform proof_t.as_user(p_uid);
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

-- ---------------------------------------------------------------------------------------------------------------- seats
insert into proof_t.seat (role, uid, email)
select r.role, s.id, s.email
  from (values ('home_overseer'), ('compliance_manager'), ('home_director'), ('executive_director'), ('accounting_manager'), ('home_admin'), ('app_manager')) r(role)
  cross join lateral (
    select up.id, up.email
      from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where fa.assigned_role = r.role and coalesce(up.is_active, false) and up.email is not null
     order by (up.role = 'admin'), up.created_at, up.id limit 1) s;

do $fx$
declare v_uid uuid; v_email text;
begin
  select up.id, up.email into v_uid, v_email
    from public.user_profile up
   where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin'
     and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email))
   order by up.created_at, up.id limit 1;
  if v_uid is null then raise exception 'FIXTURE: no active login without a role row exists to borrow as the caregiver. Nothing was checked.'; end if;
  insert into public.functional_assignment (user_email, assigned_role) values (v_email, 'caregiver');
  insert into proof_t.seat (role, uid, email) values ('caregiver', v_uid, v_email);
end $fx$;

-- is_admin is read as the login itself, never assumed from its role name
do $adm$
declare s record; v text;
begin
  for s in select * from proof_t.seat loop
    v := proof_t.try(s.uid, 'select public.is_role_admin()::text');
    update proof_t.seat set is_admin = (v = 'ok:true') where role = s.role;
  end loop;
end $adm$;

-- ---------------------------------------------------------------------------------------------------------------- proof
do $proof$
declare
  s record; v text; exp boolean; keys text[]; n_seats int;
  pub text[] := array['score_points','item_bands','min_reason_chars','gap_flag_threshold','item_gap_chip_threshold','combine_rule',
                      'carry_reason_min_chars','basis_label_monday','page_open.scorecard','page_open.verify','page_open.report',
                      'page_open.my_reports','page_open.mar_check','page_open.today_rhythm','page_open.visit_guide','visit_grace_minutes'];
  fn text;
begin
  select count(*) into n_seats from proof_t.seat;
  perform proof_t.ok('seats found: 8 (overseer, team lead, home director, executive, accountant, home admin, administrator, caregiver)', n_seats = 8, 'found ' || n_seats);

  -- (a) the table and the functions, from the catalogue
  perform proof_t.ok('a: overseer_rule exists, row security on', (select relrowsecurity from pg_class where oid = 'public.overseer_rule'::regclass));
  perform proof_t.ok('a: no policy on overseer_rule', not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'overseer_rule'));
  perform proof_t.ok('a: no table privilege for anon / authenticated',
    not has_table_privilege('anon', 'public.overseer_rule', 'select,insert,update,delete,truncate,references,trigger')
    and not has_table_privilege('authenticated', 'public.overseer_rule', 'select,insert,update,delete,truncate,references,trigger'));
  perform proof_t.ok('a: no PUBLIC grant on the table',
    not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = 'public.overseer_rule'::regclass and a.grantee = 0));
  foreach fn in array array['public.overseer_rules_public()', 'public.overseer_rule_get(text)', 'public.overseer_rule_set(text,jsonb)'] loop
    perform proof_t.ok('a: anon cannot, authenticated can execute ' || fn, not has_function_privilege('anon', fn, 'execute') and has_function_privilege('authenticated', fn, 'execute'));
  end loop;
  foreach fn in array array['public.overseer_rules_public()', 'public.overseer_rule_get(text)', 'public.overseer_rule_set(text,jsonb)', 'public.overseer__rule_value_ok(text,jsonb)'] loop
    perform proof_t.ok('a: PUBLIC cannot execute ' || fn, not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = fn::regprocedure and a.grantee = 0));
  end loop;
  perform proof_t.ok('a: the internal value check is not callable by anon or authenticated',
    not has_function_privilege('anon', 'public.overseer__rule_value_ok(text,jsonb)', 'execute') and not has_function_privilege('authenticated', 'public.overseer__rule_value_ok(text,jsonb)', 'execute'));

  -- (d) seed: 29 keys, every page switch false
  perform proof_t.ok('d: 29 rules seeded', (select count(*) from public.overseer_rule) = 29, (select count(*)::text from public.overseer_rule));
  perform proof_t.ok('d: all 7 page_open.* switches are "false"', (select count(*) from public.overseer_rule where key like 'page_open.%' and value = '"false"'::jsonb) = 7
                                                              and (select count(*) from public.overseer_rule where key like 'page_open.%') = 7);
  perform proof_t.ok('d: first MAR week 2026-12-07, walkthrough late start 2026-12-07, scorecard late flags 2026-12-14',
    (select value from public.overseer_rule where key = 'mar_check_first_week') = '"2026-12-07"'::jsonb
    and (select value from public.overseer_rule where key = 'walkthrough_late_start_week') = '"2026-12-07"'::jsonb
    and (select value from public.overseer_rule where key = 'late_flags_start_week') = '"2026-12-14"'::jsonb);

  -- (b)(c) every seat against the matrix
  for s in select * from proof_t.seat order by role loop
    v := proof_t.try(s.uid, 'select count(*)::text from public.overseer_rule');
    perform proof_t.ok('table select refused 42501: ' || s.role, v = 'err:42501', v);

    exp := s.role in ('home_overseer', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') or s.is_admin;
    v := proof_t.try(s.uid, 'select (public.overseer_rules_public() ->> ''ok'')');
    perform proof_t.ok('overseer_rules_public ' || case when exp then 'allowed' else 'refused 42501' end || ': ' || s.role,
                       case when exp then v = 'ok:true' else v = 'err:42501' end, v);

    exp := s.role in ('compliance_manager', 'home_director', 'executive_director', 'app_manager') or s.is_admin;
    v := proof_t.try(s.uid, 'select (public.overseer_rule_get() ->> ''ok'')');
    perform proof_t.ok('overseer_rule_get ' || case when exp then 'allowed' else 'refused 42501' end || ': ' || s.role,
                       case when exp then v = 'ok:true' else v = 'err:42501' end, v);

    exp := s.is_admin;
    v := proof_t.try(s.uid, 'select (public.overseer_rule_set(''min_reason_chars'', ''12'') ->> ''ok'')');
    perform proof_t.ok('overseer_rule_set ' || case when exp then 'allowed (administrator)' else 'refused 42501' end || ': ' || s.role,
                       case when exp then v = 'ok:true' else v = 'err:42501' end, v);
  end loop;

  -- the pilot overseer sees exactly the public keys and none of the leadership-only ones
  select * into s from proof_t.seat where role = 'home_overseer';
  perform proof_t.as_user(s.uid); set local role authenticated;
  keys := array(select jsonb_object_keys((public.overseer_rules_public()) -> 'rules') order by 1);
  exp := not ((public.overseer_rules_public()) -> 'rules' ?| array['late_alert', 'late_alert_hour', 'walkthrough_late_start_week', 'late_flags_start_week', 'mar_check_first_week', 'email_recipient_roles', 'email_test_mode', 'email_test_user_id', 'login_link']);
  reset role;
  perform proof_t.ok('c: pilot overseer gets exactly the contract keys', keys = (select array_agg(k order by k) from unnest(pub) k), keys::text);
  perform proof_t.ok('c: pilot overseer cannot see a leadership-only rule', exp);

  -- anon: nothing
  foreach fn in array array['select (public.overseer_rules_public() ->> ''ok'')', 'select (public.overseer_rule_get() ->> ''ok'')',
                            'select (public.overseer_rule_set(''min_reason_chars'', ''12'') ->> ''ok'')', 'select count(*)::text from public.overseer_rule'] loop
    v := proof_t.try(null, fn, 'anon');
    perform proof_t.ok('anon refused 42501: ' || left(fn, 48), v = 'err:42501', v);
  end loop;

  -- the administrator's invalid and unknown answers, and that a refused or invalid set changes nothing
  select * into s from proof_t.seat where role = 'app_manager';
  v := proof_t.try(s.uid, 'select (public.overseer_rule_set(''page_open.scorecard'', ''true'') ->> ''code'')');
  perform proof_t.ok('c: administrator, page switch as a JSON boolean refused (invalid_value)', v = 'ok:invalid_value', v);
  v := proof_t.try(s.uid, 'select (public.overseer_rule_set(''nope'', ''1'') ->> ''code'')');
  perform proof_t.ok('c: administrator, unknown key (unknown_key)', v = 'ok:unknown_key', v);

  -- (d) after all of the above, no page switch moved
  perform proof_t.ok('d: still all 7 page_open.* = "false" after every call above', (select count(*) from public.overseer_rule where key like 'page_open.%' and value = '"false"'::jsonb) = 7);

  raise exception E'OVERSEER RULES (S1) LIVE DRY RUN - rolled back\nPASS %  FAIL %\n%',
    (select count(*) from proof_t.r where status = 'PASS'), (select count(*) from proof_t.r where status = 'FAIL'),
    (select string_agg(status || ' ' || label || coalesce('  [' || detail || ']', ''), E'\n' order by (status = 'PASS'), n) from proof_t.r);
end $proof$;
