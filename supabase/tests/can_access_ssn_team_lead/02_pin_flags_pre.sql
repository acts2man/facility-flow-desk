-- PART 1 of the live proof for 20261211060758_pin_status_docs_flag_team_lead_pin.sql.
-- assemble_pin_proof.sh builds ONE batch:  begin; <this file> <the migration file> <03_pin_flags_post.sql> rollback;
-- It always ends in RAISE EXCEPTION, so nothing is kept. Nothing here is run on live by itself.

create temp table _rep (n serial, ok boolean, line text);

-- Probe one login exactly as a signed-in caller would reach each door.
-- `status` / `verify` are the two RPCs (SECURITY DEFINER, read auth.uid() from the claim).
-- The counts run under the real `authenticated` role, so row security and storage policies apply.
-- -1 means the read was refused outright (insufficient privilege); 0 means allowed but sees nothing.
create function pg_temp.probe(p_uid uuid) returns jsonb language plpgsql as $f$
declare j jsonb; n bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
  j := jsonb_build_object(
    'status', public.sensitive_doc_pin_status(),
    'verify', public.verify_sensitive_doc_pin('999999', 'view', null, null)->>'error');
  execute 'set local role authenticated';
  begin select count(*) into n from storage.objects where bucket_id in ('resident-sensitive-documents','staff-sensitive-documents');
  exception when others then n := -1; end;
  j := j || jsonb_build_object('locked_objects', n);
  begin select count(*) into n from public.resident_document_secure_file; exception when others then n := -1; end;
  j := j || jsonb_build_object('secure_file_rows', n);
  begin select count(*) into n from public.staff_sensitive_document; exception when others then n := -1; end;
  j := j || jsonb_build_object('staff_locked_rows', n);
  begin select count(*) into n from public.sensitive_doc_access_log; exception when others then n := -1; end;
  j := j || jsonb_build_object('doc_log_rows', n);
  begin select count(*) into n from public.staff_sensitive_doc_access_log; exception when others then n := -1; end;
  j := j || jsonb_build_object('staff_doc_log_rows', n);
  -- Cheema / SS Card: NOT server-locked today (public bucket path + open policies). Measured, not asserted.
  begin select count(*) into n from public.resident_document
         where document_type in ('cheema_packet','social_security_card') and coalesce(file_url,'') <> '';
  exception when others then n := -1; end;
  j := j || jsonb_build_object('cheema_ss_rows_with_file', n);
  begin select count(*) into n from storage.objects where bucket_id = 'resident-documents'; exception when others then n := -1; end;
  j := j || jsonb_build_object('resident_documents_objects', n);
  execute 'reset role';
  return j;
end $f$;

create temp table _logins as
  select distinct on (up.id) up.id as uid, up.email, normalize_role(fa.assigned_role) as role
    from user_profile up join functional_assignment fa on fa.user_email = up.email
   where coalesce(up.is_active, true);

create temp table _pre (uid uuid primary key, email text, role text, j jsonb);

do $$
declare r record; v_def_status text; v_def_set text;
begin
  -- the live definitions are what this change was written against
  select md5(pg_get_functiondef(p.oid)) into v_def_status from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='sensitive_doc_pin_status';
  select md5(pg_get_functiondef(p.oid)) into v_def_set from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='set_sensitive_doc_pin';
  insert into _rep(ok,line) values
    (v_def_status = '80d0d335babbd071e2c72bec021c199e', 'BEFORE sensitive_doc_pin_status md5 = ' || v_def_status || ' (expected live 80d0d335...)'),
    (v_def_set    = '404b30cdae2b5c2ae679d036ab98b560', 'BEFORE set_sensitive_doc_pin  md5 = ' || v_def_set    || ' (expected live 404b30cd...)');

  for r in select * from _logins order by role, email loop
    insert into _pre values (r.uid, r.email, r.role, pg_temp.probe(r.uid));
  end loop;
  perform set_config('request.jwt.claims', '', true);
end $$;
