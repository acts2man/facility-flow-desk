-- Rolled-back dry run for 20261127170500_fix_bulk_delete_threads_permanent_text_uuid.sql.
-- HOW TO RUN: paste the WHOLE file as ONE statement (SQL editor / MCP execute_sql). It creates its own fixture threads and
-- messages (random uuids, never an existing thread), runs the migration body, then calls the function as REAL roles, and ALWAYS
-- ends in RAISE EXCEPTION, so nothing persists. The report is in the error text: "RESULT pass=N fail=M ...". Expected: fail=0.
-- Proves: (1) an Executive Director / App Manager seat can delete (type fix works), (2) a finance seat is refused,
-- (3) a normal staff login is refused, (4) a signed-out caller is refused, and a refused call deletes nothing.
-- The function text inside must equal the migration file (src/lib/__tests__/bulkDeleteThreadsPermanent.test.js diffs them).
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_t1 uuid := gen_random_uuid(); v_t2 uuid := gen_random_uuid(); v_keep uuid := gen_random_uuid();
  v_n int; v_left int; v_state text;
  v_exec uuid; v_fin uuid; v_staff uuid;
  v_oid oid := 'public.bulk_delete_threads_permanent(uuid[])'::regprocedure;
begin
  -- seats: real existing logins, only their ids are used
  select up.id into v_exec from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and fa.assigned_role in ('executive_director','app_manager') order by fa.assigned_role limit 1;
  -- finance seat: passes has_finance_access() but is NOT an Executive Director / App Manager
  select up.id into v_fin from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and (up.department='accounting' or up.departments ? 'accounting')
     and coalesce(fa.assigned_role,'') not in ('executive_director','app_manager') and coalesce(up.role,'')<>'admin' limit 1;
  -- normal staff login: no finance access, no exec role, not admin
  select up.id into v_staff from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and coalesce(up.role,'')<>'admin' and coalesce(up.department,'')<>'accounting'
     and not (coalesce(up.departments,'[]'::jsonb) ? 'accounting')
     and coalesce(fa.assigned_role,'') not in ('executive_director','app_manager')
     and not exists (select 1 from public.finance_access_grant g where g.user_id=up.id and g.revoked_at is null) limit 1;
  if v_exec is null or v_fin is null or v_staff is null then
    raise exception 'SETUP: could not find all three seats (exec=% fin=% staff=%)', v_exec, v_fin, v_staff;
  end if;
  -- the finance seat really has finance access and the staff seat really does not (so the cases below mean what they say)
  perform set_config('request.jwt.claims', json_build_object('sub',v_fin,'role','authenticated')::text, true);
  if (select public.has_finance_access()) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL SETUP finance seat has no finance access'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub',v_staff,'role','authenticated')::text, true);
  if not (select public.has_finance_access()) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL SETUP staff seat has finance access'; end if;

  insert into communication_thread (id) values (v_t1), (v_t2), (v_keep);
  insert into communication_message (thread_id) values (v_t1::text), (v_t1::text), (v_t2::text), (v_keep::text);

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
  if not public.is_legal_exec() then
    raise exception 'bulk_delete_threads_permanent: only the Executive Director and App Manager seats may permanently delete threads'
      using errcode = '42501';
  end if;
  delete from communication_message where thread_id = any(p_ids::text[]);
  delete from communication_thread where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$
  $m$;
  revoke all on function public.bulk_delete_threads_permanent(uuid[]) from public, anon;
  grant execute on function public.bulk_delete_threads_permanent(uuid[]) to authenticated, service_role;

  -- 2. finance seat: refused (42501), and nothing deleted
  begin
    perform set_config('request.jwt.claims', json_build_object('sub',v_fin,'role','authenticated')::text, true);
    set local role authenticated;
    perform public.bulk_delete_threads_permanent(array[v_t1, v_t2]);
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL finance seat was allowed';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate; reset role;
    if v_state = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL finance seat refused with '||v_state; end if;
  end;

  -- 3. normal staff login: refused (42501)
  begin
    perform set_config('request.jwt.claims', json_build_object('sub',v_staff,'role','authenticated')::text, true);
    set local role authenticated;
    perform public.bulk_delete_threads_permanent(array[v_t1, v_t2]);
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL staff login was allowed';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate; reset role;
    if v_state = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL staff login refused with '||v_state; end if;
  end;

  -- 4. signed out (anon): refused (42501, no EXECUTE)
  begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    perform public.bulk_delete_threads_permanent(array[v_t1, v_t2]);
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out caller was allowed';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate; reset role;
    if v_state = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out refused with '||v_state; end if;
  end;

  -- the three refused calls deleted nothing: both fixture threads and all four fixture messages are still there
  select (select count(*) from communication_thread where id in (v_t1,v_t2,v_keep))
       + (select count(*) from communication_message where thread_id in (v_t1::text,v_t2::text,v_keep::text)) into v_left;
  if v_left = 7 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL refused calls changed data (rows left '||v_left||' of 7)'; end if;

  -- 1. allowed seat (Executive Director / App Manager): deletes two threads + their three messages, returns 2, leaves the third alone
  begin
    perform set_config('request.jwt.claims', json_build_object('sub',v_exec,'role','authenticated')::text, true);
    set local role authenticated;
    v_n := public.bulk_delete_threads_permanent(array[v_t1, v_t2]);
    reset role;
    if v_n = 2 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL allowed seat returned '||coalesce(v_n::text,'null')||', expected 2'; end if;
    if not exists (select 1 from communication_thread where id in (v_t1,v_t2))
       and not exists (select 1 from communication_message where thread_id in (v_t1::text,v_t2::text))
      then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL allowed seat left rows behind'; end if;
    if exists (select 1 from communication_thread where id = v_keep) and (select count(*) from communication_message where thread_id = v_keep::text) = 1
      then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL unrelated thread/message touched'; end if;
    -- empty and unknown ids are harmless for an allowed seat
    set local role authenticated;
    if public.bulk_delete_threads_permanent(array[]::uuid[]) = 0 and public.bulk_delete_threads_permanent(array[gen_random_uuid()]) = 0
      then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL empty / unknown ids'; end if;
    reset role;
  exception when others then
    reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL allowed seat raised '||sqlstate||' '||sqlerrm;
  end;

  -- grants: anon and PUBLIC no, authenticated and service_role yes (unchanged)
  if not has_function_privilege('anon', v_oid, 'EXECUTE') and not has_function_privilege('public', v_oid, 'EXECUTE')
     and has_function_privilege('authenticated', v_oid, 'EXECUTE') and has_function_privilege('service_role', v_oid, 'EXECUTE')
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL grants'; end if;

  -- the gate's set is exactly the two seats (guards against is_legal_exec() being redefined)
  if (select regexp_replace(prosrc,'\s+',' ','g') from pg_proc where oid='public.is_legal_exec()'::regprocedure) ~ 'assigned_role in \(''executive_director'', ''app_manager''\)'
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL is_legal_exec() is no longer exactly executive_director + app_manager'; end if;

  raise exception 'RESULT pass=% fail=% %', v_pass, v_fail, v_report;   -- always: nothing persists
end
$proof$;
