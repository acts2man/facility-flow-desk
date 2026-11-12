-- check-send-ready-queue.sql  (READ-ONLY — run by hand)
--
-- For every invoice stuck in delivery_status = 'queued', say in plain words
-- whether it is safe to send ONE AT A TIME from its invoice screen, and if not,
-- why. The scheduled sweep is disabled during the rollout and there is no
-- "Send All" button any more, so a person sends these individually and should
-- skip the ones this script flags. Nothing here writes anything; no row is
-- changed by running it.
--
-- No payer email addresses are printed except the raw delivery_email the office
-- typed, which is shown only so a bad one (e.g. "Sends in Money Orders") can be
-- spotted and fixed.
--
-- Reasons, most-blocking first:
--   zero_or_negative_balance  balance <= 0 (e.g. a paid invoice still queued) —
--                             do NOT send; take it out of the queue instead.
--   no_or_malformed_email     the resolved recipient is missing or is not a
--                             plain email address — fix the address first.
--   already_delivered         delivered_at or resend_id is set, or a real
--                             (non-sandbox) accepted invoice_delivery_log row
--                             exists — the payer already has it; do NOT resend
--                             (the server now 409s this anyway).
--   outcome_unknown_log       the latest real delivery-log row is an
--                             "outcome unknown" row — a previous send MAY have
--                             gone out; check Resend before sending again.
--   past_due_notice           pending_past_due_notice = true — a late-fee notice
--                             the sweep/guard treat as a NEW email; sending is
--                             intended once the address is good.
--   ok_to_send                a clean first send: no prior send, has a balance
--                             and a good address.

with q as (
  select ai.*,
         public.collections_invoice_recipient(ai.id) as resolved_recipient,
         exists (
           select 1 from public.invoice_delivery_log d
           where d.invoice_id = ai.id and d.resend_id is not null
             and d.error is null and d.sandbox is not true
         ) as has_real_accepted_log,
         (
           select (d.resend_id is null and d.error ilike 'outcome unknown:%')
           from public.invoice_delivery_log d
           where d.invoice_id = ai.id and d.sandbox is not true
           order by d.sent_at desc nulls last
           limit 1
         ) as latest_real_is_unknown
  from public.accounting_invoice ai
  where ai.delivery_status = 'queued'
)
select
  number,
  balance,
  status,
  delivery_email,
  pending_past_due_notice,
  case
    when coalesce(balance,0) <= 0 then 'zero_or_negative_balance'
    when coalesce(resolved_recipient,'') !~ '^[^\s@<>(),;:"]+@[^\s@<>(),;:".]+(\.[^\s@<>(),;:".]+)*\.[a-z]{2,}$'
         then 'no_or_malformed_email'
    when delivered_at is not null or resend_id is not null or has_real_accepted_log then 'already_delivered'
    when latest_real_is_unknown then 'outcome_unknown_log'
    when pending_past_due_notice is true then 'past_due_notice'
    else 'ok_to_send'
  end as reason
from q
order by reason, number;

-- Counts per reason.
with q as (
  select ai.id, ai.balance, ai.delivered_at, ai.resend_id, ai.pending_past_due_notice,
         public.collections_invoice_recipient(ai.id) as resolved_recipient,
         exists (
           select 1 from public.invoice_delivery_log d
           where d.invoice_id = ai.id and d.resend_id is not null
             and d.error is null and d.sandbox is not true
         ) as has_real_accepted_log,
         (
           select (d.resend_id is null and d.error ilike 'outcome unknown:%')
           from public.invoice_delivery_log d
           where d.invoice_id = ai.id and d.sandbox is not true
           order by d.sent_at desc nulls last
           limit 1
         ) as latest_real_is_unknown
  from public.accounting_invoice ai
  where ai.delivery_status = 'queued'
)
select
  case
    when coalesce(balance,0) <= 0 then 'zero_or_negative_balance'
    when coalesce(resolved_recipient,'') !~ '^[^\s@<>(),;:"]+@[^\s@<>(),;:".]+(\.[^\s@<>(),;:".]+)*\.[a-z]{2,}$'
         then 'no_or_malformed_email'
    when delivered_at is not null or resend_id is not null or has_real_accepted_log then 'already_delivered'
    when latest_real_is_unknown then 'outcome_unknown_log'
    when pending_past_due_notice is true then 'past_due_notice'
    else 'ok_to_send'
  end as reason,
  count(*)
from q
group by 1
order by 2 desc;
