-- Storage stage 3, batch 2: make billing-documents private.
--
-- WHAT. billing-documents is a public bucket: anyone holding a file's URL can open it
-- with no login. This makes it private. A file then opens only through a signed link, which the app
-- already asks for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS, added by code pull request #1238) and which needs a
-- signed-in login whose Storage policy allows the read.
--
-- LIVE FACTS (read 2026-11-28; re-read 2026-11-29: bucket still public, file count and every stored-link row count below unchanged): 1,630 files, 248 MB (invoice-attachments 1,028, payment-proofs 563, receipts 31, collections 8).
-- Stored public links: accounting_invoice.attachment_urls 922 rows (973 distinct links), accounting_payment.attachment_urls
-- 617 rows (550 distinct), bank_transaction.receipt_url 22, collection_effort.attachment_urls 6, receipt_pending.receipt_url
-- 7. Every distinct link points at a file that exists on this project. No stored row is rewritten: the app signs the old
-- links on read (code pull request #1238, merged to main; whether it is deployed was not checked).
--
-- WHO CAN READ / WRITE AFTER (no policy changes; the stage 2 policies already say it, and a public bucket's links ignored them).
--   READ  (list, open by signed link) .. finance seats only: can_use_billing_money_tables() (policy billing_documents_finance_select).
--   WRITE (insert) ................... finance seats anywhere in the bucket; ANY active login under receipts/<id>/<file>
--                                      (policy billing_documents_receipt_insert), write-only, no read-back.
--   UPDATE / DELETE .................. finance seats only.
--   Net effect: a signed-out caller loses all read access; no finance seat loses anything; the four logins outside the rule
--   (2 Team Leads, 2 placement agents) get no Storage read at all, and the same pull request switches the screens so they no
--   longer show the links (ENFORCED_READ_GATES in src/lib/storageReadAccess.js).
--
-- WHAT THIS DOES NOT DO. No file is moved or deleted, no stored link is rewritten, no policy is created, dropped or changed,
-- and no other bucket is touched. There is no anonymous or public policy on this bucket (read live
-- 2026-11-28), so public access was only the bucket's public flag; flipping it is the whole change.
--
-- ORDER OF DEPLOY. Merge ONLY after the code pull request for this bucket is live and its step A has passed (finance seats open
-- a billing attachment through a signed link). Signing works while a bucket is public, so the code can go first; this
-- migration must not. This pull request also adds 'billing-documents' to ENFORCED_READ_GATES (one line of JavaScript), which
-- hides the links from the four non-finance logins. Netlify and the Supabase integration deploy independently, so one can land
-- seconds before the other: hide-first briefly removes links that still work; flip-first briefly shows those four a dead link.
-- Either is short and harmless to data. A browser tab opened before the code was published keeps the old code and shows
-- these links as dead until reloaded.
--
-- LEDGER / ORDERING (rule 3 of CLAUDE.md section 0A). This file was first stamped 20261128131037 (pull request #1242, which merged
-- into its base branch, not main). Resident-documents (20261128131137) then applied first, so the old stamp would have been refused.
-- Re-stamped 20261128131237, above the live ledger max 20261128131137 (read 2026-11-29). Must apply BEFORE the staff-directory
-- migration 20261128175000 (#1245), and the ledger must be re-read immediately before merge.
--
-- Rollback: supabase/rollbacks/20261128131237_rollback_storage_stage3_batch2_private_billing_documents.sql

update storage.buckets
   set public = false
 where id in ('billing-documents')
   and public;
