`analyze-receipt.before-binding.index.ts.txt` is the function as it was on `main` before sec-C. Redeploy it by hand (verify_jwt OFF),
then run supabase/rollbacks/20261212180200_rollback_receipt_analysis_cost_limit.sql. See docs/security/SEC_C_ANALYZE_RECEIPT.md.
