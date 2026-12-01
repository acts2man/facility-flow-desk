-- Read-only fingerprint of everything either migration could change. Sorted, one line per fact, so two runs diff cleanly.
select line from (
  select 'P|' || c.relname || '|' || p.polname || '|' || p.polcmd::text || '|'
         || coalesce((select string_agg(r.rolname, ',' order by r.rolname) from pg_roles r where r.oid = any(p.polroles)), '')
         || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '-') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-') as line
    from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'
  union all
  select 'R|' || c.relname || '|' || c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
  union all
  select 'F|' || p.proname || '|' || md5(p.prosrc) || '|secdef=' || p.prosecdef || '|anon=' || has_function_privilege('anon', p.oid, 'execute')
         || '|auth=' || has_function_privilege('authenticated', p.oid, 'execute')
         || '|cfg=' || coalesce(array_to_string(p.proconfig, ','), '')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('can_read_billing_data','can_write_billing_data','can_use_billing_money_tables')
  union all
  select 'G|' || c.relname || '|' || g.rolname || '|' ||
         coalesce((select string_agg(pr, ',' order by pr) from unnest(array['select','insert','update','delete','truncate','references','trigger']) pr
                    where has_table_privilege(g.rolname, c.oid, pr)), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join (values ('anon'), ('authenticated'), ('service_role')) g(rolname)
   where n.nspname = 'public' and c.relkind = 'r'
) s order by line;
