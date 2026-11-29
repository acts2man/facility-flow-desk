-- LIVE DRY RUN, PART A of 2 (runs BEFORE the migration text). ALWAYS ROLLED BACK. See 02_after_migration_and_report.sql for part B.
--
-- HOW TO RUN ON LIVE: ONE execute_sql call whose text is, in this order:
--      begin;
--      <this file>
--      <supabase/migrations/20261128010000_rls_close_money_billing_tables.sql, verbatim>
--      <02_after_migration_and_report.sql>
--  (bash supabase/tests/rls_money_billing/assemble.sh prints exactly that.) There is NO commit anywhere: part B ends in an unconditional
--  RAISE EXCEPTION, so the migration, every synthetic login, every probe write and every trigger side effect are undone, and the report
--  comes back as the error text. AFTERWARDS run 00_fingerprint.sql again: it must equal the BEFORE fingerprint in the PR line for line.
--
-- WHAT PART A DOES
--   1. Takes the REAL active logins as they are in user_profile / functional_assignment (labelled by role only, never by name or email),
--      adds SYNTHETIC logins (zzmb-*@example.invalid) for every seat and for the edge cases that tell the gates apart, plus a login with
--      no profile and signed-out.
--   2. Takes the BEFORE fingerprint and the BEFORE access matrix: persona x table x {select, insert, update, delete}. Each probe runs
--      inside an undone sub-transaction, as role `authenticated` (or `anon`) with that login's JWT claims. "allowed" means the statement
--      reached at least one row; a unique-key collision (23505) on the copy-insert counts as allowed because row security is checked first.
--   3. Expected outcomes are RE-DERIVED here from the role facts in zz_p (see pg_temp.money / bw / cwi), not by calling the new policies
--      and not by calling the gate functions. Triggers are switched off (session_replication_role = replica) for the matrix only, so
--      a trigger's own error cannot hide the row-security outcome; part B proves the triggers still work with them ON.
create temp table zz_p(seq serial, key text primary key, uid uuid, kind text, has_profile boolean, plat text, prim text, addl jsonb, depts jsonb, tabs jsonb, active boolean, is_admin boolean);
create temp table zz_cells(seq serial, phase text, persona text, tbl text, op text, expect text, actual text);
create temp table zz_fp(phase text, item text, value text);
create temp table zz_flow(seq serial, persona text, step text, result text);
create temp table zz_cm(seq serial, phase text, persona text, path text, result text);
grant all on zz_p, zz_cells, zz_fp, zz_flow, zz_cm to public;
grant usage on sequence zz_p_seq_seq, zz_cells_seq_seq, zz_flow_seq_seq, zz_cm_seq_seq to public;

