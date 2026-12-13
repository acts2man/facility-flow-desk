-- Rolled-back live proof for 20261212194760_private_bucket_role_rules_home_admin_overseer.sql (see assemble.sh); the final RAISE rolls everything back.
-- Method: one real active login (a placement agent) is the fixture; inside the transaction its functional role is set to each seat in turn and every
-- probe runs as the Postgres role `authenticated` with that login's claims (real RLS + real storage policies). The real overseer logins are probed
-- with their own claims. Probes: READ (can the row of a sample object be seen), ADD (INSERT accepted), REPLACE (UPDATE touched the row).
-- Delete is not probed (storage.protect_delete blocks direct deletes); its policies are compared by text before / after instead.
-- Y = allowed, n = refused. Matrix runs BEFORE the migration (today) and AFTER it.
create or replace function pg_temp.zz_p(p_uid uuid, p_role text) returns text language plpgsql as $f$
declare r text := ''; n int; b text; k text; nm text; ids text[] := array['comm','disch','photo','chf_non','chf_staff'];
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  -- READ
  r := 'rd[';
  foreach k in array ids loop
    b := case k when 'comm' then 'communication-attachments' when 'disch' then 'discharge-paperwork' when 'photo' then 'resident-photos' else 'care-home-files' end;
    r := r || k || '=' || case when exists (select 1 from storage.objects o where o.bucket_id = b and o.name = current_setting('zz.' || k)) then 'Y' else 'n' end || ' ';
  end loop;
  r := r || '] add[';
  foreach b in array array['communication-attachments','discharge-paperwork','resident-photos'] loop
    nm := 'zzprobe/' || gen_random_uuid() || '.txt';
    begin
      insert into storage.objects(bucket_id, name, owner, owner_id) values (b, nm, p_uid, p_uid::text);
      r := r || left(b, 5) || '=Y ';
    exception when others then r := r || left(b, 5) || '=n '; end;
  end loop;
  r := r || '] rep[';
  foreach k in array array['comm','disch'] loop
    b := case k when 'comm' then 'communication-attachments' else 'discharge-paperwork' end;
    begin
      update storage.objects set metadata = metadata where bucket_id = b and name = current_setting('zz.' || k);
      get diagnostics n = row_count;
      r := r || k || '=' || case when n > 0 then 'Y' else 'n' end || ' ';
    exception when others then r := r || k || '=n '; end;
  end loop;
  reset role;
  return r || ']';
end $f$;

create or replace function pg_temp.zz_matrix() returns text language plpgsql as $f$
declare fx uuid; fxem text; r text; res text := ''; o record;
  seats text[] := array['home_admin','caregiver','care_home_staff','placement_agent','office_manager','executive_director','app_manager','accounting_manager',
                        'resident_services_coordinator','compliance_manager','home_director','it_department'];
begin
  select up.id, up.email into fx, fxem from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'placement_agent' order by up.id limit 1;
  foreach r in array seats loop
    update public.functional_assignment set assigned_role = r, additional_roles = '[]'::jsonb where lower(user_email) = lower(fxem);
    res := res || E'\n  ' || rpad(r, 30) || pg_temp.zz_p(fx, 'authenticated');
  end loop;
  res := res || E'\n  ' || rpad('anon', 30) || pg_temp.zz_p(fx, 'anon');
  for o in select up.id, up.is_active from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where public.normalize_role(fa.assigned_role) = 'home_overseer' order by up.is_active desc, up.id loop
    res := res || E'\n  ' || rpad('overseer ' || left(o.id::text, 8) || case when o.is_active then ' active' else ' inactive' end, 30) || pg_temp.zz_p(o.id, 'authenticated');
  end loop;
  return res;
end $f$;

do $s$ begin
  perform set_config('zz.comm',    (select name from storage.objects where bucket_id = 'communication-attachments' order by name limit 1), true);
  perform set_config('zz.disch',   (select name from storage.objects where bucket_id = 'discharge-paperwork' order by name limit 1), true);
  perform set_config('zz.photo',   (select name from storage.objects where bucket_id = 'resident-photos' order by name limit 1), true);
  perform set_config('zz.chf_non', (select name from storage.objects where bucket_id = 'care-home-files' and not public.storage_is_staff_document(name) order by name limit 1), true);
  perform set_config('zz.chf_staff', (select name from storage.objects where bucket_id = 'care-home-files' and public.storage_is_staff_document(name) order by name limit 1), true);
end $s$;
create temp table zz_out(phase text, res text);
insert into zz_out select 'BEFORE', pg_temp.zz_matrix();
create temp table zz_pol as select polname, md5(coalesce(pg_get_expr(polqual, polrelid), '') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '')) h from pg_policy where polrelid = 'storage.objects'::regclass;
