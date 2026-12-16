-- Private buckets, PR B4: make resident-photos private.
-- MERGE ORDER: stamped 20261215235547 on 2026-12-15 (live ledger max then: 20261215234700, B1 discharge-paperwork). Split out of the B2-B4 stack: resident-photos does not depend on B2 or B3. Re-read the ledger max right before merging.
--
-- WHAT. resident-photos is a public bucket: anyone holding a photo's link sees it with no login. This makes it private. Every screen that shows a resident
-- photo now asks for a signed link (SignedImage; src/lib/storageUrls.js SIGN_ON_READ_BUCKETS gains this bucket in the SAME pull request; PR A converted the seven
-- raw <img> sites: sticky header, overview card, edit dialog preview, Residents list, Occupancy avatars, mobile resident detail, face sheet), and the Storage policies
-- of PR A (migration 20261212173500) decide who gets one.
--
-- LIVE FACTS (read 2026-12-12). 195 files (375 MB), every one stored as <resident id>/<name>. Stored links: resident.profile_image_url 182 rows: 155 own-project
-- (signed on read) and 27 on the RETIRED project (qepeuszaemuuurlpnjfl, never signed, unaffected by this migration). audit_log.field_changes mentions the bucket in 37
-- rows (history text, never shown as an image). Nothing else stores a link, so there is nothing to backfill and no row is rewritten. staff.profile_image_url (179 rows)
-- is NULL everywhere; resident.photo_url does not exist (the code that reads it is dead).
--
-- WHO CAN READ / WRITE AFTER (PR A policies): read = executive_director, app_manager, office_manager, compliance_manager, accounting_manager, resident_services_coordinator,
-- placement_agent, caregiver (incl. care_home_staff), home_admin (incl. care_home_admin), and an Administrator Overseer ONLY for a resident in one of her homes
-- (overseer_can_access_resident on the first folder, the unchanged restrictive lock); add / replace / delete = the same without the overseer. home_director and
-- it_department have no resident screen and lose their direct Storage-API read (see the loss table in PR A #1475). Not closed here: any of the reading seats above
-- still reads any resident's photo (every resident-facing seat needs avatars).
--
-- EMAIL / SERVER. No stored email, template or log contains a link to this bucket (0 rows). No edge function reads or writes it except two one-off, service-key migration
-- tools (migrate-files, migrate-resident-photos: they copy photos from the retired project and store a public-shaped link; service key ignores Storage policies, and nothing
-- else calls them). No PDF embeds a resident photo; the face sheet is a print view of the page and shows the photo through SignedImage.
--
-- ORDER OF DEPLOY. PR A (#1475) and B1 are merged and live; B2 and B3 are not needed first (this bucket's readers are separate). A browser tab opened before PR A shows photos as blank until reloaded.
--
-- Rollback (by hand, never in supabase/migrations): supabase/rollbacks/20261215235547_rollback_private_bucket_resident_photos.sql
update storage.buckets
   set public = false
 where id = 'resident-photos'
   and public;
