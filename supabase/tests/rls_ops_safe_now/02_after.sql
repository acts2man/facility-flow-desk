-- AFTER the migration: every persona x table x command, expectations written from the proposal (NOT derived from the new
-- functions), plus the Team Lead / shared-gate checks, the invoker functions, signed out, service_role and the rollback.
\set ON_ERROR_STOP 1
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
grant all on zz_cells to public;
grant usage on sequence zz_cells_seq_seq to public;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck(boolean, text) to public;

-- Runs one statement for real inside a sub-transaction it then undoes. allowed = it changed / saw >= 1 row.
create or replace function pg_temp.probe(p_sql text) returns text language plpgsql as $f$
declare n int := 0; v_msg text; v_state text;
begin
  begin
    if p_sql ilike 'select count%' then execute p_sql into n; else execute p_sql; get diagnostics n = row_count; end if;
    raise exception 'UNDO:%', n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_state := sqlstate;
    if v_msg like 'UNDO:%' then return case when substring(v_msg from 6)::int >= 1 then 'allowed' else 'blocked' end;
    elsif v_state = '42501' then return 'blocked';
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 80);
    end if;
  end;
end $f$;
grant execute on function pg_temp.probe(text) to public;

-- EXPECTED OUTCOMES, from the proposal -------------------------------------------------------------------------------------
-- finance set (money tables, pni_payment/staff_loan_event reads, llc/llc_audit_log editors):
--   ED APP OFFICE ACCT RSC TL_ACCT_ROLE TL_FINANCE_TAB PLATADMIN ACCTDEPT.  NOT: TEAMLEAD (the change), PLACE, HD, CARE, HADMIN, IT,
--   SYSSETTINGS (money tables), INACT_ED, NOPROFILE, PLACE_ACCT_ROLE is IN (an explicit accounting role as an additional role).
create or replace function pg_temp.fin(p_key text) returns boolean language sql as $$
  select p_key = any (array['ED','APP','OFFICE','ACCT','RSC','TL_ACCT_ROLE','TL_FINANCE_TAB','PLATADMIN','ACCTDEPT','PLACE_ACCT_ROLE']) $$;
create or replace function pg_temp.expect(p_key text, p_tbl text, p_op text) returns text language sql as $$
  select case
    when p_tbl in ('bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
                   'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule',
                   'intercompany_reason','invoice_sequence','budget_alert','intercompany_transfer','mastercare_remittance')
      then case when pg_temp.fin(p_key) then 'allowed' else 'blocked' end
    when p_tbl = 'bed_lease_payout_rate'
      then case when pg_temp.fin(p_key) or p_key = 'ACCT' then 'allowed' else 'blocked' end
    when p_tbl = 'llc'
      then case when p_op = 'select' and p_key <> 'ANON' and p_key <> 'INACT_ED_X' then 'allowed'
                when p_op <> 'select' and (pg_temp.fin(p_key) or p_key = 'SYSSETTINGS') then 'allowed' else 'blocked' end
    when p_tbl = 'expense_category'
      then case when p_op = 'select' and p_key <> 'ANON' then 'allowed'
                when p_op <> 'select' and p_key = any (array['ED','APP','OFFICE']) then 'allowed' else 'blocked' end
    when p_tbl = 'llc_audit_log'
      then case when p_op in ('select','insert') and (pg_temp.fin(p_key) or p_key = 'SYSSETTINGS') then 'allowed' else 'blocked' end
    when p_tbl in ('ai_knowledge','overage_request') then 'blocked'
    when p_tbl in ('pni_payment','staff_loan_event')
      then case when p_op = 'select' and pg_temp.fin(p_key) then 'allowed' else 'blocked' end
  end $$;
grant execute on function pg_temp.fin(text), pg_temp.expect(text,text,text) to public;

-- The inactive login and the no-profile login are signed in but have no active profile: they read llc / expense_category
-- (a literal-true read policy, unchanged) but nothing gated. INACT_ED therefore reads llc and expense_category like any login.

create or replace function pg_temp.run_matrix(p_role text) returns void language plpgsql as $f$
declare p record; t text; op text; v_sql text; v_act text;
begin
  for p in select * from zz_persona where (p_role = 'anon') = (kind = 'anon') order by seq loop
    perform set_config('test.uid', coalesce(p.uid::text, ''), true);
    foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
      'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
      'invoice_sequence','budget_alert','intercompany_transfer','mastercare_remittance','bed_lease_payout_rate','llc',
      'expense_category','llc_audit_log','ai_knowledge','overage_request','pni_payment','staff_loan_event'] loop
      foreach op in array array['select','insert','update','delete'] loop
        v_sql := case op
          when 'select' then format('select count(*) from public.%I', t)
          when 'insert' then format('insert into public.%I default values', t)
          when 'update' then format('update public.%I set id = id', t)
          else format('delete from public.%I', t) end;
        -- llc_audit_log has no default-able NOT NULLs, llc neither: default values works for every fixture table
        v_act := pg_temp.probe(v_sql);
        insert into zz_cells(persona, tbl, op, expect, actual)
          values (p.key, t, op,
                  case when p_role = 'anon' then 'blocked' else pg_temp.expect(p.key, t, op) end, v_act);
      end loop;
    end loop;
  end loop;
