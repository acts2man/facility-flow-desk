-- READ-ONLY fingerprint of live. Run this as its own statement BEFORE and AFTER 01_rollback_test (built by build_proof_batch.sh).
-- The two outputs must be identical: that shows the rolled-back dry run left nothing behind. It covers every function's
-- grant list + body hash + owner-rights flag (all schemas except the system ones), every row-security rule, every table's
-- grant list and row-security flag, and the migration ledger (count + newest version).
select
  md5(coalesce((select string_agg(p.oid::text||':'||coalesce(p.proacl::text,'')||':'||md5(p.prosrc)||':'||p.prosecdef::text, ',' order by p.oid)
                  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname not in ('pg_catalog','information_schema')),'')) as functions,
  md5(coalesce((select string_agg(pol.oid::text||':'||pol.polroles::text||':'||coalesce(pg_get_expr(pol.polqual,pol.polrelid),'')||':'||coalesce(pg_get_expr(pol.polwithcheck,pol.polrelid),''), ',' order by pol.oid) from pg_policy pol),'')) as policies,
  md5(coalesce((select string_agg(c.oid::text||':'||coalesce(c.relacl::text,'')||':'||c.relrowsecurity::text, ',' order by c.oid)
                  from pg_class c where c.relnamespace not in ('pg_catalog'::regnamespace,'information_schema'::regnamespace)),'')) as table_grants,
  (select count(*) from supabase_migrations.schema_migrations) as ledger_rows,
  (select max(version) from supabase_migrations.schema_migrations) as ledger_max,
  (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and p.prokind='f' and has_function_privilege('anon',p.oid,'EXECUTE')) as signed_out_callable_definer_fns;
