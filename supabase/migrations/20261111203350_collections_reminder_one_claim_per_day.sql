-- One reminder claim per invoice per day (send-collections-reminders).
--
-- send-collections-reminders writes a 'claimed' row for each invoice BEFORE it
-- calls send-invoices, then updates that row to the outcome. Two runs that
-- overlap (a slow run still going when the next 10-minute run starts) can both
-- read "nothing sent today" and both claim the same invoice. This index makes
-- the second claim fail with a unique violation; the function treats that as
-- "another run claimed it" and sends nothing for that invoice.
--
-- Rows with status 'failed' (the email was not sent) are outside the index, so
-- a failed reminder can still be claimed again later the same day.
--
-- Pre-check on live (read-only, re-run 2026-11-11): 0 (work_date, invoice_id)
-- groups with more than one non-dry-run 'claimed'/'sent' row. No data is
-- changed here. The function works with or without this index.
--
-- VERSION (round 5, 2026-11-11): renamed to this current UTC version because
-- the live ledger had again moved past the previous filename, and
-- "Deploy to production" refuses a pending file older than max(version)
-- (CLAUDE.md section 0A rule 3). Compared immediately before commit against the
-- live ledger max 20261111143000 (staff_sensitive_documents) and the newest
-- migration on origin/main (also 20261111143000_staff_sensitive_documents.sql);
-- this version (20261111203350) sorts after both. The index DDL below is
-- unchanged across the renames. The ledger keeps moving, so re-check
-- max(version) right before the merge and, after the merge, read the index back
-- from pg_indexes (crl_one_claim_per_day).
-- Prior rename history: 20261031223242 -> 20261103143310 (round 4) -> this.

create unique index if not exists crl_one_claim_per_day
  on public.collections_reminder_log (work_date, invoice_id)
  where dry_run = false and status in ('claimed', 'sent');
