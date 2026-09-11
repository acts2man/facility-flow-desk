-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- All three source tables (collection_case, accounting_invoice, payer_alias) currently
-- carry permissive authenticated_all policies, so INVOKER behaves identically to DEFINER
-- today -- but when RLS hardening lands, this function will inherit the tightened
-- policies instead of silently bypassing them.
alter function public.get_collection_case_invoices(uuid, text) security invoker;
notify pgrst, 'reload schema';
