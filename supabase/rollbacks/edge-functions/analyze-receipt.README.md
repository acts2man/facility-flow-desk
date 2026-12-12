`analyze-receipt.live-v67.index.ts.txt` is the function exactly as it was LIVE (v67, read 2026-12-12) before sec-C. Redeploy it by hand
(verify_jwt OFF), then run supabase/rollbacks/20261212180200_rollback_receipt_analysis_cost_limit.sql.
It is NOT the file that was on `main`: main's copy was older (different prompt, max_tokens 1500). The repo's index.ts is now
live v67 plus the three sec-C guards. See docs/security/SEC_C_ANALYZE_RECEIPT.md.
