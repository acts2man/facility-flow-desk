-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Both of these WRITE MONEY: record_portal_payment inserts accounting_payment
-- rows against invoices, and cascade_payment_to_oldest distributes an
-- overpayment onto older invoices. Both were EXECUTE-able by `anon` — the role
-- behind the publishable key that ships in every browser bundle — so anyone who
-- viewed source could post payments and mark balances settled.
--
-- The ACL showed BOTH an explicit anon grant and the default PUBLIC grant
-- (`=X/postgres`). Revoking from `anon` alone would be a no-op while PUBLIC
-- still held it, so both are named here.
--
-- Nothing legitimate loses access. pay-portal and stripe-webhook call these
-- with the service role. `authenticated` holds its own explicit grant and is
-- deliberately left alone — narrowing the role the CRM signs in as is a
-- separate decision, not a security fix.
revoke execute on function public.record_portal_payment(
  jsonb, numeric, text, text, date, text, boolean
) from public, anon;

revoke execute on function public.cascade_payment_to_oldest(
  uuid, boolean
) from public, anon;

grant execute on function public.record_portal_payment(
  jsonb, numeric, text, text, date, text, boolean
) to authenticated, service_role;

grant execute on function public.cascade_payment_to_oldest(
  uuid, boolean
) to authenticated, service_role;

notify pgrst, 'reload schema';
