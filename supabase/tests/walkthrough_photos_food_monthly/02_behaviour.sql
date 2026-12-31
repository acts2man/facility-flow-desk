-- Behaviour after the migration: the front / back main photo, the item rows, LIC 603, and the monthly task. Rolled back.
begin;
set client_min_messages = notice;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', false);

do $b$
declare
  v_fac  uuid := 'a0000000-0000-4000-8000-0000000000f1';
  v_ov   uuid := 'a0000000-0000-4000-8000-000000000001';
  v_ef   uuid; v_rx uuid; v_other uuid;
  v_w    uuid; v_res jsonb; v_date date; i int := 0;
  pass int := 0; fail int := 0;
  v_n int; v_t text;
begin
  select id into v_ef from public.walkthrough_item where code = 'EF00';
  select id into v_rx from public.walkthrough_item where code = 'RX00';
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
  values ('ZB_plain', 'physical_plant', 'Physical plant', 950, 'Plain item', 'safety', 'optional', 'other') returning id into v_other;

  for i in 1..7 loop
    v_date := date '2028-01-03' + (i * 7);
    insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
    values (v_fac, v_ov, gen_random_uuid(), v_date, public.overseer__week_start(v_date), 'draft', v_date + time '09:00', v_date + time '10:00')
    returning id into v_w;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_other, 'met', '{}');
    if i = 2 then  -- front only, with a photo
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_ef, 'met', array[v_w::text || '/a.jpg']);
    elsif i = 3 then  -- both answered Met, no photos
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_ef, 'met', '{}'), (v_w, v_rx, 'met', '{}');
    elsif i = 4 then  -- both N/A, no photos (N/A is NOT exempt)
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_ef, 'na', '{}'), (v_w, v_rx, 'na', '{}');
    elsif i = 5 then  -- both Met with photos
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_ef, 'met', array[v_w::text || '/a.jpg']), (v_w, v_rx, 'met', array[v_w::text || '/b.jpg']);
    elsif i = 6 then  -- both N/A with photos
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_ef, 'na', array[v_w::text || '/a.jpg']), (v_w, v_rx, 'na', array[v_w::text || '/b.jpg']);
    elsif i = 7 then  -- front Not met with photo, back Needs attention with photo
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths, maintenance_route)
      values (v_w, v_ef, 'not_met', array[v_w::text || '/a.jpg'], 'refer'), (v_w, v_rx, 'needs_attention', array[v_w::text || '/b.jpg'], 'refer');
    end if;
    v_res := public.walkthrough_submit(v_w);
    v_t := coalesce(v_res ->> 'error', 'ALLOWED');
    if (i = 1 and v_t = 'Take the main photo of the front and the back of the home before submitting.')
    or (i = 2 and v_t = 'Take the main photo of the front and the back of the home before submitting.')
    or (i = 3 and v_t = 'Take the main photo of the front and the back of the home before submitting.')
    or (i = 4 and v_t = 'Take the main photo of the front and the back of the home before submitting.')
    or (i in (5, 6, 7) and coalesce((v_res ->> 'ok')::boolean, false)) then
      pass := pass + 1; raise notice 'PASS: always-photo case % -> %', i, v_t;
    else
      fail := fail + 1; raise notice 'FAIL: always-photo case % -> % (%)', i, v_t, v_res;
    end if;
  end loop;

  -- items
  select count(*) into v_n from public.walkthrough_item where photo_requirement = 'always' and active and code in ('EF00', 'RX00');
  if v_n = 2 then pass := pass + 1; raise notice 'PASS: EF00 and RX00 are active and always'; else fail := fail + 1; raise notice 'FAIL: always items %', v_n; end if;
  if exists (select 1 from public.walkthrough_item where code = 'LR08' and not active) and exists (select 1 from public.walkthrough_item where code = 'P32' and active)
  then pass := pass + 1; raise notice 'PASS: LR08 off, P32 kept'; else fail := fail + 1; raise notice 'FAIL: LR08 / P32'; end if;
  if (select check_text from public.walkthrough_item where code = 'P25') like '%3 x beds x 2 (10 beds = 3 x 10 x 2 = 60 meals)%3 x beds x 7 (10 beds = 3 x 10 x 7 = 210 meals)%'
  then pass := pass + 1; raise notice 'PASS: P25 food formula'; else fail := fail + 1; raise notice 'FAIL: P25 text'; end if;
  if (select count(*) from public.walkthrough_item where code in ('B0108', 'B1008') and check_text like '%mattress cover, a mattress pad, a bed skirt, a box spring and a bed frame%one extra set of bedding for each resident%') = 2
  then pass := pass + 1; raise notice 'PASS: bedroom linen hint on both bedroom rows'; else fail := fail + 1; raise notice 'FAIL: linen hint'; end if;
  if (select check_text from public.walkthrough_item where code = 'P37') like '%one spare set of bedding for each resident%'
  then pass := pass + 1; raise notice 'PASS: P37 spare set'; else fail := fail + 1; raise notice 'FAIL: P37'; end if;
  if exists (select 1 from public.walkthrough_item where code = 'KD11' and active and photo_requirement = 'required_if_problem' and bucket = 'health_safety')
     and exists (select 1 from public.walkthrough_item where code = 'HW12' and active and photo_requirement = 'required_if_problem' and bucket = 'health_safety')
  then pass := pass + 1; raise notice 'PASS: KD11 leftovers and HW12 night lights'; else fail := fail + 1; raise notice 'FAIL: KD11 / HW12'; end if;
  select string_agg(code, ',' order by sort, code) into v_t from public.walkthrough_item where code like 'F01-%';
  if v_t = 'F01-601,F01-602,F01-603,F01-603A,F01-625,F01-PUB325'
     and (select sort from public.walkthrough_item where code = 'F01-PUB325') = 2623
     and exists (select 1 from public.walkthrough_item where code = 'F01-603' and label = 'LIC 603' and per_resident and section = 'forms')
  then pass := pass + 1; raise notice 'PASS: LIC 603 sits between LIC 602 and LIC 603A (%)', v_t; else fail := fail + 1; raise notice 'FAIL: forms order %', v_t; end if;
  if (select sort from public.walkthrough_item where code = 'F02-ID') = 2625 then pass := pass + 1; raise notice 'PASS: caregiver forms not moved';
  else fail := fail + 1; raise notice 'FAIL: F02-ID moved'; end if;

  -- the CHECK still refuses a made-up value
  begin
    insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
    values ('ZB_bad', 'physical_plant', 'Physical plant', 951, 'Bad', 'safety', 'sometimes', 'other');
    fail := fail + 1; raise notice 'FAIL: CHECK let ''sometimes'' in';
  exception when check_violation then pass := pass + 1; raise notice 'PASS: CHECK refuses an unknown photo setting';
  end;

  raise notice 'SUMMARY: % pass, % fail', pass, fail;
end $b$;
rollback;
