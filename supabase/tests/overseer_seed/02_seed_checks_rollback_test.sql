-- Overseer portal Slice 2 (S2): count and flag checks for the two seeds.
-- Run as ONE batch directly AFTER the text of the force_urgent migration, the walkthrough seed, the P21 hot water migration and the scorecard seed (same call).
-- It always ends in RAISE EXCEPTION, so nothing persists. It writes only a throwaway walkthrough and its answers.
do $proof$
declare
  res text[] := '{}';
  v_fac uuid; v_user uuid; v_w uuid; v_a uuid; ok boolean; s text; v_force uuid; v_plain uuid; n bigint;
begin
  -- check(name, condition)
  -- 1 counts
  select count(*) = 64 into ok from public.walkthrough_item;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|walkthrough_item rows = 64 (63 + P39): ' || (select count(*) from public.walkthrough_item));
  select count(*) = 63 into ok from public.walkthrough_item where code <> 'P39';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|63 rows without P39');
  select count(*) filter (where bucket = 'health_safety') = 22 and count(*) filter (where bucket = 'licensing_compliance') = 32
         and count(*) filter (where bucket = 'other') = 9 and count(*) filter (where bucket is null) = 0 into ok
    from public.walkthrough_item where code <> 'P39';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|buckets 22 / 32 / 9, none null (without P39)');
  select bucket = 'other' into ok from public.walkthrough_item where code = 'P39';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P39 bucket other');
  select count(*) = 21 into ok from public.walkthrough_item where ask_urgent;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|ask_urgent on exactly 21');
  select not ask_urgent into ok from public.walkthrough_item where code = 'P39';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|ask_urgent off for P39');
  -- 2 exact flag sets
  select coalesce(string_agg(code, ',' order by code), '') = 'F01,F02,R01,R02,R03,R04,R06' into ok from public.walkthrough_item where per_resident;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|per_resident exactly F01,F02,R01,R02,R03,R04,R06');
  -- P21 (hot water) joins R06 and R07 through the P21 hot water migration (urgent above 120 or below 105); the seed itself leaves it false.
  select coalesce(string_agg(code, ',' order by code), '') = 'P21,R06,R07' into ok from public.walkthrough_item where force_urgent;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|force_urgent exactly P21,R06,R07');
  select coalesce(string_agg(code, ',' order by code), '') = 'P20,P22,P30,P31,P37' into ok from public.walkthrough_item where find_it_first;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|find_it_first exactly P20,P22,P30,P31,P37');
  select count(*) = 0 into ok from public.walkthrough_item where category = 'medications';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|no medications category');
  select count(*) = 0 into ok from public.walkthrough_item where code in ('F03', 'P15', 'P16');
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|F03, P15, P16 absent');
  select count(*) = 1 into ok from public.walkthrough_item where code = 'P40';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P40 present');
  select count(*) = 0 into ok from public.walkthrough_item where photo_requirement <> 'optional' or not active;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|every item optional photo and active');
  -- 3 wording spot checks
  select right(check_text, 30) = 'Use the employee''s first name.' into ok from public.walkthrough_item where code = 'F02';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|F02 check text ends "Use the employee''s first name."');
  select label like '%the staff on duty that day plus 2 random others%' and label like '%LIC 308 (designated responsible person)' into ok from public.walkthrough_item where code = 'F02';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|F02 label: staff on duty that day plus 2 random others, lists LIC 308');
  select label like '%PUB 325' and label not like '%PUB 335%' and label not like '%up to 6%' into ok from public.walkthrough_item where code = 'F01';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|F01 label ends PUB 325, no "up to 6"');
  select check_text like '%40 degrees F or lower%' into ok from public.walkthrough_item where code = 'P22';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P22 fridge 40 F');
  select count(*) = 17 into ok from public.walkthrough_item where code in ('P01','P02','P03','P05','P06','P07','P12','P18','P19','P29','P30','P33','P38','P32','P40','C05','R03')
     and check_text !~ '(Rule:|House standard|Unchecked)';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|the 17 blanked items carry no citation text');
  select count(*) = 0 into ok from public.walkthrough_item where check_text ~ 'to be (confirmed|checked)';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|no "to be confirmed / checked" text anywhere');
  -- 4 scorecard (only when the S3a tables are in the batch: batch A has none, batch B has them)
  if to_regclass('public.scorecard_item') is null then
    res := res || 'SKIP|scorecard checks: S3a tables not in this batch'::text;
  else
  select count(*) = 21 into ok from public.scorecard_item;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|scorecard_item = 21: ' || (select count(*) from public.scorecard_item));
  select count(*) filter (where scorecard = 'resident') = 7 and count(*) filter (where scorecard = 'facility') = 6 and count(*) filter (where scorecard = 'staff') = 8 into ok from public.scorecard_item;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|7 resident + 6 facility + 8 staff');
  select count(*) = 26 into ok from public.scorecard_item_source;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|scorecard_item_source = 26 (25 + FAC-1 to P39): ' || (select count(*) from public.scorecard_item_source));
  select count(*) = 1 into ok from public.scorecard_item_source where scorecard_item_code = 'FAC-1' and walkthrough_item_code = 'P39';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|FAC-1 -> P39 link');
  select coalesce(string_agg(code, ',' order by code), '') = 'STF-3' into ok from public.scorecard_item where starts_na;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|starts_na only STF-3');
  select coalesce(string_agg(code, ',' order by code), '') = 'FAC-6,RES-7,STF-8' into ok from public.scorecard_item where kind = 'rating_only';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|rating_only exactly RES-7, FAC-6, STF-8');
  select count(*) = 0 into ok from public.scorecard_item_source where scorecard_item_code in ('RES-7', 'FAC-6', 'STF-8', 'STF-4');
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|rating-only items and STF-4 have no source');
  select count(*) = 0 into ok from public.scorecard_item_source s left join public.walkthrough_item w on w.code = s.walkthrough_item_code where w.id is null;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|every mapped walkthrough code exists');
  select count(*) = 0 into ok from public.scorecard_item where not active;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|every scorecard item active');

  end if;

  -- 5 the trigger against the REAL seed rows
  select id into v_fac from public.facility order by 1 limit 1;
  select id into v_user from public.user_profile order by 1 limit 1;
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start)
    values (v_fac, v_user, gen_random_uuid(), (now() at time zone 'America/Los_Angeles')::date, (now() at time zone 'America/Los_Angeles')::date) returning id into v_w;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label)
    select v_w, id, 'needs_attention', 'x' from public.walkthrough_item where code = 'R06' returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|R06 needs_attention -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label)
    select v_w, id, 'not_met', 'y' from public.walkthrough_item where code = 'R07' returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|R07 not_met -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label)
    select v_w, id, 'met', 'z' from public.walkthrough_item where code = 'R06' returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|R06 met -> not urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status)
    select v_w, id, 'not_met' from public.walkthrough_item where code = 'P21' returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P21 (hot water, forced by the P21 migration) not_met -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status)
    select v_w, id, 'met' from public.walkthrough_item where code = 'P21' returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P21 met -> not urgent');
  -- control: an item that asks "urgent?" but is not forced still stays not urgent
  insert into public.walkthrough_answer (walkthrough_id, item_id, status)
    select v_w, id, 'not_met' from public.walkthrough_item where code = 'P22' returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|P22 (ask_urgent, not forced) not_met -> not urgent');


  -- 6 guards: no user trigger on the three item tables (live read-only found none; this repeats it inside the batch)
  select count(*) into n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relname in ('walkthrough_item', 'scorecard_item', 'scorecard_item_source') and not t.tgisinternal;
  res := res || (case when n = 0 then 'PASS' else 'FAIL' end || '|no user trigger on walkthrough_item, scorecard_item, scorecard_item_source: ' || n);

  -- 7 the force_urgent trigger again, on throwaway items (same behaviours as 01_force_urgent_rollback_test.sql)
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, force_urgent) values ('ZZ_FORCE', 'resident_care', 'Test', 9990, 'test force', 'safety', true) returning id into v_force;
  insert into public.walkthrough_item (code, section, section_label, sort, label, category) values ('ZZ_PLAIN', 'resident_care', 'Test', 9991, 'test plain', 'safety') returning id into v_plain;
  select not force_urgent into ok from public.walkthrough_item where id = v_plain;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|force_urgent defaults to false');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'needs_attention', 'a') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced item + needs_attention -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'not_met', 'b') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced item + not_met -> urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_force, 'na', 'd') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|forced item + na -> not urgent');
  update public.walkthrough_answer set status = 'not_met' where id = v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|update na -> not_met sets urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status) values (v_w, v_plain, 'not_met') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|unflagged item + not_met -> not urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, urgent, resident_label) values (v_w, v_force, 'met', true, 'e') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|the trigger never clears urgent');
  select not has_function_privilege('anon', 'public.walkthrough_answer_force_urgent()', 'execute') into ok;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|anon cannot execute the trigger function');

  raise exception E'S2 SEED CHECKS (rolled back)\n%', array_to_string(res, E'\n');
end $proof$;
