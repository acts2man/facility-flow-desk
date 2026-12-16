-- LIVE rolled-back setup (NOT RUN: runs only on Troy's go, in the same batch as the S1 migration, the Slice 1 migrations' effects,
-- the scorecard migration and the run file, which always ends in RAISE EXCEPTION). It borrows real logins the way the Slice 1 proof
-- does and gives them test roles INSIDE the transaction.
create temp table tu (label text primary key, uid uuid, email text);
create temp table tmeta (k text primary key, v uuid);
create temp table tres (n serial, ok boolean, msg text);
do $setup$
declare ids uuid[]; ems text[]; f1 uuid; f2 uuid;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 6) s;
  update public.user_profile set tab_access = '[]'::jsonb where id = any (ids);
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'executive_director'), (ems[4], 'caregiver'), (ems[5], 'home_admin'), (ems[6], 'caregiver');
  insert into tu values ('A', ids[1], ems[1]), ('B', ids[2], ems[2]), ('lead', ids[3], ems[3]), ('care', ids[4], ems[4]), ('hadm', ids[5], ems[5]), ('out', ids[6], ems[6]);
  select id into f1 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int limit 1;
  select id into f2 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int desc limit 1;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (ids[1], ems[1], f1), (ids[2], ems[2], f2);
  insert into tmeta values ('f1', f1), ('f2', f2);
  insert into public.overseer_practice_access (user_id) values (ids[1]) on conflict do nothing;
end $setup$;
