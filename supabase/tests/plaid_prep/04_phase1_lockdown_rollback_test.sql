-- Phase 1 lockdown: real-role proof, BEFORE and AFTER, in one implicit
-- transaction that ends in RAISE EXCEPTION (nothing persists). Run as ONE string:
--   (A) PRE block   (B) the migration file   (C) POST block (raises the report)
-- PRE shows what is allowed today; POST shows what is allowed after.
-- Uses only random uuids for function-denial probes (no real rows touched), one
-- throwaway deposit row, and ONE real unlinked payment (linked then rolled back).

-- (A) PRE ---------------------------------------------------------------------
create temp table zz_ids(k text primary key, val text);
create temp table zz_pre(j jsonb);
do $a$
declare r jsonb := '{}'; dep uuid; pay uuid;
  acct constant uuid := '34f813c3-f811-44e5-8eb4-2e44bd49b7a2';
  sigs text[] := array['public.unreconcile_deposit(uuid)','public.reconcile_deposit_to_payment(uuid,uuid)','public.reconcile_deposit_to_payments(uuid,uuid[],uuid[])','public.apply_vendor_rules(uuid[],boolean)','public.recompute_has_matched_payments(uuid)','public.edit_payment_amount(uuid,numeric,text)'];
begin
  insert into zz_ids values ('n_bt', (select count(*) from public.bank_transaction)::text),
    ('n_ba', (select count(*) from public.bank_account)::text),
    ('h_bt', (select md5(string_agg(concat_ws('|',id,bank_account_id,transaction_date,amount,direction,description,status,notes,has_matched_payments), ',' order by id)) from public.bank_transaction)),
    ('trg_acl', (select string_agg(proname||':'||coalesce(proacl::text,'null'), ';' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname in ('trg_sync_has_matched_payments','trg_guard_has_matched_payments')));
  insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description) values (acct,current_date,1,'credit','TEST deposit') returning id into dep;
  insert into zz_ids values ('dep', dep::text);
  select id into pay from public.accounting_payment where bank_transaction_id is null and coalesce(is_soft_deleted,false)=false order by id limit 1;
  insert into zz_ids values ('pay', coalesce(pay::text,''));
  -- BEFORE: catalog facts only (the functions are NOT called here).
  r := r || jsonb_build_object('anon_exec_on_six', (select count(*) from unnest(sigs) s where has_function_privilege('anon', s, 'execute')),
    'anon_exec_per_function', (select jsonb_object_agg(s, has_function_privilege('anon', s, 'execute')) from unnest(sigs) s),
    'PUBLIC_grants_on_six', (select count(*) from pg_proc p, aclexplode(p.proacl) a where p.oid = any (array(select s::regprocedure::oid from unnest(sigs) s)) and a.grantee = 0));
  r := r || jsonb_build_object('anon_table_privs', (select string_agg(p, ',') from unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege('anon','public.bank_transaction',p)),
    'authenticated_table_privs', (select string_agg(p, ',') from unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege('authenticated','public.bank_transaction',p)),
    'policies', (select jsonb_agg(policyname||':'||cmd order by policyname) from pg_policies where tablename='bank_transaction'));
  insert into zz_pre values (r);
end $a$;

-- (B) the migration goes here ---------------------------------------------------

-- (C) POST --------------------------------------------------------------------
do $c$
declare r jsonb := '{}'; v text; fn text; dep uuid := (select val::uuid from zz_ids where k='dep');
  pay uuid := nullif((select val from zz_ids where k='pay'),'')::uuid; rnd uuid := gen_random_uuid(); res jsonb; n int; role_ text;
  acct constant uuid := '34f813c3-f811-44e5-8eb4-2e44bd49b7a2';
  calls text[] := array[
    'public.unreconcile_deposit(%L::uuid)',
    'public.reconcile_deposit_to_payment(%L::uuid, %L::uuid)',
    'public.reconcile_deposit_to_payments(%L::uuid, array[]::uuid[], array[]::uuid[])',
    'public.apply_vendor_rules(array[]::uuid[], true)',
    'public.recompute_has_matched_payments(%L::uuid)',
    'public.edit_payment_amount(%L::uuid, 1, ''x'')'];
  sigs text[] := array['public.unreconcile_deposit(uuid)','public.reconcile_deposit_to_payment(uuid,uuid)','public.reconcile_deposit_to_payments(uuid,uuid[],uuid[])','public.apply_vendor_rules(uuid[],boolean)','public.recompute_has_matched_payments(uuid)','public.edit_payment_amount(uuid,numeric,text)'];
