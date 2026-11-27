# Storage stage 3, batch 1 — proof plan

Buckets: `ivr-audio`, `facility-images`, `kb-images`, `user-profile-photos`.
Nothing in this folder has been run against live. Each step says who runs it and what a pass looks like.

## Already proven (before merge, nothing live touched)

| Check | How | Result |
|---|---|---|
| Migration flips exactly the four buckets, swaps only the kb-images signed-out read policy, changes no file; signed-in access is identical before and after for six seats; signed-out loses kb-images and nothing else; idempotent; rollback restores everything | `bash scripts/verify-storage-stage3-batch1-sql.sh` (throwaway Postgres, the live policies copied in, real roles) | 23 PASS, 0 FAIL |
| The live dry-run statement parses and ends in its own rollback | same script, last step (throwaway cluster only) | PASS |
| Every screen that shows these images uses `SignedImage`; no raw `<img>` for these URLs anywhere in `src/`; the Team Hub text never writes a kb-images public URL; migration and rollback safety properties | `npx vitest run src/lib/__tests__/storageBatch1.test.jsx` | 20 pass |
| Whole suite and build | `npx vitest run`, `npx vite build` | 404 files / 7,682 tests pass; build OK |

## Not provable without the real Storage service (steps for the owner or a signed-in tester)

**A. Before the flip — on the Netlify deploy preview or after the code is live, buckets still public.**
Signing also works on a public bucket, so this proves the code half with nothing flipped.
1. Sign in. In the browser dev tools, inspect the round avatar in the top bar. Pass: `src` contains `/storage/v1/object/sign/user-profile-photos/` and `token=`, and the picture shows.
2. Open Facilities → the home with a photo (`/facilities/edb9aad7-684d-4a6a-bbda-0fe854d9a463`) and the Care Home page (`/care-home`). Pass: the photo shows and its `src` contains `/object/sign/facility-images/`.
3. Team Hub → "Electronic Time Logs" (`/team-hub/article/electronic-timesheets`) and "How to create a Gmail account". Pass: the PDF link opens the PDF in a new tab.
4. User Management → open a person → change nothing → the list avatars show. (Do not upload a new photo as part of the test.)

**B. The flip** (owner merges; the Supabase integration applies the migration). Then, read-only, per CLAUDE.md §0A rule 4:
`select id, public from storage.buckets where id in ('ivr-audio','facility-images','kb-images','user-profile-photos');` → all `false`.
`select policyname, roles from pg_policies where schemaname='storage' and tablename='objects' and qual like '%kb-images%' and cmd='SELECT';` → `kb_images_authenticated_read {authenticated}` only.
`select version, created_by from supabase_migrations.schema_migrations order by version desc limit 3;` → this stamp, `created_by` null.

**C. After the flip — the proof the request asks for.**
1. Signed out (a private window, or `curl`): open an old public avatar link. Pass: NOT a 200 picture (expected: Supabase refuses a public-style link into a private bucket; the repo's own comments record it as a 400). Example, the owner's avatar object:
   `curl -s -o /dev/null -w '%{http_code}\n' 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/user-profile-photos/41e48971-5109-4b7f-b81c-02177f6cf06a/profile-1780964689272.jpg'`
2. Signed out: `curl -s 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/list/kb-images' -H 'apikey: <anon key>' -H 'Authorization: Bearer <anon key>' -H 'Content-Type: application/json' -d '{"prefix":"articles","limit":10}'` → an empty list or a refusal (before the flip the signed-out read policy would have allowed the listing; not run).
3. Signed in, hard refresh: **the avatar still shows, the facility photo still shows, a Team Hub PDF still opens.** Same checks as A.1–A.3. This is the pass/fail line.
4. Expected, not a defect: a browser tab that was already open before the new screens were published keeps the old code, shows these images as broken until reloaded. A copied signed link stops working after about an hour.

**D. If anything in C fails:** run `supabase/rollbacks/20261127170237_rollback_storage_stage3_batch1_private_small_buckets.sql` by hand (it is not in `supabase/migrations`, so a merge never applies it). Links work again at once; no file or row was changed.

## Live dry run (optional, only on the owner's go)
`node scripts/storage-stage3-batch1-live-dry-run.mjs` prints one SQL statement that applies the migration inside a block that always ends in an exception, so nothing persists. It was exercised only on the throwaway cluster.
