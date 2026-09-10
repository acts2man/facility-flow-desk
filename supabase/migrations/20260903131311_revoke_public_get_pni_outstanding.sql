-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- The previous revoke from `anon` was a no-op: Postgres grants EXECUTE to
-- PUBLIC by default on every new function, and anon inherits it there. You
-- cannot revoke an inherited PUBLIC grant from one role — PUBLIC itself has to
-- lose it, and the roles that legitimately need it get named explicitly.
--
-- WHY THIS MATTERS: get_pni_outstanding is SECURITY DEFINER and returns every
-- resident's name, facility, PNI balance, aging and responsible-party email.
-- The anon key ships inside the browser bundle, so this was readable by anyone
-- who viewed source.
--
-- Nothing legitimate loses access: the CRM calls it as `authenticated`,
-- pay-portal uses the service role, and get_pni_pay_link reaches it as
-- SECURITY DEFINER (owner rights, not the caller's).
revoke execute on function public.get_pni_outstanding(numeric) from public, anon;

grant execute on function public.get_pni_outstanding(numeric) to authenticated, service_role;

notify pgrst, 'reload schema';
