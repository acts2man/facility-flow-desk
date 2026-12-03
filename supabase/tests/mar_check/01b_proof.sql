-- MAR check proof, part B. Runs directly AFTER the migration text, in the same batch. It always ends in RAISE EXCEPTION, so nothing persists.
-- It borrows real login rows, gives them test roles INSIDE the transaction, and acts through the real `authenticated` / `anon` roles.
-- The report is the text of the final exception: one line per check, then "RESULT: n PASS, m FAIL".
create temp table mc_res (n serial primary key, ok boolean, name text, detail text);
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void language sql as
  $$ insert into mc_res (ok, name, detail) values (coalesce(p_ok, false), p_name, p_detail) $$;
create or replace function pg_temp.callas(p_uid uuid, p_role text, p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into r;
  exception when others then
    reset role;
    return jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  reset role;
  return coalesce(r, '{}'::jsonb);
end $$;
create or replace function pg_temp.dml(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql; get diagnostics n = row_count;
  exception when others then
    reset role;
    return jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  reset role;
  return jsonb_build_object('rows', n);
end $$;

create or replace function pg_temp.newcheck(p_uid uuid, p_fac uuid, p_mon date) returns uuid language plpgsql as $$
declare r jsonb;
begin
  if p_fac is not null then
    update public.mar_check set status = 'cancelled' where overseer_id = p_uid and facility_id = p_fac and week_start = p_mon and status <> 'cancelled';
  end if;
  r := pg_temp.callas(p_uid, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', p_fac, p_mon, gen_random_uuid()));
  return (r->'mar_check'->>'id')::uuid;
end $$;
create or replace function pg_temp.sv(p_uid uuid, p_check uuid, p_json jsonb) returns jsonb language sql as
  $$ select pg_temp.callas(p_uid, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', p_check, p_json::text)) $$;
create or replace function pg_temp.sm(p_uid uuid, p_check uuid) returns jsonb language sql as
  $$ select pg_temp.callas(p_uid, 'authenticated', format('select public.mar_check_submit(%L)', p_check)) $$;
create or replace function pg_temp.ans(p_res uuid, p_status text, p_issues jsonb default null) returns jsonb language sql as
  $$ select case when p_issues is null then jsonb_build_object('resident_id', p_res, 'status', p_status)
                 else jsonb_build_object('resident_id', p_res, 'status', p_status, 'issues', p_issues) end $$;
create or replace function pg_temp.iss(p_code text, p_med text default null, p_days int default null) returns jsonb language sql as
  $$ select jsonb_strip_nulls(jsonb_build_object('item_code', p_code, 'medication_name', p_med, 'days', p_days)) $$;

do $proof$
declare
  ids uuid[]; ems text[]; u_a uuid; u_b uuid; u_lead uuid; u_comp uuid; u_hadm uuid; u_cg uuid; u_none uuid;
  f1 uuid; f2 uuid; mon date; today date; thu date;
  k1 uuid := gen_random_uuid(); kb uuid := gen_random_uuid(); kp uuid := gen_random_uuid();
  r jsonb; c1 uuid; cb uuid; cp uuid; n0 bigint; s text; fn text; tid uuid; wd int; v_u uuid; n1 bigint; d int; ca uuid; ans uuid; t0 record; ra uuid; rb uuid; rc uuid; rd uuid; re_ uuid; rm1 uuid; rm2 uuid; bd uuid; pa uuid := '00000000-0000-4000-8000-0000000000a1'; pb uuid := '00000000-0000-4000-8000-0000000000a2'; pc uuid := '00000000-0000-4000-8000-0000000000a3'; rows_json text; v_pay_p text; v_pay_r text; rx uuid; ry uuid; bx uuid; v_cnt int;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at, id limit 7) s;
  u_a := ids[1]; u_b := ids[2]; u_lead := ids[3]; u_comp := ids[4]; u_hadm := ids[5]; u_cg := ids[6]; u_none := ids[7];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'executive_director'), (ems[4], 'compliance_manager'),
    (ems[5], 'home_admin'), (ems[6], 'caregiver');
  -- two throw-away homes made inside this transaction (the real homes hold real residents, which would change every roster count)
  insert into public.facility (name, llc_id, home_number, facility_type, status)
    select '#9901 MAR proof home one', (select llc_id from public.facility limit 1), '9901', 'main', 'active' returning id into f1;
  insert into public.facility (name, llc_id, home_number, facility_type, status)
    select '#9902 MAR proof home two', (select llc_id from public.facility where id <> f1 limit 1), '9902', 'main', 'active' returning id into f2;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (u_a, ems[1], f1), (u_b, ems[2], f2);
  insert into public.overseer_practice_access (user_id) values (u_a) on conflict do nothing;
  -- residents: two active in home 1, one active in home 2, one discharged and one soft-deleted in home 1
  insert into public.room (facility_id, room_number) values (f1, 'MAR-T') returning id into rm1;
  insert into public.room (facility_id, room_number) values (f2, 'MAR-T') returning id into rm2;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Alder', 'Vellacott', date '1930-02-11', 'mar-proof-Alder', 'active') returning id into ra;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Birch', 'Mantooth', date '1932-07-23', 'mar-proof-Birch', 'active') returning id into rb;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Cedar', 'Okonjo', date '1934-11-05', 'mar-proof-Cedar', 'active') returning id into rc;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Dogwood', 'Pellerin', date '1936-04-19', 'mar-proof-Dogwood', 'discharged') returning id into rd;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status, is_soft_deleted) values ('Elm', 'Xanthos', date '1938-09-28', 'mar-proof-Elm', 'active', true) returning id into re_;
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bd; insert into public.assignment (resident_id, bed_id, start_date, status) values (ra, bd, current_date, 'active');
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bd; insert into public.assignment (resident_id, bed_id, start_date, status) values (rb, bd, current_date, 'active');
  insert into public.bed (room_id, bed_label) values (rm2, 'MAR-T') returning id into bd; insert into public.assignment (resident_id, bed_id, start_date, status) values (rc, bd, current_date, 'active');
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bd; insert into public.assignment (resident_id, bed_id, start_date, status) values (rd, bd, current_date, 'active');
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bd; insert into public.assignment (resident_id, bed_id, start_date, status) values (re_, bd, current_date, 'active');
  today := public.overseer__today(); mon := public.overseer__week_start(today); thu := public.overseer__thursday(mon);
  wd := extract(isodow from today)::int;
  -- rules for this proof (inside the transaction only): the window opens Monday, the first check week is two weeks ago
  insert into public.overseer_rule (key, value) values ('rhythm.mar_check', jsonb_build_object('weekday', 3, 'window_start_weekday', 1, 'holiday_shift', 'next', 'late1', 1, 'late2', 2))
    on conflict (key) do update set value = excluded.value;
  insert into public.overseer_rule (key, value) values ('mar_check_first_week', to_jsonb((mon - 14)::text))
    on conflict (key) do update set value = excluded.value;
  perform pg_temp.chk('setup: today ' || today || ', this Monday ' || mon || ', Thursday due date ' || thu, f1 is not null and f2 is not null and f1 <> f2 and u_none is not null);

  -- the 11 checks, exact
  select string_agg(question_text, ' | ' order by sort) into s from public.mar_check_item;
  perform pg_temp.chk('11 checks seeded exactly as written', s = 'What is on site matches the medication list | The quantity left matches the dosage that should remain | Nothing is expired | Old prescriptions are disposed of | Days of supply left | MAR is signed and live | PRN log is filled out completely | Refrigerated meds are locked properly | Medication list is updated, including OTC | Equipment orders are on file (bed, wheelchair, walker, etc.) | Centrally stored record (LIC 622) is filled out correctly, with start dates', s);
  perform pg_temp.chk('exactly 11 checks, and only check 5 is a number', (select count(*) from public.mar_check_item) = 11 and (select array_agg(code) from public.mar_check_item where answer_kind = 'days') = array['MAR5']);
  r := pg_temp.callas(u_a, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to overseer: ok, 11 items, in order', (r->>'ok')::boolean and jsonb_array_length(r->'items') = 11 and r->'items'->0->>'code' = 'MAR1' and r->'items'->10->>'code' = 'MAR11'
    and r->'items'->4->>'answer_kind' = 'days' and r->'items'->0->>'answer_kind' = 'choice', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to leadership: ok', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_cg, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to caregiver: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to home admin: 42501', r->>'err' = '42501', r::text);
  v_pay_p := jsonb_build_array(pg_temp.ans(pa, 'met'))::text;
  v_pay_r := jsonb_build_array(pg_temp.ans(ra, 'met'))::text;

  -- (a) access grid
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, k1));
  c1 := (r->'mar_check'->>'id')::uuid;
  perform pg_temp.chk('overseer A starts a check on her own home', (r->>'ok')::boolean and c1 is not null and r->'mar_check'->>'status' = 'draft', r::text);
  perform pg_temp.chk('due_date on the check = overseer__thursday(week)', (r->'mar_check'->>'due_date')::date = thu, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, k1));
  perform pg_temp.chk('same request key returns the same check', (r->'mar_check'->>'id')::uuid = c1, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('a second key for the same home and week returns the first', (r->'mar_check'->>'id')::uuid = c1, r::text);
  perform pg_temp.chk('only one live row for that home and week', (select count(*) from public.mar_check where facility_id = f1 and week_start = mon) = 1);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f2, mon, gen_random_uuid()));
  perform pg_temp.chk('overseer A on home B: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('overseer B on home A: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f2, mon, k1));
  perform pg_temp.chk('a request key reused for another home is refused, never returns another home''s check', r->>'err' = '42501', r::text);
  foreach s in array array['lead', 'comp', 'hadm', 'cg', 'none'] loop
    v_u := case s when 'lead' then u_lead when 'comp' then u_comp when 'hadm' then u_hadm when 'cg' then u_cg else u_none end;
    r := pg_temp.callas(v_u, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
    perform pg_temp.chk('start refused for ' || s || ': 42501', r->>'err' = '42501', r::text);
  end loop;
  r := pg_temp.callas(null, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('signed in with no identity: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(null, 'anon', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('anon calling start: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(null, 'anon', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('anon calling get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('leadership reads A''s check', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_comp, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('Team Lead reads A''s check', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
  perform pg_temp.chk('leadership save: 42501 (read only)', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('leadership submit: 42501 (read only)', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('overseer B reading A''s check: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
  perform pg_temp.chk('overseer B saving A''s check: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_cg, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('caregiver get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('home admin get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
  perform pg_temp.chk('home admin save: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_cg, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('caregiver submit: 42501', r->>'err' = '42501', r::text);

  -- the resident picker
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_home_residents(%L)', f1));
  perform pg_temp.chk('picker: her own home lists its two active residents, by name, and nobody else', (r->>'ok')::boolean and jsonb_array_length(r->'residents') = 2
    and r->'residents'->0->>'name' = 'Alder Vellacott' and r->'residents'->1->>'name' = 'Birch Mantooth' and not (r::text like '%Cedar%') and not (r::text like '%Dogwood%') and not (r::text like '%Elm%'), r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_home_residents(%L)', f2));
  perform pg_temp.chk('picker: another overseer''s home: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_home_residents(%L)', f1));
  perform pg_temp.chk('picker: overseer B on home 1: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_home_residents(%L)', f1));
  perform pg_temp.chk('picker: leadership is not an overseer: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_cg, 'authenticated', format('select public.mar_check_home_residents(%L)', f1));
  perform pg_temp.chk('picker: caregiver: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(null, 'anon', format('select public.mar_check_home_residents(%L)', f1));
  perform pg_temp.chk('picker: anon: refused', r->>'err' is not null, r::text);
  r := pg_temp.callas(u_a, 'authenticated', 'select public.mar_check_home_residents(NULL)');
  perform pg_temp.chk('picker: Practice lists the three samples only', (r->>'ok')::boolean and (r->>'practice')::boolean and jsonb_array_length(r->'residents') = 3 and not (r::text like '%Alder%'), r::text);
  r := pg_temp.callas(u_b, 'authenticated', 'select public.mar_check_home_residents(NULL)');
  perform pg_temp.chk('picker: Practice without practice access: 42501', r->>'err' = '42501', r::text);

  -- (b) the roster snapshot, resident answers, problems, submit rules
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('roster snapshot: the home''s two active residents, by name, nobody else, none answered',
    jsonb_array_length(r->'residents') = 2 and r->'residents'->0->>'resident_name' = 'Alder Vellacott' and r->'residents'->1->>'resident_name' = 'Birch Mantooth'
    and not (r::text like '%Cedar%') and not (r::text like '%Dogwood%') and not (r::text like '%Elm%')
    and (select bool_and(x->>'status' is null and not (x->>'left')::boolean) from jsonb_array_elements(r->'residents') x), r::text);
  r := pg_temp.sm(u_a, c1);
  perform pg_temp.chk('submit with nobody answered: answer_missing, names both residents', r->>'code' = 'answer_missing' and jsonb_array_length(r->'missing_residents') = 2 and (r->>'ok')::boolean is false, r::text);
  r := pg_temp.sv(u_a, c1, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('save one resident Yes', (r->>'ok')::boolean and (r->>'saved')::int = 1, r::text);
  r := pg_temp.sm(u_a, c1);
  perform pg_temp.chk('submit with one resident unanswered: answer_missing names exactly that resident', r->>'code' = 'answer_missing' and r->'missing_residents' = jsonb_build_array(rb), r::text);
  r := pg_temp.sv(u_a, c1, jsonb_build_array(pg_temp.ans(rb, 'needs_attention')));
  perform pg_temp.chk('a draft may hold Needs attention with no problem yet', (r->>'ok')::boolean, r::text);
  r := pg_temp.sm(u_a, c1);
  perform pg_temp.chk('submit: Needs attention with no problem is refused (no blank task), names that resident', r->>'code' = 'answer_missing' and r->'missing_issues' = jsonb_build_array(rb)
    and r->>'error' = 'Tick at least one problem for each resident marked Needs attention or No.', r::text);
  perform pg_temp.chk('a refused submit made no task and left the check a draft', (select count(*) from public.task where task_type = 'mar_check_item') = 0 and (select status from public.mar_check where id = c1) = 'draft');

  -- bad payloads are refused and nothing is written
  foreach s in array array[
      'RC|needs_attention|[{"item_code":"MAR3"}]',
      'RD|needs_attention|[{"item_code":"MAR3"}]',
      'RE|needs_attention|[{"item_code":"MAR3"}]',
      'PA|needs_attention|[{"item_code":"MAR3"}]',
      'RA|met|[{"item_code":"MAR3"}]',
      'RA|needs_attention|[{"item_code":"MAR99"}]',
      'RA|needs_attention|[{"item_code":"MAR3","medication_name":"Med"}]',
      'RA|needs_attention|[{"item_code":"MAR3"},{"item_code":"MAR3"}]',
      'RA|needs_attention|[{"item_code":"MAR5","days":10}]',
      'RA|needs_attention|[{"item_code":"MAR5","medication_name":"   ","days":10}]',
      'RA|needs_attention|[{"item_code":"MAR5","medication_name":"MED101","days":10}]',
      'RA|needs_attention|[{"item_code":"MAR5","medication_name":"Med","days":10},{"item_code":"MAR5","medication_name":" med ","days":9}]',
      'RA|needs_attention|[{"item_code":"MAR3","note":"NOTE301"}]',
      'RA|needs_attention|"not a list"',
      'RA|needs_attention|["text"]'] loop
    rows_json := replace(replace(replace(replace(replace(replace(replace(split_part(s, '|', 3), 'MED101', repeat('m', 101)), 'NOTE301', repeat('x', 301)), 'RA', ra::text), 'RC', rc::text), 'RD', rd::text), 'RE', re_::text), 'PA', pa::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1,
      '[{"resident_id":"' || replace(replace(replace(replace(replace(split_part(s, '|', 1), 'RA', ra::text), 'RC', rc::text), 'RD', rd::text), 'RE', re_::text), 'PA', pa::text)
      || '","status":"' || split_part(s, '|', 2) || '","issues":' || rows_json || '}]'));
    perform pg_temp.chk('bad problem refused, nothing written: ' || left(s, 70), r->>'code' in ('invalid_value', 'unknown_item') or r->>'err' = '22023',
      r::text || ' issues=' || (select count(*) from public.mar_check_issue where mar_check_id = c1));
  end loop;
  perform pg_temp.chk('none of those wrote a problem', (select count(*) from public.mar_check_issue where mar_check_id = c1) = 0);
  foreach s in array array['', 'null', '"abc"', '12.5', '"12.5"', '-1', '"-1"', '"1e3"', '3651', '"12 days"', 'true', '[]', '{}'] loop
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1,
      '[{"resident_id":"' || ra || '","status":"needs_attention","issues":[{"item_code":"MAR5","medication_name":"Med","days":' || case when s = '' then 'null' else s end || '}]}]'));
    perform pg_temp.chk('days = ' || coalesce(nullif(s, ''), 'blank') || ': refused with the plain sentence, nothing written', r->>'code' = 'invalid_value' and r->>'error' = 'Enter a whole number of days, 0 or more.'
      and (select count(*) from public.mar_check_issue where mar_check_id = c1) = 0, r::text);
  end loop;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1,
    '[{"resident_id":"' || ra || '","status":"needs_attention","issues":[{"item_code":"MAR5","medication_name":"Med"}]}]'));
  perform pg_temp.chk('days missing altogether: refused', r->>'code' = 'invalid_value' and r->>'error' = 'Enter a whole number of days, 0 or more.', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"resident_id":"' || ra || '","status":"na"}]'));
  perform pg_temp.chk('a status that is not Yes / Needs attention / No: status_not_allowed', r->>'code' = 'status_not_allowed', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"status":"met"}]'));
  perform pg_temp.chk('no resident id: refused', r->>'code' = 'invalid_value', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"resident_id":"not-a-uuid","status":"met"}]'));
  perform pg_temp.chk('a resident id that is not an id: refused', r->>'code' = 'invalid_value', r::text);

  -- good answers: names are stamped by the database; every ticked problem is one issue
  r := pg_temp.sv(u_a, c1, jsonb_build_array(
    jsonb_build_object('resident_id', ra, 'resident_name', 'Forged Name', 'status', 'needs_attention', 'note', 'a note about Alder',
      'issues', jsonb_build_array(pg_temp.iss('MAR2'), pg_temp.iss('MAR3'), pg_temp.iss('MAR5', 'Med Alpha', 10), pg_temp.iss('MAR5', 'Med Beta', 12))),
    pg_temp.ans(rb, 'not_met', jsonb_build_array(pg_temp.iss('MAR6')))));
  perform pg_temp.chk('save two residents with problems', (r->>'ok')::boolean and (r->>'saved')::int = 2, r::text);
  perform pg_temp.chk('five problems stored; a forged resident name was ignored',
    (select count(*) from public.mar_check_issue where mar_check_id = c1) = 5 and not exists (select 1 from public.mar_check_resident where resident_name = 'Forged Name'));
  perform pg_temp.chk('Alder: Needs attention (10 and 12 days are not urgent); Birch: No',
    (select status from public.mar_check_resident where mar_check_id = c1 and resident_id = ra) = 'needs_attention'
    and (select status from public.mar_check_resident where mar_check_id = c1 and resident_id = rb) = 'not_met');
  perform pg_temp.chk('tick problems inherit the resident answer; supply problems take their status from the number',
    (select bool_and(status = 'needs_attention') from public.mar_check_issue where mar_check_id = c1 and resident_id = ra)
    and (select status = 'not_met' from public.mar_check_issue where mar_check_id = c1 and resident_id = rb));
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('get returns each resident with their problems', (select jsonb_array_length(x->'issues') = 4 from jsonb_array_elements(r->'residents') x where x->>'resident_name' = 'Alder Vellacott'), r::text);

  r := pg_temp.sm(u_a, c1);
  perform pg_temp.chk('submit: ok, 5 tasks (one per problem), no urgent alert', (r->>'ok')::boolean and (r->>'tasks_created')::int = 5 and (r->>'already_submitted')::boolean is false and (r->>'urgent_alerts')::int = 0 and (r->>'urgent_issues')::int = 0, r::text);
  perform pg_temp.chk('every problem points at its own task',
    (select count(*) from public.mar_check_issue where mar_check_id = c1 and task_id is not null) = 5 and (select count(*) from public.task where task_type = 'mar_check_item') = 5);
  perform pg_temp.chk('EVERY task is due TODAY (Pacific, the day of the check), assigned to the overseer, source auto, pending, home set, normal priority',
    (select count(*) from public.task where task_type = 'mar_check_item' and assigned_to = u_a and due_date = today and source = 'auto' and status = 'pending' and facility_id = f1 and priority = 'normal') = 5);
  perform pg_temp.chk('no task is due on the Thursday (unless today is the Thursday)',
    (select count(*) from public.task where task_type = 'mar_check_item' and due_date <> today) = 0 and (today = thu or (select count(*) from public.task where task_type = 'mar_check_item' and due_date = thu) = 0));
  perform pg_temp.chk('two low-supply medications for one resident = two tasks (one each), each naming its own medication and days',
    (select count(*) from public.task where task_type = 'mar_check_item' and description like '%Resident: Alder Vellacott%' and description like '%Check: Days of supply left%') = 2
    and exists (select 1 from public.task where description like '%Medication: Med Alpha%' and description like '%10 days of supply left%')
    and exists (select 1 from public.task where description like '%Medication: Med Beta%' and description like '%12 days of supply left%'));
  perform pg_temp.chk('the task names the resident and the problem; only supply names a medication',
    exists (select 1 from public.task where description like '%Resident: Alder Vellacott%' and description like '%Check: Nothing is expired%' and description not like '%Medication:%')
    and exists (select 1 from public.task where description like '%Resident: Birch Mantooth%' and description like '%Check: MAR is signed and live%' and description like '%Answer: No%')
    and (select bool_and(description like 'Category: Medications%') from public.task where task_type = 'mar_check_item'));
  perform pg_temp.chk('NO NAME in a task title, acceptance criteria or event (what the reminder emails are built from)',
    not exists (select 1 from public.task t where t.task_type = 'mar_check_item' and (t.title ~* '(alder|birch|test|med (alpha|beta))' or coalesce(t.acceptance_criteria, '') ~* '(alder|birch|med (alpha|beta))'))
    and not exists (select 1 from public.task_event e join public.task t on t.id = e.task_id where t.task_type = 'mar_check_item' and e.detail ~* '(alder|birch|med (alpha|beta))')
    and (select bool_and(title like 'MAR check: %') from public.task where task_type = 'mar_check_item'));
  perform pg_temp.chk('one created event per task', (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.task_type = 'mar_check_item' and e.event = 'created') = 5);
  perform pg_temp.chk('no alert when nothing is urgent', (select count(*) from public.system_alert where alert_type = 'mar_check_urgent') = 0);
  r := pg_temp.sm(u_a, c1);
  perform pg_temp.chk('second submit: ok, already_submitted, no new task', (r->>'ok')::boolean and (r->>'already_submitted')::boolean and (r->>'tasks_created')::int = 0
    and (select count(*) from public.task where task_type = 'mar_check_item') = 5, r::text);
  r := pg_temp.sv(u_a, c1, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('save after submit: already_submitted', r->>'code' = 'already_submitted', r::text);
  perform pg_temp.chk('the submitted answer was not changed', (select status from public.mar_check_resident where mar_check_id = c1 and resident_id = ra) = 'needs_attention');

  -- a home where everyone is Yes: submit ok, no task, no alert
  cb := pg_temp.newcheck(u_b, f2, mon);
  r := pg_temp.sv(u_b, cb, jsonb_build_array(pg_temp.ans(rc, 'met')));
  r := pg_temp.sm(u_b, cb);
  perform pg_temp.chk('everyone Yes: submit ok, zero tasks, zero alerts', (r->>'ok')::boolean and (r->>'tasks_created')::int = 0 and (r->>'urgent_alerts')::int = 0
    and (select count(*) from public.task where task_type = 'mar_check_item') = 5, r::text);

  -- Practice: sample residents only, no task, no alert
  n0 := (select count(*) from public.task);
  cp := pg_temp.newcheck(u_a, null, mon);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', cp));
  perform pg_temp.chk('practice roster = the three samples', jsonb_array_length(r->'residents') = 3 and not (r::text like '%Alder%'), r::text);
  r := pg_temp.sv(u_a, cp, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('practice: a real resident is refused', r->>'code' = 'invalid_value', r::text);
  r := pg_temp.sv(u_a, cp, jsonb_build_array(pg_temp.ans(pa, 'not_met', jsonb_build_array(pg_temp.iss('MAR1'))),
    pg_temp.ans(pb, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR5', 'Med Y', 3))), pg_temp.ans(pc, 'met')));
  perform pg_temp.chk('practice: sample residents accepted', (r->>'ok')::boolean, r::text);
  n1 := (select count(*) from public.system_alert);
  r := pg_temp.sm(u_a, cp);
  perform pg_temp.chk('practice submit: ok, practice, zero tasks, two problems previewed, zero alerts', (r->>'ok')::boolean and (r->>'practice')::boolean and (r->>'tasks_created')::int = 0
    and jsonb_array_length(r->'tasks') = 2 and (r->>'urgent_alerts')::int = 0, r::text);
  perform pg_temp.chk('practice added no task row and no alert row, even for 3 days of supply', (select count(*) from public.task) = n0 and (select count(*) from public.system_alert) = n1);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_get(%L)', cp));
  perform pg_temp.chk('leadership cannot read a Practice check', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('practice without practice access: 42501', r->>'err' = '42501', r::text);

  -- (c) the task guard
  select t.id::text into fn from public.task t where t.task_type = 'mar_check_item' and t.assigned_to = u_a order by t.title limit 1;
  tid := fn::uuid;
  r := pg_temp.dml(u_cg, format('insert into public.task (task_type, title, assigned_to, status) values (''mar_check_item'', ''x'', %L, ''pending'')', u_cg));
  perform pg_temp.chk('guard: browser insert of a MAR check task refused (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('insert into public.task (task_type, title, assigned_to, status) values (''mar_check_item'', ''x'', %L, ''pending'')', u_a));
  perform pg_temp.chk('guard: even the overseer cannot insert one (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('delete from public.task where id = %L', tid));
  perform pg_temp.chk('guard: browser delete refused (42501)', r->>'err' = '42501', r::text);
  perform pg_temp.chk('guard: the task still exists after the delete attempt', exists (select 1 from public.task where id = tid));
  r := pg_temp.dml(u_a, format('update public.task set due_date = due_date + 1 where id = %L', tid));
  perform pg_temp.chk('guard: assignee cannot move the due date (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('update public.task set assigned_to = %L where id = %L', u_b, tid));
  perform pg_temp.chk('guard: assignee cannot reassign (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('update public.task set title = ''changed'' where id = %L', tid));
  perform pg_temp.chk('guard: assignee cannot rename (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_lead, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: a non-assignee (leadership) cannot change it (42501, or the row is hidden from her and unchanged)',
    (r->>'err' = '42501' or (r->>'rows')::int = 0) and (select status from public.task where id = tid) = 'pending', r::text);
  r := pg_temp.dml(u_cg, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: a caregiver cannot change it (42501, or hidden and unchanged)',
    (r->>'err' = '42501' or (r->>'rows')::int = 0) and (select status from public.task where id = tid) = 'pending', r::text);
  r := pg_temp.dml(u_a, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: the assignee CAN change the status', (r->>'rows')::int = 1 and (select status from public.task where id = tid) = 'submitted', r::text);
  r := pg_temp.dml(u_cg, 'insert into public.task (task_type, title, assigned_to, status) values (''manual'', ''other task'', null, ''pending'')');
  perform pg_temp.chk('guard: another task type is not stopped by this guard (insert)', coalesce(r->>'msg', '') not like 'MAR check tasks%', r::text);
  r := pg_temp.dml(u_cg, 'delete from public.task where task_type = ''manual''');
  perform pg_temp.chk('guard: another task type is not stopped by this guard (delete)', coalesce(r->>'msg', '') not like 'MAR check tasks%', r::text);
  perform pg_temp.chk('Slice 1 guard FUNCTION is identical before and after (md5 of its definition)',
    (select v from mc_before where k = 'guard_fn') = md5(pg_get_functiondef('public.task_walkthrough_item_guard()'::regprocedure)),
    (select v from mc_before where k = 'guard_fn'));
  perform pg_temp.chk('Slice 1 guard TRIGGER is identical before and after',
    (select v from mc_before where k = 'guard_trigger') = (select string_agg(pg_get_triggerdef(t.oid), ' | ' order by t.tgname) from pg_trigger t
       where t.tgrelid = 'public.task'::regclass and t.tgname = 'trg_task_walkthrough_item_guard' and not t.tgisinternal),
    (select v from mc_before where k = 'guard_trigger'));
  perform pg_temp.chk('the only new trigger on task is trg_task_mar_check_item_guard',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal)
      = (select string_agg(x, ',' order by x) from unnest(string_to_array((select v from mc_before where k = 'task_triggers'), ',') || array['trg_task_mar_check_item_guard']) x),
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal));

  -- (d) the window
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon + 1, gen_random_uuid()));
  perform pg_temp.chk('non-Monday week_start: wrong_week', r->>'code' = 'wrong_week', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon - 21, gen_random_uuid()));
  perform pg_temp.chk('week before mar_check_first_week: window_closed (first-week sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The MAR check starts the week of%', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 21, gen_random_uuid()));
  -- Practice is exempt from the first-week rule and the window (owner decision). A real home one line above is still refused.
  perform pg_temp.chk('PRACTICE: a week before mar_check_first_week OPENS (exempt); the same week on a real home was refused just above',
    (r->>'ok')::boolean and (r->'mar_check'->>'is_practice')::boolean and (r->'mar_check'->>'week_start')::date = mon - 21, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 7, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: last week (window over) opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon + 7, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: next week (not open yet) opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 20, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: a non-Monday is still wrong_week', r->>'code' = 'wrong_week', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon - 7, gen_random_uuid()));
  perform pg_temp.chk('last week (after first week, window over): window_closed (closed sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The window for this week%', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon + 7, gen_random_uuid()));
  perform pg_temp.chk('next week (not open yet): window_closed (opens-on sentence)', r->>'code' = 'window_closed' and r->>'error' like 'This week''s MAR check opens on%', r::text);
  perform pg_temp.chk('refused real-home starts created no row', (select count(*) from public.mar_check where not is_practice and week_start in (mon + 7, mon - 7, mon - 21)) = 0);
  -- save after the window closed: move a real draft to last week
  -- A Practice draft moved to last week still saves (exempt); then the REAL home check (reset to a draft in this rolled-back batch) is refused.
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  cp := (r->'mar_check'->>'id')::uuid;
  update public.mar_check set week_start = mon - 7 where id = cp;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cp, v_pay_p));
  perform pg_temp.chk('PRACTICE: save after the window closed is allowed', (r->>'ok')::boolean, r::text);
  update public.mar_check set week_start = mon - 21 where id = cp;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cp, v_pay_p));
  perform pg_temp.chk('PRACTICE: save for a week before the first allowed week is allowed', (r->>'ok')::boolean, r::text);
  select id into c1 from public.mar_check where overseer_id = u_a and facility_id = f1 and week_start = mon and not is_practice and status <> 'cancelled';
  update public.mar_check set status = 'draft', submitted_at = null where id = c1;
  update public.mar_check set week_start = mon - 7 where id = c1;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
  perform pg_temp.chk('save after the window closed: window_closed', r->>'code' = 'window_closed', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('reading is never window-gated', (r->>'ok')::boolean, r::text);
  update public.mar_check set week_start = mon where id = c1;
  -- window_start_weekday: the window opens later in the week
  if wd < 7 then
    update public.overseer_rule set value = jsonb_build_object('weekday', 3, 'window_start_weekday', wd + 1, 'holiday_shift', 'next', 'late1', 1, 'late2', 2) where key = 'rhythm.mar_check';
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
    perform pg_temp.chk('PRACTICE: window opens tomorrow: Practice start is still allowed today', (r->>'ok')::boolean, r::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
    perform pg_temp.chk('window opens tomorrow: real-home start refused today (opens-on sentence)', r->>'code' = 'window_closed' and r->>'error' like 'This week''s MAR check opens on%', r::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
    perform pg_temp.chk('window opens tomorrow: save refused today too', r->>'code' = 'window_closed', r::text);
    update public.overseer_rule set value = jsonb_build_object('weekday', 3, 'window_start_weekday', wd, 'holiday_shift', 'next', 'late1', 1, 'late2', 2) where key = 'rhythm.mar_check';
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
    perform pg_temp.chk('window opens today: save allowed', (r->>'ok')::boolean, r::text);
  else
    perform pg_temp.chk('window-opens-tomorrow case skipped (today is Sunday)', true);
  end if;
  -- the first-week rule sits exactly on this Monday
  update public.overseer_rule set value = to_jsonb(mon::text) where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, v_pay_r));
  perform pg_temp.chk('first week = this Monday: this week is allowed', (r->>'ok')::boolean, r::text);
  update public.overseer_rule set value = to_jsonb((mon + 7)::text) where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: first week = next Monday: Practice for this week still opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('first week = next Monday: this week is refused on a real home (first-week sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The MAR check starts the week of%', r::text);
  delete from public.overseer_rule where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: rule missing: Practice still opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('rule missing: real home refused (fails closed)', r->>'code' = 'window_closed' and r->>'error' = 'The MAR check has not started yet.', r::text);
  -- M2 names start and save only: a complete draft can still be submitted after its window closed
  update public.overseer_rule set value = to_jsonb((mon - 14)::text) where key = 'mar_check_first_week';
  if not exists (select 1 from public.overseer_rule where key = 'mar_check_first_week') then
    insert into public.overseer_rule (key, value) values ('mar_check_first_week', to_jsonb((mon - 14)::text));
  end if;
  update public.mar_check set week_start = mon - 7 where id = c1;
  update public.mar_check_resident set status = 'met' where mar_check_id = c1;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('submit of a complete draft after its window closed is allowed (M2 gates start and save only)', (r->>'ok')::boolean, r::text);

  -- (e2) days of supply: limits in one function; the number rules; same-day tasks; one counts-only alert
  perform pg_temp.chk('the limits live in ONE function: 15 and 7', (select met_at = 15 and urgent_max = 7 from public.overseer__mc_days_limits()));
  perform pg_temp.chk('the status and urgent functions hold no number of their own',
    (select bool_and(p.prosrc !~ '[0-9]') from pg_proc p where p.oid in ('public.overseer__mc_days_status(integer)'::regprocedure, 'public.overseer__mc_days_urgent(integer)'::regprocedure)));
  perform pg_temp.chk('every number from 0 to 40 maps right: 15+ met, 8-14 needs attention, 7 and under not met and urgent',
    not exists (select 1 from generate_series(0, 40) g where public.overseer__mc_days_status(g) is distinct from (case when g >= 15 then 'met' when g >= 8 then 'needs_attention' else 'not_met' end)
                                                         or public.overseer__mc_days_urgent(g) is distinct from (g <= 7)));
  foreach s in array array['0', '" 12 "', '"007"', '3650'] loop
    ca := pg_temp.newcheck(u_a, f1, mon);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
      '[{"resident_id":"' || ra || '","status":"needs_attention","issues":[{"item_code":"MAR5","medication_name":"Med","days":' || s || '}]}]'));
    perform pg_temp.chk('days = ' || s, case when s = '3650' then r->>'code' = 'invalid_value' else (r->>'ok')::boolean end, r::text);
  end loop;

  -- thresholds, end to end on a REAL home
  foreach d in array array[20, 15, 14, 8, 7, 6, 0] loop
    ca := pg_temp.newcheck(u_a, f1, mon);
    if d >= 15 then
      r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR5', 'Med Zeta', d)))));
      perform pg_temp.chk('days ' || d || ' (15 or more): refused as a problem, Met', r->>'code' = 'invalid_value' and r->>'error' = '15 or more days of supply is fine and is not a problem.', r::text);
      r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met'), pg_temp.ans(rb, 'met')));
    else
      r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR5', 'Med Zeta', d))), pg_temp.ans(rb, 'met')));
    end if;
    perform pg_temp.chk('days ' || d || ': saved', (r->>'ok')::boolean, r::text);
    if d < 15 then
      select i.status, i.urgent, i.days_left into t0 from public.mar_check_issue i where i.mar_check_id = ca and i.item_code = 'MAR5';
      perform pg_temp.chk('days ' || d || ' is stored as ' || case when d >= 8 then 'needs_attention' else 'not_met' end || case when d <= 7 then ' and urgent' else ' and not urgent' end,
        t0.status = case when d >= 8 then 'needs_attention' else 'not_met' end and t0.urgent = (d <= 7) and t0.days_left = d);
      perform pg_temp.chk('days ' || d || ': the resident''s answer is the worst result' || case when d <= 7 then ' (7 or fewer forces No, though Needs attention was tapped)' else '' end,
        (select status from public.mar_check_resident where mar_check_id = ca and resident_id = ra) = case when d <= 7 then 'not_met' else 'needs_attention' end);
    end if;
    r := pg_temp.sm(u_a, ca);
    perform pg_temp.chk('days ' || d || ': submit ok', (r->>'ok')::boolean, r::text);
    if d >= 15 then
      perform pg_temp.chk('days ' || d || ': Met, so NO task and NO alert', (r->>'tasks_created')::int = 0 and (r->>'urgent_alerts')::int = 0 and not exists (select 1 from public.system_alert where source_entity_id = ca::text), r::text);
    else
      perform pg_temp.chk('days ' || d || ': ONE task, due TODAY (the day of the check), not the Thursday unless today is Thursday',
        (r->>'tasks_created')::int = 1
        and (select t.due_date = today and t.assigned_to = u_a and t.task_type = 'mar_check_item' and t.source = 'auto' and t.facility_id = f1 and t.title = 'MAR check: Days of supply left'
                    and t.description like '%Resident: Alder Vellacott%' and t.description like '%Medication: Med Zeta%' and t.description like '%' || d || ' days of supply left%'
             from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca), r::text);
      perform pg_temp.chk('days ' || d || ': the reply says due today', (r->'tasks'->0->>'due_date')::date = today, r::text);
      perform pg_temp.chk('days ' || d || ': priority ' || case when d <= 7 then 'high' else 'normal' end,
        (select t.priority = case when d <= 7 then 'high' else 'normal' end from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca));
      if d <= 7 then
        perform pg_temp.chk('days ' || d || ' (7 or fewer): exactly ONE critical alert for home director and team leads, counts and home only',
          (r->>'urgent_alerts')::int = 1 and (select count(*) from public.system_alert where source_entity_id = ca::text) = 1
          and (select s2.alert_type = 'mar_check_urgent' and s2.alert_domain = 'mar_check' and s2.severity = 'critical' and s2.assigned_role = 'home_director'
                      and s2.notify_roles = array['home_director', 'compliance_manager'] and s2.facility_id = f1 and s2.source_entity_type = 'mar_check'
                      and s2.context_key = 'mar_check_urgent:' || ca and s2.resolved_at is null
                      and s2.title like 'Urgent at home #%: 1 medication has 7 days of supply or fewer'
                      and (s2.title || ' ' || s2.description) !~* '(alder|birch|zeta|test)'
               from public.system_alert s2 where s2.source_entity_id = ca::text), r::text);
        r := pg_temp.sm(u_a, ca);
        perform pg_temp.chk('days ' || d || ': a second submit makes no second task and no second alert', (r->>'already_submitted')::boolean and (r->>'tasks_created')::int = 0
          and (select count(*) from public.system_alert where source_entity_id = ca::text) = 1, r::text);
      else
        perform pg_temp.chk('days ' || d || ' (8 to 14): a task but NO alert', (r->>'urgent_alerts')::int = 0 and not exists (select 1 from public.system_alert where source_entity_id = ca::text), r::text);
      end if;
    end if;
  end loop;

  -- a mixed check: lowest-first doesn't matter; every problem under 15 gets its own task; ONE counts-only alert however many are urgent
  ca := pg_temp.newcheck(u_a, f1, mon);
  r := pg_temp.sv(u_a, ca, jsonb_build_array(
    pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR1'), pg_temp.iss('MAR5', 'Med One', 14), pg_temp.iss('MAR5', 'Med Two', 5))),
    pg_temp.ans(rb, 'not_met', jsonb_build_array(pg_temp.iss('MAR5', 'Med Three', 7), pg_temp.iss('MAR11')))));
  perform pg_temp.chk('mixed: Alder is forced to No by the 5-day supply', (select status from public.mar_check_resident where mar_check_id = ca and resident_id = ra) = 'not_met');
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('mixed check: 5 tasks, ONE alert counting the 2 urgent problems, no name in it',
    (r->>'tasks_created')::int = 5 and (r->>'urgent_alerts')::int = 1 and (r->>'urgent_issues')::int = 2
    and (select count(*) from public.system_alert where source_entity_id = ca::text) = 1
    and (select title like 'Urgent at home #%: 2 medications have 7 days of supply or fewer' and (title || description) !~* '(alder|birch|med )' from public.system_alert where source_entity_id = ca::text)
    and (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca and t.due_date = today) = 5
    and (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca and t.priority = 'high') = 2, r::text);

  -- roster: a move-in, a move-out, a transfer, a return
  ca := pg_temp.newcheck(u_a, f1, mon);
  perform pg_temp.chk('roster starts with the two residents of the home', (select count(*) from public.mar_check_resident where mar_check_id = ca and left_at is null) = 2);
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Fir', 'Zabriskie', date '1940-01-14', 'mar-proof-Fir', 'active') returning id into rx;
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bx; insert into public.assignment (resident_id, bed_id, start_date, status) values (rx, bx, current_date, 'active');
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('a resident who moved in is added on the next save', (select count(*) from public.mar_check_resident where mar_check_id = ca and left_at is null) = 3
    and exists (select 1 from public.mar_check_resident where mar_check_id = ca and resident_id = rx and status is null), r::text);
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(rb, 'met')));
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('submit waits for the new arrival', r->>'code' = 'answer_missing' and r->'missing_residents' = jsonb_build_array(rx), r::text);
  update public.assignment set status = 'completed' where resident_id = rx;
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('an unanswered resident who left is no longer required: submit goes through', (r->>'ok')::boolean and (r->>'tasks_created')::int = 0
    and (select left_at is not null from public.mar_check_resident where mar_check_id = ca and resident_id = rx), r::text);
  perform pg_temp.chk('the left resident has no task and no answer', not exists (select 1 from public.mar_check_issue where mar_check_id = ca and resident_id = rx));

  ca := pg_temp.newcheck(u_a, f1, mon);
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR3'))), pg_temp.ans(rb, 'met')));
  update public.assignment set status = 'completed' where resident_id = ra;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(rb, 'met')));
  perform pg_temp.chk('a resident who left is marked left on the next save', (select left_at is not null from public.mar_check_resident where mar_check_id = ca and resident_id = ra), r::text);
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('a resident who left can no longer be answered', r->>'code' = 'invalid_value' and r->>'error' = 'That resident is not in this home.', r::text);
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('a resident answered before leaving keeps the answer and the task', (r->>'ok')::boolean and (r->>'tasks_created')::int = 1
    and (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca and i.resident_id = ra) = 1, r::text);
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status) values ('Gum', 'Yarborough', date '1942-06-30', 'mar-proof-Gum', 'active') returning id into ry;
  insert into public.bed (room_id, bed_label) values (rm1, 'MAR-T') returning id into bx; insert into public.assignment (resident_id, bed_id, start_date, status) values (ry, bx, current_date, 'active');
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', ca));
  perform pg_temp.chk('after submit the roster is final: a later arrival is not added', not (r::text like '%Gum%'), r::text);
  update public.assignment set status = 'active' where resident_id = ra;

  ca := pg_temp.newcheck(u_a, f1, mon);
  update public.assignment set bed_id = (select b.id from public.bed b where b.room_id = rm2 limit 1) where resident_id = rb;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('a resident who transferred to another home counts as having left this one', (select left_at is not null from public.mar_check_resident where mar_check_id = ca and resident_id = rb)
    and (select left_at is null from public.mar_check_resident where mar_check_id = ca and resident_id = ra), r::text);
  update public.assignment set bed_id = (select b.id from public.bed b where b.room_id = rm1 limit 1) where resident_id = rb;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('a resident who returned is required again', (select left_at is null from public.mar_check_resident where mar_check_id = ca and resident_id = rb), r::text);

  -- (b) hospital hold: the CRM's own rule (resident_hold_event.status = 'active', any reason)
  update public.assignment set status = 'completed' where resident_id in (rx, ry); -- the two residents added by the roster tests above are gone again
  ca := pg_temp.newcheck(u_a, f1, mon);
  insert into public.resident_hold_event (resident_id, hold_start, status, hold_reason) values (ra, now(), 'active', 'emergency_room'), (rb, now(), 'returned', 'admitted_hospital');
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', ca));
  perform pg_temp.chk('hold: an active hold event marks the resident on_hold with checks 6 and 7 not applicable; a returned one does not',
    (select (x->>'on_hold')::boolean and x->'na_codes' = '["MAR6","MAR7"]'::jsonb from jsonb_array_elements(r->'residents') x where x->>'resident_id' = ra::text)
    and (select not (x->>'on_hold')::boolean and x->'na_codes' = '[]'::jsonb from jsonb_array_elements(r->'residents') x where x->>'resident_id' = rb::text), r::text);
  perform pg_temp.chk('hold: the held resident is still listed (greyed on screen)', jsonb_array_length(r->'residents') = 2);
  foreach s in array array['MAR6', 'MAR7'] loop
    r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss(s)))));
    perform pg_temp.chk('hold: ' || s || ' is refused for the held resident', r->>'code' = 'not_applicable', r::text);
  end loop;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(rb, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR6')))));
  perform pg_temp.chk('hold: the same check is accepted for a resident not on hold', (r->>'ok')::boolean, r::text);
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR1'), pg_temp.iss('MAR2'), pg_temp.iss('MAR3'), pg_temp.iss('MAR4'),
    pg_temp.iss('MAR5', 'Med H', 9), pg_temp.iss('MAR8'), pg_temp.iss('MAR9'), pg_temp.iss('MAR10'), pg_temp.iss('MAR11')))));
  perform pg_temp.chk('hold: checks 1-5 and 8-11 (on-site, quantity, expiry, disposal, supply, storage, record) stay open for the held resident', (r->>'ok')::boolean
    and (select count(*) from public.mar_check_issue where mar_check_id = ca and resident_id = ra) = 9, r::text);
  -- the held resident is never asked: leave her unanswered; the other resident answers
  update public.mar_check_resident set status = null where mar_check_id = ca and resident_id = ra;
  delete from public.mar_check_issue where mar_check_id = ca and resident_id = ra;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(rb, 'met')));
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('hold: an unanswered held resident does not block Submit and defaults to Yes (no tap)', (r->>'ok')::boolean and (r->>'tasks_created')::int = 0
    and (select status from public.mar_check_resident where mar_check_id = ca and resident_id = ra) = 'met', r::text);
  -- a hold that starts AFTER checks 6/7 were saved: those two problems are dropped at submit, the rest stay
  update public.mar_check_resident set status = null where mar_check_id = ca;
  update public.mar_check set status = 'draft', submitted_at = null where id = ca;
  delete from public.resident_hold_event where resident_id = ra;
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'needs_attention', jsonb_build_array(pg_temp.iss('MAR6'), pg_temp.iss('MAR7'), pg_temp.iss('MAR3'))), pg_temp.ans(rb, 'met')));
  insert into public.resident_hold_event (resident_id, hold_start, status, hold_reason) values (ra, now(), 'active', 'admitted_hospital');
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('hold: a hold that begins after 6 and 7 were saved drops those two problems at submit and keeps the others', (r->>'ok')::boolean and (r->>'tasks_created')::int = 1
    and (select i.item_code = 'MAR3' from public.mar_check_issue i where i.mar_check_id = ca and i.resident_id = ra), r::text);
  delete from public.resident_hold_event where resident_id in (ra, rb);
  perform pg_temp.chk('hold: Practice samples are never on hold', not exists (select 1 from public.overseer__mc_practice_residents() s where public.overseer__mc_on_hold(s.id)));

  -- (c) the 15 to 21 day notice and "Order it now"
  perform pg_temp.chk('order due date: Monday and Thursday checks are due Thursday; a Friday, Saturday or Sunday check is due that day (never a past date)',
    public.overseer__mc_order_due(mon, mon) = thu and public.overseer__mc_order_due(mon, thu - 1) = thu and public.overseer__mc_order_due(mon, thu) = thu
    and public.overseer__mc_order_due(mon, thu + 1) = thu + 1 and public.overseer__mc_order_due(mon, thu + 2) = thu + 2 and public.overseer__mc_order_due(mon, thu + 3) = thu + 3);
  perform pg_temp.chk('the notice range is 15 to 21 and starts where a problem ends', (select public.overseer__mc_notice_max() = 21 and l.met_at = 15 from public.overseer__mc_days_limits() l));
  update public.assignment set status = 'completed' where resident_id in (rx, ry);
  foreach d in array array[14, 22, 100] loop
    ca := pg_temp.newcheck(u_a, f1, mon);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
      '[{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med N","days":' || d || '}]}]'));
    perform pg_temp.chk('notice with ' || d || ' days is refused (a notice is for 15 to 21)', r->>'code' = 'invalid_value' and r->>'error' = 'A notice is for 15 to 21 days of supply.'
      and (select count(*) from public.mar_check_notice where mar_check_id = ca) = 0, r::text);
  end loop;
  foreach s in array array['"abc"', 'null', '"15.5"', '-3'] loop
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
      '[{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med N","days":' || s || '}]}]'));
    perform pg_temp.chk('notice days ' || s || ' refused', r->>'code' = 'invalid_value', r::text);
  end loop;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
    '[{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med N","days":16},{"medication_name":" med n ","days":17}]}]'));
  perform pg_temp.chk('the same medication twice is refused', r->>'code' = 'invalid_value', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
    '[{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med N","days":16,"order_now":"yes"}]}]'));
  perform pg_temp.chk('order_now must be true or false', r->>'code' = 'invalid_value', r::text);

  ca := pg_temp.newcheck(u_a, f1, mon);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca, '[' ||
    '{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med Fifteen","days":15},{"medication_name":"Med Twenty One","days":21,"order_now":true},{"medication_name":"Med Eighteen","days":18,"order_now":false}]},' ||
    '{"resident_id":"' || rb || '","status":"met"}]'));
  perform pg_temp.chk('save: three notices (15, 18, 21 days) on a Yes resident', (r->>'ok')::boolean and (select count(*) from public.mar_check_notice where mar_check_id = ca) = 3, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', ca));
  perform pg_temp.chk('get shows the notices on the resident, with their own key, and no issue', (select jsonb_array_length(x->'notices') = 3 and jsonb_array_length(x->'issues') = 0 and x->>'status' = 'met'
    from jsonb_array_elements(r->'residents') x where x->>'resident_id' = ra::text), r::text);
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('submit: ZERO issue tasks, zero urgent, and ONE order task (only the 21-day medication was ordered)',
    (r->>'ok')::boolean and (r->>'tasks_created')::int = 0 and (r->>'urgent_alerts')::int = 0 and (r->>'urgent_issues')::int = 0 and (r->>'order_tasks_created')::int = 1
    and jsonb_array_length(r->'tasks') = 0 and jsonb_array_length(r->'order_tasks') = 1, r::text);
  perform pg_temp.chk('a notice is in no issue count: the check has no issue row and no alert', (select count(*) from public.mar_check_issue where mar_check_id = ca) = 0
    and not exists (select 1 from public.system_alert where source_entity_id = ca::text));
  perform pg_temp.chk('the order task is due the THURSDAY of the check week (overseer__thursday(week_start)), not today',
    (select t.due_date = greatest(thu, today) and t.assigned_to = u_a and t.task_type = 'mar_check_item' and t.title = 'MAR check: Order it now' and t.facility_id = f1
        and t.priority = 'normal' and t.source = 'auto' and t.status = 'pending'
        and t.description like '%Resident: Alder Vellacott%' and t.description like '%Medication: Med Twenty One%' and t.description like '%21 days of supply left%'
        and t.title !~* '(alder|twenty)' and t.acceptance_criteria !~* '(alder|twenty)'
     from public.task t join public.mar_check_notice n on n.task_id = t.id where n.mar_check_id = ca and n.order_requested));
  perform pg_temp.chk('the notices that were not ordered make no task', (select count(*) from public.mar_check_notice where mar_check_id = ca and task_id is null) = 2
    and (select count(*) from public.task t where t.task_type = 'mar_check_item' and t.title = 'MAR check: Order it now' and t.created_at >= now() - interval '1 minute') >= 1);
  perform pg_temp.chk('one created event for the order task', (select count(*) from public.task_event e join public.mar_check_notice n on n.task_id = e.task_id where n.mar_check_id = ca and e.event = 'created') = 1);
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('second submit: no second order task', (r->>'already_submitted')::boolean and (select count(*) from public.mar_check_notice where mar_check_id = ca and task_id is not null) = 1, r::text);

  -- a notice beside real problems: the problems are counted, the notice is not; 22 days shows nothing
  ca := pg_temp.newcheck(u_a, f1, mon);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca, '[' ||
    '{"resident_id":"' || ra || '","status":"needs_attention","issues":[{"item_code":"MAR5","medication_name":"Med Low","days":9}],"notices":[{"medication_name":"Med Soon","days":20,"order_now":true}]},' ||
    '{"resident_id":"' || rb || '","status":"met"}]'));
  r := pg_temp.sm(u_a, ca);
  perform pg_temp.chk('problem plus notice: ONE issue task due today, ONE order task due Thursday, the notice is not an issue',
    (r->>'tasks_created')::int = 1 and (r->>'order_tasks_created')::int = 1
    and (select count(*) from public.mar_check_issue where mar_check_id = ca) = 1
    and (select t.due_date from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = ca) = today
    and (select t.due_date from public.task t join public.mar_check_notice n on n.task_id = t.id where n.mar_check_id = ca) = greatest(thu, today), r::text);

  ca := pg_temp.newcheck(u_a, f1, mon);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
    '[{"resident_id":"' || ra || '","status":"met","notices":[{"medication_name":"Med K","days":19}]}]'));
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('saving without a notices key keeps the notices', (select count(*) from public.mar_check_notice where mar_check_id = ca) = 1);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca, '[{"resident_id":"' || ra || '","status":"met","notices":[]}]'));
  perform pg_temp.chk('saving an empty list clears them', (select count(*) from public.mar_check_notice where mar_check_id = ca) = 0, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
    '[{"resident_id":"' || ra || '","status":"needs_attention","issues":[{"item_code":"MAR3"}],"notices":[{"medication_name":"Med K","days":19}]}]'));
  r := pg_temp.sv(u_a, ca, jsonb_build_array(pg_temp.ans(ra, 'met')));
  perform pg_temp.chk('a Yes answer keeps the notices and drops the issues', (select count(*) from public.mar_check_notice where mar_check_id = ca) = 1 and (select count(*) from public.mar_check_issue where mar_check_id = ca) = 0);
  update public.assignment set status = 'active' where resident_id in (rx, ry);
  update public.assignment set status = 'completed' where resident_id in (rx, ry);

  -- a home with ZERO residents: the check starts, submits and makes no task and no alert
  update public.assignment set status = 'completed' where resident_id = rc;
  ca := pg_temp.newcheck(u_b, f2, mon);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_get(%L)', ca));
  perform pg_temp.chk('empty home: the roster is empty', jsonb_array_length(r->'residents') = 0, r::text);
  n0 := (select count(*) from public.task where task_type = 'mar_check_item');
  r := pg_temp.sm(u_b, ca);
  perform pg_temp.chk('empty home: submit goes through with no task and no alert', (r->>'ok')::boolean and (r->>'tasks_created')::int = 0 and (r->>'urgent_alerts')::int = 0
    and (select count(*) from public.task where task_type = 'mar_check_item') = n0
    and (select status from public.mar_check where id = ca) = 'submitted', r::text);
  update public.assignment set status = 'active' where resident_id = rc;

  -- Practice opens before the first allowed week; a real home before it is blocked. The first week is the literal Monday 2026-12-07.
  update public.overseer_rule set value = to_jsonb('2026-12-07'::text) where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', date '2026-11-30', gen_random_uuid()));
  perform pg_temp.chk('first week 2026-12-07: Practice opens the week of 2026-11-30 (exempt)', (r->>'ok')::boolean and (r->'mar_check'->>'is_practice')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', date '2026-12-07', gen_random_uuid()));
  perform pg_temp.chk('first week 2026-12-07: Practice opens the week of 2026-12-07', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, date '2026-11-30', gen_random_uuid()));
  perform pg_temp.chk('first week 2026-12-07: a REAL home for the week of 2026-11-30 is blocked', r->>'code' = 'window_closed' and r->>'error' = 'The MAR check starts the week of Dec 7.', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, date '2026-11-23', gen_random_uuid()));
  perform pg_temp.chk('first week 2026-12-07: a REAL home for an earlier week is blocked', r->>'code' = 'window_closed', r::text);
  update public.overseer_rule set value = to_jsonb((mon - 14)::text) where key = 'mar_check_first_week';

  -- (f) locks
  foreach s in array array['mar_check_item', 'mar_check', 'mar_check_resident', 'mar_check_issue', 'mar_check_notice'] loop
    perform pg_temp.chk('row security ON: ' || s, (select relrowsecurity from pg_class where oid = ('public.' || s)::regclass));
    perform pg_temp.chk('no policy on ' || s, (select count(*) from pg_policies where schemaname = 'public' and tablename = s) = 0);
    perform pg_temp.chk('no privilege for anon / authenticated on ' || s,
      not exists (select 1 from unnest(array['select','insert','update','delete','truncate','references','trigger']) p
                  where has_table_privilege('anon', 'public.' || s, p) or has_table_privilege('authenticated', 'public.' || s, p)));
    perform pg_temp.chk('no PUBLIC grant on ' || s,
      not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = ('public.' || s)::regclass and a.grantee = 0));
  end loop;
  foreach fn in array array['mar_check_items_list()', 'mar_check_start(uuid,date,uuid)', 'mar_check_save(uuid,jsonb)', 'mar_check_submit(uuid)', 'mar_check_get(uuid)', 'mar_check_home_residents(uuid)'] loop
    perform pg_temp.chk('anon cannot execute ' || fn, not has_function_privilege('anon', 'public.' || fn, 'execute'));
    perform pg_temp.chk('authenticated can execute ' || fn, has_function_privilege('authenticated', 'public.' || fn, 'execute'));
    perform pg_temp.chk('no PUBLIC execute on ' || fn,
      not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = ('public.' || fn)::regprocedure and a.grantee = 0));
    perform pg_temp.chk('SECURITY DEFINER with a fixed search_path: ' || fn,
      (select p.prosecdef and p.proconfig @> array['search_path=public'] from pg_proc p where p.oid = ('public.' || fn)::regprocedure));
  end loop;
  foreach fn in array array['overseer__mar_check_gate(date,boolean)', 'overseer__mc_json(mar_check)', 'overseer__mc_residents_json(uuid)', 'overseer__mc_on_hold(uuid)', 'overseer__mc_order_due(date,date)', 'overseer__mc_notice_max()', 'overseer__mc_hold_na_codes()', 'overseer__mc_home_roster(uuid)', 'overseer__mc_sync_roster(mar_check)', 'overseer__mc_parse_days(jsonb)', 'overseer__mc_days_status(integer)', 'overseer__mc_days_urgent(integer)', 'overseer__mc_days_limits()', 'overseer__mc_practice_residents()', 'overseer__mc_practice_residents()'] loop
    perform pg_temp.chk('internal helper has no client grant: ' || fn,
      not has_function_privilege('anon', 'public.' || fn, 'execute') and not has_function_privilege('authenticated', 'public.' || fn, 'execute'));
  end loop;
  perform pg_temp.chk('no S7 function reads or writes a medication table',
    not exists (select 1 from pg_proc p where (p.proname like 'mar_check%' or p.proname like 'overseer__mc%' or p.proname = 'overseer__mar_check_gate')
                and p.prosrc ~* '(from|into|update|join)\s+public\.medication'));

  -- report
  select string_agg((case when ok then 'PASS ' else 'FAIL ' end) || name || case when ok then '' else ' :: ' || coalesce(detail, '') end, E'\n' order by n)
    into s from mc_res;
  raise exception E'\n%\nRESULT: % PASS, % FAIL', s, (select count(*) from mc_res where ok), (select count(*) from mc_res where not ok);
end $proof$;
