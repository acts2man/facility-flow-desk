-- Private buckets, PR B2: make communication-attachments private (the last public bucket).
-- MERGE ORDER: stamped 20261216013000 on 2026-12-16 UTC (live ledger max then: 20261216012000). B1, B3 and B4 are live. Re-read the ledger max right before merging.
-- The old plan waited for #1476 + #1502 (server-side signing in crm-send-messages). Not needed: the three composers on main (ComposeEmailModal,
-- ThreadView, ThreadComposer) already pass every attachment link through signLinksForServerFetch() before calling crm-send-messages, and this
-- bucket joins SIGN_ON_READ_BUCKETS in the SAME pull request, so from this merge on they hand Resend a signed link (1 hour) it fetches at once.
--
-- WHAT. communication-attachments is a public bucket: anyone holding a file's link opens it with no login. This makes it private.
--
-- LIVE FACTS (read 2026-12-16). 1,592 files: 1,470 `inbound/...` (written by resend-inbound with the service key), 122 `attachments/...` outbound
-- uploads. communication_attachment (1,498 rows) stores bare paths, and the thread view opens every attachment through the edge function
-- get-communication-attachment-url (service key, createSignedUrl, needs a login), so it is unaffected. 0 rows in communication_message,
-- user_profile or app_config contain a link to this bucket, so nothing stored is left pointing at a dead link.
--
-- WHO CAN READ / WRITE AFTER: the PR A storage policies (20261212194700 + 20261215065000) decide who may sign or list a file directly. Measured
-- 2026-12-16 with each active login's own claims: every active login (overseers and placement agents included) can list all 1,592 objects under
-- those policies (owner decisions recorded in #1501). A signed-out caller loses everything. Narrowing who may open which email file is a
-- separate decision, not made here.
--
-- EMAIL. Emails ALREADY SENT carry the file bytes (Resend attaches them), not a link, so no sent email breaks. If signing ever fails in the
-- browser, the composer passes the plain link, Resend cannot fetch it, crm-send-messages answers resend_failed and the person sees the send
-- fail: it never sends an email silently without its attachment. Outbound volume with attachments: 1 email in the last 10 days.
--
-- ORDER OF DEPLOY. A browser tab opened before this merge keeps the old bundle (bucket not in SIGN_ON_READ_BUCKETS, so it sends the plain link,
-- and the send fails visibly). Reload fixes it.
--
-- Rollback (by hand, never in supabase/migrations): supabase/rollbacks/20261216013000_rollback_private_bucket_communication_attachments.sql
update storage.buckets
   set public = false
 where id = 'communication-attachments'
   and public;
