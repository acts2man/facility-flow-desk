-- Checks for 20261216061000_mfa_enforced_in_database.sql. Run AFTER the migration, inside a transaction that the
-- caller rolls back (local proof: scripts/verify-mfa-enforced-sql.sh). Every check raises on failure.
-- Expects rows in storage.objects, public.communication_message and public.ticket_message.
do $$
declare
  n int;
  refused boolean;
  procedure_ok boolean;
  claims text[] := array[
    '{"role":"authenticated","aal":"aal1"}', '{"role":"authenticated"}', '', 'not json', '{"aal":"AAL2"}', '{"aal":null}'];
  c text;
  t text;
  passes int := 0;
begin
  -- 1. the gate is registered
  select count(*) into n from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
   where r.rolname = 'authenticator' and 'pgrst.db_pre_request=public.mfa_request_gate' = any(s.setconfig);
  if n <> 1 then raise exception 'FAIL gate not registered on authenticator'; end if;
  passes := passes + 1;

  -- 2. authenticated without aal2 is refused with 42501, for every shape of claims
  foreach c in array claims loop
    perform set_config('request.jwt.claims', c, true);
    execute 'set local role authenticated';
    refused := false;
    begin
      perform public.mfa_request_gate();
    exception when sqlstate '42501' then refused := true;
    end;
    execute 'reset role';
    if not refused then raise exception 'FAIL gate let authenticated through with claims [%]', c; end if;
    passes := passes + 1;
  end loop;

  -- 3. authenticated aal2, anon (with and without claims) and service_role pass
  for c, t in select * from (values ('{"role":"authenticated","aal":"aal2"}','authenticated'),
                                   ('{"role":"anon"}','anon'), ('','anon'),
                                   ('{"role":"service_role"}','service_role')) v(a,b) loop
    perform set_config('request.jwt.claims', c, true);
    execute format('set local role %I', t);
    perform public.mfa_request_gate();   -- raises on failure
    execute 'reset role';
    passes := passes + 1;
  end loop;

  -- 4. restrictive policies: aal1 sees nothing and cannot write; aal2 and service_role see rows
  foreach t in array array['storage.objects','public.communication_message','public.ticket_message'] loop
    perform set_config('request.jwt.claims', '{"aal":"aal1"}', true);
    execute 'set local role authenticated';
    execute format('select count(*) from %s', t) into n;
    if n <> 0 then raise exception 'FAIL % aal1 read % rows', t, n; end if;
    refused := false;
    begin
      execute format('insert into %s default values', t);
    exception when sqlstate '42501' then refused := true;
    end;
    if not refused then raise exception 'FAIL % aal1 insert allowed', t; end if;
    execute 'reset role';

    perform set_config('request.jwt.claims', '{"aal":"aal2"}', true);
    execute 'set local role authenticated';
    execute format('select count(*) from %s', t) into n;
    if n = 0 then raise exception 'FAIL % aal2 read 0 rows', t; end if;
    execute 'reset role';

    execute 'set local role service_role';
    execute format('select count(*) from %s', t) into n;
    if n = 0 then raise exception 'FAIL % service_role read 0 rows', t; end if;
    execute 'reset role';
    passes := passes + 4;
  end loop;

  raise notice 'ALL CHECKS PASSED: %', passes;
end $$;
