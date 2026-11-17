-- Live proof for 20261111143000_staff_sensitive_documents.sql.
--
-- HOW TO RUN: paste the migration file, then this file, as ONE batch (e.g. one
-- execute_sql call). This file ends in an unconditional RAISE EXCEPTION, so the
-- whole batch (migration included) always rolls back. The result you want is an
-- error whose message starts with DRYRUN_OK. Anything starting DRYRUN_FAIL names
-- the check that failed. Nothing is ever saved.

do $proof$
declare
  v_staff   uuid;
  v_admin   uuid;
  v_other   uuid;
  v_doc     uuid;
  r         jsonb;
  v_n       int := 0;
begin
  -- 1. bucket is private
  if not exists (select 1 from storage.buckets where id = 'staff-sensitive-documents' and public = false) then
    raise exception 'DRYRUN_FAIL: bucket missing or public';
  end if; v_n := v_n + 1;

  -- 2. browsers cannot touch the file table; log is read-only
  if has_table_privilege('authenticated', 'public.staff_sensitive_document', 'select')
     or has_table_privilege('authenticated', 'public.staff_sensitive_document', 'insert')
     or has_table_privilege('anon', 'public.staff_sensitive_document', 'select') then
    raise exception 'DRYRUN_FAIL: browser role has a grant on staff_sensitive_document';
  end if;
  if not has_table_privilege('authenticated', 'public.staff_sensitive_doc_access_log', 'select')
     or has_table_privilege('authenticated', 'public.staff_sensitive_doc_access_log', 'insert')
     or has_table_privilege('anon', 'public.staff_sensitive_doc_access_log', 'select') then
    raise exception 'DRYRUN_FAIL: log grants wrong';
  end if; v_n := v_n + 1;

  -- 3. function: authenticated yes, anon no
  if has_function_privilege('anon', 'public.staff_sensitive_docs_list(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.staff_sensitive_docs_list(uuid)', 'execute') then
    raise exception 'DRYRUN_FAIL: function grants wrong';
  end if; v_n := v_n + 1;

  -- 4. doc_type CHECK
  select id into v_staff from public.staff limit 1;
  if v_staff is null then raise exception 'DRYRUN_FAIL: no staff row to test with'; end if;
  begin
    insert into public.staff_sensitive_document (staff_id, doc_type, storage_path)
    values (v_staff, 'bogus', 'x/bogus');
    raise exception 'DRYRUN_FAIL: bogus doc_type was accepted';
  exception when check_violation then null;
  end; v_n := v_n + 1;

  insert into public.staff_sensitive_document
    (staff_id, doc_type, storage_path, original_file_name, uploaded_by_email)
  values (v_staff, 'w9', v_staff || '/w9/proof.pdf', 'secret-name.pdf', 'proof@example.com')
  returning id into v_doc;

  -- who can unlock (same rule the PIN already uses)
  select up.id into v_admin from public.user_profile up where up.role = 'admin' limit 1;
  select up.id into v_other from public.user_profile up
   where coalesce(up.role, '') <> 'admin'
     and not exists (select 1 from public.functional_assignment fa
                      where fa.user_email = up.email
                        and public.normalize_role(fa.assigned_role) = any (array[
                          'executive_director','office_manager','accounting_manager',
                          'resident_services_coordinator','app_manager','it_department']))
   limit 1;
  if v_admin is null or v_other is null then
    raise exception 'DRYRUN_FAIL: need one allowed and one not-allowed user to test with';
  end if;

  -- 5. as an allowed user: list works and leaks no name or path
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := public.staff_sensitive_docs_list(v_staff);
  if coalesce(r->>'success', '') <> 'true' or jsonb_array_length(r->'docs') < 1 then
    raise exception 'DRYRUN_FAIL: allowed user got %', r;
  end if;
  if r::text like '%storage_path%' or r::text like '%original_file_name%' or r::text like '%secret-name%' then
    raise exception 'DRYRUN_FAIL: list leaked a file name or path: %', r;
  end if;
  begin
    perform 1 from public.staff_sensitive_document limit 1;
    raise exception 'DRYRUN_FAIL: browser role could read the file table';
  exception when insufficient_privilege then null;
  end; v_n := v_n + 1;
  reset role;

  -- 6. as a not-allowed user: refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := public.staff_sensitive_docs_list(v_staff);
  if r->>'error' is distinct from 'not_authorized' then
    raise exception 'DRYRUN_FAIL: not-allowed user got %', r;
  end if; v_n := v_n + 1;
  reset role;

  raise exception 'DRYRUN_OK: % checks passed; rolling back', v_n;
end
$proof$;
