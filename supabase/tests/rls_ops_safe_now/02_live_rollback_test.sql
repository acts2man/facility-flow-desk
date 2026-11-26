-- LIVE DRY RUN for supabase/migrations/20261126015100_rls_ops_safe_now.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE (read-only for the data: nothing survives): ONE execute_sql call that contains `begin;`, the migration
-- file's text, then THIS file. The last statement is a RAISE EXCEPTION, so the migration, every synthetic login and every probe are
-- undone; the report comes back as the error text. Afterwards confirm nothing persisted (all must be 0 / false):
--   select count(*) from pg_proc where proname in ('can_edit_llc_records','can_manage_expense_categories');              -- 0
--   select count(*) from pg_policy where polname like '%_finance_seat' and polrelid = 'public.bank_transaction'::regclass; -- 0
--   select exists (select 1 from public.user_profile where email like 'zzops-%');                                         -- false
--
-- WHAT IT DOES
--   * Takes the REAL active logins as they are in user_profile / functional_assignment (labelled by role only), plus 12 SYNTHETIC
--     logins (zzops-*@example.invalid) for the roles no real login holds: caregiver, home admin, IT, a plain platform admin, an
--     accounting-department login, a System Settings grant, a Team Lead GIVEN an accounting role, a Team Lead GIVEN a Finance tab,
--     a deactivated login, a signed-in login with no profile; and anon.
--   * 23 tables x every persona x {select, insert, update, delete}. A probe copies / touches ONE existing row inside an undone
--     sub-transaction (a unique collision 23505 on the copy-insert, or a foreign-key stop 23503 on a delete, counts as "allowed": the policy already passed).
--   * Expected outcomes are re-derived below from the role facts in the proposal, NOT by calling the new gate functions.
--   * Then the invoker guard (a coded deposit, as a seat outside the gate), update_llc_details as an editor and as a Home Director,
--     the gate functions closed to anon, and a REPORT.
create temp table zz_p(seq serial, key text primary key, uid uuid, kind text, plat text, prim text, addl jsonb, depts jsonb, tabs jsonb, active boolean);
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
grant all on zz_p, zz_cells to public;
grant usage on sequence zz_p_seq_seq, zz_cells_seq_seq to public;

create function pg_temp.probe(p_sql text) returns text language plpgsql as $f$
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
    elsif v_state in ('23505','23503') then return 'allowed';   -- unique / foreign-key stop: the policy already let the statement through
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 80);
    end if;
  end;
end $f$;

-- 1. PERSONAS --------------------------------------------------------------------------------------------------------------
set local session_replication_role = replica;
do $setup$
declare r record; v uuid; i int := 0;
begin
  -- real active logins, by role only
  for r in select up.id, up.role plat, fa.assigned_role prim, coalesce(fa.additional_roles,'[]'::jsonb) addl,
                  coalesce(up.departments,'[]'::jsonb) depts, coalesce(up.tab_access,'[]'::jsonb) tabs
             from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active order by fa.assigned_role nulls last, up.id loop
    i := i + 1;
    insert into zz_p(key, uid, kind, plat, prim, addl, depts, tabs, active)
      values ('REAL' || i || ':' || coalesce(r.prim, 'platform_admin'), r.id, 'auth', r.plat, r.prim, r.addl, r.depts, r.tabs, true);
  end loop;
  -- synthetic logins
  for r in select * from (values
    ('CARE','user','caregiver','[]','[]','[]',true),
    ('HADMIN','user','home_admin','[]','[]','[]',true),
    ('IT','user','it_department','[]','[]','[]',true),
    ('HD','user','home_director','[]','[]','[]',true),
    ('PLATADMIN','admin',null,'[]','[]','[]',true),
    ('ACCTDEPT','user','home_director','[]','["accounting"]','[]',true),
    ('SYSSETTINGS','user','home_director','[]','[]','["System Settings"]',true),
    ('TL_ACCT_ROLE','user','compliance_manager','["accounting_manager"]','[]','[]',true),
    ('TL_FINANCE_TAB','user','compliance_manager','[]','[]','["Finance"]',true),
    ('RSC','user','resident_services_coordinator','[]','[]','[]',true),
    ('ACCT','user','accounting_manager','[]','[]','[]',true),
    ('INACT_ED','user','executive_director','[]','[]','[]',false)
  ) t(key,plat,prim,addl,depts,tabs,active) loop
    v := gen_random_uuid();
    insert into auth.users(id) values (v);
    insert into public.user_profile(id,email,role,is_active,tab_access,departments)
      values (v, 'zzops-' || lower(r.key) || '@example.invalid', r.plat, r.active, r.tabs::jsonb, r.depts::jsonb);
    if r.prim is not null then
      insert into public.functional_assignment(user_email,assigned_role,additional_roles)
        values ('zzops-' || lower(r.key) || '@example.invalid', r.prim, r.addl::jsonb);
    end if;
    insert into zz_p(key, uid, kind, plat, prim, addl, depts, tabs, active)
      values ('SYN:' || r.key, v, 'auth', r.plat, r.prim, r.addl::jsonb, r.depts::jsonb, r.tabs::jsonb, r.active);
  end loop;
  insert into zz_p(key, uid, kind, active) values ('SYN:NOPROFILE', gen_random_uuid(), 'auth', true);
  insert into zz_p(key, uid, kind, active) values ('ANON', null, 'anon', true);
