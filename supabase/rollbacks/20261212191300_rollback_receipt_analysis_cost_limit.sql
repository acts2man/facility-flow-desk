-- Rollback for 20261212191300_receipt_analysis_cost_limit.sql.
-- Redeploy the previous analyze-receipt FIRST (supabase/rollbacks/edge-functions/analyze-receipt.before-binding.index.ts.txt);
-- the new function fails closed (no model call) once the claim function is gone. The ledger holds only counts of past calls.
drop function if exists public.receipt_analysis_claim(uuid, uuid, integer, integer, integer);
drop table if exists public.receipt_analysis_log;
