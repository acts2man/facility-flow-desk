# Live dry run for the medication RBAC migration (NOT run unless the owner says "go")

**This batch is for the state AFTER the overseer portal (PR A #1360, PR B #1361, B2) is applied.** It contains ONLY the medication RBAC migration; its pre-flight refuses to run unless the overseer portal's functions, audit tables and triggers, restrictive lock policies and the five ledger versions (`20261203040000`, `…040100`, `…120000`, `…120100`, `…150000`) are present, and unless the two tables carry exactly `authenticated_all` + the overseer lock and the two audit triggers.

`build_live_batch.sh` writes ONE SQL string (`out/medication_rbac_live_batch.sql`). It always ends in a planned error, so everything it does is rolled back.
`rehearse_local.sh` runs it on a throwaway cluster (after loading `make_prestate.sh`'s stand-in for the applied overseer portal) and breaks it nineteen ways. Nothing in this folder talks to Supabase.
`gen_scaffold.py` rebuilds `20_scaffold.sql` from `scaffold_head.sql` + the SHARED functions copied from the local proof (`../20_battery.sql`, `../30_audit_and_report.sql`, `../40_extra_checks.sql`) + `scaffold_tail.sql`; `rehearse_local.sh` fails if the copies drift. Run `gen_scaffold.py` after editing any shared function, then rebuild the batch.

## What runs, in order
1. **Part 0 (`00_guard.sql`, NOT hash-checked inside).** Commit guard (a deferred trigger that refuses COMMIT), `lock_timeout 3s`, `statement_timeout 50s`, a batch clock.
2. **The embedded texts** (`insert into rbac_texts`): the one migration text and the three harness files (`10_preflight`, `20_scaffold`, `30_run`), each with md5 and sha256.
3. **Part 1.5 (`05_bootstrap.sql`, NOT hash-checked inside).** One DO block. It checks that part 0 took effect (timeouts, commit guard armed), hashes EVERY embedded text, and only then runs the three harness texts from the stored, verified text.
   Because the whole run happens inside this one DO block, the 50 s `statement_timeout` covers all of it (it applies to each statement of a multi-statement query separately, so it would not cap the batch otherwise).
4. Inside the harness: pre-flight (stop conditions, read-only) -> scaffold (new objects in schema `rbac_t`) -> run (state S0 = production as it is, the migration from the verified text, state S2, expectations, audit check, delete error text, catalogue, planned error).

## Why two parts cannot be hash-checked, and what protects them instead
Code cannot verify itself: `00_guard` and `05_bootstrap` have to run before any check can. A typo in them could:
- weaken a timeout -> the bootstrap reads the settings back and stops if they are not `3s` / `50s`;
- leave the commit guard unarmed -> the bootstrap checks the trigger exists, is deferrable, initially deferred, enabled, and that its arming row exists;
- break the hash comparison itself -> not caught by the batch; caught only by the rehearsal and by comparing the delivered text (below).
After the run, the report prints the md5 of `current_query()` = the text the server actually received. The Supabase tool appends a 108-character SQL comment footer (source, user, date) after the last statement, so `delivered WHOLE` differs from the file; `delivered CORE` (first marker .. end of bootstrap) must equal the whole-batch hash in `out/constants.txt`.

## How to recognise the ending
- Correct: SQLSTATE `P0777`, message starts `MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)` and ends `END OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.` Section 0 then says `EXPECTATIONS ...: N cells asserted, 0 mismatches` and section 3 ends `AUDIT CHECKS: 5 passed, 0 failed`; anything else in those two lines is a finding to read, not a pass.
- `MEDICATION-RBAC STOP: ...` = a stop condition fired; nothing was changed.
- `COMMIT BLOCKED: ...` = the planned error never ran; nothing was allowed to commit.
- `canceling statement due to lock timeout` / `statement timeout` = a cap fired; rolled back.
- Anything else = unexpected; tell the owner.

## Recompute the hashes yourself
See the commands at the bottom of `out/constants.txt`. Rebuild with `bash supabase/tests/medication_rbac/live/build_live_batch.sh`.
