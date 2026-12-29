do $$
declare n int; v jsonb; ok boolean;
begin
  -- 1. walkthrough items
  select count(*) into n from public.walkthrough_item where code in ('EF10','EF11','RX11','CP04','HW09','HW10','HW11','BA07') and active;
  if n <> 8 then raise exception 'FAIL new items %', n; end if;
  select count(*) into n from public.walkthrough_item where code in ('EF10','RX11','BA07') and bucket = 'health_safety' and ask_urgent;
  if n <> 3 then raise exception 'FAIL health and safety items %', n; end if;
  if (select check_text from public.walkthrough_item where code = 'EF07') not like '%battery or video doorbell%' then raise exception 'FAIL EF07 hint'; end if;
  if (select check_text from public.walkthrough_item where code = 'HW04') not like '%Monthly safety check%' then raise exception 'FAIL HW04 hint'; end if;
  raise notice 'PASS 8 new walkthrough checks, 3 health and safety, 2 hints updated';

  -- 2. monthly safety check
  if exists (select 1 from public.generate_overseer_filter_tasks(true, date '2027-01-05') g where g.action like 'would%') then raise exception 'FAIL ran on a non-trigger day'; end if;
  select count(*) into n from public.generate_overseer_filter_tasks(true, date '2027-01-04') g where g.action = 'would create' and g.title like 'Monthly safety check - Home #%';
  if n <> 2 then raise exception 'FAIL dry run would create %', n; end if;
  if exists (select 1 from public.task) then raise exception 'FAIL dry run wrote'; end if;
  perform public.generate_overseer_filter_tasks(false, date '2027-01-04');
  select count(*) into n from public.task where task_type = 'overseer_filter_change' and title like 'Monthly safety check%'
     and description like '%smoke alarm%' and description like '%GFCI%' and description like '%Exit chimes%' and due_date = date '2027-01-06';
  if n <> 2 then raise exception 'FAIL created %', n; end if;
  if exists (select 1 from public.task where title like '%Home #5') then raise exception 'FAIL home 5 got a task'; end if;
  select count(*) into n from public.generate_overseer_filter_tasks(false, date '2027-01-04') g where g.action = 'skipped: already created';
  if n <> 2 or (select count(*) from public.task) <> 2 then raise exception 'FAIL second run'; end if;
  if (select source_entity_id from public.task where title like '%#16') <> md5('overseer_filter_change:2027-01:11111111-1111-1111-1111-111111111116')::uuid then raise exception 'FAIL key changed'; end if;
  raise notice 'PASS monthly safety check: dry run writes nothing, 2 tasks with 4 steps, home 5 skipped, re-run makes none, key unchanged';

  -- 3. vendors
  if (select contact_phone from public.maintenance_vendor where name = 'CJ the bug guy') <> '916-215-2078' then raise exception 'FAIL CJ phone'; end if;
  if (select contact_phone from public.maintenance_vendor where name = 'Cesar Salas') <> '279-444-6607' then raise exception 'FAIL Cesar phone'; end if;
  if (select count(*) from public.maintenance_vendor where name = 'NRN Appliance Repair' and contact_phone = '916-533-6059') <> 1 then raise exception 'FAIL NRN'; end if;
  raise notice 'PASS vendor phones set, NRN added once';

  -- 4. Team Hub
  select count(*) into n from public.kb_article where version = 2 and body_markdown <> 'old body';
  if n <> 10 then raise exception 'FAIL updated articles %', n; end if;
  if (select version from public.kb_article where slug = 'level-10-32-maintenance-licensing-references') <> 1 then raise exception 'FAIL untouched article moved'; end if;
  select count(*) into n from public.kb_article where slug in ('level-10-35-doorbells','level-10-36-mail','level-10-37-walls-touch-up-paint-corner-guards',
     'level-10-38-sliding-doors-closet-tracks','level-10-39-ramps-steps-handrails','level-10-overseer-playbook-index') and status = 'published'
     and 'home_overseer' = any (target_roles);
  if n <> 6 then raise exception 'FAIL new articles %', n; end if;
  if exists (select 1 from public.kb_article where length(body_markdown) > 3500) then raise exception 'FAIL an article is over 3,500 characters'; end if;
  raise notice 'PASS 10 articles rewritten once (version 2), 1 untouched, 6 new, all under 3,500 characters';

  -- 5. shutoffs: grants and lock
  if has_table_privilege('authenticated', 'public.home_shutoff', 'select') or has_table_privilege('anon', 'public.home_shutoff', 'select') then raise exception 'FAIL table grant'; end if;
  if has_function_privilege('anon', 'public.home_shutoff_save(uuid,text,text,text)', 'execute') or has_function_privilege('anon', 'public.home_shutoff_read(uuid)', 'execute')
     or has_function_privilege('anon', 'public.home_shutoff_photo_ok(text)', 'execute') then raise exception 'FAIL anon can execute'; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.home_shutoff'::regclass) then raise exception 'FAIL rls off'; end if;
  if (select public from storage.buckets where id = 'home-shutoff-photos') then raise exception 'FAIL bucket public'; end if;
  raise notice 'PASS shutoff table RLS on with no client grant, anon cannot run the functions, bucket private';
