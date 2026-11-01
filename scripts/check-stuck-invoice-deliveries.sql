-- check-stuck-invoice-deliveries.sql  (READ-ONLY — run by hand)
--
-- Invoices whose email delivery is stuck in a state that neither the sweep
-- nor anyone else will move on its own. Each block says what it means and
-- what to do. Nothing here writes anything, and no row is fixed by running
-- it: every fix is a person's decision.
--
-- No payer email addresses are printed.

-- ── 1. Past-due notices given up on at 5 attempts ────────────────────────────
-- A late fee was added (run_late_fees), the past-due notice email failed 5
-- times, and the invoice was left 'failed' at the cap. The sweep only looks at
-- 'failed' rows under 5 attempts, so nothing will ever send it.
-- TO DO: fix the cause (usually the address), then send the past-due notice
-- by hand from the invoice. Code merged after PR #978 parks new cases as
-- manual_delivery_required with an alert instead; these are older.
select '1_past_due_notice_failed_at_cap' as bucket, ai.number, ai.delivery_attempts,
       ai.last_delivery_attempted_at, left(ai.last_delivery_error, 120) as last_error
from public.accounting_invoice ai
where ai.delivery_status = 'failed'
  and coalesce(ai.delivery_attempts, 0) >= 5
  and ai.pending_past_due_notice = true
order by ai.last_delivery_attempted_at desc;

-- ── 2. Never delivered, under 5 attempts, bad address ────────────────────────
-- The invoice has never reached the payer and its last attempt failed on the
-- address (Resend "Invalid `to` field"), or the address on file is not a
-- plain email address. The sweep WILL keep retrying these (up to 5) and each
-- try will fail the same way until the address is fixed.
-- TO DO: correct the address on the billing profile / invoice, or deliver by
-- hand and mark it manually delivered.
select '2_never_delivered_bad_address' as bucket, ai.number, ai.delivery_attempts,
       ai.last_delivery_attempted_at,
       (public.collections_invoice_recipient(ai.id) is null) as no_address_on_file,
       left(ai.last_delivery_error, 120) as last_error
from public.accounting_invoice ai
where ai.delivery_status = 'failed'
  and coalesce(ai.delivery_attempts, 0) < 5
  and ai.delivered_at is null and ai.resend_id is null
  and (ai.last_delivery_error ilike '%Invalid `to` field%'
       or coalesce(public.collections_invoice_recipient(ai.id), '') !~ '^[^\s@<>(),;:"]+@[^\s@<>(),;:".]+(\.[^\s@<>(),;:".]+)*\.[a-z]{2,}$')
order by ai.last_delivery_attempted_at desc;

-- ── 3. Stuck in 'sending' but already delivered ─────────────────────────────
-- The invoice was delivered before (delivered_at and resend_id are set) but a
-- later send left it 'sending' more than 15 minutes ago (the old reminder
-- bug). The new sweep never re-sends these (Leadership decision: strict skip),
-- so they stay 'sending' until a person looks.
-- TO DO: confirm in invoice_delivery_log that the payer has the invoice, then
-- decide with Leadership whether to set the row back to 'sent'.
select '3_sending_but_delivered' as bucket, ai.number, ai.delivery_attempts,
       ai.last_delivery_attempted_at, ai.delivered_at
from public.accounting_invoice ai
where ai.delivery_status = 'sending'
  and ai.delivered_at is not null and ai.resend_id is not null
  and ai.last_delivery_attempted_at < now() - interval '15 minutes'
order by ai.last_delivery_attempted_at desc;

-- ── 4. Hand-delivered, but a past-due notice is still pending ────────────────
-- The invoice is marked manual_delivered, yet pending_past_due_notice is still
-- true: a late fee was added and its past-due notice was never sent (or was
-- delivered by hand without clearing the flag). The sweep ignores
-- manual_delivered rows, so the flag will never clear on its own.
-- TO DO: check whether the payer was told about the late fee. If yes, clear the
-- flag; if not, send the past-due notice by hand.
select '4_manual_delivered_past_due_pending' as bucket, ai.number, ai.delivery_attempts,
       ai.last_delivery_attempted_at, ai.late_fee_applied
from public.accounting_invoice ai
where ai.delivery_status = 'manual_delivered'
  and ai.pending_past_due_notice = true
order by ai.number;
