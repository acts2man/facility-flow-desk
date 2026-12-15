-- receipt_analysis_log / receipt_analysis_claim with real roles. Prints PASS / FAIL lines.
create or replace function pg_temp.denied(p_role text, p_sql text, p_label text) returns void language plpgsql as $$
begin
  execute format('set local role %I', p_role);
  begin execute p_sql; reset role; raise notice 'FAIL: % was allowed', p_label;
  exception when insufficient_privilege then reset role; raise notice 'PASS: % denied', p_label; end;
end $$;

do $$
declare
  u1 uuid := '00000000-0000-0000-0000-0000000000a1'; u2 uuid := '00000000-0000-0000-0000-0000000000a2';
  p1 uuid := '00000000-0000-0000-0000-0000000000b1'; p2 uuid := '00000000-0000-0000-0000-0000000000b2';
  r jsonb; n int; rls boolean;
begin
  select relrowsecurity into rls from pg_class where oid = 'public.receipt_analysis_log'::regclass;
  raise notice '%: row security on', case when rls then 'PASS' else 'FAIL' end;
  select count(*) into n from pg_policies where tablename='receipt_analysis_log';
  raise notice '%: no policies', case when n=0 then 'PASS' else 'FAIL' end;
  select count(*) into n from information_schema.role_table_grants where table_name='receipt_analysis_log' and grantee in ('anon','authenticated','PUBLIC');
  raise notice '%: no table privilege for anon / authenticated / PUBLIC', case when n=0 then 'PASS' else 'FAIL' end;
  select count(*) into n from information_schema.role_table_grants where table_name='receipt_analysis_log' and grantee='service_role' and privilege_type in ('TRUNCATE','REFERENCES','TRIGGER','UPDATE');
  raise notice '%: service_role has no truncate/references/trigger/update', case when n=0 then 'PASS' else 'FAIL' end;

  perform pg_temp.denied('anon', 'select * from public.receipt_analysis_log', 'anon select');
  perform pg_temp.denied('authenticated', 'select * from public.receipt_analysis_log', 'authenticated select');
  perform pg_temp.denied('authenticated', $q$insert into public.receipt_analysis_log(user_id,pending_id) values (gen_random_uuid(),gen_random_uuid())$q$, 'authenticated insert');
  perform pg_temp.denied('anon', $q$select public.receipt_analysis_claim(gen_random_uuid(),gen_random_uuid(),9,9,9)$q$, 'anon execute of the claim function');
  perform pg_temp.denied('authenticated', $q$select public.receipt_analysis_claim(gen_random_uuid(),gen_random_uuid(),9,9,9)$q$, 'authenticated execute of the claim function');

  set local role service_role;
  for i in 1..3 loop r := public.receipt_analysis_claim(u1, p1, 3, 10, 100); end loop;
  raise notice '%: three claims inside the per-login limit succeed', case when (r->>'ok')::boolean then 'PASS' else 'FAIL' end;
  r := public.receipt_analysis_claim(u1, p2, 3, 10, 100);
  raise notice '%: the 4th claim by one login is refused (user_limit): %', case when r->>'reason'='user_limit' then 'PASS' else 'FAIL' end, r;
  r := public.receipt_analysis_claim(u2, p2, 3, 10, 100);
  raise notice '%: a different login is unaffected', case when (r->>'ok')::boolean then 'PASS' else 'FAIL' end;
  r := public.receipt_analysis_claim(u2, p2, 9, 2, 100);   -- 2nd for p2
  r := public.receipt_analysis_claim(u2, p2, 9, 2, 100);   -- 3rd for p2 -> refused
  raise notice '%: the 3rd claim for one receipt request is refused (request_limit): %', case when r->>'reason'='request_limit' then 'PASS' else 'FAIL' end, r;
  select count(*) into n from public.receipt_analysis_log;
  r := public.receipt_analysis_claim(gen_random_uuid(), gen_random_uuid(), 99, 99, n);
  raise notice '%: at the global limit a new claim is refused (global_limit): %', case when r->>'reason'='global_limit' then 'PASS' else 'FAIL' end, r;
  select count(*) into n from public.receipt_analysis_log;
  r := public.receipt_analysis_claim(u1, p1, 3, 10, 100);
  raise notice '%: a refused claim leaves the ledger unchanged', case when (select count(*) from public.receipt_analysis_log)=n then 'PASS' else 'FAIL' end;
  for r in select public.receipt_analysis_claim(null, p1, 3, 3, 3) union all select public.receipt_analysis_claim(u1, null, 3, 3, 3)
       union all select public.receipt_analysis_claim(u1, p1, 0, 3, 3) union all select public.receipt_analysis_claim(u1, p1, 3, null, 3) loop
    raise notice '%: bad arguments are refused: %', case when r->>'reason'='bad_arguments' then 'PASS' else 'FAIL' end, r;
  end loop;
  reset role;

  delete from public.receipt_analysis_log;
  insert into public.receipt_analysis_log(user_id,pending_id,created_at) values (u1,p1, now()-interval '2 hours'), (u1,p1, now()-interval '9 days');
  set local role service_role;
  r := public.receipt_analysis_claim(u1, p1, 1, 10, 100);
  raise notice '%: a claim made 2 hours ago does not count against the hourly limit', case when (r->>'ok')::boolean then 'PASS' else 'FAIL' end;
  select count(*) into n from public.receipt_analysis_log where created_at < now()-interval '8 days';
  raise notice '%: rows older than 8 days are pruned', case when n=0 then 'PASS' else 'FAIL' end;
  reset role;
end $$;
