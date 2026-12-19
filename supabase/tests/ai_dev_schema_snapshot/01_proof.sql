\set ON_ERROR_STOP on
\pset pager off
do $$
declare
  snap jsonb;
  raw text;
  n int;
begin
  snap := public.ai_dev_schema_snapshot();
  raw := snap::text;

  -- 1. it describes the schema
  if exists (select 1 from jsonb_array_elements(snap->'tables') t where t->>'name' = 'widget')
    then raise notice 'PASS tables include widget'; else raise notice 'FAIL tables missing widget'; end if;

  select count(*) into n from jsonb_array_elements(snap->'tables') t,
       jsonb_array_elements(t->'columns') c
   where t->>'name' = 'widget' and c->>'name' = 'amount' and c->>'type' = 'numeric(12,2)';
  if n = 1 then raise notice 'PASS a column keeps its exact type (numeric(12,2))';
  else raise notice 'FAIL column type not captured'; end if;

  if (select (t->>'rls')::boolean from jsonb_array_elements(snap->'tables') t where t->>'name' = 'widget')
    then raise notice 'PASS row security flag is reported'; else raise notice 'FAIL rls flag wrong'; end if;

  -- 2. an open policy is reported AS open
  if exists (select 1 from jsonb_array_elements(snap->'policies') p
              where p->>'name' = 'widget_all' and p->>'using' = 'OPEN')
    then raise notice 'PASS an open policy reports as OPEN'; else raise notice 'FAIL open policy not reduced'; end if;

  -- 3. THE SECURITY PROPERTIES, asserted against the whole document
  if raw like '%troy@example-not-real.test%'
    then raise notice 'FAIL a literal from a policy predicate leaked';
    else raise notice 'PASS a literal inside a policy predicate is redacted'; end if;
  if exists (select 1 from jsonb_array_elements(snap->'policies') p
              where p->>'name' = 'widget_owner' and p->>'using' like '%owner_email%')
    then raise notice 'PASS the predicate SHAPE survives redaction';
    else raise notice 'FAIL redaction destroyed the shape'; end if;

  if raw like '%cron_token_ABCDEF%'
    then raise notice 'FAIL a function body leaked';
    else raise notice 'PASS no function body is returned'; end if;

  if raw like '%SUPERSECRET_TOKEN_VALUE%'
    then raise notice 'FAIL a cron command leaked its token';
    else raise notice 'PASS no cron command text is returned'; end if;

  -- 4. but the USEFUL part of the cron job is kept
  if exists (select 1 from jsonb_array_elements(snap->'crons') c
              where c->>'jobname' = 'widget-daily' and c->>'calls_edge_function' = 'widget-sweep'
                and c->>'schedule' = '0 14 * * *')
    then raise notice 'PASS a cron job reports its schedule and its callee';
    else raise notice 'FAIL cron callee not extracted'; end if;

  -- 5. functions: the name and whether it runs as its owner, nothing else
  if exists (select 1 from jsonb_array_elements(snap->'functions') f
              where f->>'name' = 'gadget_secret_body' and (f->>'security_definer')::boolean)
    then raise notice 'PASS a SECURITY DEFINER function is flagged'; else raise notice 'FAIL definer flag missing'; end if;

  -- 6. views report whether they run as the caller
  if (select (v->>'security_invoker')::boolean from jsonb_array_elements(snap->'views') v where v->>'name' = 'widget_view')
     and not (select (v->>'security_invoker')::boolean from jsonb_array_elements(snap->'views') v where v->>'name' = 'widget_view_owner')
    then raise notice 'PASS security_invoker is reported per view'; else raise notice 'FAIL security_invoker wrong'; end if;

  -- 7. triggers
  if exists (select 1 from jsonb_array_elements(snap->'triggers') t
              where t->>'name' = 'gadget_touch_trg' and t->>'timing' = 'BEFORE'
                and t->'events' ? 'INSERT' and t->'events' ? 'UPDATE')
    then raise notice 'PASS trigger wiring is captured'; else raise notice 'FAIL trigger wiring wrong'; end if;

  -- 8. no row of any application table can appear: the label value is never read
  insert into public.widget (label, owner_email) values ('A_ROW_VALUE_THAT_MUST_NOT_APPEAR', 'x@y.test');
  snap := public.ai_dev_schema_snapshot();
  if snap::text like '%A_ROW_VALUE_THAT_MUST_NOT_APPEAR%'
    then raise notice 'FAIL application row data leaked';
    else raise notice 'PASS no application row data is returned'; end if;
end $$;

-- 9. the grants: service_role only
select case when has_function_privilege('anon', 'public.ai_dev_schema_snapshot()', 'execute')
            then 'FAIL anon can execute the snapshot' else 'PASS anon cannot execute the snapshot' end;
select case when has_function_privilege('authenticated', 'public.ai_dev_schema_snapshot()', 'execute')
            then 'FAIL authenticated can execute the snapshot' else 'PASS authenticated cannot execute the snapshot' end;
select case when has_function_privilege('service_role', 'public.ai_dev_schema_snapshot()', 'execute')
            then 'PASS service_role can execute the snapshot' else 'FAIL service_role cannot execute' end;
select case when prosecdef then 'PASS the snapshot runs as its owner' else 'FAIL not security definer' end
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'ai_dev_schema_snapshot';
