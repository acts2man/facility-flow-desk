-- part 2: pre-flight and the seats (real logins, read only). A STOP here changes nothing.
do $pf$
declare v_max text; n int; rec record; a uuid; b uuid; c uuid; v_bad text := '';
begin
  if current_user in ('authenticated', 'anon') then raise exception 'OVERSEER-COVER STOP: the session is %, not the owner role', current_user; end if;
  select max(version) into v_max from supabase_migrations.schema_migrations;
  perform pg_temp.say('ledger max ' || v_max || ' (stamp of the migration 20261212191000); user ' || current_user);
  if v_max >= '20261212191000' then raise exception 'OVERSEER-COVER STOP: the ledger max % is not older than the migration stamp', v_max; end if;
  if to_regclass('public.overseer_cover') is not null or to_regprocedure('public.overseer__work_homes()') is not null then raise exception 'OVERSEER-COVER STOP: already applied'; end if;
  -- the live bodies the migration was written from
  for rec in select * from (values ('overseer__home_ok', '337b1c9091422201227c9788e95609ab'), ('overseer_can_access_resident', '30f97486ca020213710e172240179468'),
      ('overseer_portal_my_access', '0c41679d8eeeb8397f5dfb7bbf6a2c79'), ('overseer_schedule_homes', '4deb571573cc0772ac63b376bb3d9dec'), ('overseer_today', 'b820e063b9c03f1207956c91d40320a3')) t(f, h) loop
    if (select md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and proname = rec.f) is distinct from rec.h then v_bad := v_bad || ' ' || rec.f; end if;
  end loop;
  if v_bad <> '' then raise exception 'OVERSEER-COVER STOP: live function body differs from what the migration was written from:%', v_bad; end if;
  perform pg_temp.say('the five live function bodies match the md5 the migration was written from');

  create temp table ov_c on commit drop as
    select up.id, up.created_at,
           array(select distinct f.id from public.facility f join public.user_facility_access u on u.facility_id = f.id
                  where (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
                    and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$' and f.home_number <> '5' and f.name !~* 'practice') homes
      from public.user_profile up
     where coalesce(up.is_active, false)
       and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'home_overseer';
  alter table ov_c add column res uuid, add column rhome uuid;
  update ov_c o set res = x.rid, rhome = x.fid from (
    select o2.id oid, (array_agg(r.id order by r.id))[1] rid, (array_agg(rm.facility_id order by r.id))[1] fid
      from ov_c o2 join public.assignment a on a.status = 'active' join public.bed bd on bd.id = a.bed_id join public.room rm on rm.id = bd.room_id and rm.facility_id = any (o2.homes)
      join public.resident r on r.id = a.resident_id and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false group by o2.id) x where x.oid = o.id;
  select id into a from ov_c where res is not null order by created_at, id limit 1;
  select o.id into b from ov_c o where o.res is not null and o.id <> a and not (o.homes && (select homes from ov_c where id = a)) order by o.created_at, o.id limit 1;
  select o.id into c from ov_c o where o.res is not null and o.id not in (a, b) and not (o.homes && (select homes from ov_c where id = a)) and not (o.homes && (select homes from ov_c where id = b)) order by o.created_at, o.id limit 1;
  if a is null or b is null then raise exception 'OVERSEER-COVER STOP: need two active overseers with disjoint homes that hold an active resident (found a=%, b=%)', a, b; end if;
  insert into pg_temp.seats select 'A', id, rhome, res, 'home_overseer' from ov_c where id = a;
  insert into pg_temp.seats select 'B', id, rhome, res, 'home_overseer' from ov_c where id = b;
  if c is not null then insert into pg_temp.seats select 'C', id, rhome, res, 'home_overseer' from ov_c where id = c; end if;
  insert into pg_temp.seat_homes select 'A', unnest(homes) from ov_c where id = a;
  insert into pg_temp.seat_homes select 'B', unnest(homes) from ov_c where id = b;
  insert into pg_temp.seats select 'exec', up.id, null, null, 'platform admin' from public.user_profile up
    where coalesce(up.is_active, false) and up.role = 'admin' and up.id <> '41e48971-5109-4b7f-b81c-02177f6cf06a' order by up.created_at, up.id limit 1;
  for rec in select * from (values ('TL', 'compliance_manager'), ('HD', 'home_director'), ('RSC', 'resident_services_coordinator'), ('office', 'office_manager'),
                                   ('placement', 'placement_agent'), ('acct', 'accounting_manager')) t(lbl, rl) loop
    insert into pg_temp.seats select rec.lbl, up.id, null, null, rec.rl from public.user_profile up
     where coalesce(up.is_active, false) and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = rec.rl
     order by up.created_at, up.id limit 1;
  end loop;
  select count(*) into n from pg_temp.seats;
  perform pg_temp.say('seats found: ' || (select string_agg(label || '=' || left(uid::text, 8), ' ' order by label) from pg_temp.seats));
  if not exists (select 1 from pg_temp.seats where label = 'exec') or not exists (select 1 from pg_temp.seats where label = 'TL') or not exists (select 1 from pg_temp.seats where label = 'HD') then
    raise exception 'OVERSEER-COVER STOP: need an executive (platform admin), a Team Lead and a Home Director'; end if;
  perform pg_temp.say('A homes ' || (select count(*) from pg_temp.seat_homes where label = 'A') || ', B homes ' || (select count(*) from pg_temp.seat_homes where label = 'B') || ' (disjoint); C ' || case when c is null then 'none' else 'present' end);
  -- counts for the "nothing persisted" check afterwards
  insert into pg_temp.snap values ('rows', 'counts', (select concat_ws(' ', 'walkthrough', (select count(*) from public.walkthrough), 'medication', (select count(*) from public.medication), 'medlog', (select count(*) from public.medication_log),
      'task', (select count(*) from public.task), 'system_alert', (select count(*) from public.system_alert), 'user_coverage', (select count(*) from public.user_coverage),
      'ufa', (select count(*) from public.user_facility_access), 'fa', (select count(*) from public.functional_assignment), 'up', (select count(*) from public.user_profile))));
  insert into pg_temp.snap select 'before', 'fn:' || proname, md5(prosrc) || ' ' || coalesce(proacl::text, 'null') || ' ' || proowner::regrole::text from pg_proc
   where pronamespace = 'public'::regnamespace and proname in ('medication_access_level', 'can_see_task', 'overseer__is_overseer', 'overseer__my_homes', 'overseer_lock_applies', 'overseer__role', 'overseer__is_leadership',
     'overseer__home_ok', 'overseer_can_access_resident', 'overseer_portal_my_access', 'overseer_schedule_homes', 'overseer_today');
  insert into pg_temp.snap select 'before', 'ufa', coalesce(md5(string_agg(coalesce(user_id::text, '') || '|' || coalesce(user_email, '') || '|' || coalesce(facility_id::text, ''), ',' order by user_id, user_email, facility_id)), '') || ':' || count(*) from public.user_facility_access;
end $pf$;
