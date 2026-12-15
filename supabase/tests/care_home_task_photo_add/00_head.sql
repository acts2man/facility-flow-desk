-- Rolled-back live proof for 20261215065200_care_home_task_photo_add_helper.sql (see assemble.sh). Everything is rolled back by the final RAISE.
-- Method: one real active login (a placement agent) is the fixture; inside the transaction its functional role is set to each seat in turn, and
-- every attempt is a real INSERT into storage.objects as the Postgres role `authenticated` (or `anon`) with that login in the JWT claims, so RLS and
-- the storage policies decide exactly as for a real upload. The REAL overseer logins (active and inactive) are probed with their own claims.
-- The matrix runs BEFORE the migration (today's live policies) and AFTER it. Y = the insert was accepted, n = refused.
create temp sequence zz_seq;
create or replace function pg_temp.zz_try(p_uid uuid, p_role text, p_name text) returns text language plpgsql as $f$
declare ok boolean; v_name text := replace(p_name, '@N@', (1700000000000 + nextval('pg_temp.zz_seq'))::text);
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin
    insert into storage.objects(bucket_id, name, owner, owner_id) values ('care-home-files', v_name, case when p_role = 'anon' then null else p_uid end, case when p_role = 'anon' then null else p_uid::text end);
    ok := true;
  exception when others then ok := false; end;
  reset role;
  -- no delete: storage.protect_delete refuses direct deletes, and the final RAISE rolls every inserted row back
  return case when ok then 'Y' else 'n' end;
end $f$;

create or replace function pg_temp.zz_matrix() returns text language plpgsql as $f$
declare fx uuid; fxem text; r text; res text := ''; tA uuid; tB uuid; o record; homes uuid[]; ghost uuid := gen_random_uuid(); extra uuid;
  seats text[] := array['home_admin','caregiver','care_home_staff','placement_agent','office_manager','compliance_manager','executive_director','app_manager',
                        'accounting_manager','resident_services_coordinator','home_director','it_department'];
begin
  select up.id, up.email into fx, fxem from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'placement_agent' order by up.id limit 1;
  select id into tA from public.task where facility_id is not null limit 1;
  foreach r in array seats loop
    update public.functional_assignment set assigned_role = r, additional_roles = '[]'::jsonb where lower(user_email) = lower(fxem);
    res := res || format('%s=%s ', r, pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.jpg'));
  end loop;
  -- home_admin: what must stay refused, and what the screens really produce
  update public.functional_assignment set assigned_role = 'home_admin', additional_roles = '[]'::jsonb where lower(user_email) = lower(fxem);
  res := res || format('| home_admin badshape=%s notuuid=%s nested=%s staffish=%s upperdir=%s notask=%s pdf=%s nodash0=%s | typesOK jpg=%s JPG=%s png=%s heic=%s webp=%s UPPERuuid=%s ',
         pg_temp.zz_try(fx, 'authenticated', 'care-home/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/not-a-uuid/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/a/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', tA || '/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'CARE-HOME/' || tA || '/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || ghost || '/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.pdf'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.jpg'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.JPG'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.png'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.heic'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.webp'),
         pg_temp.zz_try(fx, 'authenticated', 'care-home/' || upper(tA::text) || '/@N@-0.jpg'));
  -- an existing seat is not held to the new shape rules (its own arm decides, as today)
  update public.functional_assignment set assigned_role = 'office_manager', additional_roles = '[]'::jsonb where lower(user_email) = lower(fxem);
  res := res || format('| office_manager pdf=%s ', pg_temp.zz_try(fx, 'authenticated', 'care-home/' || tA || '/@N@-0.pdf'));
  res := res || format('| anon=%s ', pg_temp.zz_try(fx, 'anon', 'care-home/' || tA || '/@N@-0.jpg'));
  -- every real overseer login, as she is
  for o in select up.id, up.is_active from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where public.normalize_role(fa.assigned_role) = 'home_overseer' order by up.id loop
    perform set_config('request.jwt.claims', json_build_object('sub', o.id, 'role', 'authenticated')::text, true);
    homes := array(select public.overseer__work_homes());
    select id into tA from public.task where facility_id = any (homes) limit 1;
    select id into tB from public.task where facility_id is not null and not (facility_id = any (homes)) limit 1;
    res := res || format('| ovr %s active=%s homes=%s own=%s other=%s notask=%s pdf=%s ', left(o.id::text, 8), o.is_active, coalesce(cardinality(homes), 0),
           case when tA is null then 'no-task' else pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || tA || '/@N@-0.jpg') end,
           case when tB is null then 'no-task' else pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || tB || '/@N@-0.jpg') end,
           pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || ghost || '/@N@-0.jpg'),
           case when tA is null then 'no-task' else pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || tA || '/@N@-0.pdf') end);
  end loop;
  -- the same overseers, now ALSO holding a home_admin row (second role row): the overseer lock still decides, so own = Y and other = n
  for o in select up.id, up.email, up.is_active from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where public.normalize_role(fa.assigned_role) = 'home_overseer' order by up.id loop
    insert into public.functional_assignment(user_email, assigned_role, additional_roles) values (o.email, 'home_admin', '[]'::jsonb) returning id into extra;
    perform set_config('request.jwt.claims', json_build_object('sub', o.id, 'role', 'authenticated')::text, true);
    homes := array(select public.overseer__work_homes());
    select id into tA from public.task where facility_id = any (homes) limit 1;
    select id into tB from public.task where facility_id is not null and not (facility_id = any (homes)) limit 1;
    res := res || format('| ovr+home_admin %s active=%s own=%s other=%s ', left(o.id::text, 8), o.is_active,
           case when tA is null then 'no-task' else pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || tA || '/@N@-0.jpg') end,
           case when tB is null then 'no-task' else pg_temp.zz_try(o.id, 'authenticated', 'care-home/' || tB || '/@N@-0.jpg') end);
    delete from public.functional_assignment where id = extra;
  end loop;
  return res;
end $f$;

create temp table zz_out(phase text, res text);
insert into zz_out select 'BEFORE', pg_temp.zz_matrix();

