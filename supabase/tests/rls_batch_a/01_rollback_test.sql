-- DRY RUN for 20261124142100_rls_close_batch_a_money_tables.sql (+ its rollback). ALWAYS ROLLED BACK. NOT RUN YET.
--
-- HOW TO RUN ON LIVE (only with the owner at a computer to answer the Supabase confirmation prompt): `begin;`, the migration
-- file's text, then THIS file, in ONE execute_sql call. The last statement is a RAISE EXCEPTION, so the migration, every
-- synthetic login, every probe and the rollback proof are all undone; the report comes back as the error text. Full-line `--`
-- comments may be stripped before pasting. Afterwards confirm nothing persisted (all must be 0 / false):
--   select count(*) from pg_proc where proname in ('can_use_billing_money_tables','can_read_resident_billing_tables','can_use_bed_lease_payouts'); -- 0
--   select count(*) from pg_class where relname in ('bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate',
--     'billing_exception','card_holder','intercompany_transfer','mastercare_remittance','mastercare_report_dispatch','pni_statement',
--     'pni_transaction','promise_to_pay') and relrowsecurity;                                                        -- 0
--   select exists (select 1 from public.user_profile where email like 'zzrlsa-%');                                   -- false
--
-- WHAT IT DOES
--   * 18 SYNTHETIC logins (zzrlsa-*@example.invalid), including the two owner-requested accounting-DEPARTMENT personas
--     (RSC_ACCT = resident_services_coordinator with departments ["accounting"]; HD_ACCT = home_director with the same), so the
--     has_finance_access() arm that sits at the front of the gates is exercised with AND without it, plus a deactivated
--     login, a signed-in login with no profile, and anon.
--   * 11 tables x 18 logins x {select, insert, update, delete}. Probe rows are COPIES of one existing row per table (new id),
--     so no column list is guessed; a unique-key collision (23505) on insert counts as "allowed" because the policy already
--     passed. Each probe runs in an undone sub-transaction.
--   * Expected outcomes are written below from the proposal, NOT derived from the new functions.
--   * table privileges (anon none; authenticated no TRUNCATE/REFERENCES/TRIGGER), TRUNCATE as an executive, service_role,
--     the two views security_invoker, the ride guard SECURITY DEFINER, ai_readonly_reader SELECT kept, the three gates closed
--     to anon, and a ROLLBACK PROOF (the rollback file's statements run in the same transaction).

create temp table zz_persona(seq int, key text primary key, uid uuid, kind text);
create temp table zz_tbl(seq int, tbl text primary key, base_id uuid, upd_col text, grp text);
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
create temp table zz_lines(seq serial, line text);
grant all on zz_persona, zz_tbl, zz_cells, zz_lines to public;
grant usage on sequence zz_cells_seq_seq, zz_lines_seq_seq to public;

create function pg_temp.probe(p_kind text, p_sql text) returns text language plpgsql as $f$
declare n int := 0; v_msg text; v_state text;
begin
  begin
    if p_kind = 'count' then execute p_sql into n; else execute p_sql; get diagnostics n = row_count; end if;
    raise exception 'UNDO:%', n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_state := sqlstate;
    if v_msg like 'UNDO:%' then return case when substring(v_msg from 6)::int >= 1 then 'allowed' else 'blocked' end;
    elsif v_state = '42501' then return 'blocked';
    elsif v_state = '23505' then return 'allowed';   -- unique collision: the policy let the row through
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 100);
    end if;
  end;
end $f$;

-- 1. SETUP (triggers off) -------------------------------------------------------------------------------------------------
set local session_replication_role = replica;