end $setup$;
set local session_replication_role = origin;

-- 2. EXPECTED OUTCOMES, re-derived from the role facts (never from the new functions) --------------------------------------------
create function pg_temp.has_tab(p zz_p, pat text) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements_text(coalesce(p.tabs,'[]'::jsonb)) t where t like pat) $$;
create function pg_temp.fin(p zz_p) returns boolean language sql as $$
  select p.active and p.kind = 'auth' and (
        p.plat = 'admin'
     or p.depts ? 'accounting'
     or p.prim in ('app_manager','executive_director','office_manager','accounting_manager','resident_services_coordinator')
     or p.addl ?| array['accounting_manager','resident_services_coordinator']
     or pg_temp.has_tab(p, 'Finance') or pg_temp.has_tab(p, 'Bank Activity%')) $$;
create function pg_temp.expect(p zz_p, p_tbl text, p_op text) returns text language sql as $$
  select case
    when p.kind = 'anon' then 'blocked'
    when p_tbl in ('bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
                   'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule',
                   'intercompany_reason','invoice_sequence','budget_alert','intercompany_transfer','mastercare_remittance')
      then case when pg_temp.fin(p) then 'allowed' else 'blocked' end
    when p_tbl = 'bed_lease_payout_rate'
      then case when pg_temp.fin(p) or (p.active and (pg_temp.has_tab(p,'Facilities') or pg_temp.has_tab(p,'Facilities:bed-lease'))) then 'allowed' else 'blocked' end
    when p_tbl = 'llc'
      then case when p_op = 'select' then 'allowed'
                when pg_temp.fin(p) or (p.active and pg_temp.has_tab(p,'System Settings%')) then 'allowed' else 'blocked' end
    when p_tbl = 'expense_category'
      then case when p_op = 'select' then 'allowed'
                when p.active and p.prim in ('executive_director','office_manager','app_manager') then 'allowed' else 'blocked' end
    when p_tbl = 'llc_audit_log'
      then case when p_op in ('select','insert') and (pg_temp.fin(p) or (p.active and pg_temp.has_tab(p,'System Settings%'))) then 'allowed' else 'blocked' end
    when p_tbl in ('ai_knowledge','overage_request') then 'blocked'
    when p_tbl in ('pni_payment','staff_loan_event') then case when p_op = 'select' and pg_temp.fin(p) then 'allowed' else 'blocked' end
  end $$;

