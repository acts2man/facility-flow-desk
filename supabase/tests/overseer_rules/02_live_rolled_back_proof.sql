-- Overseer rules: ROLLED-BACK proof for the LIVE database. WRITTEN, NOT RUN. Run only on Troy's "go" for this batch.
-- Run as ONE batch directly AFTER the text of the overseer rules migration (same call). It always ends in RAISE EXCEPTION, so nothing persists.
-- It borrows real login rows, gives them test roles INSIDE the transaction, and acts through the real `authenticated` role.
-- Results come back in the exception text: every line is PASS or FAIL.

create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
create or replace function pg_temp.denied(sql text) returns boolean language plpgsql as $$
begin execute sql; return false; exception when sqlstate '42501' then return true; when others then return false; end $$;

do $proof$
declare
  res text[] := '{}'; ids uuid[]; ems text[]; u_adm uuid; u_ovr uuid; u_lead uuid; u_cg uuid; u_ha uuid; u_out uuid;
  keys text[]; r jsonb;
  pub text[] := array['score_points','item_bands','min_reason_chars','gap_flag_threshold','item_gap_chip_threshold','combine_rule',
                      'carry_reason_min_chars','basis_label_monday','page_open.scorecard','page_open.verify','page_open.report',
                      'page_open.my_reports','page_open.mar_check','page_open.today_rhythm','page_open.visit_guide','visit_grace_minutes'];
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 5) s;
  select id into u_adm from public.user_profile where coalesce(is_active, false) and role = 'admin' order by created_at limit 1;
  update public.user_profile set tab_access = '[]'::jsonb where id = any (ids);
  u_ovr := ids[1]; u_lead := ids[2]; u_cg := ids[3]; u_ha := ids[4]; u_out := ids[5];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'executive_director'), (ems[3], 'caregiver'), (ems[4], 'home_admin'), (ems[5], 'caregiver');

  -- (a) every seed key, exact value
  res := res || case when (select count(*) from public.overseer_rule) >= 29 then 'PASS a: at least 29 rules' else 'FAIL a: rule count' end;
  res := res || case when (select value from public.overseer_rule where key = 'score_points') = '{"met":10,"needs_attention":5,"not_met":1}'::jsonb
                      and (select value from public.overseer_rule where key = 'item_bands') = '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2]}'::jsonb
                      and (select value from public.overseer_rule where key = 'login_link') = '"https://www.sacseniorcarecrm.com"'::jsonb
                      and (select value from public.overseer_rule where key = 'email_test_mode') = 'true'::jsonb
                      and (select value from public.overseer_rule where key = 'email_test_user_id') = 'null'::jsonb
                      and (select value from public.overseer_rule where key = 'rhythm.verify') = '{"weekday":4,"holiday_shift":"previous","late1":1,"late2":2}'::jsonb
                      and (select count(*) from public.overseer_rule where key like 'page_open.%' and value = '"false"'::jsonb) = 7
                 then 'PASS a: spot-checked seed values' else 'FAIL a: seed values (the full 29-key diff is in 01_rules_proof.sql)' end;
  res := res || case when (select value from public.overseer_rule where key = 'walkthrough_late_start_week') = '"2026-12-07"'::jsonb
                      and (select value from public.overseer_rule where key = 'late_flags_start_week') = '"2026-12-14"'::jsonb
                      and (select value from public.overseer_rule where key = 'visit_grace_minutes') = '5'::jsonb
                      and (select value from public.overseer_rule where key = 'late_alert_hour') = '9'::jsonb
                      and (select value from public.overseer_rule where key = 'page_open.visit_guide') = '"false"'::jsonb
                      and (select value->>'day2_scope' from public.overseer_rule where key = 'late_alert') = 'all'
                 then 'PASS a: v1.5 rows and late_alert day2_scope' else 'FAIL a: v1.5 rows' end;
  -- (d) catalogue
  res := res || case when (select relrowsecurity from pg_class where oid = 'public.overseer_rule'::regclass) then 'PASS d: row security on' else 'FAIL d: row security' end;
  res := res || case when not exists (select 1 from information_schema.role_table_grants where table_name = 'overseer_rule' and table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC'))
                 then 'PASS d: no table grant for anon/authenticated/PUBLIC' else 'FAIL d: table grant' end;
  res := res || case when not has_function_privilege('anon', 'public.overseer_rules_public()', 'execute')
                      and not has_function_privilege('anon', 'public.overseer_rule_get(text)', 'execute')
                      and not has_function_privilege('anon', 'public.overseer_rule_set(text,jsonb)', 'execute')
                 then 'PASS d: anon cannot execute the three functions' else 'FAIL d: anon execute' end;

  -- (b) rules_public by seat, (c) get / set
  perform pg_temp.as_user(u_ovr);
  keys := array(select jsonb_object_keys((public.overseer_rules_public())->'rules') order by 1);
  res := res || case when keys = (select array_agg(k order by k) from unnest(pub) k) then 'PASS b: overseer gets exactly the contract keys' else 'FAIL b: overseer keys ' || keys::text end;
  res := res || case when pg_temp.denied('select public.overseer_rule_get()') then 'PASS c: overseer refused overseer_rule_get (42501)' else 'FAIL c: overseer get' end;
  res := res || case when pg_temp.denied($$select public.overseer_rule_set('min_reason_chars','11')$$) then 'PASS c: overseer cannot set' else 'FAIL c: overseer set' end;
  res := res || case when not ((public.overseer_rules_public())->'rules' ?| array['late_alert','late_alert_hour','walkthrough_late_start_week','late_flags_start_week','mar_check_first_week','email_recipient_roles'])
                 then 'PASS b: overseer cannot see the leadership-only rules' else 'FAIL b: overseer sees a leadership-only rule' end;
  reset role;

  perform pg_temp.as_user(u_lead);
  res := res || case when (public.overseer_rules_public())->>'ok' = 'true' then 'PASS b: leadership allowed' else 'FAIL b: leadership' end;
  res := res || case when (select count(*) from jsonb_object_keys((public.overseer_rule_get())->'rules')) >= 29 then 'PASS c: leadership may read all rules' else 'FAIL c: leadership get' end;
  res := res || case when (select count(*) from jsonb_object_keys((public.overseer_rule_get())->'rules')) >= 29
                      and (public.overseer_rule_get('late_alert'))->'rules'->'late_alert'->>'day2_scope' = 'all'
                 then 'PASS c: leadership reads the v1.5 rows' else 'FAIL c: leadership v1.5' end;
  res := res || case when pg_temp.denied($$select public.overseer_rule_set('min_reason_chars','11')$$) then 'PASS c: leadership cannot set' else 'FAIL c: leadership set' end;
  reset role;

  perform pg_temp.as_user(u_cg);
  res := res || case when pg_temp.denied('select public.overseer_rules_public()') then 'PASS b: caregiver 42501' else 'FAIL b: caregiver' end;
  reset role;
  perform pg_temp.as_user(u_ha);
  res := res || case when pg_temp.denied('select public.overseer_rules_public()') then 'PASS b: home admin 42501' else 'FAIL b: home admin' end;
  reset role;
  perform pg_temp.as_user(u_out);
  res := res || case when pg_temp.denied('select public.overseer_rules_public()') then 'PASS b: outsider 42501' else 'FAIL b: outsider' end;
  reset role;

  perform pg_temp.as_user(u_adm);
  res := res || case when (public.overseer_rules_public())->>'ok' = 'true' then 'PASS b: administrator allowed' else 'FAIL b: administrator' end;
  res := res || case when (public.overseer_rule_set('nope', '1'))->>'code' = 'unknown_key' then 'PASS c: unknown_key' else 'FAIL c: unknown_key' end;
  res := res || case when (public.overseer_rule_set('page_open.scorecard', 'true'))->>'code' = 'invalid_value' then 'PASS c: invalid_value' else 'FAIL c: invalid_value' end;
  res := res || case when (public.overseer_rule_set('item_bands', '{"met":[7,10],"needs_attention":[3,7],"not_met":[1,2]}'))->>'code' = 'invalid_value' then 'PASS c: overlapping bands refused' else 'FAIL c: bands' end;
  res := res || case when (public.overseer_rule_set('min_reason_chars', '12'))->>'ok' = 'true' then 'PASS c: administrator set works' else 'FAIL c: set' end;
  res := res || case when (public.overseer_rule_set('visit_grace_minutes', '-1'))->>'code' = 'invalid_value' then 'PASS c: visit_grace_minutes -1 refused' else 'FAIL c: grace' end;
  res := res || case when (public.overseer_rule_set('late_alert_hour', '24'))->>'code' = 'invalid_value' then 'PASS c: late_alert_hour 24 refused' else 'FAIL c: hour' end;
  res := res || case when (public.overseer_rule_set('late_alert_hour', '10'))->>'ok' = 'true' and (public.overseer_rule_set('visit_grace_minutes', '7'))->>'ok' = 'true' then 'PASS c: new numeric rules can be set' else 'FAIL c: numeric set' end;
  reset role;

  raise exception E'OVERSEER RULES PROOF (rolled back)\n%', array_to_string(res, E'\n');
end $proof$;
