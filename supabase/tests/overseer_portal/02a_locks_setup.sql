-- Locks proof, part 1 (runs AFTER core + migration 2, BEFORE migration 3): twelve seats, their real roles, and what each can read now.
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
create temp table lu (label text primary key, uid uuid, email text, role text);
create temp table lt (k text primary key, v text);
do $s$
declare ids uuid[]; ems text[]; roles text[] := array['home_overseer','home_overseer','executive_director','compliance_manager','accounting_manager','placement_agent','home_director','resident_services_coordinator','office_manager','home_admin','caregiver','it_department'];
        labels text[] := array['A','B','exec','comp','acct','placement','homedir','rsc','office','homeadmin','caregiver','it'];
        i int; f1 uuid; f2 uuid; tbl text; u uuid; n bigint;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
      and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
    order by created_at limit 12) s;
  update public.user_profile set tab_access = '[]'::jsonb where id = any (ids);
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  for i in 1..12 loop
    insert into public.functional_assignment (user_email, assigned_role) values (ems[i], roles[i]);
    insert into lu values (labels[i], ids[i], ems[i], roles[i]);
  end loop;
  select id into f1 from public.facility where facility_type='main' and status='active' and home_number ~ '^\d+$' order by home_number::int limit 1;
  select id into f2 from public.facility where facility_type='main' and status='active' and home_number ~ '^\d+$' order by home_number::int desc limit 1;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email,'')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (ids[1], ems[1], f1), (ids[2], ems[2], f2);
  insert into lt values ('f1', f1::text), ('f2', f2::text);
  for i in 1..12 loop
    foreach tbl in array array['resident','resident_note','assignment','medication','medication_log','resident_document','resident_alert','resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy','bed','room','accounting_invoice','billing_profile_operational','care_home_file'] loop
      perform pg_temp.as_user(ids[i]);
      execute format('select count(*) from public.%I', tbl) into n;
      reset role;
      insert into lt values ('before.' || labels[i] || '.' || tbl, n::text);
    end loop;
  end loop;
end $s$;