do $setup$
declare r record; v_uid uuid; t record; v_base uuid; v_col text;
begin
  for r in select * from (values
    (1,  'ED',        'user',  'executive_director',            '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (2,  'APP',       'user',  'app_manager',                   '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (3,  'OFFICE',    'user',  'office_manager',                '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (4,  'TEAMLEAD',  'user',  'compliance_manager',            '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (5,  'HD',        'user',  'home_director',                 '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (6,  'HD_FIN',    'user',  'home_director',                 '[]'::jsonb, '["Finance"]'::jsonb,           '[]'::jsonb,          true),
    (7,  'HD_FAC',    'user',  'home_director',                 '[]'::jsonb, '["Facilities:bed-lease"]'::jsonb, '[]'::jsonb,      true),
    (8,  'ACCT',      'user',  'accounting_manager',            '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (9,  'RSC',       'user',  'resident_services_coordinator', '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (10, 'RSC_ACCT',  'user',  'resident_services_coordinator', '[]'::jsonb, '[]'::jsonb,                    '["accounting"]'::jsonb, true),
    (11, 'HD_ACCT',   'user',  'home_director',                 '[]'::jsonb, '[]'::jsonb,                    '["accounting"]'::jsonb, true),
    (12, 'PLACE',     'user',  'placement_agent',               '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (13, 'CARE',      'user',  'caregiver',                     '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (14, 'IT',        'user',  'it_department',                 '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (15, 'PLATADMIN', 'admin', null,                            '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          true),
    (16, 'INACT_ED',  'user',  'executive_director',            '[]'::jsonb, '[]'::jsonb,                    '[]'::jsonb,          false)
  ) t(seq, key, platform_role, assigned_role, additional_roles, tab_access, departments, is_active)
  loop
    v_uid := gen_random_uuid();
    insert into auth.users (id) values (v_uid);
    insert into public.user_profile (id, email, role, is_active, tab_access, departments)
    values (v_uid, 'zzrlsa-' || lower(r.key) || '@example.invalid', r.platform_role, r.is_active, r.tab_access, r.departments);
    if r.assigned_role is not null then
      insert into public.functional_assignment (user_email, assigned_role, additional_roles)
      values ('zzrlsa-' || lower(r.key) || '@example.invalid', r.assigned_role, r.additional_roles);
    end if;
    insert into zz_persona values (r.seq, r.key, v_uid, 'auth');
  end loop;
  insert into zz_persona values (17, 'NOPROFILE', gen_random_uuid(), 'auth');
  insert into zz_persona values (18, 'ANON',      null,              'anon');

  for t in select * from (values
    (1,  'billing_exception',           'finance'),
    (2,  'intercompany_transfer',       'finance'),
    (3,  'mastercare_remittance',       'finance'),
    (4,  'mastercare_report_dispatch',  'finance'),
    (5,  'pni_statement',               'resident_billing'),
    (6,  'pni_transaction',             'resident_billing'),
    (7,  'promise_to_pay',              'resident_billing'),
    (8,  'bed_lease_payout_obligation', 'bed_lease'),
    (9,  'bed_lease_payout_payment',    'bed_lease'),
    (10, 'bed_lease_payout_rate',       'bed_lease'),
    (11, 'card_holder',                 'card')
  ) x(seq, tbl, grp)
  loop
    execute format('select id from public.%I order by id limit 1', t.tbl) into v_base;
    if v_base is null then
      -- empty table (billing_exception on live): insert a throwaway default row; the whole script rolls back
      execute format('insert into public.%I default values returning id', t.tbl) into v_base;
    end if;
    -- a text-ish column to touch in the UPDATE probe: first non-key text/varchar column
    select column_name into v_col from information_schema.columns
     where table_schema = 'public' and table_name = t.tbl and column_name <> 'id' and data_type in ('text','character varying')
     order by ordinal_position limit 1;
    if v_col is null then
      select column_name into v_col from information_schema.columns
       where table_schema = 'public' and table_name = t.tbl and column_name <> 'id' order by ordinal_position limit 1;
    end if;
    insert into zz_tbl values (t.seq, t.tbl, v_base, v_col, t.grp);
  end loop;
end $setup$;

set local session_replication_role = origin;

do $sanity$
begin
  if to_regprocedure('public.can_use_billing_money_tables()') is null then
    raise exception 'SANITY: paste 20261124142100_rls_close_batch_a_money_tables.sql ahead of this file';
  end if;
end $sanity$;

-- 3. EXPECTED OUTCOMES (from the proposal) ----------------------------------------------------------------------------------
create function pg_temp.expect(p_key text, p_grp text, p_op text) returns text language sql as $f$
  select case
    when p_grp = 'finance' then
      case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','ACCT','RSC','RSC_ACCT','HD_ACCT','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_grp = 'resident_billing' then
      case when p_op = 'select'
        then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','ACCT','RSC','RSC_ACCT','HD_ACCT','PLATADMIN','PLACE']) then 'allowed' else 'blocked' end
        else case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','ACCT','RSC','RSC_ACCT','HD_ACCT','PLATADMIN']) then 'allowed' else 'blocked' end
      end
    when p_grp = 'bed_lease' then
      case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','HD_FAC','ACCT','RSC','RSC_ACCT','HD_ACCT','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_grp = 'card' then
      case when p_op = 'select'
        then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','ACCT','RSC','RSC_ACCT','HD_ACCT','PLATADMIN']) then 'allowed' else 'blocked' end
        -- plain RSC is read only; the accounting-department RSC writes (has_finance_access first)
        else case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_FIN','ACCT','RSC_ACCT','HD_ACCT','PLATADMIN']) then 'allowed' else 'blocked' end
      end
  end
$f$;
grant execute on function pg_temp.expect(text, text, text) to public;

-- 4. THE RUN --------------------------------------------------------------------------------------------------------------------
-- Every table's SELECT gate is at least as wide as its INSERT gate, so the INSERT ... SELECT copy source is visible to anyone
-- who could insert; a login that cannot even read the source copies 0 rows, which is also "blocked" (the expected answer).
do $run$
declare p record; t record; o text; v_sql text; v_actual text;
begin
  for p in select * from zz_persona order by seq loop
    if p.kind = 'anon' then execute 'set local role anon';
    else
      execute 'set local role authenticated';
      perform set_config('request.jwt.claims', json_build_object('sub', p.uid::text, 'role', 'authenticated')::text, true);
    end if;
    for t in select * from zz_tbl order by seq loop
      foreach o in array array['select','insert','update','delete'] loop
        v_sql := case o
          when 'select' then format('select count(*) from public.%I where id = %L', t.tbl, t.base_id)
          when 'insert' then format($i$insert into public.%1$I select (jsonb_populate_record(null::public.%1$I, to_jsonb(r) || jsonb_build_object('id', gen_random_uuid()))).* from public.%1$I r where r.id = %2$L$i$, t.tbl, t.base_id)
          when 'update' then format('update public.%I set %I = %I where id = %L', t.tbl, t.upd_col, t.upd_col, t.base_id)
          else format('delete from public.%I where id = %L', t.tbl, t.base_id)
        end;
        v_actual := pg_temp.probe(case when o = 'select' then 'count' else 'dml' end, v_sql);
        insert into zz_cells (persona, tbl, op, expect, actual) values (p.key, t.tbl, o, pg_temp.expect(p.key, t.grp, o), v_actual);
      end loop;
    end loop;
    execute 'reset role';
  end loop;
end $run$;

-- 5. PRIVILEGES, TRUNCATE, SERVICE ROLE, VIEWS, GUARD, GATES ------------------------------------------------------------------
do $priv$
declare t text; v_n int; v_ed uuid; v_state text; v_msg text;
  v_tables text[] := array['bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate','billing_exception','card_holder',
                           'intercompany_transfer','mastercare_remittance','mastercare_report_dispatch','pni_statement','pni_transaction','promise_to_pay'];
begin
  foreach t in array v_tables loop
    insert into zz_lines (line) values (
      case when (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
            and (select count(*) from pg_policy where polrelid = ('public.' || t)::regclass) >= 4
            and not has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger')
            and not has_table_privilege('authenticated', 'public.' || t, 'truncate')
            and not has_table_privilege('authenticated', 'public.' || t, 'references')
            and not has_table_privilege('authenticated', 'public.' || t, 'trigger')
            and has_table_privilege('service_role', 'public.' || t, 'truncate')
           then 'PASS' else 'FAIL' end || ' ' || t || ': RLS on, >=4 policies, anon none, authenticated no truncate/references/trigger, service_role keeps truncate');
  end loop;

  -- TRUNCATE as an executive must fail on a table (permission denied, 42501)
  select uid into v_ed from zz_persona where key = 'ED';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  begin
    execute 'truncate table public.promise_to_pay';
    insert into zz_lines (line) values ('FAIL TRUNCATE succeeded for an executive');
  exception when others then
    get stacked diagnostics v_msg = message_text; v_state := sqlstate;
    insert into zz_lines (line) values (case when v_state = '42501' then 'PASS' else 'FAIL' end || ' TRUNCATE as an executive refused: ' || v_state);
  end;
  execute 'reset role';

  -- service_role bypasses row security (billing engine, schedulers, edge functions keep working)
  execute 'set local role service_role';
  begin
    execute 'select count(*) from public.pni_transaction' into v_n;
    insert into zz_lines (line) values (case when v_n > 0 then 'PASS' else 'FAIL' end || ' service_role reads pni_transaction (' || v_n || ' rows)');
  exception when others then insert into zz_lines (line) values ('FAIL service_role read: ' || sqlerrm);
  end;
  execute 'reset role';

  insert into zz_lines (line) values (
    case when (select count(*) from pg_class c where c.oid in ('public.bed_lease_monthly_owed'::regclass, 'public.v_invoice_remittance_state'::regclass)
                 and coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'off') in ('on','true')) = 2
         then 'PASS' else 'FAIL' end || ' both views are security_invoker');
  insert into zz_lines (line) values (
    case when (select prosecdef from pg_proc where oid = 'public.tg_transport_ride_payout_guard()'::regprocedure) then 'PASS' else 'FAIL' end
    || ' tg_transport_ride_payout_guard is SECURITY DEFINER');
  insert into zz_lines (line) values (
    case when has_table_privilege('ai_readonly_reader', 'public.intercompany_transfer', 'select')
          and has_table_privilege('ai_readonly_reader', 'public.pni_statement', 'select')
          and has_table_privilege('ai_readonly_reader', 'public.promise_to_pay', 'select') then 'PASS' else 'FAIL' end
    || ' ai_readonly_reader keeps SELECT on its three tables');
  insert into zz_lines (line) values (
    case when not has_function_privilege('anon', 'public.can_use_billing_money_tables()', 'execute')
          and not has_function_privilege('anon', 'public.can_read_resident_billing_tables()', 'execute')
          and not has_function_privilege('anon', 'public.can_use_bed_lease_payouts()', 'execute') then 'PASS' else 'FAIL' end
    || ' the three gates are not executable by anon');
  insert into zz_lines (line) values (
    case when exists (select 1 from pg_policy where polrelid in ('public.pni_statement'::regclass,'public.pni_transaction'::regclass,'public.promise_to_pay'::regclass)
                         and polcmd <> 'r' and pg_get_expr(coalesce(polqual, polwithcheck), polrelid) ilike '%can_read_resident_billing_tables%')
         then 'FAIL' else 'PASS' end || ' no WRITE policy uses the placement-agent read gate');
end $priv$;

-- pni_transaction_void_or_delete: a placement agent (read only) must be REFUSED, a finance seat must succeed
do $voidchk$
declare v_txn uuid; v_pa uuid; v_ed uuid; r jsonb;
begin
  select id into v_txn from public.pni_transaction where voided_at is null and deleted_at is null order by id limit 1;
  select uid into v_pa from zz_persona where key = 'PLACE';
  select uid into v_ed from zz_persona where key = 'ED';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa::text, 'role', 'authenticated')::text, true);
  r := public.pni_transaction_void_or_delete(v_txn, 'void', 'dry run', 'zz@example.invalid');
  insert into zz_lines (line) values (case when (r->>'ok')::boolean is false then 'PASS' else 'FAIL' end || ' placement agent void is refused, not faked: ' || r::text);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  r := public.pni_transaction_void_or_delete(v_txn, 'void', 'dry run', 'zz@example.invalid');
  insert into zz_lines (line) values (case when (r->>'ok')::boolean is true and r->>'action' = 'voided' then 'PASS' else 'FAIL' end || ' executive void succeeds: ' || left(r::text, 60));
  execute 'reset role';
  insert into zz_lines (line) values (case when not has_function_privilege('anon','public.pni_transaction_void_or_delete(uuid,text,text,text)','execute') then 'PASS' else 'FAIL' end || ' anon cannot execute void_or_delete');
end $voidchk$;


-- 6. ROLLBACK PROOF -------------------------------------------------------------------------------------------------------------
do $rollback_proof$
declare v_ok boolean := true; v_msg text; t text; pol record;
  v_tables text[] := array['bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate','billing_exception','card_holder',
                           'intercompany_transfer','mastercare_remittance','mastercare_report_dispatch','pni_statement','pni_transaction','promise_to_pay'];
begin
  begin
    foreach t in array v_tables loop
      for pol in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
        execute format('drop policy if exists %I on public.%I', pol.polname, t);
      end loop;
      execute format('alter table public.%I disable row level security', t);
      execute format('grant truncate, references, trigger on public.%I to authenticated', t);
    end loop;
    alter view public.bed_lease_monthly_owed set (security_invoker = off);
    alter view public.v_invoice_remittance_state set (security_invoker = off);
    alter function public.tg_transport_ride_payout_guard() security invoker;
    drop function if exists public.can_read_resident_billing_tables();
    drop function if exists public.can_use_bed_lease_payouts();
    drop function if exists public.can_use_billing_money_tables();
    foreach t in array v_tables loop
      if (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception 'RLS still on for %', t; end if;
      if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then raise exception 'policy remains on %', t; end if;
    end loop;
    if to_regprocedure('public.can_use_billing_money_tables()') is not null then raise exception 'a gate still exists'; end if;
  exception when others then
    get stacked diagnostics v_msg = message_text; v_ok := false;
    insert into zz_lines (line) values ('FAIL rollback proof: ' || left(v_msg, 200));
  end;
  if v_ok then insert into zz_lines (line) values ('PASS rollback proof: RLS off, 0 policies, views/guard/gates restored, on all 11 tables'); end if;
end $rollback_proof$;

-- 7. REPORT (an error, so EVERYTHING above rolls back) ---------------------------------------------------------------------------

do $report$
declare v_total int; v_pass int; v_fail int; v_err int; v_lf int; v_lp int; v_report text;
begin
  select count(*), count(*) filter (where actual = expect), count(*) filter (where actual <> expect and actual not like 'ERROR%'),
         count(*) filter (where actual like 'ERROR%') into v_total, v_pass, v_fail, v_err from zz_cells;
  select count(*) filter (where line like 'FAIL%'), count(*) filter (where line like 'PASS%') into v_lf, v_lp from zz_lines;
  v_report := format(E'\nBATCH A RLS DRY RUN (ROLLED BACK) cells %s PASS %s FAIL %s ERROR %s | checks PASS %s FAIL %s\n', v_total, v_pass, v_fail, v_err, v_lp, v_lf);
  v_report := v_report || case when v_fail + v_err + v_lf = 0 then E'RESULT: ALL CHECKS PASSED\n' else E'RESULT: *** FAILURES - DO NOT MERGE ***\n' end;
  v_report := v_report || E'FAILURES: ' || coalesce((select string_agg(format('%s|%s|%s exp %s got %s', c.persona, c.tbl, c.op, c.expect, c.actual), E'\n' order by c.seq)
                from zz_cells c where c.actual <> c.expect), 'none') || E'\n';
  v_report := v_report || E'CHECKS (non-PASS lines):\n' || coalesce((select string_agg(line, E'\n' order by seq) from zz_lines where line not like 'PASS%'), 'none') || E'\n';
  v_report := v_report || E'\nMATRIX A=allowed B=blocked E=error ! = differs. Letters are SEL INS UPD DEL per table.\n' ||
    (select string_agg(m.line, E'\n' order by m.tseq, m.pseq) from (
       select tb.seq as tseq, p.seq as pseq,
              format('%-28s %-10s %s', c.tbl, c.persona, string_agg(upper(left(c.actual, 1)) || case when c.actual = c.expect then '' else '!' end, '' order by c.seq)) as line
         from zz_cells c join zz_persona p on p.key = c.persona join zz_tbl tb on tb.tbl = c.tbl group by tb.seq, p.seq, c.tbl, c.persona) m) || E'\n';
  raise exception '%', v_report;
end $report$;