end $$;

-- 6. shutoffs as signed-in logins
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);
do $$
declare v jsonb; ok boolean := false;
begin
  v := public.home_shutoff_save('11111111-1111-1111-1111-111111111116', 'water_main', '  Left side of garage  ', null);
  if not (v->>'ok')::boolean then raise exception 'FAIL save %', v; end if;
  v := public.home_shutoff_save('11111111-1111-1111-1111-111111111116', 'gas', 'Side yard',
        '11111111-1111-1111-1111-111111111116/22222222-2222-2222-2222-222222222222.jpg');
  if not (v->>'ok')::boolean then raise exception 'FAIL save with photo %', v; end if;
  v := public.home_shutoff_save('11111111-1111-1111-1111-111111111116', 'gas', 'Side yard',
        '11111111-1111-1111-1111-111111111128/22222222-2222-2222-2222-222222222222.jpg');
  if (v->>'ok')::boolean then raise exception 'FAIL photo from another home accepted'; end if;
  v := public.home_shutoff_save('11111111-1111-1111-1111-111111111116', 'boiler', 'x', null);
  if (v->>'ok')::boolean then raise exception 'FAIL unknown kind accepted'; end if;
  v := public.home_shutoff_read('11111111-1111-1111-1111-111111111116');
  if jsonb_array_length(v) <> 2 or v->1->>'location' <> 'Left side of garage' then raise exception 'FAIL read %', v; end if;
  begin perform public.home_shutoff_read('11111111-1111-1111-1111-111111111128'); exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL read outside her homes'; end if;
  ok := false;
  begin perform public.home_shutoff_save('11111111-1111-1111-1111-111111111128', 'gas', 'x', null); exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL save outside her homes'; end if;
  ok := false;
  begin perform 1 from public.home_shutoff; exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL direct table read'; end if;
  -- storage policies
  insert into storage.objects (bucket_id, name) values ('home-shutoff-photos', '11111111-1111-1111-1111-111111111116/33333333-3333-3333-3333-333333333333.jpg');
  ok := false;
  begin insert into storage.objects (bucket_id, name) values ('home-shutoff-photos', '11111111-1111-1111-1111-111111111128/33333333-3333-3333-3333-333333333333.jpg');
  exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL upload to another home'; end if;
  ok := false;
  begin insert into storage.objects (bucket_id, name) values ('home-shutoff-photos', '11111111-1111-1111-1111-111111111116/notes.txt');
  exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL odd file name accepted'; end if;
  if (select count(*) from storage.objects where bucket_id = 'home-shutoff-photos') <> 1 then raise exception 'FAIL select own photo'; end if;
  raise notice 'PASS overseer: save/read her home, refused for another home (42501), photo must be her home''s folder, no direct table read, storage upload/read limited to her home';
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
do $$ begin
  if (select count(*) from storage.objects where bucket_id = 'home-shutoff-photos') <> 0 then raise exception 'FAIL outsider sees photo'; end if;
  raise notice 'PASS a login with no scope sees no shutoff photo';
end $$;
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  if (select count(*) from storage.objects where bucket_id = 'home-shutoff-photos') <> 0 then raise exception 'FAIL anon sees photo'; end if;
  raise notice 'PASS anon sees no shutoff photo';
end $$;
reset role;
