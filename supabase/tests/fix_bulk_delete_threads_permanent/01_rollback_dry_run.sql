-- Rolled-back dry run for 20261126050100_fix_bulk_delete_threads_permanent_text_uuid.sql.
-- HOW TO RUN (read-only outcome): paste the WHOLE file as ONE statement (SQL editor / MCP execute_sql). It creates its own
-- two fixture threads + three messages, runs the migration body, deletes the fixtures through the function, checks the counts,
-- and ALWAYS ends in RAISE EXCEPTION, so nothing persists. The report is in the error text: "RESULT pass=N fail=M ...".
-- The function text inside must equal the migration file (the test suite diffs them). It touches only rows it creates itself (random uuids), never an existing thread.
-- Expected on live BEFORE the migration: the first call fails with 42883 text = uuid ("BEFORE: reproduced").
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_t1 uuid := gen_random_uuid(); v_t2 uuid := gen_random_uuid(); v_keep uuid := gen_random_uuid();
  v_n int; v_msgs int; v_keep_msgs int; v_threads int;
  v_oid oid := 'public.bulk_delete_threads_permanent(uuid[])'::regprocedure;
begin
  -- fixtures: only the columns the function reads are set explicitly; other NOT NULL columns must have defaults
  insert into communication_thread (id) values (v_t1), (v_t2), (v_keep);
  insert into communication_message (thread_id) values (v_t1::text), (v_t1::text), (v_t2::text), (v_keep::text);

  -- 0. reproduce the bug on the CURRENT function (skipped silently once the fix is live)
  begin
    perform public.bulk_delete_threads_permanent(array[v_t1]);
    v_report := v_report || E'\nINFO BEFORE: call succeeded (fix already live)';
    -- the call above already deleted t1; recreate it for the post-migration checks
    insert into communication_thread (id) values (v_t1);
    insert into communication_message (thread_id) values (v_t1::text), (v_t1::text);
  exception when undefined_function then
    v_report := v_report || E'\nINFO BEFORE: reproduced 42883 text = uuid';
  end;

  -- the migration body (identical to the migration file), run inside this same rolled-back statement
  execute $m$
CREATE OR REPLACE FUNCTION public.bulk_delete_threads_permanent(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  delete from communication_message where thread_id = any(p_ids::text[]);
  delete from communication_thread where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$
  $m$;
  revoke all on function public.bulk_delete_threads_permanent(uuid[]) from public, anon;
  grant execute on function public.bulk_delete_threads_permanent(uuid[]) to authenticated, service_role;

  -- 1. the fixed call deletes both fixture threads and their three messages, and leaves the third thread alone
  v_n := public.bulk_delete_threads_permanent(array[v_t1, v_t2]);
  select count(*) into v_msgs      from communication_message where thread_id in (v_t1::text, v_t2::text);
  select count(*) into v_keep_msgs from communication_message where thread_id = v_keep::text;
  select count(*) into v_threads   from communication_thread  where id in (v_t1, v_t2);
  if v_n = 2 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL returned '||coalesce(v_n::text,'null')||', expected 2'; end if;
  if v_msgs = 0 and v_threads = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL rows left: msgs='||v_msgs||' threads='||v_threads; end if;
  if v_keep_msgs = 1 and exists (select 1 from communication_thread where id = v_keep) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL an unrelated thread/message was touched'; end if;

  -- 2. empty and unknown ids are harmless
  if public.bulk_delete_threads_permanent(array[]::uuid[]) = 0 and public.bulk_delete_threads_permanent(array[gen_random_uuid()]) = 0
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL empty / unknown ids'; end if;

  -- 3. grants unchanged: anon and PUBLIC no, authenticated and service_role yes
  if not has_function_privilege('anon', v_oid, 'EXECUTE') and not has_function_privilege('public', v_oid, 'EXECUTE')
     and has_function_privilege('authenticated', v_oid, 'EXECUTE') and has_function_privilege('service_role', v_oid, 'EXECUTE')
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL grants'; end if;

  raise exception 'RESULT pass=% fail=% %', v_pass, v_fail, v_report;   -- always: nothing persists
end
$proof$;
