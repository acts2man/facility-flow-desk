-- Overseer portal Slice 1: rolled-back proof. Run as ONE batch directly AFTER the text of
-- supabase/migrations/20261201140500_overseer_portal_core.sql (same call). It always ends in RAISE EXCEPTION, so nothing persists.
-- It borrows real login rows, gives them test roles INSIDE the transaction, and acts through the real `authenticated` role.

create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create temp table tu (label text primary key, uid uuid, email text);
create temp table tt (k text primary key, v text);
create temp table tmeta (k text primary key, v uuid);

do $setup$
declare
  res text[] := '{}';
  ids uuid[]; ems text[]; u_adm uuid; u_a uuid; u_b uuid; u_lead uuid; u_pio uuid; u_mark uuid; u_out uuid; u_comp uuid;
  f1 uuid; f2 uuid; hn1 text;
  i_rep uuid; i_shop uuid; i_clean uuid; i_mar uuid; i_safe uuid; n bigint; lbl text; u uuid; c1 bigint; c2 bigint; c3 bigint;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 7) s;
  select id into u_adm from public.user_profile where coalesce(is_active, false) and role = 'admin' order by created_at limit 1;
  update public.user_profile set tab_access = '[]'::jsonb where id = any (ids);   -- test users hold ONLY the role given below, no borrowed tab grants
  u_a := ids[1]; u_b := ids[2]; u_lead := ids[3]; u_pio := ids[4]; u_mark := ids[5]; u_out := ids[6]; u_comp := ids[7];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'executive_director'), (ems[4], 'caregiver'), (ems[5], 'caregiver'), (ems[6], 'caregiver'), (ems[7], 'compliance_manager');
  select id into f1 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int limit 1;
  select id into f2 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int desc limit 1;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (u_a, ems[1], f1), (u_b, ems[2], f2);
  insert into tt values ('live.opens_on', (select value from public.overseer_portal_settings where key = 'portal_opens_on'));
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
  insert into public.maintenance_group_member (user_id, is_primary) values (u_pio, true), (u_mark, false);
  insert into public.overseer_practice_access (user_id) values (u_a);

  insert into public.walkthrough_item (code, section, section_label, sort, label, category, ask_urgent, find_it_first) values
    ('T01', 'physical_plant', 'Physical plant', 1, 'Test leaking faucet', 'maintenance', true, false),
    ('T02', 'physical_plant', 'Physical plant', 2, 'Test shower chair', 'shopping', false, true),
    ('T03', 'physical_plant', 'Physical plant', 3, 'Test dirty fridge', 'cleaning', false, false),
    ('T04', 'forms', 'Forms', 4, 'Test MAR entry missing', 'medications', false, false),
    ('T05', 'physical_plant', 'Physical plant', 5, 'Test smoke detector ok', 'safety', false, false);
  select id into i_rep from public.walkthrough_item where code = 'T01';
  select id into i_shop from public.walkthrough_item where code = 'T02';
  select id into i_clean from public.walkthrough_item where code = 'T03';
  select id into i_mar from public.walkthrough_item where code = 'T04';
  select id into i_safe from public.walkthrough_item where code = 'T05';

  -- access answers

  insert into tu values ('adm', u_adm, null), ('A', u_a, ems[1]), ('B', u_b, ems[2]), ('lead', u_lead, ems[3]), ('pio', u_pio, ems[4]), ('mark', u_mark, ems[5]), ('out', u_out, ems[6]), ('comp', u_comp, ems[7]);
  insert into tmeta values ('f1', f1), ('f2', f2), ('i_rep', i_rep), ('i_shop', i_shop), ('i_clean', i_clean), ('i_mar', i_mar), ('i_safe', i_safe);
  -- one real resident with an active assignment in each home
  insert into tmeta select 'r1', r.id from public.resident r join public.assignment a on a.resident_id=r.id and a.status='active' join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where rm.facility_id=f1 and r.status='active' limit 1;
  insert into tmeta select 'r2', r.id from public.resident r join public.assignment a on a.resident_id=r.id and a.status='active' join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where rm.facility_id=f2 and r.status='active' limit 1;
  -- BEFORE migration 2: what each seat can read
  foreach lbl in array array['lead','comp','out','A','B'] loop
    select uid into u from tu where label = lbl;
    perform pg_temp.as_user(u);
    c1 := (select count(*) from public.resident_contact); c2 := (select count(*) from public.resident_transportation); c3 := (select count(*) from public.lic602_record);
    reset role;
    insert into tt values ('before.'||lbl||'.contacts', c1::text), ('before.'||lbl||'.transport', c2::text), ('before.'||lbl||'.lic602', c3::text);
  end loop;
end $setup$;
