-- PART 2: runs after the migration text, in the same transaction.
do $$
declare
  r record; v_post jsonb; v_pre jsonb; v_ok boolean; v_exp boolean; v_line text;
  v_err text; v_i int; v_res jsonb; v_staff uuid; v_ins text;
  v_s0 text; v_set text; v_md5_status text; v_md5_set text;
  c_new_status text := E'    ''can_access'',      (_can_access_sensitive_docs() or _can_access_ssn()),\n    ''can_access_docs'', _can_access_sensitive_docs(),\n';
  c_old_status text := E'    ''can_access'',   _can_access_sensitive_docs(),\n';
  c_new_gate   text := E'  if not (_can_access_sensitive_docs() or _can_access_ssn()) then\n';
  c_old_gate   text := E'  if not _can_access_sensitive_docs() then\n';
begin
  -- 1. live + exactly the stated change: reverse it and the md5 is live's again
  select md5(replace(pg_get_functiondef(p.oid), c_new_status, c_old_status)) into v_md5_status
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='sensitive_doc_pin_status';
  select md5(replace(pg_get_functiondef(p.oid), c_new_gate, c_old_gate)) into v_md5_set
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='set_sensitive_doc_pin';
  insert into _rep(ok,line) values
    (v_md5_status = '80d0d335babbd071e2c72bec021c199e', 'sensitive_doc_pin_status: reversing the one change gives live md5 ' || v_md5_status),
    (v_md5_set    = '404b30cdae2b5c2ae679d036ab98b560', 'set_sensitive_doc_pin: reversing the one change gives live md5 ' || v_md5_set);
  insert into _rep(ok,line)
  select (not p.prosecdef) = false and p.proconfig::text like '%search_path=public, pg_temp%' and p.provolatile = (case p.proname when 'sensitive_doc_pin_status' then 's' else 'v' end)::"char",
         p.proname || ': SECURITY DEFINER, search_path pinned, volatility ' || p.provolatile || ', acl ' || coalesce(p.proacl::text,'default')
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('sensitive_doc_pin_status','set_sensitive_doc_pin');
  insert into _rep(ok,line)
  select pg_get_functiondef(p.oid) not like '%compliance_manager%', p.proname || ' untouched (no compliance_manager in its body)'
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('_can_access_sensitive_docs','verify_sensitive_doc_pin','staff_sensitive_docs_list','_guard_pin_locked_resident_document','_check_sensitive_doc_pin');

  -- 2. every active login, before vs after
  for r in select * from _pre order by role, email loop
    v_pre := r.j;
    v_post := pg_temp.probe(r.uid);
    v_exp := (r.role in ('compliance_manager','resident_services_coordinator','office_manager','executive_director','app_manager','accounting_manager','it_department'));
    v_ok := (v_post->'status'->>'can_access')::boolean = v_exp                                                   -- new can_access = expected role list
        and (v_post->'status'->>'can_access_docs')::boolean = (v_pre->'status'->>'can_access')::boolean          -- docs flag = what can_access used to mean
        and (v_post->'status') - 'can_access' - 'can_access_docs' = (v_pre->'status') - 'can_access'              -- has_pin / locked / locked_until untouched
        and v_post->>'verify' is not distinct from v_pre->>'verify'                                              -- document unlock result identical
        and (v_post - 'status' - 'doc_log_rows' - 'staff_doc_log_rows') = (v_pre - 'status' - 'doc_log_rows' - 'staff_doc_log_rows')  -- every table / bucket count identical (the two log counts grow by the probe's own audit row, so they are excluded)
        and (r.role <> 'compliance_manager' or ((v_post->'status'->>'can_access_docs')::boolean = false and v_post->>'verify' = 'not_authorized'))
        and (v_post->>'locked_objects')::int <= 0 and (v_post->>'secure_file_rows')::int <= 0 and (v_post->>'staff_locked_rows')::int <= 0;
    insert into _rep(ok,line) values (v_ok, format('%-30s %-38s before can_access=%s | after can_access=%s docs=%s | verify=%s | locked_objects=%s secure_rows=%s staff_locked=%s',
      r.role, r.email, v_pre->'status'->>'can_access', v_post->'status'->>'can_access', v_post->'status'->>'can_access_docs',
      coalesce(v_post->>'verify','(gate passed)'), v_post->>'locked_objects', v_post->>'secure_file_rows', v_post->>'staff_locked_rows'));
  end loop;

  -- 3. the Team Lead PIN flow, for BOTH Team Lead logins (PIN row cleared inside this transaction only)
  select id into v_staff from staff limit 1;
  for r in select * from _pre where role = 'compliance_manager' order by email loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid::text, 'role', 'authenticated')::text, true);
    delete from sensitive_doc_pin where user_id = r.uid;
    v_s0 := public.sensitive_doc_pin_status()::text;
    insert into _rep(ok,line) values ((public.sensitive_doc_pin_status()->>'can_access')::boolean and not (public.sensitive_doc_pin_status()->>'can_access_docs')::boolean
        and not (public.sensitive_doc_pin_status()->>'has_pin')::boolean, r.email || ': status = ' || v_s0);
    insert into _rep(ok,line) values (public.set_ssn_pin(null,'123456')->>'error' = 'PIN_TOO_SIMPLE', r.email || ': weak PIN 123456 refused (PIN_TOO_SIMPLE)');
    insert into _rep(ok,line) values (public.set_ssn_pin(null,'12345')->>'error' = 'PIN must be exactly 6 digits', r.email || ': 5-digit PIN refused');
    v_res := public.set_ssn_pin(null,'135792');
    insert into _rep(ok,line) values ((v_res->>'success')::boolean, r.email || ': set_ssn_pin(null,''135792'') -> ' || v_res::text);
    insert into _rep(ok,line) values ((public.sensitive_doc_pin_status()->>'has_pin')::boolean and not (public.sensitive_doc_pin_status()->>'can_access_docs')::boolean,
        r.email || ': after set, has_pin=true and can_access_docs still false');
    insert into _rep(ok,line) select count(*) = 1, r.email || ': one sensitive_doc_access_log pin_set row written'
        from sensitive_doc_access_log where user_id = r.uid and action = 'pin_set';
    v_res := public.reveal_ssn('135792', null, null, null, null);
    insert into _rep(ok,line) values (v_res->>'error' = 'no_ssn_on_file', r.email || ': reveal_ssn with the right PIN gets past gate + PIN (answers ' || v_res::text || ')');
    -- documents: refused even with the CORRECT PIN
    v_res := public.verify_sensitive_doc_pin('135792','view',null,null);
    insert into _rep(ok,line) values (v_res->>'error' = 'not_authorized', r.email || ': verify_sensitive_doc_pin(correct PIN) -> ' || v_res::text);
    v_res := public.verify_sensitive_doc_pin('135792','upload',null,null);
    insert into _rep(ok,line) values (v_res->>'error' = 'not_authorized', r.email || ': verify_sensitive_doc_pin upload -> ' || v_res::text);
    v_res := public.verify_sensitive_doc_pin('135792','delete',null,null);
    insert into _rep(ok,line) values (v_res->>'error' = 'not_authorized', r.email || ': verify_sensitive_doc_pin delete -> ' || v_res::text);
    v_res := public.staff_sensitive_docs_list(v_staff);
    insert into _rep(ok,line) values (v_res->>'error' = 'not_authorized', r.email || ': staff_sensitive_docs_list -> ' || v_res::text);
    -- ACH / Credit Card form: a direct insert as the signed-in role is refused by the guard trigger
    execute 'set local role authenticated';
    begin
      insert into resident_document (resident_id, document_type, document_name) select id, 'ach_cc_form', 'proof' from resident limit 1;
      v_ins := 'INSERTED';
    exception when others then v_ins := sqlstate; end;
    execute 'reset role';
    insert into _rep(ok,line) values (v_ins = '42501', r.email || ': direct insert of an ach_cc_form row as authenticated -> ' || v_ins);
    -- 5 wrong tries lock for 15 minutes (shared lock, unchanged)
    v_err := '';
    for v_i in 1..5 loop
      v_res := public.reveal_ssn('246810', null, null, null, null);
      v_err := v_err || coalesce(v_res->>'error','?') || coalesce('(' || (v_res->>'attempts_remaining') || ' left)','') || ' ';
    end loop;
    insert into _rep(ok,line) values (v_res->>'error' = 'LOCKED' and (public.sensitive_doc_pin_status()->>'locked')::boolean, r.email || ': 5 wrong PINs -> ' || v_err || '; status.locked=true');
    v_res := public.reveal_ssn('135792', null, null, null, null);
    insert into _rep(ok,line) values (v_res->>'error' = 'LOCKED', r.email || ': correct PIN while locked -> ' || (v_res->>'error'));
  end loop;
  perform set_config('request.jwt.claims', '', true);

  -- 4. signed out
  insert into _rep(ok,line) select not (public.sensitive_doc_pin_status()->>'can_access')::boolean and not (public.sensitive_doc_pin_status()->>'can_access_docs')::boolean,
      'signed out: ' || public.sensitive_doc_pin_status()::text;

  -- 5. the report
  select string_agg(case when ok then 'PASS  ' else 'FAIL  ' end || line, E'\n' order by n) into v_line from _rep;
  raise exception E'ROLLBACK BY DESIGN - nothing kept\n%\n--- % pass, % fail ---', v_line,
    (select count(*) from _rep where ok), (select count(*) from _rep where not ok);
end $$;
