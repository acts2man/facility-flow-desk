-- Behaviour after 20261230235700 (every room the home has owes its whole-room photo). Throwaway cluster only; rolled back.
begin;
set client_min_messages = notice;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', false);

do $b$
declare
  v_fac uuid := 'a0000000-0000-4000-8000-0000000000f1';
  v_ov  uuid := 'a0000000-0000-4000-8000-000000000001';
  v_w uuid; v_res jsonb; v_date date; i int := 0; pass int := 0; fail int := 0; v_t text; v_want text; v_fac_w uuid;
  v_codes text[]; v_na text[];
  BASE text[] := array['EF00','RX00','KD00','HW00','LR00','BA00','B0100','B0200','SR00'];
  NEED text := 'A whole-room photo is still needed before submitting: ';
  FRONT text := 'Take the main photo of the front and the back of the home before submitting.';
  c record;
begin
  -- The home: 2 resident bedrooms, plus an inactive bedroom and an office that do not count. No Home Setup saved yet.
  delete from public.home_setup where facility_id = v_fac;
  delete from public.room where facility_id = v_fac;
  insert into public.room (facility_id, room_type, status) values
    (v_fac, 'private', 'active'), (v_fac, 'shared_male', null), (v_fac, 'shared_female', 'inactive'), (v_fac, 'office', 'active');

  for c in
    select * from (values
      (1,  'none',  true,  array_remove(BASE, 'B0200'),           null::text[], NEED || 'Whole-room photo of Bedroom 2.',                         'a bedroom the home has, never touched, is owed'),
      (2,  'none',  true,  BASE,                                  null,         'ALLOWED',                                                       'every room the home has: allowed; bedrooms 3-10, inactive and office rooms not owed'),
      (3,  'none',  true,  array_remove(BASE, 'KD00'),            null,         NEED || 'Whole-room photo of the kitchen and dining room.',      'kitchen always owed'),
      (4,  'none',  true,  array_remove(BASE, 'HW00'),            null,         NEED || 'Whole-room photo of the hallway(s).',                   'hallway always owed'),
      (5,  'none',  true,  array_remove(BASE, 'LR00'),            null,         NEED || 'Whole-room photo of the living room.',                  'living room always owed'),
      (6,  'none',  true,  array_remove(BASE, 'BA00'),            null,         NEED || 'Whole-room photo of each bathroom.',                    'bathrooms always owed'),
      (7,  'none',  true,  array_remove(BASE, 'SR00'),            null,         NEED || 'Whole-room photo of the caregiver room.',               'no Home Setup: caregiver room owed (the screen shows it)'),
      (8,  'none',  true,  array_remove(BASE, 'KD00'),            array['KD00'], NEED || 'Whole-room photo of the kitchen and dining room.',     'N/A with no photo is not enough'),
      (9,  'none',  true,  array_remove(BASE, 'EF00'),            null,         FRONT,                                                           'front / back message still first'),
      (10, 'lr1sr0', true, array_remove(BASE, 'SR00'),            null,         'ALLOWED',                                                       'Home Setup: no caregiver room, so none owed'),
      (11, 'lr2sr1', true, BASE,                                  null,         NEED || 'Whole-room photo of Living Room 2.',                    'Home Setup: 2 living rooms, Living Room 2 owed'),
      (12, 'lr2sr1', true, BASE || array['L200'],                 null,         'ALLOWED',                                                       'Living Room 2 with its photo: allowed'),
      (13, 'lr2sr1', true, array_remove(BASE, 'SR00') || array['L200'], null,   NEED || 'Whole-room photo of the caregiver room.',               'Home Setup: 1 caregiver room, owed'),
      (14, 'lr1sr0', true, BASE,                                  null,         'ALLOWED',                                                       'Home Setup: 1 living room, Living Room 2 not owed'),
      (15, 'prac',  false, BASE || array['B0300'],                null,         NEED || 'Whole-room photo of Bedroom 4.',                        'practice (no home): 4 bedrooms, like the screen'),
      (16, 'prac',  false, BASE || array['B0300','B0400'],        null,         'ALLOWED',                                                       'practice with 4 bedrooms: allowed')
    ) v(n, setup, with_home, codes, na_codes, want, what)
    order by n
  loop
    i := c.n;
    delete from public.home_setup where facility_id = v_fac;
    if c.setup = 'lr1sr0' then insert into public.home_setup (facility_id, living_rooms, staff_rooms) values (v_fac, 1, 0);
    elsif c.setup = 'lr2sr1' then insert into public.home_setup (facility_id, living_rooms, staff_rooms) values (v_fac, 2, 1); end if;
    v_fac_w := case when c.with_home then v_fac else null end;
    v_date := date '2028-06-05' + (i * 7);
    insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
    values (v_fac_w, v_fac_w is null, v_ov, gen_random_uuid(), v_date, public.overseer__week_start(v_date), 'draft', v_date + time '09:00', v_date + time '10:00')
    returning id into v_w;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
    select v_w, it.id, 'met', array[v_w::text || '/' || it.code || '.jpg'] from public.walkthrough_item it where it.code = any (c.codes);
    if c.na_codes is not null then
      insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
      select v_w, it.id, 'na', '{}' from public.walkthrough_item it where it.code = any (c.na_codes);
    end if;
    v_res := public.walkthrough_submit(v_w);
    v_t := case when coalesce((v_res ->> 'ok')::boolean, false) then 'ALLOWED' else coalesce(v_res ->> 'error', v_res::text) end;
    if v_t = c.want then pass := pass + 1; raise notice 'PASS: case % (%) -> %', i, c.what, v_t;
    else fail := fail + 1; raise notice 'FAIL: case % (%) -> % (wanted %)', i, c.what, v_t, c.want; end if;
  end loop;
  raise notice 'SUMMARY: % pass, % fail', pass, fail;
end
$b$;
rollback;
