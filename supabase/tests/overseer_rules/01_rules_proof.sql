-- Overseer rules: proof on a throwaway cluster (run_local_proof.sh). Reads the committed migration with \i.
-- Output lines are PASS / FAIL only.
\set ON_ERROR_STOP on
\i :mig

create temp table expected (key text primary key, val jsonb not null);
insert into expected values
 ('score_points', '{"met":10,"needs_attention":5,"not_met":1}'),
 ('item_bands', '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2]}'),
 ('min_reason_chars', '10'), ('gap_flag_threshold', '3'), ('item_gap_chip_threshold', '3'),
 ('combine_rule', '"worst"'), ('carry_reason_min_chars', '5'),
 ('login_link', '"https://www.sacseniorcarecrm.com"'), ('email_test_mode', 'true'), ('email_test_user_id', 'null'),
 ('email_recipient_roles', '{"friday_summary":["compliance_manager","home_director","executive_director"],"walkthrough_update":["compliance_manager","home_director","executive_director"]}'),
 ('late_alert', '{"day1_role":"compliance_manager","day1_label":"Team Lead","day1_scope":"all","day2_role":"home_director","day2_label":"Home Director","day2_scope":"all"}'),
 ('late_flags_start_week', '"2026-12-14"'), ('mar_check_first_week', '"2026-12-07"'), ('basis_label_monday', '"Based on Monday''s answers"'),
 ('rhythm.walkthrough', '{"weekday":1,"holiday_shift":"next","late1":1,"late2":2}'),
 ('rhythm.mar_check', '{"weekday":3,"window_start_weekday":2,"holiday_shift":"next","late1":1,"late2":2}'),
 ('rhythm.verify', '{"weekday":4,"holiday_shift":"previous","late1":1,"late2":2}'),
 ('rhythm.scorecard', '{"weekday":5,"holiday_shift":"previous","late1":1,"late2":2}'),
 ('page_open.scorecard', '"false"'), ('page_open.verify', '"false"'), ('page_open.report', '"false"'),
 ('page_open.my_reports', '"false"'), ('page_open.mar_check', '"false"'), ('page_open.today_rhythm', '"false"'),
 ('page_open.visit_guide', '"false"'), ('walkthrough_late_start_week', '"2026-12-07"'), ('visit_grace_minutes', '5'), ('late_alert_hour', '9');

create or replace function pg_temp.chk(label text, ok boolean) returns void language plpgsql as $$
begin raise notice '% %', case when ok then 'PASS' else 'FAIL' end, label; end $$;

-- as(role): pick the seat and act through the real `authenticated` role
create or replace function pg_temp.seat(r text) returns void language plpgsql as $$
begin
  perform set_config('t.role', r, false);
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, false);
end $$;

-- (a) seed list equals the typed expected list, exactly
select pg_temp.chk('a: seed has 29 keys', (select count(*) from public.overseer_rule) = 29);
select pg_temp.chk('a: no missing or extra key', not exists (select key from expected except select key from public.overseer_rule)
                                              and not exists (select key from public.overseer_rule except select key from expected));
select pg_temp.chk('a: ' || e.key || ' value exact', r.value = e.val) from expected e join public.overseer_rule r using (key) order by e.key;

-- re-applying the migration must not change a value an administrator set
update public.overseer_rule set value = '12'::jsonb where key = 'min_reason_chars';
\i :mig
select pg_temp.chk('a: re-apply keeps an administrator change', (select value from public.overseer_rule where key = 'min_reason_chars') = '12'::jsonb);
update public.overseer_rule set value = '10'::jsonb where key = 'min_reason_chars';

-- (d) catalogue: row security on, no grant to anon / authenticated / public
select pg_temp.chk('d: row security on', (select relrowsecurity from pg_class where oid = 'public.overseer_rule'::regclass));
select pg_temp.chk('d: no policy', not exists (select 1 from pg_policies where tablename = 'overseer_rule'));
select pg_temp.chk('d: no table privilege for anon/authenticated/PUBLIC',
  not exists (select 1 from information_schema.role_table_grants where table_name = 'overseer_rule' and grantee in ('anon', 'authenticated', 'PUBLIC')));
select pg_temp.chk('d: no column privilege for anon/authenticated',
  not has_any_column_privilege('anon', 'public.overseer_rule', 'select,insert,update,references')
  and not has_any_column_privilege('authenticated', 'public.overseer_rule', 'select,insert,update,references'));

