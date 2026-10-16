-- ─────────────────────────────────────────────────────────────────────────────
-- Staff documents: a renewal date on the uploaded card (CPR/First Aid, PR 1 of 2).
--
-- WHAT: adds one nullable column, care_home_file.expiration_date (date).
-- No default, no backfill, no constraint, no index, no policy, no function.
-- Every existing row stays NULL. Dates are entered by hand on the staff
-- profile's CPR/First Aid tab; they are never guessed from the PDFs.
--
-- The column lives on the card (one row per uploaded file), not on staff, so a
-- newer card carries its own date and other document tabs can reuse it later.
-- Today only the CPR/First Aid tab shows it (RENEWAL_DATE_TABS in
-- src/components/workforce/StaffDocumentsTab.jsx).
--
-- Reminders off this column (30/15/7 days, expired) are PR 2; nothing reads
-- the column yet.
--
-- Access: unchanged. care_home_file's only policy is authenticated_all
-- (true/true), so any signed-in user can set the date (owner-confirmed;
-- noted in CLAUDE.md as an open item).
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.care_home_file
  add column if not exists expiration_date date;

comment on column public.care_home_file.expiration_date is
  'Renewal/expiration date of the uploaded card (e.g. CPR/First Aid). Entered by hand; NULL = not entered.';
