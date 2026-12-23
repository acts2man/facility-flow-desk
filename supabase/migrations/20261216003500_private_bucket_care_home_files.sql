-- Private buckets, PR B3: make care-home-files private.
-- MERGE ORDER: re-stamped 20261216003500 on 2026-12-16 UTC (live ledger max then: 20261216003000). Split out of the stack: B1 and B4 are live; B2 (email attachments) is not needed first. The photo helper #1500 is live as 20261215065200 and the care-home Checklist / To-Do task list (CareHomeTaskList) shows photos through StorageLink. Re-read the ledger max right before merging.
--
-- WHAT. care-home-files is a public bucket: anyone holding a file's link opens it with no login. This makes it private. Every screen that opens one of
-- its files now asks for a signed link (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS gains this bucket in the SAME pull request; PR A converted
-- the raw <a href> readers to StorageLink / TaskAttachmentLink), and the Storage policies of PR A (migration 20261212173500) decide who gets one.
--
-- LIVE FACTS (read 2026-12-12). 272 files (842 MB): 166 staff documents (a care_home_file row, all primary_entity_type 'staff'), 37 task files listed in
-- task.attachments, 49 in task_comment.attachments, 20 listed nowhere. Stored public links: care_home_file.file_url 166 and original_url 166,
-- task.attachments 26 rows, task_comment.attachments 30 rows. All are the public-shaped URL and are signed when opened, so nothing is rewritten.
-- (care_home_file has no row for 4 objects whose first folder is a staff id; they count as staff documents by that rule.)
--
-- WHO CAN READ / WRITE AFTER (the PR A policies; see that file for the full text):
--   staff document:      read = the live staff-files lock (can_use_staff_files(): executive_director, app_manager, office_manager, compliance_manager, home_director,
--                        accounting_manager, resident_services_coordinator, it_department, platform admin, Workforce tab grant); measured 2026-12-16 in the dry-run file.
--   any other object (older task files, correction copies): read = any ACTIVE login; the overseer lock then narrows an Administrator Overseer to a file listed
--                        on a task she is a party to, or on a task of one of her homes (overseer_can_read_task_file(); staff documents never).
--   add:                 the four above, the Operations seat that confirms corrections (can_close_error_found()), or a login adding under the folder of a task it can see.
-- What a signed-out caller loses: everything. What a signed-in seat loses compared to TODAY's Storage API (not to any screen): see the table in PR A #1475.
--
-- EMAIL. No stored email body, log or template contains a link to this bucket (0 rows), so no email already sent has a link that stops working. No edge
-- function reads this bucket (none of the 52 live functions, none in the repository).
--
-- ORDER OF DEPLOY. Merge ONLY after PR A (#1475) is live (it carries the policies, the overseer rule and the converted screens) and has been checked with real
-- logins (both done). A browser tab opened before PR A would show these links as dead until reloaded.
--
-- Rollback (by hand, never in supabase/migrations): supabase/rollbacks/20261216003500_rollback_private_bucket_care_home_files.sql
update storage.buckets
   set public = false
 where id = 'care-home-files'
   and public;
