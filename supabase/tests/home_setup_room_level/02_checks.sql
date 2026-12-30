-- Checks after the old migrations were applied to rooms with old settings, then the new migration (twice).
do $$ declare v jsonb; n int; begin
  -- carry-over
  perform 1 from public.room where id='00000000-0000-0000-0000-000000000001' and room_level='ambulatory';
  if not found then raise exception 'FAIL carry-over ambulatory'; end if;
  perform 1 from public.room where id='00000000-0000-0000-0000-000000000002' and room_level='bedridden';
  if not found then raise exception 'FAIL carry-over bedridden'; end if;
  perform 1 from public.room where id='00000000-0000-0000-0000-000000000003' and room_level is null;
  if not found then raise exception 'FAIL hospice-only room must stay not set'; end if;
  -- waiver never guessed
  select count(*) into n from public.home_setup where hospice_waiver is not null;
  if n <> 0 then raise exception 'FAIL waiver guessed'; end if;
  -- gate
  set local role authenticated; perform set_config('test.uid','11111111-1111-1111-1111-111111111111',true);
  begin perform public.home_setup_read('bbbbbbbb-0000-0000-0000-000000000002'); raise exception 'FAIL read other home';
  exception when insufficient_privilege then null; end;
  begin perform public.home_setup_save_levels('bbbbbbbb-0000-0000-0000-000000000002',1,1,1,'yes','{}'::jsonb,null); raise exception 'FAIL save other home';
  exception when insufficient_privilege then null; end;
  v := public.home_setup_save_levels('aaaaaaaa-0000-0000-0000-000000000001',2,1,1,'yes',
    '{"00000000-0000-0000-0000-000000000001":"non_ambulatory","00000000-0000-0000-0000-000000000002":"bogus"}'::jsonb,'x');
  if v->>'ok' <> 'true' then raise exception 'FAIL save %', v; end if;
  v := public.home_setup_save_levels('aaaaaaaa-0000-0000-0000-000000000001',2,1,1,'maybe','{}'::jsonb,'x');
  if v->>'ok' <> 'false' then raise exception 'FAIL bad waiver accepted'; end if;
  v := public.home_setup_read('aaaaaaaa-0000-0000-0000-000000000001');
  if v->>'hospice_waiver' <> 'yes' then raise exception 'FAIL waiver read'; end if;
  if (select r->>'room_level' from jsonb_array_elements(v->'rooms') r where r->>'room_number'='1') <> 'non_ambulatory' then raise exception 'FAIL level read'; end if;
  if (select r->>'room_level' from jsonb_array_elements(v->'rooms') r where r->>'room_number'='2') is not null then raise exception 'FAIL bogus level stored'; end if;
  reset role;
  raise notice 'ALL PASS';
end $$;