end $f$;
grant execute on function pg_temp.run_matrix(text) to public;

set role authenticated;
select pg_temp.run_matrix('authenticated');
reset role;
set role anon;
select pg_temp.run_matrix('anon');
reset role;

do $$
declare bad int; tot int;
begin
  -- the inactive login has no gate arm; its llc / expense_category reads follow the literal-true read policy
  update zz_cells set expect = 'allowed' where persona = 'INACT_ED' and tbl in ('llc','expense_category') and op = 'select';
  update zz_cells set expect = 'blocked' where persona = 'INACT_ED' and tbl in ('llc','expense_category') and op <> 'select';
  update zz_cells set expect = 'allowed' where persona = 'NOPROFILE' and tbl in ('llc','expense_category') and op = 'select';
  select count(*), count(*) filter (where expect <> actual) into tot, bad from zz_cells;
  if bad > 0 then
    raise exception 'FAIL % of % cells differ: %', bad, tot,
      (select string_agg(persona||'/'||tbl||'/'||op||' expected '||expect||' got '||actual, '; ') from (select * from zz_cells where expect <> actual order by seq limit 25) x);
  end if;
  raise notice 'PASS matrix: % persona x table x command cells all match the proposal', tot;
end $$;

-- Specific, plain-words checks -----------------------------------------------------------------------------------------------
do $$
declare
  v_tl uuid; v_care uuid; v_acct uuid; v_place uuid; v_ed uuid; v_hd uuid; v_n int; v_def text; v_res jsonb; v_cnt int;
