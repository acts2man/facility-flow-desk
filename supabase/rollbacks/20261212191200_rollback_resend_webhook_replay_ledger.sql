-- Rollback for 20261212191200_resend_webhook_replay_ledger.sql.
-- Redeploy the previous resend-inbound FIRST (supabase/rollbacks/edge-functions/resend-inbound.before-hardening.index.ts.txt),
-- otherwise the new function answers 503 once the table is gone. The ledger holds no data worth keeping.
drop table if exists public.resend_webhook_seen;
