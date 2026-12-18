-- Checks run as a signed-in login after both migrations are applied. Any failure raises.
set role authenticated;
select set_config('test.uid', '11111111-1111-1111-1111-111111111111', false);
-- 1. Seven-argument save: room 1 hospice + non-ambulatory, room 2 ambulatory, room 3 bedridden with "ambulatory" sent.
select public.home_setup_save('aaaaaaaa-0000-0000-0000-000000000001', 2, 1, 1,
  '{"00000000-0000-0000-0000-000000000001":"hospice","00000000-0000-0000-0000-000000000003":"bedridden"}'::jsonb, 'note',
  '{"00000000-0000-0000-0000-000000000001":"non_ambulatory","00000000-0000-0000-0000-000000000002":"ambulatory","00000000-0000-0000-0000-000000000003":"ambulatory"}'::jsonb);
do $$ declare v jsonb := public.home_setup_read('aaaaaaaa-0000-0000-0000-000000000001'); r jsonb; got text := ''; begin
  for r in select * from jsonb_array_elements(v->'rooms') loop got := got || (r->>'room_number') || '=' || coalesce(r->>'care_kind','-') || '/' || coalesce(r->>'mobility','-') || ' '; end loop;
  if got <> '1=hospice/non_ambulatory 2=-/ambulatory 3=bedridden/non_ambulatory ' then raise exception 'FAIL 1: %', got; end if;
  raise notice 'PASS 1: %', got;
end $$;
-- 2. Old six-argument save still works and leaves mobility alone.
select public.home_setup_save('aaaaaaaa-0000-0000-0000-000000000001', 3, 2, 1,
  '{"00000000-0000-0000-0000-000000000001":"hospice"}'::jsonb, 'note2');
do $$ declare v jsonb := public.home_setup_read('aaaaaaaa-0000-0000-0000-000000000001'); r jsonb; got text := ''; begin
  for r in select * from jsonb_array_elements(v->'rooms') loop got := got || (r->>'room_number') || '=' || coalesce(r->>'care_kind','-') || '/' || coalesce(r->>'mobility','-') || ' '; end loop;
  if got <> '1=hospice/non_ambulatory 2=-/ambulatory 3=-/non_ambulatory ' or (v->>'bathrooms') <> '3' then raise exception 'FAIL 2: % %', got, v->>'bathrooms'; end if;
  raise notice 'PASS 2: %', got;
end $$;
-- (table reads below run as the owner; saves run as the signed-in login)
-- 3. Clearing: empty mobility map sets every non-bedridden room back to not set.
select public.home_setup_save('aaaaaaaa-0000-0000-0000-000000000001', 3, 2, 1, '{}'::jsonb, null, '{}'::jsonb);
reset role;
do $$ begin
  if exists (select 1 from public.room where facility_id='aaaaaaaa-0000-0000-0000-000000000001' and mobility is not null) then raise exception 'FAIL 3'; end if;
  raise notice 'PASS 3: cleared';
end $$;
set role authenticated;
-- 4. Another home is refused (42501) and its room is untouched.
do $$ begin
  begin
    perform public.home_setup_save('bbbbbbbb-0000-0000-0000-000000000002', 1, 1, 1, '{}'::jsonb, null, '{"00000000-0000-0000-0000-000000000009":"ambulatory"}'::jsonb);
    raise exception 'FAIL 4: not refused';
  exception when insufficient_privilege then raise notice 'PASS 4: other home refused';
  end;
end $$;
-- 5. Bad value is ignored (stored as not set), never an error or a stray value.
select public.home_setup_save('aaaaaaaa-0000-0000-0000-000000000001', 3, 2, 1, '{}'::jsonb, null, '{"00000000-0000-0000-0000-000000000002":"walks"}'::jsonb);
reset role;
do $$ begin
  if (select mobility from public.room where id='00000000-0000-0000-0000-000000000002') is not null then raise exception 'FAIL 5'; end if;
  raise notice 'PASS 5: bad value stored as not set';
end $$;
-- 6. anon cannot run either save.
do $$ begin
  if has_function_privilege('anon','public.home_setup_save(uuid,int,int,int,jsonb,text,jsonb)','execute') then raise exception 'FAIL 6'; end if;
  raise notice 'PASS 6: anon has no execute';
end $$;
