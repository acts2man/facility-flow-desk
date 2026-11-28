-- Storage stage 3, batch 3: make resident-documents private.
--
-- WHAT. resident-documents is a public bucket: anyone holding a file's URL can open it
-- with no login. This makes it private. A file then opens only through a signed link, which the app
-- already asks for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS, live since the code pull request) and which needs a
-- signed-in login whose Storage policy allows the read.
--
-- LIVE FACTS (read 2026-11-28): resident-documents 2,265 files (6.9 GB). Stored public links: resident_document.file_url 1,541 rows
-- (the 8 discharge-paperwork rows are a different bucket and a different pull request), pni_transaction.receipt_url 310,
-- pni_statement.pdf_url 164, lic602/603/625_record.document_url 163/155/150, resident_hold_event.discharge_document_url 50,
-- resident_note.attachments 8 rows, billing_profile.loa_document_url 1, lead_document.file_url 1 (2,543 live rows). Every distinct
-- own-project link points at a file that exists. 313 resident_document rows and 27 resident rows point at the RETIRED project
-- (qepeuszaemuuurlpnjfl); this migration cannot affect them and the app never signs them. No stored row is rewritten.
--
-- WHO CAN READ / WRITE AFTER (no policy changes). resident-documents is in policy app_buckets_all: ANY signed-in login keeps
-- reading, writing and deleting exactly as today. Net effect: a signed-out caller loses all read access; no signed-in login
-- loses anything. Tightening who INSIDE the company may read this bucket is a later stage, and so is the PIN-locked document
-- types (cheema_packet, social_security_card), whose PIN is a screen lock only while their files sit in this bucket.
--
-- WHAT THIS DOES NOT DO. No file is moved or deleted, no stored link is rewritten, no policy is created, dropped or changed,
-- and no other bucket is touched. There is no anonymous or public policy on this bucket (read live
-- 2026-11-28), so public access was only the bucket's public flag; flipping it is the whole change.
--
-- ORDER OF DEPLOY. Merge ONLY after the code pull request for this bucket is live and its step A has passed. Signing works
-- while a bucket is public, so the code can go first; this migration must not. A browser tab opened before the code was
-- published keeps the old code and shows document links as dead until reloaded.
--
-- discharge-paperwork (6 files) is NOT in this migration (owner decision 2026-11-28). The MasterCare move-in email reads it
-- server-side and cannot be rehearsed on a real resident, so it has its own pull request and its own gate.
--
-- Rollback: supabase/rollbacks/20261128131137_rollback_storage_stage3_batch3_private_resident_documents.sql

update storage.buckets
   set public = false
 where id in ('resident-documents')
   and public;