-- grants on the functions
select pg_temp.chk('d: anon cannot, authenticated can execute ' || f, not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'))
  from unnest(array['public.overseer_rules_public()', 'public.overseer_rule_get(text)', 'public.overseer_rule_set(text,jsonb)']) f;
select pg_temp.chk('d: PUBLIC cannot execute ' || f, not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                                        where p.oid = f::regprocedure and a.grantee = 0))
  from unnest(array['public.overseer_rules_public()', 'public.overseer_rule_get(text)', 'public.overseer_rule_set(text,jsonb)', 'public.overseer__rule_value_ok(text,jsonb)']) f;
select pg_temp.chk('d: helper not executable by authenticated', not has_function_privilege('authenticated', 'public.overseer__rule_value_ok(text,jsonb)', 'execute'));
select pg_temp.chk('d: three functions are SECURITY DEFINER with search_path=public',
  (select count(*) from pg_proc where proname in ('overseer_rules_public', 'overseer_rule_get', 'overseer_rule_set')
     and prosecdef and proconfig @> array['search_path=public']) = 3);

-- (b) overseer_rules_public by seat. Run as authenticated.
set role authenticated;
create or replace function pg_temp.raises42501(sql text) returns boolean language plpgsql as $$
begin execute sql; return false; exception when sqlstate '42501' then return true; when others then return false; end $$;

select pg_temp.seat(s) from (values ('overseer')) v(s);
select pg_temp.chk('b: overseer keys exactly the contract list',
  (select array_agg(k order by k) from jsonb_object_keys((public.overseer_rules_public())->'rules') k) =
  (select array_agg(k order by k) from unnest(array['score_points','item_bands','min_reason_chars','gap_flag_threshold','item_gap_chip_threshold',
    'combine_rule','carry_reason_min_chars','basis_label_monday','page_open.scorecard','page_open.verify','page_open.report',
    'page_open.my_reports','page_open.mar_check','page_open.today_rhythm','page_open.visit_guide','visit_grace_minutes']) k));
select pg_temp.chk('b: overseer sees no login_link / email / rhythm / late key',
  not ((public.overseer_rules_public())->'rules' ?| array['login_link','email_test_mode','email_test_user_id','email_recipient_roles','late_alert','late_flags_start_week','mar_check_first_week','rhythm.walkthrough','walkthrough_late_start_week','late_alert_hour']));
create temp table seen_rules (seat text primary key, rules jsonb);
grant all on seen_rules to authenticated;
insert into seen_rules select 'overseer', (public.overseer_rules_public())->'rules';
select pg_temp.seat('home_director');
select pg_temp.chk('b: leadership allowed', (public.overseer_rules_public())->>'ok' = 'true');
insert into seen_rules select 'home_director', (public.overseer_rules_public())->'rules';
select pg_temp.seat('admin');
select pg_temp.chk('b: administrator allowed', (public.overseer_rules_public())->>'ok' = 'true');
insert into seen_rules select 'admin', (public.overseer_rules_public())->'rules';
select pg_temp.chk('b: all three seats get identical rules', (select count(distinct rules) from seen_rules) = 1);
select pg_temp.seat('caregiver');
select pg_temp.chk('b: caregiver 42501', pg_temp.raises42501('select public.overseer_rules_public()'));
select pg_temp.seat('home_admin');
select pg_temp.chk('b: home admin 42501', pg_temp.raises42501('select public.overseer_rules_public()'));
select pg_temp.seat('outsider');
select pg_temp.chk('b: outsider 42501', pg_temp.raises42501('select public.overseer_rules_public()'));
reset role;
set role anon;
select pg_temp.chk('b: anon cannot execute (permission denied)', (select not has_function_privilege('anon', 'public.overseer_rules_public()', 'execute')));
do $$ begin perform public.overseer_rules_public(); raise notice 'FAIL b: anon call ran'; exception when insufficient_privilege then raise notice 'PASS b: anon call refused (42501)'; end $$;
reset role;

