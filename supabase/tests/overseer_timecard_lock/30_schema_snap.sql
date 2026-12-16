-- Fingerprint of the timecard table's rules and of everything around it, stored under seat 'schema'. Run as the database owner once per pass.
--   psql -v pass=1 -f 30_schema_snap.sql
\set ON_ERROR_STOP 1
insert into public.proof_snap
select :pass, 'schema', 'policies', string_agg(policyname || ':' || permissive || ':' || cmd, ',' order by policyname)
  from pg_policies where schemaname = 'public' and tablename = 'timecard';
insert into public.proof_snap
select :pass, 'schema', 'triggers', md5(string_agg(tgname || ' ' || pg_get_triggerdef(oid), '|' order by tgname))
  from pg_trigger where tgrelid = 'public.timecard'::regclass and not tgisinternal;
insert into public.proof_snap
select :pass, 'schema', 'trigger_count', count(*)::text from pg_trigger where tgrelid = 'public.timecard'::regclass and not tgisinternal;
insert into public.proof_snap
select :pass, 'schema', 'acl', coalesce(relacl::text, '-') from pg_class where oid = 'public.timecard'::regclass;
insert into public.proof_snap
select :pass, 'schema', 'rls', relrowsecurity::text || '/' || relforcerowsecurity::text from pg_class where oid = 'public.timecard'::regclass;
insert into public.proof_snap
select :pass, 'schema', 'other_objects', md5(
    coalesce((select string_agg(tablename || '.' || policyname || coalesce(qual, '') || coalesce(with_check, ''), '|' order by tablename, policyname)
                from pg_policies where schemaname = 'public' and tablename <> 'timecard'), '')
 || coalesce((select string_agg(proname || md5(prosrc), '|' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and proname not like 'proof_%'), '')
 || coalesce((select string_agg(relname || relkind::text, '|' order by relname) from pg_class where relnamespace = 'public'::regnamespace and relname <> 'proof_snap'), ''));
insert into public.proof_snap select :pass, 'schema', 'audit_rows', count(*)::text from public.timecard_audit;
