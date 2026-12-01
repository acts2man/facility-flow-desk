-- Plaid prep: live rollback proof. One implicit transaction that always ends in
-- RAISE EXCEPTION (the report is the error text), so nothing persists.
-- Run via execute_sql as ONE string, in this order:
--   (A) PRELUDE below   (B) the migration file   (C) the TEST DO block below
-- A) PRELUDE ------------------------------------------------------------------
create temp table zz_before as select
  (select count(*) from public.bank_account) ba,
  (select count(*) from public.bank_transaction) bt,
  (select md5(string_agg(concat_ws('|',id,llc_id,account_name,plaid_connected,active,notes), ',' order by id)) from public.bank_account) ba_hash,
  (select md5(string_agg(concat_ws('|',id,bank_account_id,transaction_date,amount,direction,description,status,notes,has_matched_payments), ',' order by id)) from public.bank_transaction) bt_hash;
-- C) TEST ---------------------------------------------------------------------
do $t$
declare
  r jsonb := '{}'; b record; a record; v text; v2 text; it uuid := gen_random_uuid(); n int; sec uuid;
  acct constant uuid := '34f813c3-f811-44e5-8eb4-2e44bd49b7a2';
begin
  select * into b from zz_before;
  select (select count(*) from public.bank_account) ba, (select count(*) from public.bank_transaction) bt,
    (select md5(string_agg(concat_ws('|',id,llc_id,account_name,plaid_connected,active,notes), ',' order by id)) from public.bank_account) ba_hash,
    (select md5(string_agg(concat_ws('|',id,bank_account_id,transaction_date,amount,direction,description,status,notes,has_matched_payments), ',' order by id)) from public.bank_transaction) bt_hash
    into a;
  r := r || jsonb_build_object('bank_account_before', b.ba, 'bank_account_after', a.ba,
    'bank_transaction_before', b.bt, 'bank_transaction_after', a.bt,
    'bank_account_content_identical', b.ba_hash = a.ba_hash, 'bank_transaction_content_identical', b.bt_hash = a.bt_hash,
    'new_cols_present', (select count(*) from information_schema.columns where table_name='bank_transaction' and column_name in ('plaid_transaction_id','source','pending')),
    'rows_source_csv', (select count(*) from public.bank_transaction where source='csv'),
    'rows_pending_true', (select count(*) from public.bank_transaction where pending),
    'rows_with_plaid_id', (select count(*) from public.bank_transaction where plaid_transaction_id is not null),
    'tables_exist', jsonb_build_array(to_regclass('public.plaid_item') is not null, to_regclass('public.plaid_item_account') is not null),
    'unique_index_partial', (select indexdef from pg_indexes where indexname='bank_transaction_plaid_transaction_id_uniq'),
    'rls_on', (select jsonb_agg(relrowsecurity) from pg_class where oid in ('public.plaid_item'::regclass,'public.plaid_item_account'::regclass)),
    'policies_on_plaid_tables', (select count(*) from pg_policies where tablename like 'plaid_item%'),
    'anon_authenticated_table_privs', (select count(*) from (values ('anon'),('authenticated')) u(role), (values ('public.plaid_item'),('public.plaid_item_account')) t(tbl), (values ('select'),('insert'),('update'),('delete'),('truncate'),('references'),('trigger')) p(priv) where has_table_privilege(u.role, t.tbl, p.priv)),
    'service_role_can_select', has_table_privilege('service_role','public.plaid_item','select'),
    'fn_exec_anon_auth', jsonb_build_array(has_function_privilege('anon','public.plaid_get_access_token(uuid)','execute'), has_function_privilege('authenticated','public.plaid_get_access_token(uuid)','execute'), has_function_privilege('authenticated','public.plaid_store_access_token(uuid,text)','execute')),
    'fn_exec_service_role', has_function_privilege('service_role','public.plaid_get_access_token(uuid)','execute'));

  -- anon / authenticated: real attempts as those roles
  foreach v in array array['anon','authenticated'] loop
    execute format('set local role %I', v);
    begin perform count(*) from public.plaid_item; v2 := 'READ ALLOWED (BAD)'; exception when insufficient_privilege then v2 := 'denied 42501'; end;
    r := r || jsonb_build_object(v||'_select_plaid_item', v2);
    begin perform count(*) from public.plaid_item_account; v2 := 'READ ALLOWED (BAD)'; exception when insufficient_privilege then v2 := 'denied 42501'; end;
    r := r || jsonb_build_object(v||'_select_plaid_item_account', v2);
    begin perform public.plaid_get_access_token(it); v2 := 'CALL ALLOWED (BAD)'; exception when insufficient_privilege then v2 := 'denied 42501'; end;
    r := r || jsonb_build_object(v||'_get_token_fn', v2);
    begin perform public.plaid_store_access_token(it,'x'); v2 := 'CALL ALLOWED (BAD)'; exception when insufficient_privilege then v2 := 'denied 42501'; end;
    r := r || jsonb_build_object(v||'_store_token_fn', v2);
    begin perform 1 from vault.decrypted_secrets limit 1; v2 := 'VAULT READ ALLOWED (BAD)'; exception when insufficient_privilege then v2 := 'denied 42501'; end;
    r := r || jsonb_build_object(v||'_vault_view', v2);
    reset role;
  end loop;

  -- service_role: full round trip with a fake token
  set local role service_role;
  insert into public.plaid_item(id, plaid_item_id, institution_name) values (it, 'test_item_'||it, 'TEST Wells Fargo');
  insert into public.plaid_item_account(plaid_item_uuid, plaid_account_id, bank_account_id, mask) values (it, 'test_acct_'||it, acct, '1364');
  perform public.plaid_store_access_token(it, 'access-sandbox-FAKE-TOKEN');
  v := public.plaid_get_access_token(it);
  update public.plaid_item set status='login_required' where id=it;
  begin update public.plaid_item set status='bogus' where id=it; v2 := 'BAD'; exception when check_violation then v2 := 'check ok'; end;
  reset role;
  select access_token_secret_id into sec from public.plaid_item where id = it;
  r := r || jsonb_build_object('service_role_roundtrip_token_ok', v = 'access-sandbox-FAKE-TOKEN',
    'status_check_rejects_bogus', v2,
    'token_stored_encrypted_not_plaintext', (select secret <> 'access-sandbox-FAKE-TOKEN' from vault.secrets where id = sec),
    'plaid_item_has_no_token_column', (select count(*) from information_schema.columns where table_name='plaid_item' and column_name ilike '%token%' and column_name <> 'access_token_secret_id'));
  delete from public.plaid_item where id = it;
  r := r || jsonb_build_object('token_deleted_with_item', not exists (select 1 from vault.secrets where id = sec),
    'mapping_cascade_deleted', not exists (select 1 from public.plaid_item_account where plaid_item_uuid = it));

  -- bank_transaction: unique index + source rule (test rows, rolled back)
  insert into public.bank_transaction(bank_account_id, transaction_date, amount, direction, description, source, plaid_transaction_id, pending)
    values (acct, current_date, 1, 'debit', 'TEST plaid', 'plaid', 'plaid_txn_test_1', true);
  begin insert into public.bank_transaction(bank_account_id, transaction_date, amount, direction, description, source, plaid_transaction_id)
    values (acct, current_date, 1, 'debit', 'TEST plaid dup', 'plaid', 'plaid_txn_test_1'); v2 := 'DUP ALLOWED (BAD)'; exception when unique_violation then v2 := 'unique_violation ok'; end;
  r := r || jsonb_build_object('duplicate_plaid_id', v2);
  begin insert into public.bank_transaction(bank_account_id, transaction_date, amount, direction, description, source)
    values (acct, current_date, 1, 'debit', 'TEST plaid no id', 'plaid'); v2 := 'BAD'; exception when check_violation then v2 := 'check ok'; end;
  r := r || jsonb_build_object('plaid_without_id_rejected', v2);
  insert into public.bank_transaction(bank_account_id, transaction_date, amount, direction, description) values (acct, current_date, 1, 'debit', 'TEST csv a');
  insert into public.bank_transaction(bank_account_id, transaction_date, amount, direction, description) values (acct, current_date, 1, 'debit', 'TEST csv b');
  r := r || jsonb_build_object('many_csv_rows_with_null_plaid_id_ok', true);
  raise exception E'PLAID_PREP_REPORT %', jsonb_pretty(r);
end $t$;
