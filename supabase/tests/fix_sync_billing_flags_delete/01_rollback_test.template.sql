-- Proof for 20261126021500_fix_sync_billing_flags_delete.sql. Built into ONE statement by build_proof_batch.sh (the line
-- "-- @@MIGRATION@@" is replaced by the migration run through EXECUTE). One statement = one transaction, and it always
-- ends in RAISE EXCEPTION, so nothing persists. The report is in the error text: "RESULT pass=N fail=M ...".
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_ret int; v_ret2 int; v_n int; v_state text;
  v_oid oid := 'public.sync_resident_billing_flags(uuid)'::regprocedure;
  v_src text; v_flags_before text; v_flags_after text; v_rows_before int; v_rows_after int;
  v_ghost uuid := '00000000-0000-4000-8000-0000000000aa';   -- a resident id that does not exist
  v_uid text := '11111111-2222-4333-8444-555555555555';      -- a login that is nobody's seat
  v_stmt text; v_bad int := 0;
begin
  -- 0. before: the live function still has the bare DELETE; snapshot every flag row so we can prove nothing changed
  select prosrc into v_src from pg_proc where oid = v_oid;
  if v_src ~* 'delete\s+from\s+_want\s*;' then v_pass:=v_pass+1; v_report:=v_report||E'\nINFO before: live function has the bare "DELETE FROM _want;"';
  else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL before: live function has no bare DELETE (already fixed?)'; end if;
  select count(*), coalesce(md5(string_agg(id::text||billing_flag_id::text||coalesce(dismissed_at::text,''), ',' order by id)),'')
    into v_rows_before, v_flags_before from resident_billing_flag;

  -- @@MIGRATION@@

  -- 1. the new text
  select prosrc into v_src from pg_proc where oid = v_oid;
  if v_src !~* 'delete\s+from\s+_want\s*;' and v_src ~* 'delete\s+from\s+_want\s+where\s+true\s*;' then v_pass:=v_pass+1;
  else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL new body does not have exactly "DELETE FROM _want WHERE true;"'; end if;
  -- no DELETE or UPDATE left in the function without a WHERE (comments removed, parentheses flattened, strings kept)
  v_stmt := lower(v_src);
  v_stmt := regexp_replace(regexp_replace(v_stmt, '/\*.*?\*/', ' ', 'gs'), '--[^\n]*', ' ', 'g');
  for i in 1..6 loop v_stmt := regexp_replace(v_stmt, '\([^()]*\)', ' ', 'g'); end loop;
  select count(*) into v_bad from regexp_matches(v_stmt, '(delete\s+from\s+[^;]*)', 'g') m where m[1] !~ '\mwhere\M';
  select v_bad + count(*) into v_bad from regexp_matches(v_stmt, '(update\s+[a-z_."]+\s+(?:as\s+\w+\s+)?set\s[^;]*)', 'g') m where m[1] !~ '\mwhere\M';
  if v_bad = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_bad||' bare DELETE/UPDATE statement(s) remain'; end if;

  -- 2. grants: signed-out and PUBLIC cannot run it; signed-in and service_role can
  if not has_function_privilege('anon', v_oid, 'EXECUTE') and not has_function_privilege('public', v_oid, 'EXECUTE')
     and has_function_privilege('authenticated', v_oid, 'EXECUTE') and has_function_privilege('service_role', v_oid, 'EXECUTE') then v_pass:=v_pass+1;
  else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL grants are not: anon/PUBLIC no, authenticated/service_role yes'; end if;

  -- 3. signed out: refused before the body runs
  begin
    set local role anon;
    perform public.sync_resident_billing_flags(v_ghost);
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out ran the function';
  exception when insufficient_privilege then reset role; v_pass:=v_pass+1;
  when others then reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out call failed another way: '||sqlstate;
  end;
  reset role;

  -- 4. signed in with no rights: returns, without error, twice in the same transaction (the temp table already exists the second time)
  perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
  begin
    set local role authenticated;
    v_ret  := public.sync_resident_billing_flags(v_ghost);
    v_ret2 := public.sync_resident_billing_flags(v_ghost);
    reset role;
    if v_ret = 0 and v_ret2 = 0 then v_pass:=v_pass+1; v_report:=v_report||E'\nINFO signed-in call (nonexistent resident) returned '||v_ret||' then '||v_ret2||', no error';
    else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in calls returned '||coalesce(v_ret::text,'null')||' / '||coalesce(v_ret2::text,'null'); end if;
  exception when others then
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in call raised '||sqlstate||' '||sqlerrm;
  end;
  reset role;

  -- 5. service_role can run it too (privilege check only)
  set local role service_role;
  if has_function_privilege(current_user, v_oid, 'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role cannot run it'; end if;
  reset role;

  -- 6. nothing was written: every flag row is exactly as it was
  select count(*), coalesce(md5(string_agg(id::text||billing_flag_id::text||coalesce(dismissed_at::text,''), ',' order by id)),'')
    into v_rows_after, v_flags_after from resident_billing_flag;
  if v_rows_after = v_rows_before and v_flags_after = v_flags_before then v_pass:=v_pass+1; v_report:=v_report||E'\nINFO resident_billing_flag unchanged: '||v_rows_after||' rows';
  else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL flag rows changed: '||v_rows_before||' -> '||v_rows_after; end if;

  v_report := v_report||E'\nNOTE this session cannot load the safeupdate extension (LOAD is refused), so the original error cannot be reproduced here; the proof is the new text (check 1), no bare DELETE/UPDATE left, and a clean signed-in call. The decisive test is a real API call after merge.';
  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end $proof$;
