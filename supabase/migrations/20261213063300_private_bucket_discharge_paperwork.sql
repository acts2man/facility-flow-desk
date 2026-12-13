-- Private buckets, PR B1: make discharge-paperwork private.
-- MERGE ORDER: stamped 20261213063300 (live ledger max read 2026-12-13: 20261213063000). Apply AFTER #1501 (20261213063200: home_admin read/add/replace on discharge-paperwork) so home_admin keeps the access the owner decided on when this bucket goes private. Re-read the ledger max right before merging (section 0A rule 3).
--
-- WHAT. discharge-paperwork is a public bucket: anyone holding a file's link opens it with no login. This makes it private. A file then
-- opens only through a signed link, which the app asks for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS gains this bucket in the SAME
-- pull request) and which needs a signed-in login whose Storage policy allows the read (policies of PR A, migration 20261212173500:
-- public.can_open_resident_records(); overseers never).
--
-- LIVE FACTS (read 2026-12-12). 6 files (2.7 MB), all under misc/. Stored public links: resident_document.file_url 39 rows, of which 8 own-project
-- rows point at these 6 files and 31 point at the RETIRED project (qepeuszaemuuurlpnjfl), which this migration cannot affect and the app never
-- signs. No other table stores a link to this bucket (searched every public text/jsonb column). Nothing is rewritten: stored values keep their
-- public-shaped form and are signed when opened (so no backfill is needed; a rewrite would not change what the screens do).
--
-- WHO CAN READ / WRITE AFTER: exactly the PR A policies (can_open_resident_records(): compliance_manager, executive_director, office_manager,
-- app_manager, accounting_manager, resident_services_coordinator, placement_agent, tab "Residents"). Net effect of the flip alone: a signed-out
-- caller (or anyone holding an old link) loses access; no signed-in seat that has a screen for these files loses anything.
--
-- EMAIL. The MasterCare move-in email (activation wizard -> send-mc-notification, an edge function that downloads attachment_url itself) now gets a
-- signed link (ActivationSteps.jsx awaits resolveStorageUrl, 1 hour) and the function attaches the BYTES, so a sent email holds the file, not a link.
-- submit-wrap-packet signs server-side with the service key. mc-referral-send refuses this bucket by design. No stored email, thread or log contains a link
-- to this bucket (0 rows), so no email already sent has a link that stops working.
--
-- ORDER OF DEPLOY. Merge ONLY after PR A (#1475) is merged and live and its screens have been checked with real logins. A browser tab opened before the code
-- was published keeps the old code and shows the link as dead until reloaded.
--
-- Rollback (by hand, never in supabase/migrations): supabase/rollbacks/20261213063300_rollback_private_bucket_discharge_paperwork.sql
update storage.buckets
   set public = false
 where id = 'discharge-paperwork'
   and public;
