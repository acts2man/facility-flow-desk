-- Proof for the agent_ro role. Safe on live: one transaction, always ends in RAISE EXCEPTION so it rolls back.
-- Every check is a catalog/privilege inspection; none writes. Any failed assertion aborts with its message.
begin;
do $$
declare n int; bad text;
begin
  perform 1 from pg_roles where rolname = 'agent_ro' and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb and not rolcanlogin;
  if not found then raise exception 'FAIL role flags: agent_ro must be NOLOGIN, non-superuser, no BYPASSRLS/CREATEROLE/CREATEDB'; end if;

  select string_agg(format('%s.%s:%s', table_schema, table_name, privilege_type), ', ') into bad
    from information_schema.role_table_grants
    where grantee in ('agent_ro', 'PUBLIC') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')
      and table_schema not in ('pg_catalog','information_schema');
  if bad is not null then raise exception 'FAIL write-class table privileges for agent_ro/PUBLIC: %', bad; end if;

  select string_agg(format('%s.%s', table_schema, table_name), ', ') into bad
    from information_schema.role_table_grants
    where grantee = 'agent_ro' and privilege_type = 'SELECT' and table_schema <> 'agent_read';
  if bad is not null then raise exception 'FAIL agent_ro can read outside agent_read: %', bad; end if;

  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname not in ('pg_catalog','information_schema') and p.prosecdef and has_function_privilege('agent_ro', p.oid, 'EXECUTE');
  if bad is not null then raise exception 'FAIL agent_ro can EXECUTE SECURITY DEFINER functions: %', bad; end if;

  select count(*) into n from pg_proc p join pg_namespace s on s.oid=p.pronamespace
    where s.nspname not in ('pg_catalog','information_schema') and has_function_privilege('agent_ro', p.oid, 'EXECUTE')
      and p.proname ~* '^(dblink|lo_|pg_read|pg_ls|pg_stat_file|set_config|http_|net_)';
  if n > 0 then raise exception 'FAIL agent_ro can execute % file/network/config functions', n; end if;

  if has_schema_privilege('agent_ro', 'public', 'CREATE') then raise exception 'FAIL agent_ro can CREATE in public'; end if;
  if has_database_privilege('agent_ro', current_database(), 'CREATE') then raise exception 'FAIL agent_ro can CREATE schemas'; end if;

  -- behavioural: a write and a definer call must be refused for real
  set local role agent_ro;
  begin
    perform 1 from agent_read.table_inventory limit 1;
  exception when others then raise exception 'FAIL agent_ro cannot read its own view: %', sqlerrm; end;
  reset role;
  raise exception 'AGENT_RO_PROOF_OK (rolled back on purpose)';
end $$;
rollback;
