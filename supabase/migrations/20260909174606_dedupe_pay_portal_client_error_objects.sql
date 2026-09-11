-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- This table got created twice: once by whatever applied it ahead of me (short
-- names: idx_ppce_*, ppce_select_authenticated) and once by the repo migration
-- 20260909120000_pay_portal_client_error.sql (long names). The duplicates are
-- functionally identical — two indexes on the same columns in the same order,
-- and two permissive SELECT policies for the same role, which OR together to
-- exactly what one of them already allows.
--
-- Dropping the short-named copies so prod matches the migration file in the
-- repo. Keeping duplicate indexes would make every insert maintain two btrees
-- for no benefit.
drop index if exists public.idx_ppce_created_at;
drop index if exists public.idx_ppce_llc_created;
drop policy if exists ppce_select_authenticated on public.pay_portal_client_error;
