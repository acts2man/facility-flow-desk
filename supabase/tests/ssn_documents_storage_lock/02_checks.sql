-- Rolled-back live proof for 20261216003000_ssn_documents_storage_lock.sql.
-- assemble.sh prepends the migration text inside the same transaction; this block always ends in
-- RAISE EXCEPTION, so nothing persists. Logins are picked by ROLE, one active login per role.
do $$
declare
  r record; rep text := ''; fails int := 0;
  n_locked int; n_rd_total int; n_seen_locked int; n_seen_other int; n_upd int; n_del int;
  v_doc uuid; v_name text; v_err text; v_res uuid; v_new uuid; v_cnt_before int; v_cnt_after int;
begin
  select count(*) into n_locked from public.resident_locked_object;
  select count(*) into n_rd_total from storage.objects where bucket_id = 'resident-documents';
  rep := rep || E'\nlocked list rows=' || n_locked
    || ' | locked rows that match a real object=' || (select count(*) from public.resident_locked_object l
         join storage.objects o on o.bucket_id = l.bucket_id and o.name = l.object_name)
    || ' | resident-documents objects=' || n_rd_total;
  if (select count(*) from public.resident_locked_object l join storage.objects o
        on o.bucket_id = l.bucket_id and o.name = l.object_name) <> 11 then
    fails := fails + 1; rep := rep || '  <-- FAIL expected 11 real locked objects';
  end if;

  select d.id, d.resident_id, l.object_name into v_doc, v_res, v_name
    from public.resident_document d join public.resident_locked_object l on l.document_id = d.id
    join storage.objects o on o.bucket_id = l.bucket_id and o.name = l.object_name limit 1;

  for r in
    select distinct on (fa.assigned_role) fa.assigned_role as label, up.id as uid
      from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where up.is_active and fa.assigned_role in ('app_manager','executive_director','office_manager',
           'accounting_manager','resident_services_coordinator','compliance_manager','home_director',
           'placement_agent','home_overseer','caregiver','it_department')
     order by fa.assigned_role, up.id
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into n_seen_locked from storage.objects o
     where o.bucket_id = 'resident-documents' and exists (select 1 from unnest(array[v_name]) x where x = o.name);
    select count(*) into n_seen_other from storage.objects o where o.bucket_id = 'resident-documents';
    begin
      update storage.objects set metadata = metadata where bucket_id = 'resident-documents' and name = v_name;
      get diagnostics n_upd = row_count;
    exception when others then n_upd := 0;
    end;
    begin
      delete from storage.objects where bucket_id = 'resident-documents' and name = v_name;
      get diagnostics n_del = row_count;
    exception when others then n_del := 0;
    end;
    begin
      update public.resident_document set document_type = 'other' where id = v_doc;
      get diagnostics n_upd = row_count;
      -- A login that cannot see the row at all (an overseer outside her homes) changes nothing.
      v_err := case when n_upd = 0 then 'retype matched no row' else 'retype ALLOWED' end;
    exception when others then v_err := 'retype refused ' || sqlstate;
    end;
    execute 'reset role';
    rep := rep || E'\n' || r.label || ' | sees locked=' || n_seen_locked || ' | sees resident-documents=' || n_seen_other
      || ' | update locked=' || n_upd || ' | delete locked=' || n_del || ' | ' || v_err;
    if n_seen_locked <> 0 or n_upd <> 0 or n_del <> 0 or v_err like '%ALLOWED' then
      fails := fails + 1; rep := rep || '  <-- FAIL';
    end if;
  end loop;

  -- A NEW Cheema row added by a signed-in login locks its file at once.
  select count(*) into v_cnt_before from public.resident_locked_object;
  perform set_config('request.jwt.claims', json_build_object('sub', (select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.is_active and fa.assigned_role = 'resident_services_coordinator' limit 1), 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.resident_document (resident_id, document_type, document_name, file_url)
  values (v_res, 'social_security_card', 'proof', 'https://example.invalid/storage/v1/object/public/resident-documents/' || v_res || '/proof-only.pdf')
  returning id into v_new;
  execute 'reset role';
  select count(*) into v_cnt_after from public.resident_locked_object;
  rep := rep || E'\nnew SS Card row by RSC: locked list ' || v_cnt_before || ' -> ' || v_cnt_after;
  if v_cnt_after <> v_cnt_before + 1 then fails := fails + 1; rep := rep || '  <-- FAIL'; end if;

  -- The table owner (service role / postgres) still sees every locked object.
  rep := rep || E'\nowner sees locked objects=' || (select count(*) from storage.objects o join public.resident_locked_object l
      on l.bucket_id = o.bucket_id and l.object_name = o.name);
  rep := rep || E'\nanon may call is_locked_resident_object: ' || has_function_privilege('anon', 'public.is_locked_resident_object(text,text)', 'execute')
    || ' | authenticated may read the list table: ' || has_table_privilege('authenticated', 'public.resident_locked_object', 'select');

  raise exception E'PROOF REPORT (rolled back) failures=% %', fails, rep;
end $$;
