-- Snapshot of every function's grants in public BEFORE the migration, for the count and "nothing else changed" checks.
create temp table _pre_acl as
select p.oid, p.proacl::text as acl, p.prosecdef as definer, (p.prorettype = 'trigger'::regtype) as is_trigger,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f';
