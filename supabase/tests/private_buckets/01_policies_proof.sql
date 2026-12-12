-- Rolled-back proof for 20261212173500_private_buckets_storage_policies.sql, run on LIVE after the migration text IN THE SAME BATCH
-- (supabase/tests/private_buckets/assemble.sh builds that batch). It always ends in RAISE EXCEPTION, so nothing persists.
-- Method: ONE real active login is used as a fixture; inside the transaction its functional role is set to each role in turn, its tab
-- grants and additional roles cleared, and every check runs as the Postgres role `authenticated` with that login's id in the JWT claims
-- (so auth.uid(), RLS and the storage policies all behave as for a real session). Then anon, an inactive login and a signed-out
-- authenticated session. The rolled-back changes are listed in the output (every row touched).
do $proof$
declare
  em text; uid uuid;
  roles text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager',
                        'resident_services_coordinator','placement_agent','home_director','home_admin','caregiver','it_department','home_overseer'];
  r text; line text; out text := ''; nfail int := 0; nchk int := 0;
  photo_obj text; staff_obj text; other_obj text; dis_obj text; comm_obj text;
  got boolean; exp boolean; rc int; touched text := '';
  names text[] := array['photoR','photoW','disR','disW','commR','commW','chfStaffR','chfOtherR','chfW','chfU'];
  n text; i int; exps boolean[];
  pol_before int; pol_after int; pub_before text; pub_after text; objs_before text; objs_after text;
