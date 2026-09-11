-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Postgres grants EXECUTE to PUBLIC on every new function, which for a
-- SECURITY DEFINER function in the exposed `public` schema means the `anon`
-- role can call it over /rest/v1/rpc without signing in. Neither of these is
-- meant to be reachable that way.
--
-- apply_cash_allocation stays callable by signed-in users (the payment dialog
-- may re-run it); the trigger function is only ever invoked by the trigger,
-- which runs as the table owner and needs no grant at all.
REVOKE ALL ON FUNCTION public.apply_cash_allocation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_cash_allocation(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_cash_allocation(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM anon;
REVOKE ALL ON FUNCTION public.tg_accounting_payment_cash_allocation() FROM authenticated;

NOTIFY pgrst, 'reload schema';
