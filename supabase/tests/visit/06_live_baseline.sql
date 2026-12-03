-- READ-ONLY live baseline for the walkthrough_visit rolled-back batch. One SELECT: no DDL, no DML, no function with side effects.
-- Run it ONCE BEFORE the batch and ONCE AFTER (the batch rolls back, so every row must come back identical, except the two
-- "meta" rows that name the time). Compare the two outputs row by row; a differing digest names the kind that moved, and the detail
-- rows below it say where to look. Unrelated live activity (a deploy, a cron job, a new policy) can also move a digest: a difference is
-- a question to answer, not by itself proof that the batch persisted something.
--
-- section 'fingerprint': S2's eight kinds (supabase/tests/overseer_portal/07a_rollback_snapshot.sql, branch overseer-portal-pr-b2), the
--   same item expressions, reduced to count + md5 of the sorted items so the whole database fits in 8 rows.
-- section 'task_trigger': every non-internal trigger on public.task (the core migration adds one more), with the md5 of its definition.
-- section 'storage_objects_policy': count and hash of the policies on storage.objects (the core migration adds two), then each name.
-- section 'helper_fn': the three functions core, S1 and visit CALL and never define: effective_actor_uuid, is_role_admin, normalize_role.
-- section 'meta': ledger max and the transaction time.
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
),
fp as (select kind, count(*) n, md5(string_agg(item, E'\n' order by item)) digest from snap group by kind),
sp as (
  select policyname, permissive, cmd, roles::text roles,
         policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||md5(coalesce(qual,''))||'|'||md5(coalesce(with_check,'')) item
    from pg_policies where schemaname = 'storage' and tablename = 'objects'
)
select 1 ord, 'fingerprint' section, kind key, n::text a, digest b, '' c from fp
union all
select 2, 'task_trigger', tg.tgname,
       (case when (tg.tgtype & 2) = 2 then 'BEFORE' when (tg.tgtype & 64) = 64 then 'INSTEAD' else 'AFTER' end)||' '||concat_ws(',', case when (tg.tgtype&4)=4 then 'INSERT' end, case when (tg.tgtype&8)=8 then 'DELETE' end, case when (tg.tgtype&16)=16 then 'UPDATE' end)||' enabled='||tg.tgenabled::text,
       p.oid::regprocedure::text, md5(pg_get_triggerdef(tg.oid))
  from pg_trigger tg join pg_proc p on p.oid = tg.tgfoid where not tg.tgisinternal and tg.tgrelid = 'public.task'::regclass
union all
select 2, 'task_trigger_total', 'count', count(*)::text, md5(string_agg(tg.tgname||'|'||md5(pg_get_triggerdef(tg.oid)), E'\n' order by tg.tgname)), ''
  from pg_trigger tg where not tg.tgisinternal and tg.tgrelid = 'public.task'::regclass
union all
select 3, 'storage_objects_policy_total', 'count+hash', count(*)::text, md5(string_agg(item, E'\n' order by policyname)), '' from sp
union all
select 3, 'storage_objects_policy', policyname, cmd||' '||permissive, roles, md5(item) from sp
union all
select 4, 'helper_fn', p.oid::regprocedure::text, 'prosrc_md5='||md5(p.prosrc), 'functiondef_md5='||md5(pg_get_functiondef(p.oid)),
       'secdef='||p.prosecdef::text||' vol='||p.provolatile::text||' cfg='||coalesce(p.proconfig::text,'-')||' acl='||coalesce(p.proacl::text,'-')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('effective_actor_uuid','is_role_admin','normalize_role')
union all
select 5, 'meta', 'ledger_max', (select max(version) from supabase_migrations.schema_migrations), '', ''
union all
select 5, 'meta', 'time', now()::text, '', ''
order by 1, 2, 3
