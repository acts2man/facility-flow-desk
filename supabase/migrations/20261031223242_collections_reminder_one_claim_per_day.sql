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
-- Pre-check on live (read-only, 2026-10-31): 0 (work_date, invoice_id) groups
-- with more than one non-dry-run 'claimed'/'sent' row, across 322 covered rows.
-- No data is changed here. The function works with or without this index.

create unique index if not exists crl_one_claim_per_day
  on public.collections_reminder_log (work_date, invoice_id)
  where dry_run = false and status in ('claimed', 'sent');
