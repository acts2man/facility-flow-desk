-- Maintenance group: who may see and change it, BEFORE and AFTER 20261204043000_maintenance_group_exec_office_manager.sql.
-- One rolled-back batch: part A (setup + the matrix with today's functions), then the migration text, then part C (the same
-- matrix, the comparison, the lifecycle runs, the report). It ends in RAISE EXCEPTION, so nothing persists.
-- Every probe runs inside its own sub-transaction that is rolled back, so each role starts from the same group.
-- Subjects: real logins where one exists; SIMULATED where none does (a role on a spare login, or the platform-admin flag
-- on a placement login), written with triggers off inside this transaction only.
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  if u is null then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  else
    perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
    set local role authenticated;
  end if;
end $$;

create temp table subj (ord int primary key, label text, uid uuid);
create temp table mx (phase text, label text, op text, res text, primary key (phase, label, op));
create temp table ctx2 (k text primary key, v text);

create or replace function pg_temp.gstate() returns text language sql as $$
  select count(*) filter (where is_primary and active) || '/' || count(*) filter (where active) || '/'
         || coalesce(md5(string_agg(user_id::text || ':' || is_primary::text || ':' || active::text, ',' order by user_id)), '-')
  from public.maintenance_group_member $$;

create or replace function pg_temp.probe(u uuid, op text) returns text language plpgsql as $$
declare res text; r jsonb;
  xx constant uuid := '9951dc70-566d-4dca-af54-24f110540de3';  -- an active login not in the group
  pp constant uuid := '00e331ef-95d2-4d7a-bed9-96900b569ccf';  -- the current Primary
  mm constant uuid := 'd3010beb-6d93-410c-a540-d596848d8e50';  -- a current non-Primary member
begin
  begin
    begin
      perform pg_temp.as_user(u);
      if op = 'list' then r := public.maintenance_members_list(); res := 'ok count=' || jsonb_array_length(r->'members') || ' md5=' || md5(r::text);
      elsif op = 'add' then r := public.maintenance_member_add(xx); res := 'ok=' || (r->>'ok') || coalesce(' ' || (r->>'error'), '');
      elsif op = 'set_primary' then r := public.maintenance_member_set_primary(mm); res := 'ok=' || (r->>'ok') || coalesce(' ' || (r->>'error'), '');
      elsif op = 'remove_member' then r := public.maintenance_member_remove(mm); res := 'ok=' || (r->>'ok') || coalesce(' ' || (r->>'error'), '');
      elsif op = 'remove_primary' then r := public.maintenance_member_remove(pp); res := 'ok=' || (r->>'ok') || coalesce(' ' || (r->>'error'), '');
      end if;
    exception when others then res := 'REFUSED ' || sqlstate;
    end;
    reset role;
    res := res || ' | state=' || pg_temp.gstate();
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then res := 'HARNESS ERROR ' || sqlerrm; end if;
  end;
  return res;
end $$;

-- add -> make Primary -> make the old Primary Primary again -> remove, as one person, state read after every step.
create or replace function pg_temp.lifecycle(u uuid) returns text language plpgsql as $$
declare res text := ''; r jsonb; init text := pg_temp.gstate(); st text; bad boolean := false;
  xx constant uuid := '9951dc70-566d-4dca-af54-24f110540de3';
  pp constant uuid := '00e331ef-95d2-4d7a-bed9-96900b569ccf';
begin
  begin
    perform pg_temp.as_user(u); r := public.maintenance_member_add(xx); reset role; st := pg_temp.gstate();
    res := res || 'add ok=' || (r->>'ok') || ' primaries=' || split_part(st, '/', 1) || ' | '; bad := bad or (r->>'ok') <> 'true' or split_part(st, '/', 1) <> '1';
    perform pg_temp.as_user(u); r := public.maintenance_member_set_primary(xx); reset role; st := pg_temp.gstate();
    res := res || 'make_new_primary ok=' || (r->>'ok') || ' primaries=' || split_part(st, '/', 1)
           || ' new_is_primary=' || exists (select 1 from public.maintenance_group_member where user_id = xx and is_primary and active) || ' | ';
    bad := bad or (r->>'ok') <> 'true' or split_part(st, '/', 1) <> '1' or not exists (select 1 from public.maintenance_group_member where user_id = xx and is_primary and active);
    perform pg_temp.as_user(u); r := public.maintenance_member_set_primary(pp); reset role; st := pg_temp.gstate();
    res := res || 'restore_primary ok=' || (r->>'ok') || ' primaries=' || split_part(st, '/', 1) || ' | '; bad := bad or (r->>'ok') <> 'true' or split_part(st, '/', 1) <> '1';
    perform pg_temp.as_user(u); r := public.maintenance_member_remove(xx); reset role; st := pg_temp.gstate();
    res := res || 'remove ok=' || (r->>'ok') || ' primaries=' || split_part(st, '/', 1) || ' | '; bad := bad or (r->>'ok') <> 'true' or split_part(st, '/', 1) <> '1';
    -- the removed person is only switched off (active=false), so compare the ACTIVE group, not the rows
    res := res || 'active_group_back_to_start=' || ((select count(*) from public.maintenance_group_member where active) = (split_part(init, '/', 2))::int
           and exists (select 1 from public.maintenance_group_member where user_id = pp and is_primary and active)
           and not exists (select 1 from public.maintenance_group_member where user_id = xx and active));
    bad := bad or not ((select count(*) from public.maintenance_group_member where active) = (split_part(init, '/', 2))::int
           and exists (select 1 from public.maintenance_group_member where user_id = pp and is_primary and active)
           and not exists (select 1 from public.maintenance_group_member where user_id = xx and active));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    reset role;
    if sqlerrm <> 'ROLLBACK_PROBE' then res := 'HARNESS ERROR ' || sqlerrm; bad := true; end if;
  end;
  return (case when bad then 'FAIL ' else 'PASS ' end) || res;
