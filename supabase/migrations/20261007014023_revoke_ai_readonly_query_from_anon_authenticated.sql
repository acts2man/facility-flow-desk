-- Security S1: lock public.ai_readonly_query(text) to service_role only.
--
-- ai_readonly_query is SECURITY DEFINER (owner postgres) and runs any SELECT,
-- bypassing RLS. Migration 20260715010955 intended it to be service_role-only:
--     revoke all on function public.ai_readonly_query(text) from public;
--     grant execute on function public.ai_readonly_query(text) to service_role;
-- but the project's default privileges (pg_default_acl on schema public) grant
-- EXECUTE on every new function to anon and authenticated BY NAME, and
-- "revoke ... from public" does not remove those direct grants. Live ACL before
-- this migration:
--     {postgres=X, anon=X, authenticated=X, service_role=X}
-- so anyone holding the public anon key could call it.
--
-- Only caller: the ai-triage-ticket edge function, which calls it through a
-- createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) client with no
-- forwarded Authorization header, i.e. as service_role. No SQL function, view,
-- cron job, or client (src/) code calls it.
--
-- After this migration the ACL is {postgres=X, service_role=X}.

revoke execute on function public.ai_readonly_query(text) from public;
revoke execute on function public.ai_readonly_query(text) from anon;
revoke execute on function public.ai_readonly_query(text) from authenticated;
grant  execute on function public.ai_readonly_query(text) to service_role;
