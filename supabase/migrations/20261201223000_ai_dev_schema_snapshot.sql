-- A live, PII-free schema snapshot for the engineering agent.
--
-- WHY. The agent reads docs/agent/context/db-baseline.json, which is built by
-- hand: somebody runs seven introspection queries, saves each result verbatim
-- and commits the folded file (scripts/agent/db-baseline.mjs). It is therefore
-- exactly as fresh as the last time a person remembered to do it, and the agent
-- plans against a photograph of the database. This function answers the same
-- seven questions in ONE call so the baseline can be refreshed without a human
-- in the loop.
--
-- WHAT IT CANNOT RETURN, by construction rather than by promise:
--   * any row of any application table - it reads pg_catalog only, so there is
--     no table whose contents it could return;
--   * any function body - prosrc is never selected. Bodies have carried
--     secrets: the retired timesheet cron token was hard-coded in three edge
--     functions (CLAUDE.md section 11);
--   * any cron command text - only the job name, the schedule, and the callee
--     name pulled out with a tight pattern. The cron command is where the
--     scheduler token lives, which is exactly why it is not returned;
--   * string literals inside policy predicates - an RLS predicate can compare
--     against a literal email or user id, so literals are replaced with '?'.
--     The SHAPE survives (a predicate of literally `true` reports as OPEN,
--     which is the fact that matters: 112 of 246 live policies are open).
--
-- This is deliberately NOT public.ai_readonly_query, which is SECURITY DEFINER,
-- bypasses RLS and runs any SELECT the caller sends. That function can read
-- every resident's record; it is granted to service_role and must stay that
-- way. The agent gets schema shape, never data.
--
-- Access: service_role only. The agent itself holds no database credential and
-- still does not get one - a server-side caller refreshes the committed
-- baseline from this.

create or replace function public.ai_dev_schema_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $fn$
declare
  v_tables jsonb; v_views jsonb; v_functions jsonb; v_policies jsonb; v_triggers jsonb; v_crons jsonb := '[]'::jsonb;
begin
  -- tables, with their columns and whether row security is on
  select coalesce(jsonb_agg(t order by t->>'name'), '[]'::jsonb) into v_tables
  from (
    select jsonb_build_object(
      'name', c.relname,
      'rls', c.relrowsecurity,
      'column_count', (select count(*) from pg_attribute a
                        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped),
      'columns', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', a.attname,
                      'type', format_type(a.atttypid, a.atttypmod),
                      'nullable', not a.attnotnull) order by a.attnum), '[]'::jsonb)
                   from pg_attribute a
                   where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
    ) as t
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
  ) s;

  -- views, including whether they run as the caller (security_invoker)
  select coalesce(jsonb_agg(v order by v->>'name'), '[]'::jsonb) into v_views
  from (
    select jsonb_build_object(
      'name', c.relname,
      'column_count', (select count(*) from pg_attribute a
                        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped),
      'security_invoker', coalesce((select option_value = 'true' from pg_options_to_table(c.reloptions)
                                     where option_name = 'security_invoker'), false)
    ) as v
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'
  ) s;

  -- function NAMES and whether they run as their owner. Never the body.
  select coalesce(jsonb_agg(f order by f->>'name'), '[]'::jsonb) into v_functions
  from (
    select distinct jsonb_build_object('name', p.proname, 'security_definer', p.prosecdef) as f
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
  ) s;

  -- policies, with literals stripped out of the predicate
  select coalesce(jsonb_agg(p order by (p->>'table'), (p->>'name')), '[]'::jsonb) into v_policies
  from (
    select jsonb_build_object(
      'table', c.relname,
      'name', pol.polname,
      'command', case pol.polcmd when 'r' then 'select' when 'a' then 'insert'
                                 when 'w' then 'update' when 'd' then 'delete' else 'all' end,
      'permissive', case when pol.polpermissive then 'permissive' else 'restrictive' end,
      'roles', coalesce((select jsonb_agg(rolname order by rolname) from pg_roles
                          where oid = any(pol.polroles)), '[]'::jsonb),
      'using', public.ai_dev_predicate_shape(pg_get_expr(pol.polqual, pol.polrelid)),
      'check', public.ai_dev_predicate_shape(pg_get_expr(pol.polwithcheck, pol.polrelid))
    ) as p
    from pg_policy pol join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
  ) s;

  -- trigger wiring: which function fires, when, on what
  select coalesce(jsonb_agg(t order by (t->>'table'), (t->>'name')), '[]'::jsonb) into v_triggers
  from (
    select jsonb_build_object(
      'table', c.relname, 'name', tg.tgname, 'function', p.proname,
      'enabled', tg.tgenabled <> 'D',
      'timing', case when (tg.tgtype::int & 2) <> 0 then 'BEFORE'
                     when (tg.tgtype::int & 64) <> 0 then 'INSTEAD OF' else 'AFTER' end,
      'for_each', case when (tg.tgtype::int & 1) <> 0 then 'ROW' else 'STATEMENT' end,
      'events', (select jsonb_agg(e) from (
                   select 'INSERT' as e where (tg.tgtype::int & 4) <> 0
                   union all select 'DELETE' where (tg.tgtype::int & 8) <> 0
                   union all select 'UPDATE' where (tg.tgtype::int & 16) <> 0
                   union all select 'TRUNCATE' where (tg.tgtype::int & 32) <> 0) ev)
    ) as t
    from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = tg.tgfoid
    where n.nspname = 'public' and not tg.tgisinternal
  ) s;

  -- scheduled jobs: name, schedule, active, and the CALLEE only. Never the command.
  if to_regclass('cron.job') is not null then
    execute $q$
      select coalesce(jsonb_agg(j order by j->>'jobname'), '[]'::jsonb) from (
        select jsonb_build_object(
          'jobname', jobname, 'schedule', schedule, 'active', active,
          'calls_edge_function', substring(command from '/functions/v1/([a-zA-Z0-9_-]+)'),
          'calls_sql_function', substring(command from '(?:select|perform)\s+(?:public\.)?([a-z0-9_]+)\s*\(')
        ) as j from cron.job
      ) s
    $q$ into v_crons;
  end if;

  return jsonb_build_object(
    'read_at', (now() at time zone 'America/Los_Angeles')::date,
    'generated_by', 'ai_dev_schema_snapshot',
    'tables', v_tables, 'views', v_views, 'functions', v_functions,
    'policies', v_policies, 'triggers', v_triggers, 'crons', v_crons);
end
$fn$;

-- Reduce a policy predicate to its shape: NULL stays NULL, a predicate of
-- literally `true` becomes OPEN (the fact that matters), and every string
-- literal is replaced with '?' so an email or a user id in a predicate is not
-- carried into a committed file.
create or replace function public.ai_dev_predicate_shape(p_expr text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $fn$
  select case
    when p_expr is null then null
    when btrim(p_expr) = 'true' then 'OPEN'
    else regexp_replace(p_expr, '''[^'']*''', '''?''', 'g')
  end
$fn$;

revoke all on function public.ai_dev_schema_snapshot() from public, anon, authenticated;
revoke all on function public.ai_dev_predicate_shape(text) from public, anon, authenticated;
grant execute on function public.ai_dev_schema_snapshot() to service_role;
grant execute on function public.ai_dev_predicate_shape(text) to service_role;
