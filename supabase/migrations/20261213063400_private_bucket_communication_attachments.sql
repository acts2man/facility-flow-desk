-- Private buckets, PR B2: make communication-attachments private.
-- MERGE ORDER: stamped 20261213063400. Apply AFTER #1501 (20261213063200), AFTER B1 (20261213063300), and AFTER the crm-send-messages function with server-side attachment signing (#1476 + #1502) is deployed by hand and the composers of #1502 are live: until then an email attachment depends on a browser-made link, which stops working once this bucket is private.
--
-- WHAT. communication-attachments is a public bucket: anyone holding a file's link opens it with no login. This makes it private. The thread
-- view already opens inbound files through the edge function get-communication-attachment-url (service key, createSignedUrl, requires a login),
-- and the three composers now sign their attachment links before crm-send-messages (Resend fetches the link with no login at send time):
-- src/lib/storageUrls.js signLinksForServerFetch(), live with PR A. The bucket joins SIGN_ON_READ_BUCKETS in this same change.
--
-- LIVE FACTS (read 2026-12-12). 1,502 files (1.18 GB): 1,381 `inbound/...` (written by resend-inbound with the service key, each with a
-- communication_attachment row holding the BARE path), 16 `attachments/...` with a row, 105 `attachments/...` outbound uploads with no row.
-- NO table stores a public link to this bucket: communication_attachment.storage_path is a bare path; 0 of 28,166 communication_message
-- body_html / body_text contain a storage link; outbound messages store only attachment_count. So there is nothing to backfill.
--
-- WHO CAN READ / WRITE AFTER: the PR A policies (the /communications seats: executive_director, app_manager, office_manager, compliance_manager,
-- accounting_manager, resident_services_coordinator, placement_agent, it_department, tab "Communications"). The inbound thread-view path uses the
-- service key and is unaffected. Overseers, home directors, caregivers: no.
--
-- EMAIL. Emails ALREADY SENT carry the file bytes (Resend attaches them), not a link, and no stored message body contains a link to this bucket:
-- earlier emails with a link that stops working = 0. The one sender that gives Resend a link is crm-send-messages (attachment_urls); the three composers
-- now pass signed links (1 hour), which Resend fetches immediately. crm-send-messages itself is unchanged (it derives the filename from the link path;
-- tested for a signed link). send-mc-notification / send-contact / send-support-notification do not use this bucket.
--
-- ORDER OF DEPLOY. Merge ONLY after PR A (#1475) is live and its composers were checked with real logins, and after B1. A browser tab opened before PR A
-- keeps the old composer and would send a plain link, which Resend can no longer fetch: reload first.
--
-- Rollback (by hand, never in supabase/migrations): supabase/rollbacks/20261213063400_rollback_private_bucket_communication_attachments.sql
update storage.buckets
   set public = false
 where id = 'communication-attachments'
   and public;
