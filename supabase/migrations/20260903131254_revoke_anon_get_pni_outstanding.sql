-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- get_pni_outstanding is SECURITY DEFINER and carried EXECUTE for `anon`.
-- The anon key ships inside the browser bundle, so anyone who viewed source
-- could call this through PostgREST and read EVERY resident's name, facility,
-- PNI balance, aging and responsible-party email. Nothing legitimate needs it
-- as anon: the CRM calls it authenticated, pay-portal uses the service role,
-- and get_pni_pay_link reaches it as SECURITY DEFINER (owner rights, not the
-- caller's). Matches the posture already on get_invoice_pay_link and
-- get_pni_pay_link, neither of which grants anon.
revoke execute on function public.get_pni_outstanding(numeric) from anon;

notify pgrst, 'reload schema';