-- (c) overseer_rule_get / overseer_rule_set
set role authenticated;
select pg_temp.seat('overseer');
select pg_temp.chk('c: get refused to overseer', pg_temp.raises42501('select public.overseer_rule_get()'));
select pg_temp.chk('c: set refused to overseer', pg_temp.raises42501($$select public.overseer_rule_set('min_reason_chars','11')$$));
select pg_temp.seat('caregiver');
select pg_temp.chk('c: get refused to caregiver', pg_temp.raises42501('select public.overseer_rule_get()'));
select pg_temp.seat('home_director');
select pg_temp.chk('c: get all allowed to leadership', (select count(*) from jsonb_object_keys((public.overseer_rule_get())->'rules')) = 29);
select pg_temp.chk('c: get one key', (public.overseer_rule_get('login_link'))->'rules' = '{"login_link":"https://www.sacseniorcarecrm.com"}'::jsonb);
select pg_temp.chk('c: leadership reads the v1.5 rows', (public.overseer_rule_get('late_alert'))->'rules'->'late_alert'->>'day2_scope' = 'all'
  and (public.overseer_rule_get('walkthrough_late_start_week'))->'rules'->'walkthrough_late_start_week' = '"2026-12-07"'::jsonb
  and (public.overseer_rule_get('late_alert_hour'))->'rules'->'late_alert_hour' = '9'::jsonb
  and (public.overseer_rule_get('visit_grace_minutes'))->'rules'->'visit_grace_minutes' = '5'::jsonb
  and (public.overseer_rule_get('late_flags_start_week'))->'rules'->'late_flags_start_week' = '"2026-12-14"'::jsonb);
select pg_temp.chk('c: get unknown_key', (public.overseer_rule_get('nope'))->>'code' = 'unknown_key' and (public.overseer_rule_get('nope'))->>'ok' = 'false');
select pg_temp.chk('c: leadership cannot set', pg_temp.raises42501($$select public.overseer_rule_set('min_reason_chars','11')$$));
select pg_temp.seat('app_manager');
select pg_temp.chk('c: administrator get allowed', (public.overseer_rule_get('min_reason_chars'))->>'ok' = 'true');

