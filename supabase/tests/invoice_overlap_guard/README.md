# Invoice overlap guard - proof

* `01_rolled_back_proof.sql` - tests (i)-(vii). `02_rollback_proof.sql` - checks the rollback restores the live bodies.
* `bash assemble.sh` writes `batch_1_proof.sql` / `batch_2_rollback_proof.sql`. Paste each into ONE execute_sql call
  (one call = one transaction). Both end in RAISE EXCEPTION, so nothing persists. Never `apply_migration`.
* Result of the run on 2026-12-13: `PROOF_RESULT.txt` (21 PASS, 0 FAIL, every row shown).
* The generated `batch_*.sql` files are not committed.
