-- Behaviour after 20261230213500 (whole-room photos). Throwaway cluster only; rolled back.
begin;
set client_min_messages = notice;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', false);

do $b$
declare
  v_fac  uuid := 'a0000000-0000-4000-8000-0000000000f1';
  v_ov   uuid := 'a0000000-0000-4000-8000-000000000001';
  v_ef uuid; v_rx uuid; v_kd uuid; v_kd00 uuid; v_b1 uuid; v_b100 uuid; v_ld uuid; v_ld00 uuid; v_b5 uuid;
  v_w uuid; v_res jsonb; v_date date; i int; pass int := 0; fail int := 0; v_t text; v_n int;
  FRONT text := 'Take the main photo of the front and the back of the home before submitting.';
  ROOM  text := 'Take the whole-room photo in each room you checked before submitting.';
  v_want text;
begin
  select id into v_ef from public.walkthrough_item where code = 'EF00';
  select id into v_rx from public.walkthrough_item where code = 'RX00';
  select id into v_kd00 from public.walkthrough_item where code = 'KD00';
  select id into v_b100 from public.walkthrough_item where code = 'B0100';
  select id into v_ld00 from public.walkthrough_item where code = 'LD00';
  -- plain items in three rooms (stand-ins; the base has no room-by-room items)
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
  values ('ZR_kd', 'kitchen_dining', 'Kitchen', 1290, 'Plain kitchen item', 'cleaning', 'optional', 'other') returning id into v_kd;
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
  values ('ZR_b1', 'bedroom_1', 'Bedroom 1', 1546, 'Plain bedroom item', 'cleaning', 'optional', 'other') returning id into v_b1;
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
  values ('ZR_b5', 'bedroom_5', 'Bedroom 5', 1666, 'Plain bedroom 5 item', 'cleaning', 'optional', 'other') returning id into v_b5;
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
  values ('ZR_ld', 'laundry', 'Laundry', 2115, 'Plain laundry item', 'cleaning', 'optional', 'other') returning id into v_ld;

  for i in 1..10 loop
    v_date := date '2028-06-05' + (i * 7);
    insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
    values (v_fac, v_ov, gen_random_uuid(), v_date, public.overseer__week_start(v_date), 'draft', v_date + time '09:00', v_date + time '10:00')
    returning id into v_w;
    -- every case has the front and back photos unless it says otherwise
    if i <> 1 then
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_ef, 'met', array[v_w::text || '/f.jpg']), (v_w, v_rx, 'met', array[v_w::text || '/r.jpg']);
    end if;
    if i = 1 then      -- front/back missing, kitchen answered with its photo: the front/back message comes first
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_kd, 'met', '{}'), (v_w, v_kd00, 'met', array[v_w::text || '/k.jpg']);
      v_want := FRONT;
    elsif i = 2 then   -- kitchen item answered, no kitchen room photo
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_kd, 'met', '{}');
      v_want := ROOM;
    elsif i = 3 then   -- kitchen photo item answered Met with no photo
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_kd, 'met', '{}'), (v_w, v_kd00, 'met', '{}');
      v_want := ROOM;
    elsif i = 4 then   -- kitchen photo N/A, no photo: N/A is not exempt
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_kd, 'met', '{}'), (v_w, v_kd00, 'na', '{}');
      v_want := ROOM;
    elsif i = 5 then   -- kitchen with its photo: allowed
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_kd, 'met', '{}'), (v_w, v_kd00, 'met', array[v_w::text || '/k.jpg']);
      v_want := 'ALLOWED';
    elsif i = 6 then   -- only front and back answered: no room photo is owed (bedroom 5 etc. never touched)
      v_want := 'ALLOWED';
    elsif i = 7 then   -- bedroom 1 answered, its photo missing; kitchen fine
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_kd, 'met', '{}'), (v_w, v_kd00, 'met', array[v_w::text || '/k.jpg']), (v_w, v_b1, 'met', '{}');
      v_want := ROOM;
    elsif i = 8 then   -- bedroom 1 with its photo, bedroom 5 not touched: allowed
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      values (v_w, v_b1, 'met', '{}'), (v_w, v_b100, 'needs_attention', array[v_w::text || '/b.jpg']);
      v_want := 'ALLOWED';
    elsif i = 9 then   -- laundry answered, laundry photo N/A without a photo ('required', N/A exempt): allowed
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_ld, 'na', '{}'), (v_w, v_ld00, 'na', '{}');
      v_want := 'ALLOWED';
    elsif i = 10 then  -- laundry photo answered Met with no photo ('required'): blocked by the old photo rule
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths) values (v_w, v_ld, 'met', '{}'), (v_w, v_ld00, 'met', '{}');
      v_want := 'A photo is required on one of the items you answered.';
    end if;
    v_res := public.walkthrough_submit(v_w);
    v_t := case when coalesce((v_res ->> 'ok')::boolean, false) then 'ALLOWED' else coalesce(v_res ->> 'error', v_res::text) end;
    if v_t = v_want then pass := pass + 1; raise notice 'PASS: case % -> %', i, v_t;
    else fail := fail + 1; raise notice 'FAIL: case % -> % (wanted %)', i, v_t, v_want; end if;
  end loop;

  select count(*) into v_n from public.walkthrough_item where active and photo_requirement = 'always' and not per_resident
     and code in ('KD00','HW00','LR00','L200','B0100','B0200','B0300','B0400','B0500','B0600','B0700','B0800','B0900','B1000','BA00','SR00');
  if v_n = 16 then pass := pass + 1; raise notice 'PASS: 16 room photo items, always'; else fail := fail + 1; raise notice 'FAIL: room items %', v_n; end if;
  select string_agg(code || '@' || section, ',' order by code) into v_t from public.walkthrough_item where code in ('LD00','GA00') and active and photo_requirement = 'required';
  if v_t = 'GA00@garage,LD00@laundry' then pass := pass + 1; raise notice 'PASS: laundry / garage photo required (N/A allowed)'; else fail := fail + 1; raise notice 'FAIL: %', v_t; end if;
  if (select count(*) from public.walkthrough_item where code ~ '^B(0[1-9]|10)00$' and section = 'bedroom_' || ltrim(substr(code, 2, 2), '0')) = 10
  then pass := pass + 1; raise notice 'PASS: each bedroom photo sits in its own bedroom'; else fail := fail + 1; raise notice 'FAIL: bedroom sections'; end if;
  if (select count(*) from public.walkthrough_item where code in ('EF00','RX00') and active and photo_requirement = 'always') = 2
  then pass := pass + 1; raise notice 'PASS: front / back unchanged'; else fail := fail + 1; raise notice 'FAIL: front / back'; end if;
  raise notice 'SUMMARY: % pass, % fail', pass, fail;
end
$b$;
rollback;
