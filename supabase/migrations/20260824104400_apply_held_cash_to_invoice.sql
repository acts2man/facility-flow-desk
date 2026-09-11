-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- apply_held_cash_to_invoice — auto-apply a resident's held cash on account to
-- a newly generated recurring invoice, so the resident is billed the NET amount
-- and the emailed invoice reflects the credit.
--
-- THIS IS A 1:1 PORT OF THE UI APPLY PATH. No new apply math is invented here.
-- The source of truth being mirrored:
--   • src/lib/autoApplyFunds.js  → applyPaymentsToInvoice()   (the apply loop)
--   • src/lib/autoApplyFunds.js  → getAvailableFunds()        (eligibility guards)
--   • src/lib/invoiceBalance.js  → recomputeInvoiceBalance()  (balance + status)
--   • src/components/billing/ApplyPaymentDialog.jsx           (FIFO + payer guard)
--
-- WHAT "HELD CASH" IS
--   accounting_payment with invoice_id IS NULL AND applied_to_invoice_id IS NULL
--   AND NOT soft-deleted. Two further guards come straight from getAvailableFunds
--   / invoiceBalance.js and are NOT additions:
--     • status <> 'reversed'   — a reversed payment is not available cash
--       (getAvailableFunds line 226: `p.status !== "reversed"`).
--     • payment_kind = 'care'  — a card_surcharge / ach_processing fee row is
--       money collected on top, never money the resident owes. invoiceBalance.js
--       is explicit: "anything else summing accounting_payment.amount toward a
--       balance … must call filterCarePayments()". We bump amount_paid, so we
--       must filter. (All 24 held rows in prod are already payment_kind='care',
--       so this guard changes nothing today; it keeps the port correct if a fee
--       row ever lands unapplied.)
--
-- ELIGIBILITY GUARDS — LLC AND PAYER, EXACTLY AS THE UI DRAWS THEM
--   LLC (autoApplyFunds.js line 212, the auto-apply guard):
--       llcEligible = (fundLlcId) => !fundLlcId || fundLlcId === invoiceLlcId
--     → (p.llc_id is null or p.llc_id = inv.llc_id). Cross-LLC money is NEVER
--       applied; a misdirected deposit goes through the intercompany transfer
--       flow instead. (ARCHITECTURE RULE 3 / autoApplyFunds.js lines 198-203.)
--   PAYER (ApplyPaymentDialog.jsx lines 91 + 101-113):
--       payerMatch = (inv) => !!inv.payer_alias_id && cashPayerSet.has(inv.payer_alias_id)
--       cashPayerSet excludes nulls; when the cash carries no payer at all
--       (canPayerFilter === false) the dialog does not payer-filter.
--     → (p.payer_alias_id is null or p.payer_alias_id = inv.payer_alias_id).
--     The dialog's "Show all payers" escape hatch is deliberately NOT ported:
--     it exists so a human can knowingly confirm a payer mismatch behind an
--     amber warning (lines 280-289). There is no human in the billing run, so
--     the automatic path only ever uses the dialog's safe default view.
--
-- FIFO — oldest first, by payment_date then created_at (ApplyPaymentDialog.jsx
--   line 148 / autoApplyFunds.js lines 263-265 sort on payment_date, falling
--   back to created_date; created_at is the Postgres column behind created_date).
--
-- SPLIT ORIENTATION — see the note above the split branch below. The original
--   row becomes the APPLIED row and a NEW row carries the held leftover, which
--   is what applyPaymentsToInvoice() does (lines 141-168) and is NOT the same as
--   the inverse orientation. This matters; the reasoning is documented inline.
--
-- IDEMPOTENT: an applied row has invoice_id set, so the `invoice_id is null`
--   filter makes it permanently ineligible. Calling twice applies once.
--
-- NOT A TRIGGER, BY DESIGN: the UI already applies funds on its own invoice
--   creation. A trigger on accounting_invoice would double-apply. Only
--   generate_invoices_for_profile calls this.
-- ============================================================================

create or replace function public.apply_held_cash_to_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  inv       accounting_invoice%rowtype;
  hp        accounting_payment%rowtype;
  v_bal     numeric;
  v_amt     numeric;
  v_apply   numeric;
  v_left    numeric;
  v_total   numeric := 0;
  v_count   int     := 0;
  v_splits  int     := 0;
  v_paid    numeric;
  v_new_bal numeric;
  v_status  text;