begin
  select uid into v_tl from zz_persona where key='TEAMLEAD';
  select uid into v_care from zz_persona where key='CARE';
  select uid into v_acct from zz_persona where key='ACCT';
  select uid into v_place from zz_persona where key='PLACE';
  select uid into v_ed from zz_persona where key='ED';
  select uid into v_hd from zz_persona where key='HD';

  -- gap 1
  select pg_get_functiondef('public.can_use_billing_money_tables()'::regprocedure) into v_def;
  perform pg_temp.ck(v_def not like '%''compliance_manager''%', 'gap 1: compliance_manager is gone from the shared money function');
  perform pg_temp.ck(v_def like '%''app_manager'',''executive_director'',''office_manager''%', 'gap 1: the other three full-access roles are still there');
  perform pg_temp.ck(v_def like '%''accounting_manager'',''resident_services_coordinator''%', 'gap 1: accounting_manager / resident_services_coordinator unchanged');
  perform pg_temp.ck(v_def like '%tok = ''Finance'' or tok like ''Bank Activity%''%', 'gap 1: the tab-grant arms are unchanged');
  perform set_config('test.uid', v_tl::text, true);
  set local role authenticated;
  perform pg_temp.ck((select count(*) from public.intercompany_transfer) = 0, 'gap 1: a Team Lead no longer reads intercompany_transfer');
  perform pg_temp.ck((select count(*) from public.mastercare_remittance) = 0, 'gap 1: a Team Lead no longer reads mastercare_remittance');
  perform pg_temp.ck((select count(*) from public.bed_lease_payout_rate) = 0, 'gap 1: a Team Lead no longer reads bed_lease_payout_rate (shared gate reaches it)');
  perform pg_temp.ck(public.can_use_billing_money_tables() = false and public.can_use_bed_lease_payouts() = false, 'gap 1: both gate functions say no to a plain Team Lead');
  reset role;
  perform set_config('test.uid', (select uid::text from zz_persona where key='TL_ACCT_ROLE'), true);
  set local role authenticated;
  perform pg_temp.ck((select count(*) from public.intercompany_transfer) = 1, 'gap 1: a Team Lead GIVEN an accounting role still reads it (explicit grant honoured)');
  reset role;
  perform set_config('test.uid', (select uid::text from zz_persona where key='TL_FINANCE_TAB'), true);
  set local role authenticated;
  perform pg_temp.ck((select count(*) from public.bank_transaction) = 1, 'gap 1: a Team Lead GIVEN a Finance tab still reads bank_transaction');
  reset role;

  -- KEEPS WORKING: the already-coded deposit guard, run as a seat that is OUTSIDE the finance gate
  perform pg_temp.ck((select prosecdef from pg_proc where oid = 'public.guard_payment_not_income_coded()'::regprocedure), 'guard: guard_payment_not_income_coded is now security definer');
  perform set_config('test.uid', v_place::text, true);
  set local role authenticated;
  perform pg_temp.ck((select count(*) from public.bank_transaction) = 0, 'guard: a placement agent cannot read bank_transaction');
  begin
    insert into public.accounting_payment (bank_transaction_id, amount) values ('00000000-0000-0000-0000-0000000000aa', 1);
    raise exception 'FAIL guard let a payment attach to a coded deposit';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
    perform pg_temp.ck(sqlerrm like '%already coded%', 'guard: a seat outside the gate still cannot match a CODED deposit to invoices (' || sqlerrm || ')');
  end;
  reset role;

  -- update_llc_details() is an INVOKER function: editors can use it, others cannot
  perform set_config('test.uid', v_acct::text, true);
  set local role authenticated;
  v_res := public.update_llc_details('00000000-0000-0000-0000-0000000000aa', 'Renamed by finance');
  perform pg_temp.ck((v_res->>'success')::boolean and (v_res->>'audit_entries_created')::int = 1, 'llc: an accounting manager can change an LLC name through update_llc_details and the audit row is written');
  reset role;
  perform set_config('test.uid', v_hd::text, true);
  set local role authenticated;
  v_res := public.update_llc_details('00000000-0000-0000-0000-0000000000aa', 'Renamed by a home director');
  perform pg_temp.ck(not (v_res->>'success')::boolean, 'llc: a Home Director cannot change an LLC name through update_llc_details');
  reset role;
  perform pg_temp.ck((select name from public.llc where id = '00000000-0000-0000-0000-0000000000aa') = 'Renamed by finance', 'llc: the Home Director attempt left the name as the accounting manager set it');
  perform pg_temp.ck((select count(*) from public.llc_audit_log) = 2, 'llc: no audit row was written for the refused change');

  -- service_role and the table owner are unaffected (BYPASSRLS)
  set local role service_role;
  select count(*) into v_cnt from public.bank_transaction; perform pg_temp.ck(v_cnt = 1, 'service_role still reads bank_transaction');
  select count(*) into v_cnt from public.ai_knowledge;     perform pg_temp.ck(v_cnt = 1, 'service_role still reads ai_knowledge');
  select count(*) into v_cnt from public.overage_request;  perform pg_temp.ck(v_cnt = 1, 'service_role still reads overage_request');
  update public.bank_transaction set note = 'svc' where id = '00000000-0000-0000-0000-0000000000aa';
  get diagnostics v_cnt = row_count; perform pg_temp.ck(v_cnt = 1, 'service_role can still write bank_transaction');
  reset role;

  -- the gate functions are closed to a signed-out caller
  perform pg_temp.ck(not has_function_privilege('anon', 'public.can_use_billing_money_tables()', 'execute'), 'gates: anon cannot execute can_use_billing_money_tables');
  perform pg_temp.ck(not has_function_privilege('anon', 'public.can_edit_llc_records()', 'execute'), 'gates: anon cannot execute can_edit_llc_records');
  perform pg_temp.ck(not has_function_privilege('anon', 'public.can_manage_expense_categories()', 'execute'), 'gates: anon cannot execute can_manage_expense_categories');
  perform pg_temp.ck(has_function_privilege('authenticated', 'public.can_use_billing_money_tables()', 'execute'), 'gates: signed-in policies can still call the money gate');
  perform pg_temp.ck(not has_function_privilege('anon', 'public.guard_payment_not_income_coded()', 'execute'), 'guard function: anon cannot execute it');
  perform pg_temp.ck(not exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.guard_payment_not_income_coded()'::regprocedure and x.grantee = 0), 'guard function: PUBLIC has no execute right');
  perform pg_temp.ck(has_function_privilege('authenticated', 'public.guard_payment_not_income_coded()', 'execute') and has_function_privilege('service_role', 'public.guard_payment_not_income_coded()', 'execute'), 'guard function: authenticated and service_role keep execute, as today');
  -- no literal-true write policy anywhere on the touched tables
  select count(*) into v_n from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace
     and c.relname in ('bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation','payment_allocation',
       'cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason','invoice_sequence','budget_alert',
       'llc','expense_category','llc_audit_log','ai_knowledge','overage_request','pni_payment','staff_loan_event')
     and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true');
  perform pg_temp.ck(v_n = 2, 'no literal-true policy is left except the two deliberate read-open ones (llc, expense_category)');
end $$;
