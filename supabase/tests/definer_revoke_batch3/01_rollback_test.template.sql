-- Proof for 20261128023000_definer_revoke_batch3_role_helpers.sql. Built into ONE statement by build_proof_batch.sh (the line
-- "-- @@MIGRATION@@" is replaced by the migration run through EXECUTE). One statement = one transaction and it ALWAYS ends in
-- RAISE EXCEPTION, so nothing persists. The report is in the error text: "RESULT pass=N fail=M ...".
--
-- Method: the same probes run twice in the same transaction, BEFORE the migration and AFTER it, as every active login
-- (role authenticated, with that login's real id in the JWT claims), as anon, as service_role and as postgres. Everything that
-- is not an expected change must be identical before and after. Only counts / booleans / sqlstates are recorded, never row
-- content. 00_fingerprint.sql is read in a separate statement BEFORE and AFTER this one to show that nothing persisted.
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_nine text[] := array[
    'public._has_functional_role(text[])','public._is_accounting_exceptions_leadership()','public.can_override_unavailability()',
    'public.can_run_payout()','public.can_see_task(uuid,uuid,uuid,uuid,uuid)','public.has_finance_access()','public.is_exec()',
    'public.is_exec_or_home_director()','public.kb_category_visible(uuid)'];
  v_kept text[] := array[
    'public.ai_dev_session_post(text,uuid,text,text)','public.ai_dev_session_set_pr(text,uuid,text)','public.ai_dev_session_start(text,uuid)',
    'public.ai_dev_session_thread(text,uuid)','public.ai_dev_session_threads(text)','public.ai_dev_worker_add_cost(text,uuid,numeric,text,text)',
    'public.ai_dev_worker_claim(text,text)','public.ai_dev_worker_event(text,uuid,text,text,text)',
    'public.ai_dev_worker_heartbeat(text,text,text,text,uuid)','public.ai_dev_worker_poll(text,uuid,text)',
    'public.ai_dev_worker_transition(text,uuid,text,text,jsonb)'];
  -- SQL expressions run as each signed-in login; every one returns text. An error is recorded as 'err:<sqlstate>'.
  v_probes text[] := array[
    $p$public.is_exec()::text$p$,
    $p$public.has_finance_access()::text$p$,
    $p$public.can_run_payout()::text$p$,
    $p$public.is_exec_or_home_director()::text$p$,
    $p$public._is_accounting_exceptions_leadership()::text$p$,
    $p$public.can_override_unavailability()::text$p$,
    $p$public._has_functional_role(array['executive_director','app_manager'])::text$p$,
    $p$public._has_functional_role(array['accounting_manager','home_director','compliance_manager'])::text$p$,
    $p$public._has_functional_role(array['placement_agent','office_manager'])::text$p$,
    $p$(select coalesce(jsonb_agg(public.kb_category_visible(c.id) order by c.id),'[]'::jsonb) from public.kb_category c)::text$p$,
    $p$(select coalesce(jsonb_agg(public.can_see_task(t.assigned_to,t.assigned_by,t.reviewer_id,t.requested_approver_id,t.escalated_to) order by t.id),'[]'::jsonb) from (select * from public.task order by id limit 60) t)::text$p$,
    -- owner-rights and invoker functions that call the helpers inside (the helper then runs as the owner or as the caller)
    $p$public.can_write_billing_data()::text$p$,
    $p$public.can_suggest_billing_rate()::text$p$,
    $p$public.can_use_billing_money_tables()::text$p$,
    $p$public.can_manage_payroll_adjustments()::text$p$,
    $p$public.can_manage_ach_enrollment()::text$p$,
    $p$public.assert_payout_run_access()::text$p$,
    $p$public.assert_loan_write_access()::text$p$,
    $p$(select count(*) from public.get_missing_pay_rates(current_date - 30, current_date))::text$p$,
    $p$(select count(*) from public.get_timecard_overlaps(current_date - 30, current_date))::text$p$
  ];
  -- tables whose row-security rules call the helpers (found through pg_depend) plus the two storage buckets that do
  v_tables text[] := array[
    'public.billing_org','public.collection_payment_plan','public.collections_cadence','public.collections_cadence_history',
    'public.collections_followup_rule','public.collections_reminder_log','public.collections_worklist_item','public.kb_article',
    'public.kb_category','public.resident_status_history','public.accounting_exception','public.payout_check_list_dispatch',
    'public.staff_loan','public.staff_loan_installment','public.task','public.bank_statement_document','public.check_register',
    'public.contractor_payment','public.transport_driver','public.vendor','public.admin_personnel','public.finance_access_grant',
    'public.service_day_shortfall','public.user_coverage',
    $p$(select 1 from storage.objects where bucket_id in ('bank-statements','kb-images')) _s$p$];
  -- fingerprint of everything that must NOT change in this transaction (the nine functions' grant lists are excluded)
  v_fp_sql text := $p$select md5(
      coalesce((select string_agg(p.oid::text||':'||coalesce(p.proacl::text,'')||':'||md5(p.prosrc)||':'||p.prosecdef::text, ',' order by p.oid)
                  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname not in ('pg_catalog','information_schema') and p.oid not in (select oid from _nine)),'')
      ||'|'||coalesce((select string_agg(p.oid::text||':'||md5(p.prosrc)||':'||p.prosecdef::text||':'||coalesce(p.proconfig::text,''), ',' order by p.oid)
                         from pg_proc p where p.oid in (select oid from _nine)),'')
      ||'|'||coalesce((select string_agg(pol.oid::text||':'||pol.polroles::text||':'||coalesce(pg_get_expr(pol.polqual,pol.polrelid),'')||':'||coalesce(pg_get_expr(pol.polwithcheck,pol.polrelid),''), ',' order by pol.oid) from pg_policy pol),'')
      ||'|'||coalesce((select string_agg(c.oid::text||':'||coalesce(c.relacl::text,'')||':'||c.relrowsecurity::text, ',' order by c.oid)
                         from pg_class c where c.relnamespace not in ('pg_catalog'::regnamespace,'information_schema'::regnamespace)),'')
      ||'|'||(select count(*)::text||coalesce(max(version),'') from supabase_migrations.schema_migrations))$p$;
  v_phase int; v_res jsonb := '{}'::jsonb; v_cur jsonb; v_seat record; v_item text; v_val text; v_n int; v_m int; s text;
  v_oid oid; v_call text; v_pre_fp text; v_post_fp text; v_seats int := 0; v_true int := 0; v_nonzero int := 0; v_r record;
  v_lost text := ''; v_anon_override text; v_anon_ok int := 0;
begin
  create temp table _nine as select s2::regprocedure::oid as oid from unnest(v_nine) s2;
  create temp table _kept as select s2::regprocedure::oid as oid from unnest(v_kept) s2;
  create temp table _pre_fn as
    select p.oid, p.proacl::text as acl, p.pronamespace, p.prosecdef as definer, has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog','information_schema');
  execute v_fp_sql into v_pre_fp;

  for v_phase in 1..2 loop
    if v_phase = 2 then
      -- @@MIGRATION@@
      execute v_fp_sql into v_post_fp;
    end if;
    v_cur := '{}'::jsonb;

    -- A. every active login, as role authenticated with its real id in the claims
    for v_seat in select up.id from public.user_profile up where up.is_active order by up.id loop
      if v_phase = 1 then v_seats := v_seats + 1; end if;
      perform set_config('request.jwt.claims', json_build_object('sub', v_seat.id, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', v_seat.id::text, true);
      set local role authenticated;
      foreach v_item in array v_probes loop
        begin execute 'select ' || v_item into v_val;
        exception when others then v_val := 'err:' || sqlstate; end;
        v_cur := v_cur || jsonb_build_object('h:' || v_seat.id || ':' || md5(v_item), coalesce(v_val, 'null'));
      end loop;
      foreach v_item in array v_tables loop
        begin execute format('select count(*)::text from %s', v_item) into v_val;
        exception when others then v_val := 'err:' || sqlstate; end;
        v_cur := v_cur || jsonb_build_object('t:' || v_seat.id || ':' || md5(v_item), coalesce(v_val, 'null'));
      end loop;
      -- a write through the task update rule + the task trigger that calls _has_functional_role as the caller (rolled back)
      begin
        update public.task set updated_at = updated_at where id = (select id from public.task order by id limit 1);
        get diagnostics v_n = row_count; v_val := 'rows:' || v_n;
      exception when others then v_val := 'err:' || sqlstate; end;
      v_cur := v_cur || jsonb_build_object('w:' || v_seat.id, v_val);
      reset role;
    end loop;

    -- B. signed out (anon): every one of the 20 functions, and the same tables
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    foreach s in array (v_nine || v_kept) loop
      v_oid := s::regprocedure;
      select 'select ' || p.oid::regproc::text || '(' || coalesce(string_agg('null::' || t::regtype::text, ',' order by o), '') || ')'
        into v_call from pg_proc p left join lateral unnest(p.proargtypes::oid[]) with ordinality as a(t, o) on true
       where p.oid = v_oid group by p.oid;
      begin
        set local role anon; execute v_call into v_val; reset role; v_val := 'ok:' || coalesce(v_val, 'null');
      exception when others then reset role; v_val := 'err:' || sqlstate || ':' || left(sqlerrm, 70);
      end;
      v_cur := v_cur || jsonb_build_object('a:' || s, v_val);
    end loop;
    foreach v_item in array v_tables loop
      begin set local role anon; execute format('select count(*)::text from %s', v_item) into v_val; reset role;
      exception when others then reset role; v_val := 'err:' || sqlstate; end;
      v_cur := v_cur || jsonb_build_object('ta:' || md5(v_item), coalesce(v_val, 'null'));
    end loop;

    -- C. service_role and postgres (cron, triggers, owner-rights callers): same calls, no login
    begin
      set local role service_role;
      execute $q$select jsonb_build_object('a',public.is_exec(),'b',public.has_finance_access(),'c',public.can_run_payout(),'d',public.can_override_unavailability(),'e',public.is_exec_or_home_director(),'f',public._is_accounting_exceptions_leadership(),'g',public._has_functional_role(array['app_manager']),'h',public.kb_category_visible(null::uuid),'i',public.can_see_task(null,null,null,null,null))::text$q$ into v_val;
      reset role;
    exception when others then reset role; v_val := 'err:' || sqlstate || ':' || left(sqlerrm, 60); end;
    v_cur := v_cur || jsonb_build_object('s:service_role', v_val);
    begin
      execute $q$select jsonb_build_object('a',public.is_exec(),'b',public.has_finance_access(),'c',public.can_run_payout(),'d',public.can_override_unavailability(),'e',public.is_exec_or_home_director(),'f',public._is_accounting_exceptions_leadership(),'g',public._has_functional_role(array['app_manager']),'h',public.kb_category_visible(null::uuid),'i',public.can_see_task(null,null,null,null,null))::text$q$ into v_val;
    exception when others then v_val := 'err:' || sqlstate || ':' || left(sqlerrm, 60); end;
    v_cur := v_cur || jsonb_build_object('s:postgres', v_val);

    -- D. who can execute the nine, per role
    for v_r in select r.rolname from pg_roles r where r.rolname !~ '^pg_' loop
      select count(*) into v_n from _nine x where has_function_privilege(v_r.rolname, x.oid, 'EXECUTE');
      v_cur := v_cur || jsonb_build_object('r:' || v_r.rolname, v_n::text);
    end loop;
    select count(*) into v_n from _nine x where has_function_privilege('public', x.oid, 'EXECUTE');
    v_cur := v_cur || jsonb_build_object('r:PUBLIC', v_n::text);

    v_res := v_res || jsonb_build_object(v_phase::text, v_cur);
  end loop;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- 1. nothing else changed in this transaction (function bodies, owners, policies, table grants, ledger), checked by fingerprint
  if v_pre_fp = v_post_fp then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL fingerprint changed beyond the nine grant lists'; end if;

  -- 2. exactly the nine grant lists changed; no function appeared or vanished; the 11 held back are byte-identical
  select count(*) into v_n from _pre_fn b join pg_proc p on p.oid = b.oid where b.acl is distinct from p.proacl::text;
  if v_n = 9 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' function grant lists changed, expected exactly 9'; end if;
  select count(*) into v_n from _pre_fn b join pg_proc p on p.oid = b.oid where b.acl is distinct from p.proacl::text and b.oid not in (select oid from _nine);
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL a function outside the nine changed: '||v_n; end if;
  select count(*) into v_n from _pre_fn b join pg_proc p on p.oid = b.oid where b.oid in (select oid from _kept) and b.acl is distinct from p.proacl::text;
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL one of the 11 held-back functions changed: '||v_n; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname not in ('pg_catalog','information_schema') and p.oid not in (select oid from _pre_fn);
  select count(*) into v_m from _pre_fn b where not exists (select 1 from pg_proc p where p.oid = b.oid);
  if v_n = 0 and v_m = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL functions appeared ('||v_n||') or vanished ('||v_m||')'; end if;

  -- 3. the nine are now granted to exactly authenticated, postgres and service_role
  select count(*) into v_n from _nine x join pg_proc p on p.oid = x.oid
   where (select array_agg(distinct g.grantee::regrole::text order by g.grantee::regrole::text) from aclexplode(p.proacl) g)
         is distinct from array['authenticated','postgres','service_role'];
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' of the nine do not have exactly authenticated, postgres, service_role as grantees'; end if;

  -- 4. everything run as signed-in logins, service_role and postgres, and signed-out table reads, is identical before and after
  select count(*) into v_n from jsonb_each_text(v_res->'1') a full join jsonb_each_text(v_res->'2') b on a.key = b.key
   where coalesce(a.key, b.key) !~ '^(a:|r:)' and a.value is distinct from b.value;
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' probe result(s) differ before vs after (signed-in, service_role, postgres, tables, write path)'; end if;
  select count(*) into v_n from jsonb_object_keys(v_res->'1') k where k ~ '^(h|t|w):';
  v_report := v_report || E'\nINFO signed-in probes compared: '||v_n||' across '||v_seats||' active logins';

  -- 5. signed out: each of the nine ran before, is refused with "permission denied for function" after; the 11 are untouched
  --    (they refuse a null token with their own "credential refused" message before and after, so a visitor with no token gets nothing)
  select count(*) into v_n from unnest(v_nine) u(sig) where not ((v_res->'1'->>('a:'||u.sig)) like 'ok:%');
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' of the nine were not callable signed-out before the migration (premise wrong)'; end if;
  select count(*) into v_n from unnest(v_nine) u(sig) where not ((v_res->'2'->>('a:'||u.sig)) like 'err:42501:permission denied for function%');
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' of the nine are still callable signed-out (or failed another way)'; end if;
  select count(*) into v_n from unnest(v_kept) u(sig) where (v_res->'1'->>('a:'||u.sig)) is distinct from (v_res->'2'->>('a:'||u.sig))
     or not ((v_res->'2'->>('a:'||u.sig)) like 'err:42501:%credential refused%');
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' held-back function(s) behave differently signed-out'; end if;
  v_anon_override := v_res->'1'->>('a:public.can_override_unavailability()');
  v_report := v_report || E'\nINFO signed-out answer from can_override_unavailability() BEFORE: '||coalesce(v_anon_override,'?')||'  AFTER: '||coalesce(v_res->'2'->>'a:public.can_override_unavailability()','?');

  -- 6. per-role privilege matrix after
  select count(*) into v_n from (values ('authenticated','9'),('service_role','9'),('postgres','9'),('anon','0'),('PUBLIC','0')) e(r, c)
   where (v_res->'2'->>('r:'||e.r)) is distinct from e.c;
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL role matrix after the migration is not authenticated/service_role/postgres = 9, anon/PUBLIC = 0'; end if;
  for v_r in select a.key, a.value as b4, b.value as af from jsonb_each_text(v_res->'1') a join jsonb_each_text(v_res->'2') b on a.key = b.key
              where a.key ~ '^r:' and a.value <> b.value and a.key not in ('r:anon','r:PUBLIC') order by a.key loop
    v_lost := v_lost || ' ' || substr(v_r.key, 3) || '(' || v_r.b4 || '->' || v_r.af || ')';
  end loop;
  v_report := v_report || E'\nINFO other roles whose execute count on the nine changed (they relied on PUBLIC):' || case when v_lost = '' then ' none' else v_lost end;

  -- 7. the signed-out-callable owner-rights functions in public: 20 before, 11 after, and the 11 are exactly the held-back list
  select count(*) into v_n from _pre_fn b where b.definer and b.anon_exec and b.pronamespace = 'public'::regnamespace and b.oid in (select oid from pg_proc where prokind = 'f');
  select count(*) into v_m from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'EXECUTE');
  if v_n = 20 and v_m = 11 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL signed-out-callable owner-rights functions '||v_n||' -> '||v_m||', expected 20 -> 11'; end if;
  select count(*) into v_n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'EXECUTE') and p.oid not in (select oid from _kept);
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL '||v_n||' signed-out-callable owner-rights function(s) outside the held-back 11'; end if;

  -- 8. the comparison is not empty: enough logins, enough "true" answers, enough tables with rows
  select count(*) into v_true from jsonb_each_text(v_res->'1') where key ~ '^h:' and value = 'true';
  select count(*) into v_nonzero from jsonb_each_text(v_res->'1') where key ~ '^t:' and value ~ '^[0-9]+$' and value <> '0';
  -- signed-out reads: a "0" is fine (anon has the default SELECT grant on storage.objects but no policy that shows it a row)
  select count(*) into v_anon_ok from jsonb_each_text(v_res->'1') where key ~ '^ta:' and value ~ '^[0-9]+$' and value <> '0';
  if v_seats >= 5 and v_true >= 5 and v_nonzero >= 20 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL the before/after comparison is too thin to trust (logins '||v_seats||', true answers '||v_true||', non-empty table reads '||v_nonzero||')'; end if;
  v_report := v_report || E'\nINFO logins '||v_seats||'; "true" helper answers before '||v_true||'; non-empty signed-in table reads '||v_nonzero||'; signed-out table reads that returned a row (expected 0) '||v_anon_ok;
  if v_anon_ok = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL a signed-out visitor can read '||v_anon_ok||' of the tables'; end if;
  v_report := v_report || E'\nINFO service_role answer after: '||coalesce(v_res->'2'->>'s:service_role','?')||' | postgres: '||coalesce(v_res->'2'->>'s:postgres','?');
  if (v_res->'2'->>'s:service_role') !~ '^err' and (v_res->'2'->>'s:postgres') !~ '^err' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_report := v_report || E'\nFAIL service_role or postgres cannot run the helpers after the migration'; end if;

  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end $proof$;