select pg_temp.seat('admin');
select pg_temp.chk('c: set unknown key', (public.overseer_rule_set('nope', '1'))->>'code' = 'unknown_key');
select pg_temp.chk('c: set ok', (public.overseer_rule_set('min_reason_chars', '12'))->>'ok' = 'true');
select pg_temp.chk('c: set value is read back', (public.overseer_rule_get('min_reason_chars'))->'rules'->'min_reason_chars' = '12'::jsonb);
reset role;
select pg_temp.chk('c: set stamps updated_by and updated_at', (select updated_by is not null and updated_at > now() - interval '1 minute' from public.overseer_rule where key = 'min_reason_chars'));
set role authenticated;
select pg_temp.chk('c: null value invalid', (public.overseer_rule_set('min_reason_chars', null))->>'code' = 'invalid_value');
select pg_temp.chk('c: min_reason_chars 0 invalid', (public.overseer_rule_set('min_reason_chars', '0'))->>'code' = 'invalid_value');
select pg_temp.chk('c: min_reason_chars 1.5 invalid', (public.overseer_rule_set('min_reason_chars', '1.5'))->>'code' = 'invalid_value');
select pg_temp.chk('c: min_reason_chars string invalid', (public.overseer_rule_set('min_reason_chars', '"10"'))->>'code' = 'invalid_value');
select pg_temp.chk('c: min_reason_chars 1 valid', (public.overseer_rule_set('min_reason_chars', '1'))->>'ok' = 'true');
select pg_temp.chk('c: page_open true string valid', (public.overseer_rule_set('page_open.scorecard', '"true"'))->>'ok' = 'true');
select pg_temp.chk('c: page_open boolean invalid', (public.overseer_rule_set('page_open.scorecard', 'true'))->>'code' = 'invalid_value');
select pg_temp.chk('c: page_open "yes" invalid', (public.overseer_rule_set('page_open.verify', '"yes"'))->>'code' = 'invalid_value');
select pg_temp.chk('c: page_open.visit_guide true string valid', (public.overseer_rule_set('page_open.visit_guide', '"true"'))->>'ok' = 'true');
select pg_temp.chk('c: page_open.visit_guide boolean invalid', (public.overseer_rule_set('page_open.visit_guide', 'true'))->>'code' = 'invalid_value');
select pg_temp.chk('c: visit_grace_minutes 0 valid', (public.overseer_rule_set('visit_grace_minutes', '0'))->>'ok' = 'true');
select pg_temp.chk('c: visit_grace_minutes 7 valid', (public.overseer_rule_set('visit_grace_minutes', '7'))->>'ok' = 'true');
select pg_temp.chk('c: visit_grace_minutes -1 invalid', (public.overseer_rule_set('visit_grace_minutes', '-1'))->>'code' = 'invalid_value');
select pg_temp.chk('c: visit_grace_minutes 2.5 invalid', (public.overseer_rule_set('visit_grace_minutes', '2.5'))->>'code' = 'invalid_value');
select pg_temp.chk('c: visit_grace_minutes string invalid', (public.overseer_rule_set('visit_grace_minutes', '"5"'))->>'code' = 'invalid_value');
select pg_temp.chk('c: late_alert_hour 0 valid', (public.overseer_rule_set('late_alert_hour', '0'))->>'ok' = 'true');
select pg_temp.chk('c: late_alert_hour 23 valid', (public.overseer_rule_set('late_alert_hour', '23'))->>'ok' = 'true');
select pg_temp.chk('c: late_alert_hour 24 invalid', (public.overseer_rule_set('late_alert_hour', '24'))->>'code' = 'invalid_value');
select pg_temp.chk('c: late_alert_hour -1 invalid', (public.overseer_rule_set('late_alert_hour', '-1'))->>'code' = 'invalid_value');
select pg_temp.chk('c: late_alert_hour 9.5 invalid', (public.overseer_rule_set('late_alert_hour', '9.5'))->>'code' = 'invalid_value');
select pg_temp.chk('c: late_alert_hour string invalid', (public.overseer_rule_set('late_alert_hour', '"9"'))->>'code' = 'invalid_value');
select pg_temp.chk('c: rhythm previous valid', (public.overseer_rule_set('rhythm.walkthrough', '{"weekday":1,"holiday_shift":"previous","late1":1,"late2":2}'))->>'ok' = 'true');
select pg_temp.chk('c: rhythm bad shift invalid', (public.overseer_rule_set('rhythm.verify', '{"weekday":4,"holiday_shift":"sideways"}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: rhythm missing shift invalid', (public.overseer_rule_set('rhythm.verify', '{"weekday":4}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: rhythm not object invalid', (public.overseer_rule_set('rhythm.scorecard', '"next"'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands as given valid', (public.overseer_rule_set('item_bands', '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2]}'))->>'ok' = 'true');
select pg_temp.chk('c: bands other valid split', (public.overseer_rule_set('item_bands', '{"met":[9,10],"needs_attention":[4,8],"not_met":[1,3]}'))->>'ok' = 'true');
select pg_temp.chk('c: bands overlap invalid', (public.overseer_rule_set('item_bands', '{"met":[7,10],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands gap invalid', (public.overseer_rule_set('item_bands', '{"met":[8,10],"needs_attention":[4,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands short of 10 invalid', (public.overseer_rule_set('item_bands', '{"met":[8,9],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands past 10 invalid', (public.overseer_rule_set('item_bands', '{"met":[8,11],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands from 0 invalid', (public.overseer_rule_set('item_bands', '{"met":[8,10],"needs_attention":[3,7],"not_met":[0,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands lo>hi invalid', (public.overseer_rule_set('item_bands', '{"met":[10,8],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands fractional invalid', (public.overseer_rule_set('item_bands', '{"met":[8.5,10],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands extra key invalid', (public.overseer_rule_set('item_bands', '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2],"x":[1,1]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands missing key invalid', (public.overseer_rule_set('item_bands', '{"met":[8,10],"needs_attention":[3,7]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands wrong length invalid', (public.overseer_rule_set('item_bands', '{"met":[8,10,10],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value');
select pg_temp.chk('c: bands not object invalid', (public.overseer_rule_set('item_bands', '[1,2,3]'))->>'code' = 'invalid_value');
select pg_temp.chk('c: failed sets changed nothing', (public.overseer_rule_get('item_bands'))->'rules'->'item_bands' = '{"met":[9,10],"needs_attention":[4,8],"not_met":[1,3]}'::jsonb);
do $$ begin perform public.overseer_rule_set(null, '1'); raise notice 'FAIL c: null key ran';
  exception when sqlstate '22023' then raise notice 'PASS c: null key raises 22023'; end $$;
reset role;

-- every unchanged key still exactly as seeded after the failed sets (keys not touched above)
select pg_temp.chk('c: untouched keys unchanged', not exists (
  select 1 from expected e join public.overseer_rule r using (key)
   where r.value is distinct from e.val and e.key not in ('min_reason_chars', 'page_open.scorecard', 'page_open.visit_guide', 'rhythm.walkthrough', 'item_bands', 'visit_grace_minutes', 'late_alert_hour')));

-- rollback file: removes exactly what the migration made
\i :rb
select pg_temp.chk('rollback: table gone', to_regclass('public.overseer_rule') is null);
select pg_temp.chk('rollback: functions gone', not exists (select 1 from pg_proc where proname in ('overseer_rules_public', 'overseer_rule_get', 'overseer_rule_set', 'overseer__rule_value_ok')));