-- 0. FINGERPRINT (the same query as 00_fingerprint.sql, stored under a phase name) -------------------------------------------------------
create function pg_temp.take_fp(p_phase text) returns void language plpgsql as $f$
begin
  insert into zz_fp(phase, item, value)
  with t(name) as (values
    ('accounting_customer'),('accounting_payment'),('billing_audit_log'),('billing_entity'),('billing_flag'),
    ('billing_flag_group'),('collection_case'),('collection_effort'),('collections_worklist_item'),('invoice_line_item')),
  tc as (select t.name, c.oid, c.relrowsecurity, c.relforcerowsecurity from t join pg_class c on c.oid = ('public.' || t.name)::regclass)
  select p_phase, item, value from (
    select 'policies:' || name as item,
           (select count(*) || ' policies, md5 ' || coalesce(md5(string_agg(p.polname::text || '/' || p.polcmd::text || '/' || coalesce(p.polroles::text, '') || '/' ||
                coalesce(pg_get_expr(p.polqual, p.polrelid), '-') || '/' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'), '|' order by p.polname)), '-')
              from pg_policy p where p.polrelid = tc.oid) as value from tc
    union all
    select 'privs:' || name, (select coalesce(string_agg(g.grantee || ':' || g.privilege_type, ',' order by g.grantee, g.privilege_type), 'none')
              from information_schema.role_table_grants g where g.table_schema = 'public' and g.table_name = tc.name and g.grantee in ('anon', 'authenticated', 'PUBLIC')) from tc
    union all
    select 'rls:' || name, 'enabled=' || relrowsecurity || ' forced=' || relforcerowsecurity from tc
    union all
    select 'triggers:' || name, (select count(*) || ' triggers, md5 ' || coalesce(md5(string_agg(tg.tgname::text || '/' || tg.tgenabled::text || '/' || p.proname || '/' || p.prosecdef::text, '|' order by tg.tgname)), '-')
              from pg_trigger tg join pg_proc p on p.oid = tg.tgfoid where tg.tgrelid = tc.oid and not tg.tgisinternal) from tc
    union all
    select 'data:' || name,
           (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', name), false, true, '')))[1]::text || ' rows, md5 ' ||
           (xpath('/row/h/text()', query_to_xml(format('select coalesce(md5(string_agg(md5(x::text), '''' order by md5(x::text))), ''-'') as h from public.%I x', name), false, true, '')))[1]::text from tc
    union all
    select 'fn:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', 'secdef=' || p.prosecdef::text || ' md5 ' || md5(p.prosrc) || ' len ' || length(p.prosrc)
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('can_use_billing_money_tables', 'can_read_resident_billing_tables', 'can_write_billing_data', 'can_read_billing_data', 'has_finance_access', '_has_functional_role', 'normalize_role')
    union all
    select 'view:' || c.relname, 'security_invoker=' || coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'off') || ' md5 ' || md5(pg_get_viewdef(c.oid))
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('v_invoice_pending_payment', 'v_payout_summary', 'accounting_corrections_weekly')
    union all
    select 'logins', count(*) || ' active, md5 ' || md5(string_agg(up.id::text || '/' || coalesce(up.role, '') || '/' || coalesce(fa.assigned_role, '') || '/' ||
                coalesce(fa.additional_roles::text, '[]') || '/' || coalesce(up.departments::text, '[]') || '/' || coalesce(up.tab_access::text, '[]'), '|' order by up.id))
      from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.is_active and up.email not like 'zzmb-%'
  ) z;
end $f$;

-- the BEFORE fingerprint is taken now, before any synthetic login exists, so it is comparable line for line with 00_fingerprint.sql run on live
select pg_temp.take_fp('before');

-- 1. PERSONAS -----------------------------------------------------------------------------------------------------------------------------
set local session_replication_role = replica;
do $setup$
declare r record; v uuid; i int := 0;
begin
  -- the real active logins, by role only
  for r in select up.id, up.role plat, fa.assigned_role prim, coalesce(fa.additional_roles, '[]'::jsonb) addl, coalesce(up.departments, '[]'::jsonb) depts,
                  coalesce(up.tab_access, '[]'::jsonb) tabs, coalesce(up.is_admin, false) adm
             from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active order by fa.assigned_role nulls last, up.id loop
    i := i + 1;
    insert into zz_p(key, uid, kind, has_profile, plat, prim, addl, depts, tabs, active, is_admin)
      values ('REAL' || i || ':' || coalesce(r.prim, 'platform_admin'), r.id, 'auth', true, r.plat, r.prim, r.addl, r.depts, r.tabs, true, r.adm);
  end loop;
  -- synthetic logins: every seat, plus the cases that tell the three gates apart
  for r in select * from (values
      ('CAREGIVER',        'user',  'caregiver',                     '[]'::jsonb,                       '[]'::jsonb,              '[]'::jsonb,                 true,  false),
      ('HOME_ADMIN',       'user',  'home_admin',                    '[]',                              '[]',                     '[]',                        true,  false),
      ('HOME_DIRECTOR',    'user',  'home_director',                 '[]',                              '[]',                     '[]',                        true,  false),
      ('IT',               'user',  'it_department',                 '[]',                              '[]',                     '[]',                        true,  false),
      ('RSC',              'user',  'resident_services_coordinator', '[]',                              '[]',                     '[]',                        true,  false),
      ('ACCT_MANAGER',     'user',  'accounting_manager',            '[]',                              '["accounting"]',         '[]',                        true,  false),
      ('EXEC_DIRECTOR',    'admin', 'executive_director',            '[]',                              '[]',                     '[]',                        true,  false),
      ('APP_MANAGER',      'admin', 'app_manager',                   '[]',                              '[]',                     '[]',                        true,  true),
      ('OFFICE_MANAGER',   'user',  'office_manager',                '["accounting_manager"]',          '["accounting"]',         '[]',                        true,  false),
      ('TEAM_LEAD',        'user',  'compliance_manager',            '[]',                              '[]',                     '["Communications","Residents"]', true, false),
      ('PLACEMENT_AGENT',  'user',  'placement_agent',               '[]',                              '["placement"]',          '[]',                        true,  false),
      ('PA_ACCT_DEPT',     'user',  'placement_agent',               '[]',                              '["accounting"]',         '[]',                        true,  false),
      ('CG_ADDL_ACCT',     'user',  'caregiver',                     '["accounting_manager"]',          '[]',                     '[]',                        true,  false),
      ('HD_FINANCE_TAB',   'user',  'home_director',                 '[]',                              '[]',                     '["Finance"]',               true,  false),
      ('HD_BANK_TAB',      'user',  'home_director',                 '[]',                              '[]',                     '["Bank Activity:transactions"]', true, false),
      ('ADMIN_NO_ROLE',    'admin', null,                            '[]',                              '[]',                     '[]',                        true,  false),
      ('STAFF_NO_ROLE',    'user',  null,                            '[]',                              '[]',                     '[]',                        true,  false),
      ('ACCT_DEACTIVATED', 'user',  'accounting_manager',            '[]',                              '["accounting"]',         '[]',                        false, false)
    ) s(key, plat, prim, addl, depts, tabs, active, adm) loop
    v := gen_random_uuid();
    insert into auth.users(id) values (v);
    insert into public.user_profile(id, email, role, is_active, tab_access, departments)
      values (v, 'zzmb-' || lower(r.key) || '@example.invalid', r.plat, r.active, r.tabs, r.depts);
    if r.adm then update public.user_profile set is_admin = true where id = v; end if;
    if r.prim is not null then
      insert into public.functional_assignment(user_email, assigned_role, additional_roles)
        values ('zzmb-' || lower(r.key) || '@example.invalid', r.prim, r.addl);
    end if;
    insert into zz_p(key, uid, kind, has_profile, plat, prim, addl, depts, tabs, active, is_admin)
      values ('SYN:' || r.key, v, 'auth', true, r.plat, r.prim, r.addl, r.depts, r.tabs, r.active, r.adm);
  end loop;
  insert into zz_p(key, uid, kind, has_profile, active, is_admin, addl, depts, tabs) values ('SYN:NO_PROFILE', gen_random_uuid(), 'auth', false, false, false, '[]', '[]', '[]');
  insert into zz_p(key, uid, kind, has_profile, active, is_admin, addl, depts, tabs) values ('ANON', null, 'anon', false, false, false, '[]', '[]', '[]');
end $setup$;
set local session_replication_role = origin;

-- 2. EXPECTED OUTCOMES, re-derived from the role facts (NOT by calling the policies or the gate functions) ---------------------------------
create function pg_temp.has_tab(p zz_p, pat text) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements_text(coalesce(p.tabs, '[]'::jsonb)) t where t like pat) $$;
-- has_finance_access(): an active profile that is a platform admin or sits in the accounting department (no finance_access_grant exists on live)
create function pg_temp.fin_access(p zz_p) returns boolean language sql as $$
  select coalesce(p.has_profile and p.active and (p.plat = 'admin' or p.depts ? 'accounting'), false) $$;
-- can_use_billing_money_tables(): the finance-seat gate
create function pg_temp.money(p zz_p) returns boolean language sql as $$
  select coalesce(p.kind = 'auth' and p.has_profile and p.active and (
        pg_temp.fin_access(p)
     or p.prim in ('app_manager', 'executive_director', 'office_manager', 'accounting_manager', 'resident_services_coordinator')
     or p.addl ?| array['accounting_manager', 'resident_services_coordinator']
     or pg_temp.has_tab(p, 'Finance') or pg_temp.has_tab(p, 'Bank Activity%')
     or (p.prim is null and p.plat = 'admin')), false) $$;
-- can_write_billing_data(): the invoice-header write gate (PRIMARY role only; no additional roles, no tab grants)
create function pg_temp.bw(p zz_p) returns boolean language sql as $$
  select coalesce(p.kind = 'auth' and p.has_profile and p.active and (
        pg_temp.fin_access(p) or p.plat = 'admin' or p.is_admin
     or p.prim in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager', 'accounting_manager', 'resident_services_coordinator', 'placement_agent')), false) $$;
-- cwi_read / cwi_write: has_finance_access() OR _has_functional_role([executive_director, app_manager, accounting_manager]) (primary OR additional; NO is_active check)
create function pg_temp.cwi(p zz_p) returns boolean language sql as $$
  select coalesce(p.kind = 'auth' and p.has_profile and (
        pg_temp.fin_access(p)
     or (p.prim in ('executive_director', 'app_manager', 'accounting_manager') or p.addl ?| array['executive_director', 'app_manager', 'accounting_manager'])), false) $$;
create function pg_temp.yn(b boolean) returns text language sql as $$ select case when b then 'allowed' else 'blocked' end $$;

create function pg_temp.expect(p zz_p, t text, op text, ph text) returns text language sql as $$
  select case
    when p.kind = 'anon' then 'blocked'
    when t = 'collections_worklist_item' then case when op in ('select', 'update') then pg_temp.yn(pg_temp.cwi(p)) else 'blocked' end   -- insert / delete: no policy
    when ph = 'before' then case when t = 'collection_effort' and op in ('update', 'delete') then 'blocked' else 'allowed' end            -- open policy; effort has no update/delete grant
    when t in ('accounting_payment', 'accounting_customer', 'billing_entity', 'billing_flag', 'billing_flag_group')
         then case when op = 'select' then 'allowed' else pg_temp.yn(pg_temp.money(p)) end
    when t = 'invoice_line_item' then case when op = 'select' then 'allowed' else pg_temp.yn(pg_temp.bw(p)) end
    when t = 'billing_audit_log' then case op when 'select' then 'allowed' when 'insert' then pg_temp.yn(pg_temp.bw(p))
                                                when 'update' then 'blocked' else pg_temp.yn(pg_temp.money(p)) end
    when t = 'collection_case' then pg_temp.yn(pg_temp.money(p))
    when t = 'collection_effort' then case when op in ('select', 'insert') then pg_temp.yn(pg_temp.money(p)) else 'blocked' end
  end $$;

-- 3. PROBE + MATRIX -----------------------------------------------------------------------------------------------------------------------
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
    elsif v_state in ('23505', '23503') then return 'allowed';
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 90);
    end if;
  end;
end $f$;

create function pg_temp.run_matrix(p_phase text) returns void language plpgsql as $f$
declare p zz_p; t text; op text; v_sql text; v_col text;
begin
  for p in select * from zz_p order by seq loop
    perform set_config('request.jwt.claims', case when p.uid is null then '' else json_build_object('sub', p.uid, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p.uid::text, ''), true);
    foreach t in array array['accounting_customer', 'accounting_payment', 'billing_audit_log', 'billing_entity', 'billing_flag', 'billing_flag_group',
                             'collection_case', 'collection_effort', 'collections_worklist_item', 'invoice_line_item'] loop
      execute 'reset role';
      select column_name into v_col from information_schema.columns where table_schema = 'public' and table_name = t order by ordinal_position limit 1;
      execute case when p.kind = 'anon' then 'set local role anon' else 'set local role authenticated' end;
      foreach op in array array['select', 'insert', 'update', 'delete'] loop
        v_sql := case op
          when 'select' then format('select count(*) from public.%I', t)
          when 'insert' then format('insert into public.%1$I select * from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t)
          when 'update' then format('update public.%1$I set %2$I = %2$I where ctid = (select ctid from public.%1$I limit 1)', t, v_col)
          else format('delete from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t) end;
        insert into zz_cells(phase, persona, tbl, op, expect, actual) values (p_phase, p.key, t, op, pg_temp.expect(p, t, op, p_phase), pg_temp.probe(v_sql));
      end loop;
    end loop;
    execute 'reset role';
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $f$;

-- 4. THE BEFORE MATRIX (triggers off for the matrix only) -----------------------------------------------------------------------------------
set local session_replication_role = replica;
select pg_temp.run_matrix('before');
set local session_replication_role = origin;
create function pg_temp.as_login(p_uid uuid) returns void language plpgsql as $f$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $f$;

-- 5. CREDIT MEMO / WRITE-OFF PROBE ---------------------------------------------------------------------------------------------------------
-- Replays, as each REAL login and with triggers ON, the exact sequence of table operations src/components/billing/CreditMemoDialog.jsx issues:
--   write-off branch (lines 246-305): claim a draft invoice number, update the draft (the write-off memo row), update the SOURCE invoice
--   (write_offs_applied / balance - this is the update that "commits"), look up the invoice's collection cases (lines 293-295), close them, write the
--   audit row. Standard credit-memo branch (lines 306-354): claim, update the draft, update the source invoice's credits_applied / balance, audit row.
-- Each step is its own sub-block, so a failing step is reported and the sequence carries on, exactly as the dialog would stop at the first
-- failure; the summary says which step failed first. Everything is undone (RAISE 'UNDO') after the state is read as the owner.
-- The dialog's lookup is CollectionCase.filter({resident_id, invoice_id}); collection_case has NO invoice_id column, so that lookup is also
-- issued literally (step 4a) to show what the database answers. A real PostgREST request with the same filter gets the same error.
create function pg_temp.credit_memo_probe(p_phase text) returns void language plpgsql as $f$
declare
  p zz_p; v_inv record; v_log text; v_draft uuid; v_resp jsonb; v_n int; v_cases int; v_first text;
  v_wo0 numeric; v_wo1 numeric; v_cr0 numeric; v_cr1 numeric; v_bal0 numeric; v_bal1 numeric; v_open0 int; v_open1 int; v_path text;
begin
  execute 'reset role';
  select ci.id, ci.resident_id, ci.facility_id, ci.customer_id, ci.payer_alias_id, ci.balance, coalesce(ci.write_offs_applied, 0) wo, coalesce(ci.credits_applied, 0) cr
    into v_inv from public.accounting_invoice ci
   where ci.balance > 1 and coalesce(ci.is_soft_deleted, false) = false and ci.customer_id is not null and ci.facility_id is not null
     and exists (select 1 from public.collection_case cc where cc.resident_id = ci.resident_id and cc.status <> 'closed')
   order by ci.id limit 1;
  for p in select * from zz_p where key like 'REAL%' order by seq loop
    foreach v_path in array array['write-off', 'credit memo'] loop
      v_log := ''; v_first := null;
      begin
        execute 'reset role';
        select coalesce(write_offs_applied, 0), coalesce(credits_applied, 0), balance into v_wo0, v_cr0, v_bal0 from public.accounting_invoice where id = v_inv.id;
        select count(*) into v_open0 from public.collection_case where resident_id = v_inv.resident_id and status <> 'closed';
        perform pg_temp.as_login(p.uid);
        -- 1. claim a draft invoice number (definer function the claimInvoiceNumber edge call uses)
        begin
          v_resp := public.claim_invoice_number(p_facility_id => v_inv.facility_id, p_customer_id => v_inv.customer_id,
                      p_date => (now() at time zone 'America/Los_Angeles')::date, p_resident_id => v_inv.resident_id, p_payer_alias_id => v_inv.payer_alias_id);
          select id into v_draft from public.accounting_invoice where number = v_resp->>'invoice_number';
          v_log := v_log || E'  1 claim a draft invoice number: ok\n';
        exception when others then v_first := coalesce(v_first, '1'); v_log := v_log || format(E'  1 claim a draft invoice number: FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
        -- 2. update the draft into the memo row
        begin
          update public.accounting_invoice set total = -1, subtotal = -1, balance = -1, notes = 'zzmb probe',
                 status = case v_path when 'write-off' then 'write_off' else 'credit_memo' end,
                 invoice_type = case v_path when 'write-off' then 'write_off' else 'credit_memo' end where id = v_draft;
          get diagnostics v_n = row_count;
          if v_n = 0 then v_first := coalesce(v_first, '2'); end if;
          v_log := v_log || format(E'  2 update the %s memo row: %s row(s) changed\n', v_path, v_n);
        exception when others then v_first := coalesce(v_first, '2'); v_log := v_log || format(E'  2 update the memo row: FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
        -- 3. update the SOURCE invoice (the update that commits)
        begin
          if v_path = 'write-off' then
            update public.accounting_invoice set write_offs_applied = coalesce(write_offs_applied, 0) + 1, balance = balance - 1 where id = v_inv.id;
          else
            update public.accounting_invoice set credits_applied = coalesce(credits_applied, 0) + 1, balance = balance - 1 where id = v_inv.id;
          end if;
          get diagnostics v_n = row_count;
          if v_n = 0 then v_first := coalesce(v_first, '3'); end if;
          v_log := v_log || format(E'  3 update the source invoice (%s): %s row(s) changed\n', case v_path when 'write-off' then 'write_offs_applied' else 'credits_applied' end, v_n);
        exception when others then v_first := coalesce(v_first, '3'); v_log := v_log || format(E'  3 update the source invoice: FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
        if v_path = 'write-off' then
          -- 4a. the lookup exactly as the dialog issues it: filter on resident_id AND invoice_id
          begin
            execute 'select count(*) from public.collection_case where resident_id = $1 and invoice_id = $2' into v_cases using v_inv.resident_id, v_inv.id;
            v_log := v_log || format(E'  4a case lookup by resident_id + invoice_id (dialog line 293): %s case(s)\n', v_cases);
          exception when others then v_first := coalesce(v_first, '4a'); v_log := v_log || format(E'  4a case lookup by resident_id + invoice_id (dialog line 293): FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
          -- 4b. what the dialog meant to find (the resident's open cases) and 4c. closing them (dialog line 295)
          begin
            select count(*) into v_cases from public.collection_case where resident_id = v_inv.resident_id and status <> 'closed';
            v_log := v_log || format(E'  4b the resident''s open cases this login can see: %s\n', v_cases);
            update public.collection_case set status = 'closed', balance_due = 0 where resident_id = v_inv.resident_id and status <> 'closed';
            get diagnostics v_n = row_count;
            v_log := v_log || format(E'  4c close them: %s row(s) changed\n', v_n);
          exception when others then v_first := coalesce(v_first, '4c'); v_log := v_log || format(E'  4b/4c: FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
        end if;
        -- 5. the audit row
        begin
          insert into public.billing_audit_log(resident_id, entity_type, entity_id, action, notes, performed_by)
            values (v_inv.resident_id::text, 'Invoice', v_draft::text, case v_path when 'write-off' then 'write_off' else 'credit_memo' end, 'zzmb probe', 'zzmb');
          v_log := v_log || E'  5 audit row: ok\n';
        exception when others then v_first := coalesce(v_first, '5'); v_log := v_log || format(E'  5 audit row: FAILED %s %s\n', sqlstate, left(sqlerrm, 70)); end;
        -- state after the steps, read as the owner
        execute 'reset role';
        select coalesce(write_offs_applied, 0), coalesce(credits_applied, 0), balance into v_wo1, v_cr1, v_bal1 from public.accounting_invoice where id = v_inv.id;
        select count(*) into v_open1 from public.collection_case where resident_id = v_inv.resident_id and status <> 'closed';
        v_log := v_log || format(E'  STATE (read as owner): source invoice balance %s -> %s, write_offs_applied %s -> %s, credits_applied %s -> %s; the resident''s open collection cases %s -> %s\n',
                                 v_bal0, v_bal1, v_wo0, v_wo1, v_cr0, v_cr1, v_open0, v_open1);
        v_log := v_log || format(E'  FIRST STEP THAT DID NOT WORK: %s\n', coalesce(v_first, 'none'));
        raise exception 'UNDO';
      exception when others then
        if sqlerrm <> 'UNDO' then v_log := v_log || format(E'  UNEXPECTED %s %s\n', sqlstate, left(sqlerrm, 90)); end if;
      end;
      execute 'reset role';
      insert into zz_cm(phase, persona, path, result) values (p_phase, p.key, v_path, v_log);
    end loop;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $f$;

-- the credit memo / write-off replay, BEFORE the migration (triggers ON)
select pg_temp.credit_memo_probe('BEFORE migration');
