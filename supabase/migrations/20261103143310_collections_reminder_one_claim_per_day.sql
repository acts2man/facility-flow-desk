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
--
-- VERSION (round 4, 2026-11-03): renamed from 20261031223242 to this current
-- UTC version because the live ledger had moved past the old one and
-- "Deploy to production" refuses a pending file older than max(version).
-- Compared immediately before commit against the live ledger max
-- 20261101151550 (communication_sent_threads) and the newest migration on
-- origin/main (also 20261101151550); this version sorts after both. The
-- ledger keeps moving, so re-check max(version) right before the merge and,
-- after the merge, read the index back from pg_indexes.

create unique index if not exists crl_one_claim_per_day
  on public.collections_reminder_log (work_date, invoice_id)
  where dry_run = false and status in ('claimed', 'sent');