begin
  -- 1. anon really CALLS each function ('select ' || call). Only SQLSTATE 42501 counts as denied.
  --    42601 (syntax error) = TEST ERROR; anything else, including a clean run, = NOT DENIED.
  foreach fn in array calls loop
    set local role anon;
    begin
      execute 'select ' || case when fn like '%L%L%' then format(fn, rnd, rnd) when fn like '%L%' then format(fn, rnd) else fn end;
      v := 'NOT DENIED (function ran, no error)';
    exception
      when sqlstate '42501' then v := 'denied 42501';
      when sqlstate '42601' then v := 'TEST ERROR (sqlstate 42601)';
      when others then v := 'NOT DENIED (sqlstate '||sqlstate||')';
    end;
    reset role;
    r := r || jsonb_build_object('POST_anon_'||split_part(split_part(fn,'(',1),'.',2), v);
  end loop;
  -- 2. grants matrix for the six functions
  r := r || jsonb_build_object('PUBLIC_grants_on_six', (select count(*) from pg_proc p, aclexplode(p.proacl) a where p.oid = any (array(select s::regprocedure::oid from unnest(sigs) s)) and a.grantee = 0),
    'anon_exec_on_six', (select count(*) from unnest(sigs) s where has_function_privilege('anon', s, 'execute')),
    'authenticated_exec_on_six', (select count(*) from unnest(sigs) s where has_function_privilege('authenticated', s, 'execute')),
    'service_role_exec_on_six', (select count(*) from unnest(sigs) s where has_function_privilege('service_role', s, 'execute')),
    'trigger_fn_acls_unchanged', (select string_agg(proname||':'||coalesce(proacl::text,'null'), ';' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname in ('trg_sync_has_matched_payments','trg_guard_has_matched_payments')) = (select val from zz_ids where k='trg_acl'));
  -- 3. authenticated: normal flows still work
  set local role authenticated;
  begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description) values (acct,current_date,2,'debit','TEST csv-style insert'); v:='ok'; exception when others then v:='FAILED '||sqlstate||' '||sqlerrm; end;
  r := r || jsonb_build_object('authenticated_csv_style_insert', v);
  if pay is null then
    r := r || jsonb_build_object('authenticated_deposit_match', 'SKIPPED: no unlinked payment found');
  else
    res := public.reconcile_deposit_to_payment(dep, pay);
    reset role;
    r := r || jsonb_build_object('authenticated_deposit_match_result', res,
      'deposit_after_match', (select status||' matched='||has_matched_payments from public.bank_transaction where id=dep),
      'payment_linked', (select bank_transaction_id = dep from public.accounting_payment where id=pay));
    set local role authenticated;
    res := public.unreconcile_deposit(dep);
    r := r || jsonb_build_object('authenticated_unreconcile_result', res->>'ok');
    reset role;
    r := r || jsonb_build_object('deposit_after_unreconcile', (select status||' matched='||has_matched_payments from public.bank_transaction where id=dep));
    set local role authenticated;
  end if;
  begin
    update public.bank_transaction set vendor_name='TEST vendor', receipt_url='https://example.test/r', status='coded' where id=dep;
    get diagnostics n = row_count; v := case when n=1 then 'ok (1 row)' else 'FAILED rows='||n end;
  exception when others then v:='FAILED '||sqlstate||' '||sqlerrm; end;
  r := r || jsonb_build_object('authenticated_expense_coding_update', v);
  begin update public.bank_transaction set source='plaid' where id=dep; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501 (Plaid guard still works)'; end;
  r := r || jsonb_build_object('authenticated_set_source_plaid', v);
  -- 4. authenticated and anon: delete / truncate must be denied
  foreach role_ in array array['authenticated','anon'] loop
    reset role; execute format('set local role %I', role_);
    begin delete from public.bank_transaction where id=dep; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='denied 42501'; end;
    r := r || jsonb_build_object(role_||'_delete', v);
    begin truncate public.bank_transaction; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='denied 42501'; end;
    r := r || jsonb_build_object(role_||'_truncate', v);
  end loop;
  reset role; set local role anon;
  begin perform count(*) from public.bank_transaction; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='denied 42501'; end;
  r := r || jsonb_build_object('anon_select', v);
  begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description) values (acct,current_date,1,'debit','x'); v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='denied 42501'; end;
  r := r || jsonb_build_object('anon_insert', v);
  reset role;
  -- 5. service_role: Plaid-style insert + delete still work
  set local role service_role;
  begin
    insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,source,plaid_transaction_id,pending) values (acct,current_date,3,'debit','TEST plaid-style','plaid','phase1_test_1',true);
    delete from public.bank_transaction where plaid_transaction_id='phase1_test_1'; get diagnostics n = row_count;
    v := case when n=1 then 'ok (insert + delete)' else 'FAILED' end;
  exception when others then v:='FAILED '||sqlstate||' '||sqlerrm; end;
  r := r || jsonb_build_object('service_role_plaid_style_insert', v);
  reset role;
  -- 6. nothing existing changed
  r := r || jsonb_build_object('policies_after', (select jsonb_agg(policyname||':'||cmd order by policyname) from pg_policies where tablename='bank_transaction'),
    'anon_table_privs_after', coalesce((select string_agg(p, ',') from unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege('anon','public.bank_transaction',p)),'none'),
    'authenticated_table_privs_after', (select string_agg(p, ',') from unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege('authenticated','public.bank_transaction',p)),
    'bank_account_rows_before_after', (select val from zz_ids where k='n_ba')||' / '||(select count(*) from public.bank_account),
    'bank_transaction_rows_before', (select val from zz_ids where k='n_bt'),
    'existing_rows_content_identical', (select md5(string_agg(concat_ws('|',id,bank_account_id,transaction_date,amount,direction,description,status,notes,has_matched_payments), ',' order by id)) from public.bank_transaction where id <> dep and description not like 'TEST %') = (select val from zz_ids where k='h_bt'));
  raise exception E'PHASE1_REPORT\n--- BEFORE (today) ---\n%\n--- AFTER ---\n%', jsonb_pretty((select j from zz_pre)), jsonb_pretty(r);
end $c$;