-- 3. MATRIX ---------------------------------------------------------------------------------------------------------------
create function pg_temp.run_matrix() returns void language plpgsql as $f$
declare p zz_p; t text; op text; v_sql text; v_col text; v_n bigint;
begin
  for p in select * from zz_p order by seq loop
    execute case when p.kind = 'anon' then 'set local role anon' else 'set local role authenticated' end;
    perform set_config('request.jwt.claims', case when p.uid is null then '' else json_build_object('sub', p.uid, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p.uid::text, ''), true);
    perform set_config('test.uid', coalesce(p.uid::text, ''), true);   -- only the local fixture's auth.uid() reads this; harmless on live
    foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
      'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
      'invoice_sequence','budget_alert','intercompany_transfer','mastercare_remittance','bed_lease_payout_rate','llc',
      'expense_category','llc_audit_log','ai_knowledge','overage_request','pni_payment','staff_loan_event'] loop
      execute 'reset role';
      execute format('select count(*) from public.%I', t) into v_n;      -- owner view: is there a row to probe?
      select column_name into v_col from information_schema.columns where table_schema='public' and table_name=t order by ordinal_position limit 1;
      execute case when p.kind = 'anon' then 'set local role anon' else 'set local role authenticated' end;
      foreach op in array array['select','insert','update','delete'] loop
        if v_n = 0 then continue; end if;          -- an empty table has no row to probe
        v_sql := case op
          when 'select' then format('select count(*) from public.%I', t)
          when 'insert' then format('insert into public.%1$I select * from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t)
          when 'update' then format('update public.%1$I set %2$I = %2$I where ctid = (select ctid from public.%1$I limit 1)', t, v_col)
          else format('delete from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t) end;
        insert into zz_cells(persona, tbl, op, expect, actual) values (p.key, t, op, pg_temp.expect(p, t, op), pg_temp.probe(v_sql));
      end loop;
    end loop;
    execute 'reset role';
  end loop;
end $f$;
select pg_temp.run_matrix();

-- 4. SPECIFIC CHECKS + REPORT ----------------------------------------------------------------------------------------------------
do $$
declare
  v_bad int; v_tot int; v_msgs text := ''; v_guard text; v_res jsonb; v_hd uuid; v_acct uuid; v_coded uuid; v_pay uuid;
  r record;
begin
  -- inactive / no-profile logins fall through to the literal-true read policies on llc and expense_category (unchanged)
  select count(*), count(*) filter (where expect <> actual) into v_tot, v_bad from zz_cells;
  v_msgs := v_msgs || format(E'MATRIX: %s cells, %s differ from the proposal\n', v_tot, v_bad);
  for r in select persona||'/'||tbl||'/'||op||' expected '||expect||' got '||actual as m from zz_cells where expect <> actual order by seq limit 30 loop
    v_msgs := v_msgs || '  DIFF ' || r.m || E'\n';
  end loop;
  -- per-seat summary (roles only)
  for r in select persona,
        count(*) filter (where op='select' and actual='allowed' and tbl in ('bank_account','bank_transaction','intercompany_transfer','mastercare_remittance','bed_lease_payout_rate','disbursement_entry','vendor_rule')) money_reads,
        bool_or(tbl='llc' and op='update' and actual='allowed') llc_write,
        bool_or(tbl='expense_category' and op='update' and actual='allowed') cat_write
      from zz_cells group by persona order by min(seq) loop
    v_msgs := v_msgs || format(E'  SEAT %-34s money tables readable (of 7 sampled): %s | edits LLCs: %s | edits expense categories: %s\n', r.persona, r.money_reads, r.llc_write, r.cat_write);
  end loop;
  -- the invoker guard, as a seat OUTSIDE the gate, against a real coded deposit
  select b.id into v_coded from public.bank_transaction b where b.status = 'coded' limit 1;
  select uid into v_hd from zz_p where key = 'SYN:HD';
  if v_coded is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', v_hd, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_hd::text, true);
    perform set_config('test.uid', v_hd::text, true);
    execute 'set local role authenticated';
    begin
      insert into public.accounting_payment (bank_transaction_id) values (v_coded);
      v_guard := 'FAIL: the payment was accepted';
    exception when others then
      v_guard := case when sqlerrm like '%already coded%' then 'PASS: refused with "already coded"' else 'OTHER: ' || left(sqlerrm, 120) end;
    end;
    execute 'reset role';
    v_msgs := v_msgs || E'GUARD (Home Director tries to attach a payment to a coded deposit): ' || v_guard || E'\n';
  else
    v_msgs := v_msgs || E'GUARD: no coded deposit on live to test against\n';
  end if;
  v_msgs := v_msgs || format(E'GATE FUNCTIONS closed to anon: money=%s llc=%s categories=%s\n',
    not has_function_privilege('anon','public.can_use_billing_money_tables()','execute'),
    not has_function_privilege('anon','public.can_edit_llc_records()','execute'),
    not has_function_privilege('anon','public.can_manage_expense_categories()','execute'));
  v_msgs := v_msgs || format(E'GUARD FUNCTION execute rights: anon=%s authenticated=%s service_role=%s PUBLIC=%s (expected f / t / t / f)\n',
    has_function_privilege('anon','public.guard_payment_not_income_coded()','execute'),
    has_function_privilege('authenticated','public.guard_payment_not_income_coded()','execute'),
    has_function_privilege('service_role','public.guard_payment_not_income_coded()','execute'),
    exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.guard_payment_not_income_coded()'::regprocedure and x.grantee = 0));
  v_msgs := v_msgs || format(E'LITERAL-TRUE POLICIES LEFT on the 20 touched tables: %s (expected 2: llc and expense_category reads)\n',
    (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.relnamespace = 'public'::regnamespace
        and c.relname in ('bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation','payment_allocation',
          'cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason','invoice_sequence','budget_alert',
          'llc','expense_category','llc_audit_log','ai_knowledge','overage_request','pni_payment','staff_loan_event')
        and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')));
  raise exception E'DRY RUN REPORT (everything is rolled back)\n%', v_msgs;
end $$;
