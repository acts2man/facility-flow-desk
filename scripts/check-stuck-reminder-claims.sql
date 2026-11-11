-- check-stuck-reminder-claims.sql  (READ-ONLY — run daily, by hand)
--
-- WHAT IT FINDS
-- Collections reminder claims that never got an outcome. send-collections-
-- reminders writes a 'claimed' row for an invoice BEFORE it asks send-invoices
-- to email the reminder, then updates the row to 'sent' / 'failed' / etc.
-- A row still 'claimed' after 30 minutes with no resend_id means the run
-- stopped part way (timeout, crash, or send-invoices gave no clear answer).
--
-- WHAT IT MEANS
-- The reminder MAY or may not have been emailed. The function will not retry
-- it that day (on purpose: retrying could email the payer twice), so for a
-- 7-day or 1-day reminder that day's email is simply missing unless a person
-- acts.
--
-- WHAT TO DO
-- 1. For each row, look in invoice_delivery_log for that invoice_id around
--    claimed_at (the 2nd query below does this for you).
-- 2. A log row with a resend_id and no error -> the email went out. Leave it.
-- 3. No such row -> it was not sent. Send the reminder by hand from the
--    invoice or collections screen if it is still wanted.
-- 4. Note what you found; repeated stuck claims mean the job itself needs a
--    look (check the edge function logs for send-collections-reminders).
--
-- Nothing here writes anything.

select l.work_date,
       l.created_at                            as claimed_at,
       now() - l.created_at                    as age,
       l.invoice_number,
       l.invoice_id,
       l.days_offset,
       l.error
from public.collections_reminder_log l
where l.dry_run = false
  and l.status = 'claimed'
  and l.resend_id is null
  and l.created_at < now() - interval '30 minutes'
order by l.created_at desc;

-- Same rows with any delivery-log evidence within 2 hours of the claim.
select l.invoice_number,
       l.created_at as claimed_at,
       d.sent_at,
       d.resend_id,
       d.sandbox,
       d.error
from public.collections_reminder_log l
left join public.invoice_delivery_log d
  on d.invoice_id = l.invoice_id
 and d.sent_at between l.created_at and l.created_at + interval '2 hours'
where l.dry_run = false
  and l.status = 'claimed'
  and l.resend_id is null
  and l.created_at < now() - interval '30 minutes'
order by l.created_at desc, d.sent_at;