end $$;

do $a$
declare em text; s record; o text; init text;
begin
  -- simulated subjects (this transaction only)
  set local session_replication_role = replica;
  select email into em from public.user_profile where id = '5f504def-f11a-4f98-a749-a0fe587c53a9';
  insert into public.functional_assignment (user_email, assigned_role) values (em, 'executive_director');
  select email into em from public.user_profile where id = 'e194c649-42d6-45d3-919c-b7cb79b21762';
  insert into public.functional_assignment (user_email, assigned_role) values (em, 'caregiver');
  select email into em from public.user_profile where id = 'f199d425-f599-4d17-94d6-2a50f7bea652';
  insert into public.functional_assignment (user_email, assigned_role) values (em, 'resident_services_coordinator');
  update public.user_profile set role = 'admin' where id = 'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b';
  set local session_replication_role = origin;

  insert into subj values
    (1,  'app_manager (real)',                                      '41e48971-5109-4b7f-b81c-02177f6cf06a'),
    (2,  'executive_director (real, has platform admin flag)',     '1648296e-5654-48ce-b713-6ebe983aa84a'),
    (3,  'executive_director (SIMULATED, no platform admin flag)', '5f504def-f11a-4f98-a749-a0fe587c53a9'),
    (4,  'office_manager (real)',                                   '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'),
    (5,  'platform admin (SIMULATED flag on a placement login)',   'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'),
    (6,  'home_director (real)',                                    '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
    (7,  'compliance_manager (real, not in the group)',             '89ee67c1-c54a-499b-856b-17b54e37dea9'),
    (8,  'compliance_manager (real, is the Primary)',               '00e331ef-95d2-4d7a-bed9-96900b569ccf'),
    (9,  'home_overseer (real)',                                    'bfbe687a-fc4e-4089-a85c-ed788e33f0f2'),
    (10, 'caregiver (SIMULATED)',                                   'e194c649-42d6-45d3-919c-b7cb79b21762'),
    (11, 'accounting_manager (real)',                               '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
    (12, 'resident_services_coordinator (SIMULATED)',               'f199d425-f599-4d17-94d6-2a50f7bea652'),
    (13, 'home_admin (real)',                                       '06e47972-6378-461c-8706-4d1204a95267'),
    (14, 'placement_agent (real)',                                  '56359539-a9af-4918-92ba-e794e1e776f8'),
    (15, 'anon (signed out)',                                       null);

  init := pg_temp.gstate();
  if init not like '1/%' or not exists (select 1 from public.maintenance_group_member where user_id = '00e331ef-95d2-4d7a-bed9-96900b569ccf' and is_primary and active)
     or not exists (select 1 from public.maintenance_group_member where user_id = 'd3010beb-6d93-410c-a540-d596848d8e50' and active and not is_primary)
     or exists (select 1 from public.maintenance_group_member where user_id = '9951dc70-566d-4dca-af54-24f110540de3' and active) then
    raise exception 'HARNESS: the starting group is not what this proof expects (%)', init;
  end if;
  insert into ctx2 values ('init', init);
  insert into ctx2 select 'acl_before', string_agg(p.proname || '=' || coalesce(p.proacl::text, 'null'), ';' order by p.proname)
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('maintenance_member_add', 'maintenance_member_set_primary', 'maintenance_member_remove', 'maintenance_members_list');

  for s in select * from subj order by ord loop
    foreach o in array array['list', 'add', 'set_primary', 'remove_member', 'remove_primary'] loop
      insert into mx values ('before', s.label, o, pg_temp.probe(s.uid, o));
    end loop;
  end loop;
end $a$;
