-- Guard proof. PR #1076's migration is not in live yet, so run as ONE string in
-- this order: (A) 20261120161205_plaid_live_feed_prep.sql, (B) the guard migration,
-- (C) the DO block below. It ends in RAISE EXCEPTION, so nothing persists.
do $t$
declare r jsonb := '{}'; v text; acct constant uuid := '34f813c3-f811-44e5-8eb4-2e44bd49b7a2'; rid uuid; role_ text;
  n_before bigint := (select count(*) from public.bank_transaction);
begin
  foreach role_ in array array['authenticated','anon'] loop
    execute format('set local role %I', role_);
    begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,source,plaid_transaction_id) values (acct,current_date,1,'debit','T','plaid','x1'); v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
    r := r || jsonb_build_object(role_||'_insert_source_plaid', v);
    begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,plaid_transaction_id) values (acct,current_date,1,'debit','T','x2'); v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
    r := r || jsonb_build_object(role_||'_insert_plaid_id_only', v);
    begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,pending) values (acct,current_date,1,'debit','T',true); v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
    r := r || jsonb_build_object(role_||'_insert_pending_true', v);
    reset role;
  end loop;
  set local role authenticated;
  begin
    insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description) values (acct,current_date,1,'debit','TEST normal csv insert') returning id into rid;
    v := 'ok (defaults csv/false)';
  exception when others then v := 'FAILED '||sqlstate||' '||sqlerrm; end;
  r := r || jsonb_build_object('authenticated_normal_insert', v);
  begin update public.bank_transaction set notes='coded', status='coded' where id=rid; v:='ok'; exception when others then v:='FAILED '||sqlstate; end;
  r := r || jsonb_build_object('authenticated_normal_update', v);
  begin update public.bank_transaction set source='plaid' where id=rid; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
  r := r || jsonb_build_object('authenticated_update_source', v);
  begin update public.bank_transaction set plaid_transaction_id='x3' where id=rid; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
  r := r || jsonb_build_object('authenticated_update_plaid_id', v);
  begin update public.bank_transaction set pending=true where id=rid; v:='ALLOWED (BAD)'; exception when insufficient_privilege then v:='blocked 42501'; end;
  r := r || jsonb_build_object('authenticated_update_pending', v);
  reset role;
  set local role service_role;
  begin
    insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,source,plaid_transaction_id,pending) values (acct,current_date,1,'debit','TEST plaid by service role','plaid','svc_1',true);
    update public.bank_transaction set pending=false where plaid_transaction_id='svc_1';
    v:='ok';
  exception when others then v:='FAILED '||sqlstate||' '||sqlerrm; end;
  r := r || jsonb_build_object('service_role_plaid_insert_and_update', v);
  reset role;
  begin insert into public.bank_transaction(bank_account_id,transaction_date,amount,direction,description,source,plaid_transaction_id) values (acct,current_date,1,'debit','TEST db owner','plaid','own_1'); v:='ok'; exception when others then v:='FAILED '||sqlstate; end;
  r := r || jsonb_build_object('db_owner_definer_path', v, 'rows_before_tests', n_before);
  raise exception E'GUARD_REPORT %', jsonb_pretty(r);
end $t$;
