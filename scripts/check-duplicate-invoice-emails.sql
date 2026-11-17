-- check-duplicate-invoice-emails.sql  (READ-ONLY — run daily, by hand)
--
-- WHAT IT FINDS
-- Invoices that Resend accepted 2 or more REAL emails for in the last 24 hours:
-- invoice_delivery_log rows that are not sandbox, have a resend_id, and have
-- no error.
--
-- WHAT IT MEANS
-- The payer probably received more than one email about the same invoice in a
-- day. Some of this is legitimate (for example an invoice email and a past-due
-- notice, or a person pressing Resend on purpose). Some is the duplicate-email
-- bug this check exists for: a reminder followed by an automatic re-send of
-- the original invoice. caller_source tells them apart: 'user' = a person
-- pressed send; 'system_cron' / 'unresolved' = automatic.
--
-- WHAT TO DO
-- 1. For each invoice, read the rows below (time, caller, who).
-- 2. If every send but one was made by a person on purpose, nothing to do.
-- 3. If two or more were automatic, that is a duplicate: note the invoice and
--    times and report it. Do not "fix" it by editing delivery_status by hand
--    without checking with Leadership first.
-- 4. Consider a short apology note to the payer if they got several copies.
--
-- Nothing here writes anything.

with real_sends as (
  select invoice_id, invoice_number, sent_at, resend_id, caller_source, sent_by_email
  from public.invoice_delivery_log
  where sandbox is not true
    and resend_id is not null
    and error is null
    and sent_at >= now() - interval '24 hours'
)
select invoice_number,
       invoice_id,
       count(*)                                         as real_emails_24h,
       count(*) filter (where caller_source <> 'user') as automatic,
       min(sent_at)                                     as first_sent,
       max(sent_at)                                     as last_sent,
       array_agg(caller_source order by sent_at)        as callers
from real_sends
group by invoice_number, invoice_id
having count(*) >= 2
order by real_emails_24h desc, last_sent desc;
