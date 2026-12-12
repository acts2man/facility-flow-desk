`resend-inbound.before-hardening.index.ts.txt` is the function as it was on `main` before sec-B. Redeploy it by hand (verify_jwt
OFF), then run supabase/rollbacks/20261212191000_rollback_resend_webhook_replay_ledger.sql. See docs/security/SEC_B_RESEND_INBOUND.md.
