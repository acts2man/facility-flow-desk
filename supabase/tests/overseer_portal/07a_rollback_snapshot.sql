-- ROLLBACK TEST, part 1: a fingerprint of everything the four migrations could touch (public + storage): policies, functions (with a
-- hash of each body), triggers, constraints, indexes, columns, tables/views, view definitions, and the owner role grants on public tables.
create temp table snap (phase text, kind text, item text);
create or replace function pg_temp.take(p_phase text) returns void language plpgsql as $f$
begin
  insert into snap select p_phase, 'policy', schemaname||'.'||tablename||'.'||policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||md5(coalesce(qual,''))||'|'||md5(coalesce(with_check,''))
    from pg_policies where schemaname in ('public','storage');
  insert into snap select p_phase, 'function', p.oid::regprocedure::text||'|'||md5(p.prosrc)||'|'||p.prosecdef::text||'|'||coalesce(p.proacl::text,'')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public';
  insert into snap select p_phase, 'trigger', tgrelid::regclass::text||'|'||tgname||'|'||md5(pg_get_triggerdef(oid)) from pg_trigger where not tgisinternal and tgrelid::regclass::text !~ '^(pg_|information_schema)';
  insert into snap select p_phase, 'constraint', conrelid::regclass::text||'|'||conname||'|'||md5(pg_get_constraintdef(oid)) from pg_constraint c where connamespace = 'public'::regnamespace;
  insert into snap select p_phase, 'index', schemaname||'.'||tablename||'|'||indexname||'|'||md5(indexdef) from pg_indexes where schemaname = 'public';
  insert into snap select p_phase, 'column', table_name||'.'||column_name||'|'||data_type||'|'||is_nullable||'|'||coalesce(column_default,'') from information_schema.columns where table_schema = 'public';
  insert into snap select p_phase, 'relation', n.nspname||'.'||c.relname||'|'||c.relkind::text||'|rls='||c.relrowsecurity::text||'|'||coalesce(c.relacl::text,'') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','S');
  insert into snap select p_phase, 'viewdef', c.relname||'|'||md5(pg_get_viewdef(c.oid)) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v';
end $f$;
do $x$ begin perform pg_temp.take('before'); end $x$;
