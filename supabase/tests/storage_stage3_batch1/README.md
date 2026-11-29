# Storage stage 3, batch 1 (migration) — proof plan and the exact after-merge check

Buckets: `ivr-audio`, `facility-images`, `kb-images`, `user-profile-photos`.
This pull request is the DATABASE half. The screens that sign these links are pull request #1229 (code only) and must be live first.
Nothing in this folder has been run against live. Every step says who runs it and what a pass looks like.

## Already proven (before merge, nothing live touched)

| Check | How | Result |
|---|---|---|
| Migration flips exactly the four buckets, swaps only the kb-images signed-out read policy, changes no file; signed-in access is identical before and after for six seats; signed-out loses kb-images and nothing else and can write nothing; idempotent; rollback restores everything | `bash scripts/verify-storage-stage3-batch1-sql.sh` (throwaway Postgres, the live policies copied in, real roles; run as a non-root user) | 23 PASS, 0 FAIL |
| The live dry-run statement parses and ends in its own rollback | same script, last step (throwaway cluster only) | PASS |
| Migration and rollback safety properties | `npx vitest run src/lib/__tests__/storageBatch1Migration.test.js` | 6 pass |
| The signed-out check script gives the right verdict in a public world, a private world and with no network | run against local mock servers (the real host is not reachable from the build sandbox) | 6 of 6 scenarios correct |

## BEFORE merging this pull request (Troy or a signed-in tester)

1. **#1229 is merged and the site has published it.** Open the live site, sign in, and run its step A: the top-bar avatar's `src` contains `/object/sign/user-profile-photos/`; `/facilities/edb9aad7-684d-4a6a-bbda-0fe854d9a463` shows its photo from `/object/sign/facility-images/`; `/team-hub/article/electronic-timesheets` opens its PDF. If any of these fails, do not merge this.
2. **Baseline, signed out, buckets still public.** From any machine that can reach the internet:
   `bash scripts/check-storage-batch1-signed-out.sh before`
   **Pass:** `ALL SIGNED-OUT CHECKS PASSED (before)` — the three old links answer 200 and the signed-out list of `kb-images` shows files. If it does not pass, stop: the "after" result would prove nothing.

## THE EXACT AFTER-MERGE CHECK

Run it right after the migration is applied (the Supabase integration applies it when this merges). All three parts must pass; any failure means run the rollback (below).

**Part 1 — database facts (read-only; Claude can run these, or paste into the SQL editor):**
```sql
select id, public from storage.buckets where id in ('ivr-audio','facility-images','kb-images','user-profile-photos') order by id;
-- pass: all four rows show public = false
select policyname, roles::text from pg_policies where schemaname='storage' and tablename='objects' and qual like '%kb-images%' and cmd='SELECT';
-- pass: exactly one row: kb_images_authenticated_read, {authenticated}   (kb_images_public_read is gone)
select version, created_by from supabase_migrations.schema_migrations order by version desc limit 3;
-- pass: this migration's version is the newest row, created_by is null (the automatic deploy)
```

**Part 2 — SIGNED OUT: an old link is refused.**
`bash scripts/check-storage-batch1-signed-out.sh after`
**Pass:** `ALL SIGNED-OUT CHECKS PASSED (after)`, which means all of:
- the old public link to the owner's avatar (`.../object/public/user-profile-photos/41e48971-…/profile-1780964689272.jpg`) does **not** answer 200 (expected 400),
- the old public link to the facility photo (`.../object/public/facility-images/edb9aad7-…/1781054141389-unnamed.webp`) does **not** answer 200,
- the old public link to the Team Hub PDF (`.../object/public/kb-images/articles/1786567584181-Service_Time_Log_Guide.pdf`) does **not** answer 200,
- a signed-out request to list `kb-images` returns no files.
Also acceptable and equivalent by hand: paste each of the three old links into a private/incognito window — it must show an error message, not the picture or the PDF.

**Part 3 — SIGNED IN: a refresh still shows everything.** Sign in, then **hard refresh** (Ctrl+Shift+R; Cmd+Shift+R on a Mac) on each page:
1. **Avatar:** the round picture in the top bar still shows. Right-click it → *Open image in new tab*: the address starts `…/storage/v1/object/sign/user-profile-photos/…?token=` and the picture opens.
2. **Facility photo:** `/facilities/edb9aad7-684d-4a6a-bbda-0fe854d9a463` still shows its photo (and `/care-home` for that home).
3. **Team Hub PDF:** `/team-hub/article/electronic-timesheets` → click the PDF link: it opens the PDF in a new tab. Repeat for `/team-hub/article/how-to-create-a-gmail-account`.
4. In the browser's Network tab, none of those requests goes to a `/object/public/` address and none returns an error.
**Pass:** the avatar, the facility photo and the Team Hub PDF all load. Optional but recommended: repeat with one non-executive login (the policies allow any signed-in login; "View as" does not count, it does not change the database login).

**Expected, not a defect:** a browser tab that was already open before #1229 was published still runs the old code and shows these images as broken until it is reloaded; a signed link copied out of the app stops working after about an hour.

## If anything fails: rollback
Run `supabase/rollbacks/20261127172302_rollback_storage_stage3_batch1_private_small_buckets.sql` by hand (it is not in `supabase/migrations`, so a merge never applies it). Buckets go public again, `kb_images_public_read` returns exactly, links work at once. No file or row was changed by the migration, so nothing else needs undoing. Then re-run `check-storage-batch1-signed-out.sh before` to confirm.

## Live dry run (optional, only on the owner's go)
`node scripts/storage-stage3-batch1-live-dry-run.mjs` prints one SQL statement that applies the migration inside a block that always ends in an exception, so nothing persists. It was exercised only on the throwaway cluster.
