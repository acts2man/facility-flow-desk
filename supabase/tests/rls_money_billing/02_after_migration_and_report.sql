-- LIVE DRY RUN, PART B of 2 (runs AFTER the migration text, inside the same transaction). ALWAYS ROLLED BACK: the last statement is an
-- unconditional RAISE EXCEPTION, so nothing here, and nothing the migration did, persists. See 01_before_migration.sql for how to run.
--
-- WHAT PART B DOES
--   1. AFTER fingerprint + AFTER access matrix (same personas, same probes, expectations re-derived from role facts).
--   2. FINGERPRINT DIFF: only `policies:` and `privs:` lines of the ten tables may differ. rls:, triggers:, data:, fn:, view: and logins
--      lines MUST be identical before and after (a change in a single data value changes the md5), and the three gate functions are
--      listed so a reviewer sees they are byte-identical.
--   3. PER-REAL-LOGIN DELTA: for each of the 8 real active logins (by role only), every table/operation that was allowed before and is
--      blocked now (and the reverse, which must be empty).
--   4. REAL WORKFLOW PROBES with triggers ON, as the real logins: row counts of all ten tables; a no-op change to a payment and to a
--      collections row (fires every definer trigger as that caller); the two invoker functions the Billing tab calls
--      (ensure_collection_case, log_collection_effort); inserts of a billing flag, an invoice line and an audit row.
--   5. Report, then RAISE EXCEPTION.
select pg_temp.take_fp('after');
set local session_replication_role = replica;
select pg_temp.run_matrix('after');
set local session_replication_role = origin;

-- 4. REAL WORKFLOW PROBES (triggers ON) ---------------------------------------------------------------------------------------------------
create function pg_temp.run_flows() returns void language plpgsql as $f$
declare
  p zz_p; v_case uuid; v_res uuid; v_llc text; v_cnt text; v_t text; v_r text; v_j jsonb;
  v_pay uuid; v_line uuid; v_tot bigint; v_n bigint;
begin
  -- owner-side facts (before switching role): one open case, one payment, one invoice line
  execute 'reset role';
  select id, resident_id, llc_id into v_case, v_res, v_llc from public.collection_case where status <> 'closed' order by id limit 1;
  select id into v_pay from public.accounting_payment where coalesce(is_soft_deleted, false) = false order by id limit 1;
  select id into v_line from public.invoice_line_item order by id limit 1;
  for p in select * from zz_p where key like 'REAL%' order by seq loop
    perform pg_temp.as_login(p.uid);
    -- (a) what the login can read: visible rows of each table
    v_cnt := '';
    foreach v_t in array array['accounting_customer', 'accounting_payment', 'billing_audit_log', 'billing_entity', 'billing_flag', 'billing_flag_group',
                               'collection_case', 'collection_effort', 'collections_worklist_item', 'invoice_line_item'] loop
      execute format('select count(*) from public.%I', v_t) into v_n;
      v_cnt := v_cnt || v_t || '=' || v_n || ' ';
    end loop;
    insert into zz_flow(persona, step, result) values (p.key, 'rows visible', v_cnt);
    -- (b) a no-op change that fires every definer trigger as this caller (payment: cash allocation, audit, collections clear, ...)
    insert into zz_flow(persona, step, result) values (p.key, 'change a payment (triggers on)',
      pg_temp.probe(format('update public.accounting_payment set id = id where id = %L', v_pay)));
    insert into zz_flow(persona, step, result) values (p.key, 'change an invoice line',
      pg_temp.probe(format('update public.invoice_line_item set id = id where id = %L', v_line)));
    insert into zz_flow(persona, step, result) values (p.key, 'change a collection case (triggers on)',
      pg_temp.probe(format('update public.collection_case set id = id where id = %L', v_case)));
    insert into zz_flow(persona, step, result) values (p.key, 'tick a worklist row',
      pg_temp.probe('update public.collections_worklist_item set id = id where ctid = (select ctid from public.collections_worklist_item limit 1)'));
    insert into zz_flow(persona, step, result) values (p.key, 'add an audit row (triggers on)',
      pg_temp.probe('insert into public.billing_audit_log select * from public.billing_audit_log where ctid = (select ctid from public.billing_audit_log limit 1)'));
    insert into zz_flow(persona, step, result) values (p.key, 'add a flag to the catalog',
      pg_temp.probe('insert into public.billing_flag select * from public.billing_flag where ctid = (select ctid from public.billing_flag limit 1)'));
    -- (c) the invoker functions the resident Billing > Collections sub-tab calls
    begin
      v_r := public.ensure_collection_case(v_res, v_llc)::text;
      v_r := case when v_r is null then 'returned null' when v_r::uuid = v_case then 'found the existing case' else 'returned another case' end;
    exception when others then v_r := 'refused ' || sqlstate;
    end;
    insert into zz_flow(persona, step, result) values (p.key, 'ensure_collection_case (existing case)', v_r);
    begin
      v_j := public.log_collection_effort(v_case, 'phone', 'no_answer', 0, null, null, 'zzmb probe', 'zzmb probe', null, 'dry run, rolled back', null, false);
      v_r := case when (v_j->>'ok')::boolean then 'logged an effort' else 'ok=false: ' || coalesce(v_j->>'error', '?') end;
    exception when others then v_r := 'refused ' || sqlstate || ' ' || left(sqlerrm, 60);
    end;
    insert into zz_flow(persona, step, result) values (p.key, 'log_collection_effort (real, not dry)', v_r);
    execute 'reset role';
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $f$;

