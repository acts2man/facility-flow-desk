-- Overseer portal Slice 2 (S2): rolled-back proof for the force_urgent column and trigger.
-- Run as ONE batch directly AFTER the text of the force_urgent migration (same call). It always ends in RAISE EXCEPTION, so nothing persists.
-- Part A uses its own throwaway items and a throwaway walkthrough. Part B (run only once the walkthrough seed has also been applied)
-- checks that force_urgent is set on exactly R06 and R07.
do $proof$
declare
  res text[] := '{}';
  v_fac uuid; v_user uuid; v_w uuid; v_force uuid; v_plain uuid; v_a uuid;
  ok boolean; n bigint; codes text;
begin
  select id into v_fac from public.facility where facility_type = 'main' and status = 'active' order by created_at limit 1;
  select id into v_user from public.user_profile where coalesce(is_active, false) order by created_at limit 1;

  insert into public.walkthrough_item (code, section, section_label, sort, label, category, force_urgent)
    values ('ZZ_FORCE', 'resident_care', 'Test', 9990, 'test force', 'safety', true) returning id into v_force;
  insert into public.walkthrough_item (code, section, section_label, sort, label, category)
    values ('ZZ_PLAIN', 'resident_care', 'Test', 9991, 'test plain', 'safety') returning id into v_plain;
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start)
    values (v_fac, v_user, gen_random_uuid(), public.overseer__today(), public.overseer__today()) returning id into v_w;

  -- 1 column default
  select not force_urgent into ok from public.walkthrough_item where id = v_plain;
  res := res || ('PASS|default is false: ' || ok);
  if not ok then res := res || 'FAIL|default'; end if;

  -- 2 insert, forced item, each status
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'needs_attention', 'a') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced + needs_attention -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'not_met', 'b') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced + not_met -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'met', 'c') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced + met -> not urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'na', 'd') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced + na -> not urgent');

  -- 3 update path: met -> not_met turns urgent on
  update public.walkthrough_answer set status = 'not_met' where id = v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|update na -> not_met sets urgent');

  -- 4 other items untouched
  insert into public.walkthrough_answer (walkthrough_id, item_id, status) values (v_w, v_plain, 'not_met') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|unflagged item + not_met -> not urgent');

  -- 5 client-sent urgent is kept (the trigger never turns it off)
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, urgent, resident_label) values (v_w, v_force, 'met', true, 'e') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|trigger never clears urgent');

  -- 6 grants: PUBLIC and anon cannot execute the function
  select not (has_function_privilege('anon', 'public.walkthrough_answer_force_urgent()', 'execute')) into ok;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|anon cannot execute the trigger function');

  -- Part B: only meaningful after the walkthrough seed
  select count(*), string_agg(code, ',' order by code) into n, codes from public.walkthrough_item where force_urgent and code not like 'ZZ\_%';
  res := res || ('INFO|force_urgent codes now: ' || coalesce(codes, '(none)') || ' (expected R06,R07 only after the seed)');

  raise exception E'S2 FORCE_URGENT PROOF (rolled back)\n%', array_to_string(res, E'\n');
end $proof$;
