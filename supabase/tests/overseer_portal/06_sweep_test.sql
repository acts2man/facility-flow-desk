-- SWEEP TEST (runs after core + 02a seats). overseer_repair_escalation_sweep must be callable ONLY by the scheduled job / service role.
-- Layer 1: no signed-in role has EXECUTE (anon, authenticated). Layer 2: even with EXECUTE (run here as the database owner with a signed-in
-- login's claim attached), the body refuses everyone who is not an administrator. Layer 3: with no login at all (cron / service role) it runs.
create temp table if not exists tt (k text primary key, v text);
do $s$
declare res text[] := '{}'; r record; adm uuid; n int; msg text; j jsonb; sig text := 'public.overseer_repair_escalation_sweep(boolean,timestamptz)';
begin
  select id into adm from public.user_profile where coalesce(is_active,false) and role = 'admin' order by created_at limit 1;
  res := res || ('privileges: anon execute=' || has_function_privilege('anon', sig, 'execute') || ' authenticated execute=' || has_function_privilege('authenticated', sig, 'execute') || ' service_role execute=' || has_function_privilege('service_role', sig, 'execute'));
  -- layer 1: every seat, as the signed-in role, calling it directly
  for r in select label, uid from lu order by label loop
    perform pg_temp.as_user(r.uid);
    begin perform public.overseer_repair_escalation_sweep(false, now() + interval '100 years'); res := res || ('FAIL seat ' || r.label || ' ran the sweep');
    exception when others then res := res || ((case when sqlstate = '42501' then 'PASS' else 'CHECK' end) || ' seat ' || rpad(r.label, 10) || ' refused ' || sqlstate); end;
    reset role;
  end loop;
  begin set local role anon; perform public.overseer_repair_escalation_sweep(false, now()); res := res || 'FAIL anon ran the sweep'; exception when others then res := res || ('PASS anon refused ' || sqlstate); end;
  reset role;
  -- layer 2: body check. Run as the owner (which does have execute) with a signed-in login's claim attached.
  for r in select label, uid from lu where label in ('A','exec','caregiver') order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    begin perform public.overseer_repair_escalation_sweep(true, now()); res := res || ('FAIL body let seat ' || r.label || ' through');
    exception when others then get stacked diagnostics msg = message_text; res := res || ((case when sqlstate = '42501' then 'PASS' else 'CHECK' end) || ' body refuses seat ' || r.label || ' (non-administrator): ' || sqlstate || ' ' || msg); end;
  end loop;
  if adm is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
    begin j := public.overseer_repair_escalation_sweep(true, now()); res := res || ('body lets a platform administrator through (dry run): ok=' || (j->>'ok')); exception when others then res := res || ('administrator refused ' || sqlstate); end;
  else res := res || 'no active platform administrator found to test the administrator case'; end if;
  -- layer 3: no login at all, as service_role (the scheduled job)
  perform set_config('request.jwt.claims', '{}', true);
  set local role service_role;
  begin j := public.overseer_repair_escalation_sweep(true, now()); res := res || ('PASS service_role, no login, dry run: ok=' || (j->>'ok') || ' dry_run=' || (j->>'dry_run') || ' repairs_escalated=' || (j->>'repairs_escalated'));
  exception when others then res := res || ('FAIL service_role refused ' || sqlstate || ' ' || sqlerrm); end;
  reset role;
  insert into tt values ('sweep', array_to_string(res, E'\n'));
end $s$;
