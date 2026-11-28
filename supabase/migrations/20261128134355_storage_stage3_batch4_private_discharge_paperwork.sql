-- Storage stage 3, batch 4: make discharge-paperwork private.
--
-- WHAT. discharge-paperwork is a public bucket: anyone holding a file's URL can open it
-- with no login. This makes it private. A file then opens only through a signed link, which the app
-- already asks for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS, added in this same pull request) and which needs a
-- signed-in login whose Storage policy allows the read.
--
-- LIVE FACTS (read 2026-11-28): 6 files (2.7 MB). Stored public links: 8 resident_document rows (6 distinct files); 31 more
-- rows point at the RETIRED project and are never signed. Every own-project link points at a file that exists.
--
-- WHO CAN READ / WRITE AFTER (no policy changes). discharge-paperwork is in policy app_buckets_all: ANY signed-in login keeps
-- reading, writing and deleting exactly as today. Net effect: a signed-out caller loses all read access.
--
-- WHAT THIS DOES NOT DO. No file is moved or deleted, no stored link is rewritten, no policy is created, dropped or changed,
-- and no other bucket is touched. There is no anonymous or public policy on this bucket (read live
-- 2026-11-28), so public access was only the bucket's public flag; flipping it is the whole change.
--
-- ORDER OF DEPLOY. Merge ONLY after (1) the resident-documents code pull request is live (it carries the screens that sign
-- these links), and (2) the SAFE MASTERCARE TEST in this folder's README has been run and passed. The send-mc-notification edge
-- function downloads the stored link itself (no login), so once this bucket is private the activation wizard must hand it a
-- signed link; this pull request is what makes the wizard do that (it adds discharge-paperwork to the signed set). Until
-- then the wizard keeps passing the stored link, byte for byte as before.
-- If the first genuine send after this applies answers 'attachment download failed', nothing was sent: run the rollback and retry.
--
-- Rollback: supabase/rollbacks/20261128134355_rollback_storage_stage3_batch4_private_discharge_paperwork.sql

update storage.buckets
   set public = false
 where id in ('discharge-paperwork')
   and public;