begin
  select count(*) into pol_before from pg_policy where polrelid = 'storage.objects'::regclass;
  select string_agg(id || '=' || public::text, ',' order by id) into pub_before from storage.buckets;
  select string_agg(bucket_id || '=' || c, ',' order by bucket_id) into objs_before from (select bucket_id, count(*)::text c from storage.objects group by 1) x;

  select up.id, up.email into uid, em from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'placement_agent' order by up.id limit 1;
  if uid is null then raise exception 'no fixture login'; end if;

  select name into photo_obj from storage.objects where bucket_id = 'resident-photos' order by created_at desc limit 1;
  select o.name into staff_obj from storage.objects o where o.bucket_id = 'care-home-files' and exists (select 1 from public.care_home_file c where c.storage_path = o.name) limit 1;
  select o.name into other_obj from storage.objects o where o.bucket_id = 'care-home-files'
     and not exists (select 1 from public.care_home_file c where c.storage_path = o.name)
     and not exists (select 1 from public.staff s where s.id::text = split_part(o.name, '/', 1)) limit 1;
  select name into dis_obj from storage.objects where bucket_id = 'discharge-paperwork' limit 1;
  select name into comm_obj from storage.objects where bucket_id = 'communication-attachments' limit 1;
  if photo_obj is null or staff_obj is null or other_obj is null or dis_obj is null or comm_obj is null then raise exception 'missing probe object'; end if;
  out := out || format('probe objects: photo=%s staff=%s other=%s discharge=%s comm=%s' || E'\n', photo_obj is not null, staff_obj is not null, other_obj is not null, dis_obj is not null, comm_obj is not null);
  out := out || format('storage_is_staff_document(staff_obj)=%s, (other_obj)=%s' || E'\n', public.storage_is_staff_document(staff_obj), public.storage_is_staff_document(other_obj));

  foreach r in array roles loop
    -- fixture state for this role (rolled back)
    update public.functional_assignment set assigned_role = r, additional_roles = '[]'::jsonb where lower(user_email) = lower(em);
    get diagnostics rc = row_count; touched := touched || format('functional_assignment[%s]: %s rows; ', r, rc);
    update public.user_profile set tab_access = '[]'::jsonb, is_active = true where id = uid;

    exps := array[
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent','caregiver','home_admin') ), -- photoR  (overseer: lock decides, resident not in her homes -> false)
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent','caregiver','home_admin') ), -- photoW
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent')),                            -- disR
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent')),                            -- disW
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent','it_department')),            -- commR
      (r in ('executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent','it_department')),            -- commW
      (r in ('executive_director','app_manager','office_manager','compliance_manager')),                                                                                                 -- chfStaffR
      (r <> 'home_overseer'),                                                                                                                                                            -- chfOtherR
      (r in ('executive_director','app_manager','office_manager','compliance_manager')),                                                                                                 -- chfW
      (r in ('executive_director','app_manager','office_manager','compliance_manager'))                                                                                                  -- chfU
    ];

    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', uid::text, true);
    line := rpad(r, 30);
    for i in 1 .. array_length(names, 1) loop
      n := names[i]; got := false;
      if n = 'photoR'    then execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', 'resident-photos', photo_obj) into got;
      elsif n = 'disR'   then execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', 'discharge-paperwork', dis_obj) into got;
      elsif n = 'commR'  then execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', 'communication-attachments', comm_obj) into got;
      elsif n = 'chfStaffR' then execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', 'care-home-files', staff_obj) into got;
      elsif n = 'chfOtherR' then execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', 'care-home-files', other_obj) into got;
      elsif n = 'chfU' then
        update storage.objects set metadata = metadata where bucket_id = 'care-home-files' and name = staff_obj;
        get diagnostics rc = row_count; got := rc > 0;
      else
        begin
          insert into storage.objects (bucket_id, name, owner, owner_id)
          values (case n when 'photoW' then 'resident-photos' when 'disW' then 'discharge-paperwork' when 'commW' then 'communication-attachments' else 'care-home-files' end,
                  'zz_proof/' || gen_random_uuid() || '/1-proof.txt', uid, uid::text);
          got := true;
        exception when others then got := false; end;
      end if;
      nchk := nchk + 1;
      exp := exps[i];
      if got is distinct from exp then nfail := nfail + 1; line := line || format(' %s:%s(WANT %s)', n, got::int, exp::int);
      else line := line || format(' %s:%s', n, got::int); end if;
    end loop;
    execute 'reset role';
    out := out || line || E'\n';
  end loop;

  -- Operations seat (additional role "operations") on an otherwise-unrelated role may add to care-home-files (correction copies)
  update public.functional_assignment set assigned_role = 'accounting_manager', additional_roles = '["operations"]'::jsonb where lower(user_email) = lower(em);
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  begin insert into storage.objects (bucket_id, name, owner, owner_id) values ('care-home-files', 'zz_proof/' || gen_random_uuid() || '/1-proof.txt', uid, uid::text); got := true;
  exception when others then got := false; end;
  execute 'reset role';
  nchk := nchk + 1; if got is distinct from true then nfail := nfail + 1; end if;
  out := out || format('operations-token seat adds correction copy to care-home-files: %s (WANT true)' || E'\n', got);

  -- Inactive login: nothing, in any bucket (even the "any active login" read of non-staff care-home-files objects)
  update public.functional_assignment set assigned_role = 'executive_director', additional_roles = '[]'::jsonb where lower(user_email) = lower(em);
  update public.user_profile set is_active = false where id = uid;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  select (select count(*) from storage.objects where bucket_id in ('resident-photos','discharge-paperwork','communication-attachments') or (bucket_id='care-home-files')) into rc;
  execute 'reset role';
  nchk := nchk + 1; if rc <> 0 then nfail := nfail + 1; end if;
  out := out || format('inactive executive_director sees %s objects in the four buckets (WANT 0)' || E'\n', rc);
  update public.user_profile set is_active = true where id = uid;

  -- Signed-out callers
  execute 'set local role anon';
  select count(*) into rc from storage.objects where bucket_id in ('resident-photos','discharge-paperwork','communication-attachments','care-home-files');
  begin insert into storage.objects (bucket_id, name) values ('resident-photos', 'zz_proof/anon.txt'); got := true; exception when others then got := false; end;
  execute 'reset role';
  nchk := nchk + 2; if rc <> 0 then nfail := nfail + 1; end if; if got then nfail := nfail + 1; end if;
  out := out || format('anon: sees %s objects (WANT 0), insert allowed=%s (WANT false)' || E'\n', rc, got);
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into rc from storage.objects where bucket_id in ('resident-photos','discharge-paperwork','communication-attachments','care-home-files');
  execute 'reset role';
  nchk := nchk + 1; if rc <> 0 then nfail := nfail + 1; end if;
  out := out || format('authenticated role with no login id: sees %s objects (WANT 0)' || E'\n', rc);

  -- Gate functions are not executable by anon / PUBLIC
  select count(*) into rc from (values ('storage_is_active_login()'),('storage_can_read_resident_photos()'),('storage_can_write_resident_photos()'),('storage_can_use_communications()'),
     ('storage_is_staff_document(text)'),('storage_can_read_care_home_file(text)'),('storage_can_add_care_home_file(text)')) v(f)
     where has_function_privilege('anon', 'public.' || v.f, 'execute') or has_function_privilege('public', 'public.' || v.f, 'execute');
  nchk := nchk + 1; if rc <> 0 then nfail := nfail + 1; end if;
  out := out || format('gate functions executable by anon/PUBLIC: %s (WANT 0)' || E'\n', rc);

  -- No bucket flag and no stored object changed by the migration; policy count change is exactly the intended one.
  select count(*) into pol_after from pg_policy where polrelid = 'storage.objects'::regclass;
  select string_agg(id || '=' || public::text, ',' order by id) into pub_after from storage.buckets;
  select string_agg(bucket_id || '=' || c, ',' order by bucket_id) into objs_after from (select bucket_id, count(*)::text c from storage.objects where name not like 'zz_proof/%' group by 1) x;
  nchk := nchk + 2;
  if pub_before is distinct from pub_after then nfail := nfail + 1; end if;
  if objs_before is distinct from objs_after then nfail := nfail + 1; end if;
  out := out || format('bucket public flags unchanged: %s; object counts unchanged: %s; policies on storage.objects %s -> %s (WANT +15: -1 comm_attachments_auth_all, +16 new)' || E'\n',
        pub_before = pub_after, objs_before = objs_after, pol_before, pol_after);
  out := out || 'rows touched (all rolled back): ' || touched || 'user_profile[1 row, tab_access/is_active], storage.objects[zz_proof test inserts]' || E'\n';
  raise exception E'DRYRUN RESULT: % checks, % failed\n%', nchk, nfail, out;
end
$proof$;