begin
  if p_invoice_id is null then
    return jsonb_build_object('applied', 0, 'reason', 'no invoice id');
  end if;

  select * into inv from accounting_invoice where id = p_invoice_id for update;
  if not found then
    return jsonb_build_object('applied', 0, 'reason', 'invoice not found');
  end if;

  -- Terminal ledger states own their balance outright — recomputeInvoiceBalance()
  -- short-circuits void/write_off to $0 (invoiceBalance.js lines 76-78), and a
  -- credit memo is not a receivable. Never draw cash onto one.
  if coalesce(inv.status, '') in ('void', 'write_off', 'credit_memo') then
    return jsonb_build_object('applied', 0, 'reason', format('status=%s', inv.status));
  end if;

  if coalesce(inv.balance, 0) <= 0 then
    return jsonb_build_object('applied', 0, 'reason', 'no open balance');
  end if;

  if inv.resident_id is null then
    return jsonb_build_object('applied', 0, 'reason', 'invoice has no resident');
  end if;

  v_bal := inv.balance;

  for hp in
    select p.*
      from accounting_payment p
     where p.resident_id            = inv.resident_id
       and p.invoice_id            is null
       and p.applied_to_invoice_id is null
       and coalesce(p.is_soft_deleted, false) = false
       and coalesce(p.status, '')      <> 'reversed'
       and coalesce(p.payment_kind, 'care') = 'care'
       and (p.llc_id         is null or p.llc_id         = inv.llc_id)
       and (p.payer_alias_id is null or p.payer_alias_id = inv.payer_alias_id)
       and abs(coalesce(p.amount, 0)) > 0
     order by p.payment_date asc, p.created_at asc nulls first, p.id asc
     for update
  loop
    exit when v_bal <= 0;

    v_amt := abs(coalesce(hp.amount, 0));

    if v_amt <= v_bal then
      -- FULLY APPLIED — link the row to the invoice. Attribution is FILL-IF-NULL:
      -- keep the payment's own facility/llc/customer/payer, backfilling from the
      -- invoice only for a blank field. Never overwrite an existing attribution.
      -- (autoApplyFunds.js lines 121-131.)
      update accounting_payment
         set invoice_id            = inv.id,
             applied_to_invoice_id = inv.id,
             facility_id           = coalesce(hp.facility_id,    inv.facility_id),
             llc_id                = coalesce(hp.llc_id,         inv.llc_id),
             customer_id           = coalesce(hp.customer_id,    inv.customer_id),
             payer_alias_id        = coalesce(hp.payer_alias_id, inv.payer_alias_id),
             notes                 = case when coalesce(hp.notes, '') <> ''
                                          then hp.notes || ' ' else '' end
                                     || format('Applied to invoice #%s.', coalesce(inv.number, '—'))
       where id = hp.id;

      v_apply := v_amt;
    else
      -- PARTIALLY APPLIED — SPLIT.
      --
      -- ORIENTATION NOTE (deliberate, and worth reading before changing):
      -- the ORIGINAL row is shrunk to the applied portion and linked to the
      -- invoice; a NEW row carries the held leftover. That is exactly what
      -- applyPaymentsToInvoice() does (autoApplyFunds.js lines 141-168), and the
      -- inverse orientation — leave the original held and mint a new applied row
      -- — is NOT equivalent, for two concrete reasons:
      --   1. accounting_payment.transaction_id is UNIQUE (migration
      --      20260807000300). The original row keeps its transaction_id either
      --      way, but only this orientation keeps that id attached to the row
      --      that actually settled the invoice.
      --   2. Reversal and deposit reconciliation are sibling-aware on
      --      bank_transaction_id / check_group_id (see the header of
      --      src/lib/applyDepositAcrossInvoices.js). Those columns live on the
      --      original row and are deliberately NOT copied to the leftover row
      --      (autoApplyFunds.js lines 152-168). Under this orientation the
      --      APPLIED row retains the deposit link, so "delete the payment →
      --      restore the invoice, un-reconcile the deposit" keeps working. Under
      --      the inverse, the deposit link would ride away on the untouched
      --      leftover and reversal would silently stop finding it.
      v_apply := v_bal;
      v_left  := v_amt - v_apply;

      update accounting_payment
         set invoice_id            = inv.id,
             applied_to_invoice_id = inv.id,
             facility_id           = coalesce(hp.facility_id,    inv.facility_id),
             llc_id                = coalesce(hp.llc_id,         inv.llc_id),
             customer_id           = coalesce(hp.customer_id,    inv.customer_id),
             payer_alias_id        = coalesce(hp.payer_alias_id, inv.payer_alias_id),
             amount                = v_apply,
             notes                 = format('Split from cash on account — applied $%s to invoice #%s.',
                                            to_char(v_apply, 'FM999999990.00'), coalesce(inv.number, '—'))
       where id = hp.id;

      -- The held remainder. Attribution (llc/facility/customer/payer) is copied so
      -- it stays visible in facility-filtered statements and LLC-scoped reports;
      -- bank_transaction_id / check_group_id / transaction_id are NOT copied — see
      -- the orientation note above and autoApplyFunds.js lines 152-168.
      insert into accounting_payment (
        invoice_id, applied_to_invoice_id, status, resident_id, amount, payment_date,
        method, reference_number, notes, posted_by_email,
        customer_id, payer_alias_id, llc_id, facility_id
      ) values (
        null, null, 'completed', coalesce(hp.resident_id, inv.resident_id), v_left, hp.payment_date,
        hp.method, hp.reference_number,
        format('Remainder from split payment — $%s held as cash on account.',
               to_char(v_left, 'FM999999990.00')),
        'system:recurring-billing',
        hp.customer_id, hp.payer_alias_id, hp.llc_id, hp.facility_id
      );

      v_splits := v_splits + 1;
    end if;

    v_total := v_total + v_apply;
    v_bal   := round(v_bal - v_apply, 2);
    v_count := v_count + 1;
  end loop;

  if v_total <= 0 then
    return jsonb_build_object('applied', 0, 'reason', 'no eligible cash on account');
  end if;

  -- recomputeInvoiceBalance(), ported verbatim (invoiceBalance.js lines 80-97):
  -- balance is ALWAYS recomputed from scratch, never delta-patched, so prior
  -- payments / credits / write-offs are never stranded. v_total > 0 here, so
  -- amount_paid > 0 and the `moneyApplied` predicate on line 86 is always true.
  v_paid    := coalesce(inv.amount_paid, 0) + v_total;
  v_new_bal := round(coalesce(inv.total, 0)
                     - v_paid
                     - coalesce(inv.credits_applied, 0)
                     - coalesce(inv.write_offs_applied, 0), 2);

  if v_new_bal <= 0 then
    v_status := 'paid';
  elsif coalesce(inv.status, '') = 'overdue' then
    v_status := 'overdue';
  else
    v_status := 'open';
  end if;

  update accounting_invoice
     set amount_paid = v_paid,
         balance     = v_new_bal,
         status      = v_status
   where id = inv.id;

  insert into billing_audit_log (
    resident_id, entity_type, entity_id, action, notes, performed_by, performed_at
  ) values (
    inv.resident_id::text, 'Invoice', inv.id::text, 'credit_auto_applied',
    format('$%s of cash on account applied to %s at generation (%s payment(s)%s). New balance: $%s.',
           to_char(v_total, 'FM999999990.00'),
           coalesce(inv.number, '—'),
           v_count,
           case when v_splits > 0 then format(', %s split', v_splits) else '' end,
           to_char(v_new_bal, 'FM999999990.00')),
    'system:recurring-billing', now()
  );

  return jsonb_build_object(
    'applied',          v_total,
    'payments_applied', v_count,
    'splits',           v_splits,
    'invoice_id',       inv.id,
    'invoice_number',   inv.number,
    'balance_before',   inv.balance,
    'balance_after',    v_new_bal,
    'status',           v_status
  );
end;
$fn$;

comment on function public.apply_held_cash_to_invoice(uuid) is
  'Auto-applies a resident''s held cash on account (accounting_payment with invoice_id/applied_to_invoice_id null, not soft-deleted) to one invoice. FIFO oldest-first, same LLC + payer only, splitting the last payment. A 1:1 port of applyPaymentsToInvoice() + recomputeInvoiceBalance(). Idempotent. Called only by generate_invoices_for_profile — never install as a trigger, the UI already applies on its own invoice creation.';

revoke all on function public.apply_held_cash_to_invoice(uuid) from public;
revoke all on function public.apply_held_cash_to_invoice(uuid) from anon;
revoke all on function public.apply_held_cash_to_invoice(uuid) from authenticated;
grant execute on function public.apply_held_cash_to_invoice(uuid) to service_role;

notify pgrst, 'reload schema';
