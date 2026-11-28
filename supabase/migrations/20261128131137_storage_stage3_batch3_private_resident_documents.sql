-- Storage stage 3, batch 3: make resident-documents and discharge-paperwork private.
--
-- WHAT. resident-documents, discharge-paperwork are public buckets: anyone holding a file's URL can open it
-- with no login. This makes them private. A file then opens only through a signed link, which the app
-- already asks for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS, live since the code pull request) and which needs a
-- signed-in login whose Storage policy allows the read.
--
-- LIVE FACTS (read 2026-11-28): resident-documents 2,265 files (6.9 GB), discharge-paperwork 6 files (2.7 MB).
-- Stored public links into resident-documents: resident_document.file_url 1,541 rows, pni_transaction.receipt_url 310,
-- pni_statement.pdf_url 164, lic602/603/625_record.document_url 163/155/150, resident_hold_event.discharge_document_url 50,
-- resident_note.attachments 8 rows, billing_profile.loa_document_url 1, lead_document.file_url 1 (2,543 live rows). Into
-- discharge-paperwork: 8 resident_document rows (6 distinct files). Every distinct own-project link points at a file that
-- exists. 313 resident_document rows and 27 resident rows point at the RETIRED project (qepeuszaemuuurlpnjfl); this migration
-- cannot affect them and the app never signs them. No stored row is rewritten.
--
-- WHO CAN READ / WRITE AFTER (no policy changes). Both buckets are in policy app_buckets_all: ANY signed-in login keeps
-- reading, writing and deleting exactly as today. Net effect: a signed-out caller loses all read access; no signed-in login
-- loses anything. Tightening who INSIDE the company may read these buckets is a later stage, and so is the PIN-locked
-- document types (cheema_packet, social_security_card), whose PIN is a screen lock only.
--
-- WHAT THIS DOES NOT DO. No file is moved or deleted, no stored link is rewritten, no policy is created, dropped or changed,
-- and no other bucket is touched. There is no anonymous or public policy on these buckets (read live
-- 2026-11-28), so public access was only the bucket's public flag; flipping it is the whole change.
--
-- ORDER OF DEPLOY. Merge ONLY after the code pull request for these buckets is live and its step A has passed. Signing works
-- while a bucket is public, so the code can go first; this migration must not. A browser tab opened before the code was
-- published keeps the old code and shows document links as dead until reloaded.
--
-- THE ONE THING THAT CANNOT BE REHEARSED: the MasterCare move-in email. The send-mc-notification edge function downloads the
-- stored discharge-paperwork link itself (no login), so the activation wizard now hands it a signed link. Live
-- app_config.email_sandbox is 'off' (read 2026-11-28), so a test send would go to the REAL MasterCare notification address and
-- would stamp the resident, even from a deploy preview (it uses the live database). Do not rehearse it. The first genuine
-- send after this applies is the test: if the wizard answers 'attachment download failed', nothing was sent; restore only
-- discharge-paperwork (one statement, in the rollback file) and retry.
--
-- Rollback: supabase/rollbacks/20261128131137_rollback_storage_stage3_batch3_private_resident_documents.sql

update storage.buckets
   set public = false
 where id in ('resident-documents', 'discharge-paperwork')
   and public;
