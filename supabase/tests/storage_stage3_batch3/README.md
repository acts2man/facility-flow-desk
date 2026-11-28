# Storage stage 3, batch 3 (resident-documents and discharge-paperwork): proof plan and the exact after-merge check

DRAFT. Do NOT mark ready until the deploy-preview step A of the code pull request has passed. Nothing in this folder has been
run against live. The migration is ONE `UPDATE storage.buckets`.

## Already proven (before merge, nothing live touched)

| Check | How | Result |
|---|---|---|
| Exactly 2 bucket(s) flip, no policy changes at all, every seat's access identical before/after in all buckets, signed-out caller sees and writes nothing, idempotent, rollback restores everything | `bash scripts/verify-storage-stage3-batch3-sql.sh` (throwaway Postgres, live policies copied in, the real stage 1, 2 and batch 1 migration files applied first; non-root user) | see the pull request |
| The live dry-run statement parses and ends in its own rollback | same script, last step | see the pull request |
| Migration/rollback safety properties and the canary files | `npx vitest run src/lib/__tests__/storageBatch3Migration.test.js` | see the pull request |
| The signed-out canary script gives the right verdict in a public world, a private world and with no network | run against a local mock server (the real host is not reachable from the build sandbox) | see the pull request |

## Canary file (a harmless test file in each bucket, so the signed-out check never touches a real document)

`supabase/tests/storage_stage3_batch3/canary/storage-lockdown-canary.txt` is one line of text with no personal data. Upload it to each bucket at `_canary/storage-lockdown-canary.txt`:

- Dashboard: Storage, open the bucket, create folder `_canary`, upload the file. Or
- Script: `SUPABASE_SERVICE_ROLE_KEY=... bash scripts/storage-canary.sh put resident-documents discharge-paperwork` (the key is read from your shell, never stored or printed).

Delete it after the checks pass: `bash scripts/storage-canary.sh delete resident-documents discharge-paperwork`. While it exists it is one more
unreferenced file in the bucket (the bucket file counts in the plan will be off by one).

## BEFORE merging (Troy or a signed-in tester)

1. The code pull request is merged and the site has published it. Its step A passed.
2. Upload the canary file(s) (above), then, signed out, from any machine that can reach the internet:
   `bash scripts/check-storage-canary-signed-out.sh before resident-documents discharge-paperwork`
   **Pass:** `ALL SIGNED-OUT CHECKS PASSED (before)`: the canary's old public link answers 200 and a signed-out list of the bucket shows no files. If not, stop: the "after" result would prove nothing.

## THE EXACT AFTER-MERGE CHECK

Run right after the Supabase integration applies the migration. All three parts must pass; any failure means run the rollback.

**Part 1, database facts (read-only; Claude can run these):**
```sql
select id, public from storage.buckets where id in ('resident-documents', 'discharge-paperwork') order by id;
-- pass: both rows show public = false
select count(*) from storage.buckets where public;
-- pass: 4
select version, created_by from supabase_migrations.schema_migrations order by version desc limit 3;
-- pass: this migration's version is the newest row, created_by is null (the automatic deploy)
```

**Part 2, SIGNED OUT: the old link is refused.** `bash scripts/check-storage-canary-signed-out.sh after resident-documents discharge-paperwork`
**Pass:** `ALL SIGNED-OUT CHECKS PASSED (after)`: the canary's old public link no longer answers 200 (expected 400), and a signed-out list of the bucket shows no files.

**Part 3, SIGNED IN: a hard refresh still shows everything** (Ctrl+Shift+R / Cmd+Shift+R):
1. Resident > Documents tab: click an ordinary document, then a `cheema_packet` row (PIN, then it opens). Each opens at `.../storage/v1/object/sign/resident-documents/...?token=`.
2. Compliance LIC 602/603/625 "View"; Billing > Hold history and PNI (open a statement PDF; generate a statement and check the receipt images are embedded); a lead's Documents; a note attachment.
3. The MasterCare move-in email CANNOT be rehearsed safely (live `app_config.email_sandbox` is 'off', so a send from the activation wizard goes to the real MasterCare address and stamps the resident). Do not test it on a real resident. The first genuine activation send after the migration is the test: the wizard shows an error and sends nothing if the attachment cannot be downloaded. If it fails, restore only `discharge-paperwork` (the second statement in the rollback file) and retry.
4. Network tab: no request goes to `/object/public/resident-documents/` or `/object/public/discharge-paperwork/`.
**Pass:** every item opens. Recommended extra: repeat with one non-executive login ("View as" does not count; it does not change the database login).

**Expected, not a defect:** a browser tab opened before the code was published shows these links as dead until reloaded; a signed link copied out of the app stops working after about an hour.

## If anything fails: rollback
Run `supabase/rollbacks/20261128131137_rollback_storage_stage3_batch3_private_resident_documents.sql` by hand (it is not in `supabase/migrations`, so a merge never applies it). Then re-run `check-storage-canary-signed-out.sh before ...` to confirm the links are back.

## Live dry run (optional, only on the owner's go)
`node scripts/storage-stage3-batch3-live-dry-run.mjs` prints one SQL statement that applies the migration inside a block that always ends in an exception, so nothing persists. Exercised only on the throwaway cluster.
