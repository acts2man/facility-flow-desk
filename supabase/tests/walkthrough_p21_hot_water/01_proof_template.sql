-- P21 hot water urgency: rolled-back proof (template). Do not run this file directly: assemble_live.sh pastes the migration and the
-- rollback file, byte for byte, into the two marked lines, and the result is ONE DO statement, so it is atomic on its own and ends in
-- RAISE EXCEPTION whatever the connection does with transactions. Nothing it does persists.
--
-- What it proves (owner's test, 2026-12-07):
--   (1) P21's hint text and force_urgent changed
--   (2) a Needs attention or Not met answer on P21 gets urgent = true
--   (3) a Met answer does not
--   (4) no other walkthrough_item row changed
-- plus: P21's other columns unchanged, the migration is idempotent, and the rollback file puts the whole table back exactly.
do $proof$
declare
  res text[] := '{}';
  new_text constant text := 'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.';
  old_text constant text := 'Photo of the thermometer display. Above 120: urgent. Below 105: Maintenance task, not urgent. 105 to 120: Met.';
  this_tx bigint := txid_current() % 4294967296;
  b_all text; b_others text; b_rest text; b_then text; b_force boolean; b_codes text; b_count bigint;
  a_all text; a_codes text;
  v_fac uuid; v_user uuid; v_w uuid; v_p21 uuid; v_p22 uuid; v_r06 uuid; v_a uuid;
  ok boolean; n bigint; c text; npass int; nfail int;
begin
  -- ── BEFORE: fingerprints of the table as it stands on live ──────────────────────────────────────────────────────
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)), count(*) into b_all, b_count from public.walkthrough_item i;
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)) into b_others from public.walkthrough_item i where i.code <> 'P21';
  select i.id, md5((to_jsonb(i) - 'then_text' - 'force_urgent')::text), i.then_text, i.force_urgent
    into v_p21, b_rest, b_then, b_force from public.walkthrough_item i where i.code = 'P21';
  select coalesce(string_agg(code, ',' order by code), '') into b_codes from public.walkthrough_item where force_urgent;
  select id into v_p22 from public.walkthrough_item where code = 'P22';
  select id into v_r06 from public.walkthrough_item where code = 'R06';
  res := res || ('INFO|before: ' || b_count || ' items, force_urgent on [' || b_codes || '], P21 force_urgent=' || b_force);
  res := res || (case when b_then = old_text and not b_force then 'PASS' else 'FAIL' end || '|before: P21 is exactly the seed state (old hint text, force_urgent false)');

  -- ── THE MIGRATION, byte for byte ───────────────────────────────────────────────────────────────────────────────
-- @@MIGRATION@@

  -- ── (1) P21 text and flag changed ──────────────────────────────────────────────────────────────────────────────
  select then_text = new_text and then_text is distinct from b_then into ok from public.walkthrough_item where code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(1) P21 then_text is now the new hint text');
  select force_urgent and not b_force into ok from public.walkthrough_item where code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(1) P21 force_urgent false -> true');
  select position('not urgent' in lower(then_text)) = 0 and then_text like '%Above 120 or below 105: urgent.%105 to 120: Met.' into ok from public.walkthrough_item where code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(1) new text says urgent on both sides, says Met for 105 to 120, no "not urgent"');
  select ask_urgent into ok from public.walkthrough_item where code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(1) ask_urgent is still true (the checkbox still shows)');

  -- ── (4) nothing else changed ───────────────────────────────────────────────────────────────────────────────────
  select md5((to_jsonb(i) - 'then_text' - 'force_urgent')::text) = b_rest into ok from public.walkthrough_item i where i.code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(4) every other P21 column unchanged (label, section, sort, category, bucket, check_text, ...)');
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)) = b_others into ok from public.walkthrough_item i where i.code <> 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(4) the other ' || (b_count - 1) || ' walkthrough_item rows are byte-identical (md5 of every column of every row)');
  select count(*) = b_count into ok from public.walkthrough_item;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(4) item count unchanged: ' || b_count);
  select count(*), min(code) into n, c from public.walkthrough_item where xmin::text::bigint = this_tx;
  res := res || (case when n = 1 and c = 'P21' then 'PASS' else 'FAIL' end || '|(4) rows written by the migration: exactly ' || n || ' (' || coalesce(c, 'none') || ')');
  select coalesce(string_agg(code, ',' order by code), '') into a_codes from public.walkthrough_item where force_urgent;
  select a_codes = (select string_agg(x, ',' order by x) from unnest(array_append(string_to_array(b_codes, ','), 'P21'::text)) x) into ok;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(4) force_urgent codes: [' || b_codes || '] -> [' || a_codes || '] (only P21 added)');
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)) into a_all from public.walkthrough_item i;

  -- ── (2) and (3): the real trigger against the real P21 row, on a throwaway walkthrough ─────────────────────────────
  select id into v_fac from public.facility where facility_type = 'main' and status = 'active' order by created_at limit 1;
  select id into v_user from public.user_profile where coalesce(is_active, false) order by created_at limit 1;
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start)
    values (v_fac, v_user, gen_random_uuid(), (now() at time zone 'America/Los_Angeles')::date, (now() at time zone 'America/Los_Angeles')::date)
    returning id into v_w;

  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p21, 'not_met', 'a') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(2) P21 Not met -> urgent = true');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p21, 'needs_attention', 'b') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(2) P21 Needs attention -> urgent = true');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, urgent, resident_label) values (v_w, v_p21, 'not_met', false, 'c') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(2) P21 Not met with the client explicitly sending urgent = false -> still urgent = true');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p21, 'met', 'd') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(3) P21 Met -> urgent = false');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p21, 'na', 'e') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(3) P21 N/A -> urgent = false');
  update public.walkthrough_answer set status = 'not_met' where id = v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|(2) update path: P21 N/A -> Not met turns urgent on');
  -- controls: the change reached nothing else
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p22, 'not_met', 'f') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|control: P22 (ask_urgent, not forced) Not met -> still not urgent');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_r06, 'not_met', 'g') returning id into v_a;
  select urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|control: R06 (already forced) Not met -> still urgent');

  -- ── idempotent: the same migration again changes nothing ───────────────────────────────────────────────────────
-- @@MIGRATION_AGAIN@@
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)) = a_all into ok from public.walkthrough_item i;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|re-running the migration leaves the whole table identical');

  -- ── rollback file: puts the whole table back exactly ───────────────────────────────────────────────────────────
-- @@ROLLBACK@@
  select md5(string_agg(to_jsonb(i)::text, '|' order by i.code)) = b_all into ok from public.walkthrough_item i;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|rollback file: every column of every walkthrough_item row is back to the before fingerprint');
  select then_text = old_text and force_urgent = b_force into ok from public.walkthrough_item where code = 'P21';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|rollback file: P21 has the old hint text and force_urgent = false');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label) values (v_w, v_p21, 'not_met', 'h') returning id into v_a;
  select not urgent into ok from public.walkthrough_answer where id = v_a;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|rollback file: P21 Not met -> not urgent again (original behaviour)');

  select count(*) filter (where r like 'PASS|%'), count(*) filter (where r like 'FAIL|%') into npass, nfail from unnest(res) r;
  raise exception E'P21 HOT WATER PROOF (rolled back, nothing persisted): % PASS, % FAIL\n%', npass, nfail, array_to_string(res, E'\n');
end $proof$;