-- Every probe above is rolled back at the end of the whole call; this savepoint-free run is safe because the only writes are the
-- invoker functions' own inserts, undone by the closing exception.
select pg_temp.run_flows();
select pg_temp.credit_memo_probe('AFTER migration');

-- 5. REPORT -------------------------------------------------------------------------------------------------------------------------------
-- The tool that runs this truncates a very long error message (about 12,000 characters survive). Print a subset of sections by running
--   set local zzmb.part = 'L,2,3';    -- sections: 1 matrix + fingerprint, L real-login delta, 2 workflow probes, 3 credit memo / write-off replay, S final shape + roles + gates
-- before part A. Default (nothing set) prints everything.
do $report$
declare
  v_msgs text := ''; r record; v_tot int; v_bad int; v_part text := ',' || coalesce(nullif(current_setting('zzmb.part', true), ''), 'all') || ',';
begin
  -- 5a. matrix correctness, before and after
  if v_part like '%,all,%' or v_part like '%,1,%' then
  for r in select phase, count(*) tot, count(*) filter (where expect <> actual) bad, count(*) filter (where actual like 'ERROR%') errs from zz_cells group by phase order by phase desc loop
    v_msgs := v_msgs || format(E'MATRIX %s migration: %s cells, %s differ from the expectation re-derived from role facts, %s probe errors\n',
      case r.phase when 'before' then 'BEFORE' else 'AFTER ' end, r.tot, r.bad, r.errs);
  end loop;
  v_msgs := v_msgs || format(E'PERSONAS: %s real active logins, %s synthetic (every seat + edge cases), plus no-profile and signed-out\n',
    (select count(*) from zz_p where key like 'REAL%'), (select count(*) from zz_p where key like 'SYN:%' and key <> 'SYN:NO_PROFILE'));
  for r in select phase, persona, tbl, op, expect, actual from zz_cells where expect <> actual order by phase desc, seq limit 40 loop
    v_msgs := v_msgs || format(E'  DIFF %s %s / %s / %s: expected %s, got %s\n', r.phase, r.persona, r.tbl, r.op, r.expect, r.actual);
  end loop;

  -- 5b. fingerprint: what changed
  v_msgs := v_msgs || E'FINGERPRINT (before -> after):\n';
  for r in select b.item, b.value bv, a.value av from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after' where b.phase = 'before' and a.value is distinct from b.value order by b.item loop
    v_msgs := v_msgs || format(E'  CHANGED %s\n     before: %s\n     after : %s\n', r.item, left(r.bv, 120), left(r.av, 120));
  end loop;
  select count(*) into v_bad from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after'
   where b.phase = 'before' and a.value is distinct from b.value and not (b.item like 'policies:%' or b.item like 'privs:%');
  v_msgs := v_msgs || format(E'FINGERPRINT lines changed that are NOT policies/privileges (must be 0: rls, triggers, data, gate functions, views, logins): %s\n', v_bad);
  v_msgs := v_msgs || format(E'  data lines identical: %s of %s; gate functions identical: %s of %s; views identical: %s of %s; logins identical: %s\n',
    (select count(*) from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after' where b.phase = 'before' and b.item like 'data:%' and a.value = b.value),
    (select count(*) from zz_fp where phase = 'before' and item like 'data:%'),
    (select count(*) from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after' where b.phase = 'before' and b.item like 'fn:%' and a.value = b.value),
    (select count(*) from zz_fp where phase = 'before' and item like 'fn:%'),
    (select count(*) from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after' where b.phase = 'before' and b.item like 'view:%' and a.value = b.value),
    (select count(*) from zz_fp where phase = 'before' and item like 'view:%'),
    (select (b.value = a.value)::text from zz_fp b join zz_fp a on a.item = b.item and a.phase = 'after' where b.phase = 'before' and b.item = 'logins'));

  -- 5c. per real login: what they lose, what they gain (gain must be empty)
  end if;
  if v_part like '%,all,%' or v_part like '%,L,%' then
    v_msgs := v_msgs || E'REAL LOGINS: operations allowed BEFORE and blocked AFTER (s=select i=insert u=update d=delete; nothing else changes for them)\n';
    for r in select x.persona,
              coalesce(string_agg(x.tbl || '(' || x.ops || ')', ', ' order by x.tbl) filter (where x.dir = 'lost'), 'nothing') lost,
              coalesce(string_agg(x.tbl || '(' || x.ops || ')', ', ' order by x.tbl) filter (where x.dir = 'gained'), 'nothing') gained
         from (select b.persona, b.tbl, case when b.actual = 'allowed' then 'lost' else 'gained' end dir,
                      string_agg(left(b.op, 1), '' order by b.op desc) ops, min(b.seq) sq
                 from zz_cells b join zz_cells a on a.persona = b.persona and a.tbl = b.tbl and a.op = b.op and a.phase = 'after'
                where b.phase = 'before' and b.persona like 'REAL%' and b.actual <> a.actual and b.actual in ('allowed', 'blocked')
                group by b.persona, b.tbl, case when b.actual = 'allowed' then 'lost' else 'gained' end) x
        group by x.persona order by min(x.sq) loop
      v_msgs := v_msgs || format(E'  %s\n     LOST: %s | GAINED: %s\n', r.persona, r.lost, r.gained);
    end loop;
  end if;
  if v_part like '%,all,%' or v_part like '%,2,%' then
    v_msgs := v_msgs || E'REAL WORKFLOW PROBES (triggers ON, as each real login; all undone):\n';
    for r in select persona, string_agg(replace(replace(replace(replace(step, ' (triggers on)', ''), ' (real, not dry)', ''), ' (existing case)', ''), 'collection ', 'coll. ') || '=' || result, '; ' order by seq) steps
               from zz_flow group by persona order by min(seq) loop
      v_msgs := v_msgs || format(E'  %s: %s\n', r.persona, r.steps);
    end loop;
  end if;
  -- 5d2. the credit memo / write-off replay, before and after (one line per login, phase and path)
  if v_part like '%,all,%' or v_part like '%,3,%' then
    v_msgs := v_msgs || E'CREDIT MEMO / WRITE-OFF REPLAY (CreditMemoDialog.jsx, as each real login, triggers ON, all undone; steps: 1 claim draft, 2 memo row, 3 source invoice, 4a lookup by invoice_id, 4b/4c see + close cases, 5 audit row):\n';
    for r in select phase, persona, path, replace(btrim(result, E'\n'), E'\n  ', ' | ') line,
                    (persona like '%accounting_manager' or persona like 'REAL3:%' or persona like 'REAL7:%') full,
                    coalesce(substring(result from 'FIRST STEP THAT DID NOT WORK: ([^\n]*)'), '?') first_bad
               from zz_cm order by path desc, persona, phase desc loop
      v_msgs := v_msgs || format(E' [%s] %s %s: %s\n', case r.phase when 'BEFORE migration' then 'BEFORE' else 'AFTER' end, r.persona, r.path,
                                 case when r.full then ltrim(r.line) else 'first step that did not work: ' || r.first_bad end);
    end loop;
  end if;

  -- 5e. the final shape
  if v_part like '%,all,%' or v_part like '%,S,%' then
  for r in select c.relname, (select count(*) from pg_policy p where p.polrelid = c.oid) pols,
                  (select string_agg(g.privilege_type, ',' order by g.privilege_type) from information_schema.role_table_grants g
                    where g.table_schema = 'public' and g.table_name = c.relname and g.grantee = 'authenticated') auth_privs,
                  (select count(*) from information_schema.role_table_grants g where g.table_schema = 'public' and g.table_name = c.relname and g.grantee in ('anon', 'PUBLIC')) anon_grants
             from pg_class c where c.oid in ('public.accounting_customer'::regclass, 'public.accounting_payment'::regclass, 'public.billing_audit_log'::regclass,
               'public.billing_entity'::regclass, 'public.billing_flag'::regclass, 'public.billing_flag_group'::regclass, 'public.collection_case'::regclass,
               'public.collection_effort'::regclass, 'public.collections_worklist_item'::regclass, 'public.invoice_line_item'::regclass) order by 1 loop
    v_msgs := v_msgs || format(E'SHAPE %-27s policies=%s authenticated privileges=%s anon/PUBLIC grants=%s\n', r.relname, r.pols, r.auth_privs, r.anon_grants);
  end loop;
  v_msgs := v_msgs || format(E'ROLES THAT BYPASS ROW SECURITY (definer functions, cron, edge functions, the AI read-only role): postgres=%s service_role=%s ai_readonly_reader=%s; ai_readonly_reader SELECT on billing_audit_log=%s, invoice_line_item=%s\n',
    (select rolbypassrls from pg_roles where rolname = 'postgres'), (select rolbypassrls from pg_roles where rolname = 'service_role'),
    (select rolbypassrls from pg_roles where rolname = 'ai_readonly_reader'),
    has_table_privilege('ai_readonly_reader', 'public.billing_audit_log', 'select'), has_table_privilege('ai_readonly_reader', 'public.invoice_line_item', 'select'));
  v_msgs := v_msgs || format(E'GATES: can_use_billing_money_tables anon-executable=%s, can_write_billing_data anon-executable=%s (both must be false)\n',
    has_function_privilege('anon', 'public.can_use_billing_money_tables()', 'execute'), has_function_privilege('anon', 'public.can_write_billing_data()', 'execute'));
  end if;
  raise exception E'DRY RUN REPORT (everything is rolled back)\n%', v_msgs;
end $report$;
