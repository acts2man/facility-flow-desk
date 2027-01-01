-- READ-ONLY queries behind docs/ANON_ACCESS_INVENTORY.md. Safe to run any time (select only).
-- 1. Headline counts
select
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')) public_tables,
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity) rls_off,
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m')) views,
 (select count(distinct table_name) from information_schema.role_table_grants where table_schema='public' and grantee='anon' and privilege_type='SELECT') anon_select_relations,
 (select count(distinct table_name) from information_schema.role_table_grants where table_schema='public' and grantee='anon' and privilege_type in ('INSERT','UPDATE','DELETE')) anon_write_relations,
 (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('anon',p.oid,'EXECUTE')) anon_exec_functions,
 (select count(*) from storage.buckets where public) public_buckets;
-- 2. Per-relation matrix: name, kind, RLS, anon grants (S=select, W=insert/update/delete), policies, anon/public policies, using(true) policies
select c.relname, case c.relkind when 'v' then 'view' else 'table' end kind,
 case when c.relkind='v' then '-' when c.relrowsecurity then 'on' else 'OFF' end rls,
 (case when has_table_privilege('anon',c.oid,'SELECT') then 'S' else '-' end)||(case when has_table_privilege('anon',c.oid,'INSERT') or has_table_privilege('anon',c.oid,'UPDATE') or has_table_privilege('anon',c.oid,'DELETE') then 'W' else '-' end) anon,
 (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname) policies,
 (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname and p.roles && array['anon','public']::name[]) anon_or_public_policies,
 (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname and (p.qual='true' or p.with_check='true')) using_true_policies
from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p','v','m') order by 1;
-- 3. Functions anon can run. sd=SECURITY DEFINER. has_check = body mentions auth.uid/jwt/role or an is_/can_ helper (REGEX GUESS, not proof).
select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef sd, p.provolatile vol,
 p.prosrc ~* 'auth\.uid|auth\.jwt|auth\.role|\mis_[a-z_]*\(|\mcan_[a-z_]*\(|current_user_|_role\(' has_check,
 p.prosrc ~* '\m(insert|update|delete)\M' writes, p.prorettype='trigger'::regtype is_trigger
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and has_function_privilege('anon',p.oid,'EXECUTE') order by sd desc, has_check, writes desc, 1;
-- 4. Functions executable through the PUBLIC pseudo-role (revoking from anon alone will NOT close these)
select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE');
-- 5. Buckets, object counts, policies
select b.id, b.public, (select count(*) from storage.objects o where o.bucket_id=b.id) objects from storage.buckets b order by b.public desc, b.id;
select policyname, cmd, roles from pg_policies where schemaname='storage' and tablename='objects' order by 1;
-- 6. Views: owner, security_invoker, anon select
select c.relname, pg_get_userbyid(c.relowner) owner, c.reloptions, has_table_privilege('anon',c.oid,'SELECT') anon_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m') order by 1;
