# Live dry run for the medication RBAC migration (NOT run unless the owner says "go")

`build_live_batch.sh` writes ONE SQL string (`out/medication_rbac_live_batch.sql`). It always ends in a planned error, so everything it does is rolled back.
`rehearse_local.sh` runs it on a throwaway cluster and breaks it fifteen ways. Nothing in this folder talks to Supabase.

## What runs, in order
1. **Part 0 (`00_guard.sql`, NOT hash-checked inside).** Commit guard (a deferred trigger that refuses COMMIT), `lock_timeout 3s`, `statement_timeout 50s`, a batch clock.
2. **The embedded texts** (`insert into rbac_texts`): six migration texts and the three harness files (`10_preflight`, `20_scaffold`, `30_run`), each with md5 and sha256.
3. **Part 1.5 (`05_bootstrap.sql`, NOT hash-checked inside).** One DO block. It checks that part 0 took effect (timeouts, commit guard armed), hashes EVERY embedded text, and only then runs the three harness texts from the stored, verified text.
   Because the whole run happens inside this one DO block, the 50 s `statement_timeout` covers all of it (it applies to each statement of a multi-statement query separately, so it would not cap the batch otherwise).
4. Inside the harness: pre-flight (stop conditions, read-only) -> scaffold (new objects in schema `rbac_t`) -> run (state S0, DDL from the verified texts, state S2, audit check, report, planned error).

## Why two parts cannot be hash-checked, and what protects them instead
Code cannot verify itself: `00_guard` and `05_bootstrap` have to run before any check can. A typo in them could:
- weaken a timeout -> the bootstrap reads the settings back and stops if they are not `3s` / `50s`;
- leave the commit guard unarmed -> the bootstrap checks the trigger exists, is deferrable, initially deferred, enabled, and that its arming row exists;
- break the hash comparison itself -> not caught by the batch; caught only by the rehearsal and by comparing the delivered text (below).
After the run, the report prints `md5 / sha256 of current_query()` = the text the server actually received. It must equal the whole-batch hash in `out/constants.txt`.

## How to recognise the ending
- Correct: SQLSTATE `P0777`, message starts `MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)` and ends `END OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.`
- `MEDICATION-RBAC STOP: ...` = a stop condition fired; nothing was changed.
- `COMMIT BLOCKED: ...` = the planned error never ran; nothing was allowed to commit.
- `canceling statement due to lock timeout` / `statement timeout` = a cap fired; rolled back.
- Anything else = unexpected; tell the owner.

## Recompute the hashes yourself
See the commands at the bottom of `out/constants.txt`. Rebuild with `bash supabase/tests/medication_rbac/live/build_live_batch.sh`.
