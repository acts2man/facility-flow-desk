-- Catalog snapshot for the rollback test (throwaway cluster only; it writes one scratch table in schema proof_snap).
-- Usage: psql -v snap=snap_before -f 07_rollback_snapshot.sql      (then again with -v snap=snap_after)
-- It records the same eight kinds as 06_live_baseline.sql (policy, function, trigger, constraint, index, column, relation, viewdef) plus the
-- composite and other types in public, one row per item, so two snapshots compare as sets. A function row carries md5(prosrc), security
-- definer flag and ACL; a relation row carries row security and ACL.
create schema if not exists proof_snap;
create table proof_snap.:"snap" as
with snap(kind, item) as (
  select 'policy', schemaname||'.'||tablename||'.'||policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||md5(coalesce(qual,''))||'|'||md5(coalesce(with_check,''))
    from pg_policies where schemaname in ('public','storage')
  union all
  select 'function', p.oid::regprocedure::text||'|'||md5(p.prosrc)||'|'||p.prosecdef::text||'|'||coalesce(p.proacl::text,'')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  union all
  select 'trigger', tgrelid::regclass::text||'|'||tgname||'|'||md5(pg_get_triggerdef(oid))
    from pg_trigger where not tgisinternal and tgrelid::regclass::text !~ '^(pg_|information_schema)'
  union all
  select 'constraint', conrelid::regclass::text||'|'||conname||'|'||md5(pg_get_constraintdef(oid))
    from pg_constraint c where connamespace = 'public'::regnamespace
  union all
  select 'index', schemaname||'.'||tablename||'|'||indexname||'|'||md5(indexdef) from pg_indexes where schemaname = 'public'
  union all
  select 'column', table_name||'.'||column_name||'|'||data_type||'|'||is_nullable||'|'||coalesce(column_default,'')
    from information_schema.columns where table_schema = 'public'
  union all
  select 'relation', n.nspname||'.'||c.relname||'|'||c.relkind::text||'|rls='||c.relrowsecurity::text||'|'||coalesce(c.relacl::text,'')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','S')
  union all
  select 'viewdef', c.relname||'|'||md5(pg_get_viewdef(c.oid)) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
  union all
  select 'type', t.typname||'|'||t.typtype::text from pg_type t where t.typnamespace = 'public'::regnamespace and t.typtype <> 'b' and t.typname !~ '^_'
)
select kind, item from snap;
