import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { applyPaymentsToInvoice } from "@/lib/autoApplyFunds";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import {
  AMOUNT_CAP_EPSILON,
  parseTransferAmount,
  invoiceBalanceCap,
  isTransferOverCap,
} from "@/lib/intercompanyTransferCap";
import {
  SETTLEMENT_APPLY,
  SETTLEMENT_CASH_ONLY,
  isCashOnly,
  cashOnlyProblems,
  inTransitConversionChanges,
} from "@/lib/intercompanyTransferSettlement";

/**
 * Intercompany Transfer (ICT) state machine + atomic actions.
 *
 *   pending → in_transit  (OM started the bank transfer)
 *   in_transit → confirmed (money landed, OM confirms)
 *   pending → confirmed   (money landed, OM confirms)
 *   pending / in_transit → canceled (transfer abandoned)
 *
 * An ICT applies a payment to an EXISTING invoice — it MINTS NO INVOICE and
 * never calls claimInvoiceNumber / the billing engine. All balance recompute is
 * delegated to applyPaymentsToInvoice() (the documented single source of truth);
 * this module never writes balance / amount_paid / status itself.
 *
 * NOTE: confirming an ICT does NOT create bank transactions or category-900
 * allocations, and nothing in this codebase does it automatically. The two real
 * bank rows (the sending LLC's outflow and the receiving LLC's inflow) are coded
 * to category 900 BY HAND in Expense Coding / Deposit Matching, with no link back
 * to the transfer (verified 2026-11-25: neither page reads intercompany_transfer).
 *
 * CASH TRANSFER ONLY (settlement_type = 'cash_only'): the invoices were already
 * paid, so there is no target invoice. Create/edit take no invoice and place no
 * collections hold; confirm posts NO AccountingPayment, touches NO invoice and
 * clears NO hold - it writes an audit row and then flips the status. The database
 * CHECK intercompany_transfer_cash_only_shape_check guarantees such a row never
 * carries an invoice or a payment and always has both bank accounts and a note.
 */

const HOLD_REASON = "funds_in_transit_intercompany";

const fmtAmount = (n) => `$${Number(n || 0).toFixed(2)}`;

// Re-export the pure entry-cap helpers so existing importers keep working.
export { AMOUNT_CAP_EPSILON, parseTransferAmount, invoiceBalanceCap, isTransferOverCap };

async function fetchOne(entity, id) {
  if (!id) return null;
  const rows = await base44.entities[entity].filter({ id });
  return rows?.[0] || null;
}

/**
 * Create a pending ICT and place a collections hold on the target invoice.
 *
 * Sets collections_hold_until = expected_by and collections_hold_reason on the
 * target invoice so the shared collections predicate suppresses it until
 * expected_by. Once that date passes the predicate stops excluding it and the
 * invoice reappears automatically (no scheduler needed).
 *
 * @returns {{ ict }}
 */
export async function createIntercompanyTransfer({
  fromLlcId, toLlcId, residentId, invoice, amount, expectedBy, reference, reason, reasonId,
  fromBankAccountId, toBankAccountId, checkGroupId, settlementType,
}) {
  // Cash transfer only: no invoice, no hold. Handled first so the invoice
  // requirement below stays exactly as it was for every other transfer.
  if (settlementType === SETTLEMENT_CASH_ONLY) {
    const problems = cashOnlyProblems({
      toLlcId, fromLlcId, fromBankAccountId, toBankAccountId, note: reason, amount, invoiceId: invoice?.id,
    });
    if (problems.length) throw new Error(problems.join(" "));

    const user = await resolveCurrentActor(base44);
    const actor = displayActor(user);
    const ict = await base44.entities.IntercompanyTransfer.create({
      from_llc_id: fromLlcId || null,
      to_llc_id: toLlcId,
      resident_id: residentId || null,
      invoice_id: null,
      amount: Number(amount),
      expected_by: expectedBy || null,
      reference: reference || null,
      reason: String(reason).trim(),
      reason_id: reasonId || null,
      from_bank_account_id: fromBankAccountId,
      to_bank_account_id: toBankAccountId,
      check_group_id: null,
      status: "pending",
      payment_method: "intercompany",
      settlement_type: SETTLEMENT_CASH_ONLY,
      created_by_email: user?.email,
    });
    await logBillingAudit({
      resident_id: residentId || null,
      entity_type: "IntercompanyTransfer",
      entity_id: ict.id,
      action: "intercompany_transfer_created",
      notes: `CASH TRANSFER ONLY ${fmtAmount(amount)} ${fromLlcId || "?"} → ${toLlcId}, ref ${reference || "—"}. No invoice, no payment, no collections hold. Note: ${String(reason).trim()}`,
      performed_by: actor,
    });
    return { ict };
  }

  if (!invoice?.id) throw new Error("A target invoice is required.");
  if (!toLlcId) throw new Error("A receiving (to) LLC is required.");

  // Entry-cap backstop (same rule as edit) — re-read the invoice fresh and block
  // over-cap / zero-or-negative amounts independent of the dialog's UI gate.
  const freshInvoice = await fetchOne("AccountingInvoice", invoice.id);
  const cap = invoiceBalanceCap(freshInvoice);
  if (cap == null) {
    throw new Error("Could not read the target invoice's balance. Reopen and try again.");
  }
  if (parseTransferAmount(amount) <= 0) {
    throw new Error("Amount must be greater than zero.");
  }
  if (isTransferOverCap(amount, freshInvoice)) {
    throw new Error(`Amount ${fmtAmount(amount)} exceeds the invoice's open balance (${fmtAmount(cap)}).`);
  }

  const user = await resolveCurrentActor(base44);
  const actor = displayActor(user);

  const ict = await base44.entities.IntercompanyTransfer.create({
    from_llc_id: fromLlcId || null,
    to_llc_id: toLlcId,
    resident_id: residentId || null,
    invoice_id: invoice.id,
    amount: Number(amount),
    expected_by: expectedBy || null,
    reference: reference || null,
    reason: reason || null,
    reason_id: reasonId || null,
    from_bank_account_id: fromBankAccountId || null,
    to_bank_account_id: toBankAccountId || null,
    // Nullable grouping key: sibling ICTs from ONE physical check share a
    // check_group_id so the payments they mint at confirm collapse into a single
    // bank-reconciliation card. Real passthrough column (intercompany_transfer is
    // not in the adapter's ENTITY_FIELD_MAP, so arbitrary columns write as-is).
    // No UI sets this yet; defaults null → today's lone-card behavior is unchanged.
    check_group_id: checkGroupId || null,
    status: "pending",
    payment_method: "intercompany",
    created_by_email: user?.email,
  });

  // Place the collections hold on the target invoice (per §3). Wrapped so the
  // ICT row still exists if this fails — the hold is recoverable.
  try {
    await base44.entities.AccountingInvoice.update(invoice.id, {
      collections_hold_until: expectedBy || null,
      collections_hold_reason: HOLD_REASON,
    });
  } catch (err) {
    console.warn("[ICT] Failed to set collections hold on invoice:", err?.message);
  }

  await logBillingAudit({
    resident_id: residentId,
    entity_type: "IntercompanyTransfer",
    entity_id: ict.id,
    action: "intercompany_transfer_created",
    notes: `${fmtAmount(amount)} ${fromLlcId || "?"} → ${toLlcId}, ref ${reference || "—"}. Invoice #${invoice.number} held from collections until ${expectedBy || "—"}.`,
    performed_by: actor,
  });

  return { ict };
}

/**
 * EDIT — amend a still-pending ICT in place. Only pending transfers are
 * editable; the resident is LOCKED (never changed here). Posts NO payment and
 * never touches invoice balance / amount_paid / status — it only re-points the
 * transfer's fields and moves the collections hold to track the new target.
 *
 *   (0) GUARD: re-read; only a pending row can be edited.
 *   (1) Update the ICT fields (not resident_id, not status).
 *   (2) Move the collections hold:
 *        - invoice changed → clear hold on OLD invoice, set hold on NEW invoice.
 *        - invoice same, expected_by changed → re-sync hold on the same invoice.
 *   (3) Audit.
 *
 * @returns {{ noop?, ok?, ict }}
 */
export async function updateIntercompanyTransfer({
  ict, fromLlcId, toLlcId, invoice, amount, expectedBy, reference, reason, reasonId, paymentMethod,
  fromBankAccountId, toBankAccountId, actor, checkGroupId, settlementType, residentId,
}) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  const toCashOnly = settlementType === SETTLEMENT_CASH_ONLY;
  // An in_transit row is NOT editable - with ONE exception: converting it to a
  // cash transfer only (the legacy rows that were started with no invoice and
  // could never be confirmed), and then ONLY its bank accounts and note may change
  // (see below). Pending rows stay editable exactly as before.
  const convertingInTransit = fresh.status === "in_transit" && toCashOnly;
  if (fresh.status !== "pending" && !convertingInTransit) {
    return { noop: true, ict: fresh };
  }

  if (toCashOnly) {
    const inTransit = fresh.status === "in_transit";
    // IN-TRANSIT CONVERSION: only the bank accounts and the note may change. The
    // money has already started at the bank, so the amount, both LLCs, the resident,
    // the expected date, the reference, the reason category and the payment method
    // are frozen: a caller that tries to change one is refused, and the update
    // below never writes them.
    if (inTransit) {
      const changed = inTransitConversionChanges(fresh, {
        amount, fromLlcId, toLlcId, residentId, expectedBy, reference, reasonId, paymentMethod,
      });
      if (changed.length) {
        throw new Error(
          "An in-transit transfer can only change its bank accounts and note when it is converted to a cash transfer only. "
          + `Not allowed to change: ${changed.join(", ")}.`
        );
      }
    }

    // Cash transfer only: no invoice, no cap, no hold. Same validation as create;
    // the database CHECK is the backstop. For an in-transit row the stored values
    // are validated (they are the ones that stay).
    const problems = cashOnlyProblems({
      toLlcId: inTransit ? fresh.to_llc_id : toLlcId,
      fromLlcId: inTransit ? fresh.from_llc_id : fromLlcId,
      fromBankAccountId, toBankAccountId, note: reason,
      amount: inTransit ? fresh.amount : amount,
      invoiceId: invoice?.id,
    });
    if (problems.length) throw new Error(problems.join(" "));

    const user = await resolveCurrentActor(base44);
    const performedBy = actor || displayActor(user);
    const wasCashOnly = isCashOnly(fresh);

    // Status, transfer_started_date and resident are intentionally untouched, so an
    // in_transit row stays in_transit and keeps its start date. check_group_id is
    // CLEARED: a cash-only row must leave its multi-invoice group (otherwise it
    // would stay in the group card and "Confirm group" would confirm it).
    const patch = inTransit
      ? {
          invoice_id: null,
          from_bank_account_id: fromBankAccountId,
          to_bank_account_id: toBankAccountId,
          reason: String(reason).trim(),
          settlement_type: SETTLEMENT_CASH_ONLY,
          check_group_id: null,
        }
      : {
          from_llc_id: fromLlcId || null,
          to_llc_id: toLlcId,
          invoice_id: null,
          amount: Number(amount),
          expected_by: expectedBy || null,
          reference: reference || null,
          reason: String(reason).trim(),
          reason_id: reasonId || null,
          from_bank_account_id: fromBankAccountId,
          to_bank_account_id: toBankAccountId,
          payment_method: paymentMethod || fresh.payment_method || "intercompany",
          settlement_type: SETTLEMENT_CASH_ONLY,
          check_group_id: null,
        };
    const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, patch);

    // Converting away from an invoice: release the hold we had placed on it so the
    // invoice is not suppressed from collections by a transfer that no longer
    // applies to it (mirrors the invoice-changed branch below).
    if (fresh.invoice_id) {
      try {
        await base44.entities.AccountingInvoice.update(fresh.invoice_id, {
          collections_hold_until: null,
          collections_hold_reason: null,
        });
      } catch (err) {
        console.warn("[ICT] Failed to clear collections hold on old invoice during cash-only conversion:", err?.message);
      }
    }

    const shownAmount = inTransit ? fresh.amount : amount;
    const shownFrom = inTransit ? fresh.from_llc_id : fromLlcId;
    const shownTo = inTransit ? fresh.to_llc_id : toLlcId;
    const shownRef = inTransit ? fresh.reference : reference;
    await logBillingAudit({
      resident_id: fresh.resident_id,
      entity_type: "IntercompanyTransfer",
      entity_id: fresh.id,
      action: "intercompany_transfer_edited",
      notes: `${wasCashOnly ? "Edited cash transfer only" : "Converted to CASH TRANSFER ONLY"} (${fresh.status}) ${fmtAmount(shownAmount)} ${shownFrom || "?"} → ${shownTo}, ref ${shownRef || "—"}.`
        + (fresh.invoice_id ? ` Invoice ${fresh.invoice_id} detached and its collections hold released.` : " No invoice.")
        + (fresh.check_group_id ? " Removed from its check group." : "")
        + ` Note: ${String(reason).trim()}`,
      performed_by: performedBy,
    });
    return { ok: true, ict: updated };
  }

  if (!invoice?.id) throw new Error("A target invoice is required.");
  if (!toLlcId) throw new Error("A receiving (to) LLC is required.");

  // Entry-cap backstop — re-read the target invoice fresh (read-only) so the cap
  // is the invoice's CURRENT open balance, independent of whatever the dialog
  // passed. Blocks over-cap and zero/negative even if the UI gate is bypassed.
  const freshInvoice = await fetchOne("AccountingInvoice", invoice.id);
  const cap = invoiceBalanceCap(freshInvoice);
  if (cap == null) {
    throw new Error("Could not read the target invoice's balance. Reopen the transfer and try again.");
  }
  if (parseTransferAmount(amount) <= 0) {
    throw new Error("Amount must be greater than zero.");
  }
  if (isTransferOverCap(amount, freshInvoice)) {
    throw new Error(`Amount ${fmtAmount(amount)} exceeds the invoice's open balance (${fmtAmount(cap)}).`);
  }

  const user = await resolveCurrentActor(base44);
  const performedBy = actor || displayActor(user);

  const invoiceChanged = fresh.invoice_id !== invoice.id;

  // Switching a pending CASH-ONLY row back to "apply to invoice": a cash-only row can
  // have no resident, but confirm mints the payment with the transfer's resident_id,
  // so the row must take the chosen invoice's resident (never leave it null). An
  // ordinary apply edit keeps the resident locked and does not write it.
  let residentIdFromInvoice = null;
  if (isCashOnly(fresh)) {
    residentIdFromInvoice = freshInvoice?.resident_id || null;
    if (!residentIdFromInvoice) {
      throw new Error("The chosen invoice has no resident, so a payment cannot be applied to it. Choose another invoice.");
    }
    if (fresh.resident_id && fresh.resident_id !== residentIdFromInvoice) {
      throw new Error("This transfer belongs to a different resident than the chosen invoice. Choose an invoice for the same resident.");
    }
  }

  // (1) Re-point the transfer. Resident and status are intentionally untouched.
  //     payment_method defaults to the existing value when not supplied.
  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    from_llc_id: fromLlcId || null,
    to_llc_id: toLlcId,
    invoice_id: invoice.id,
    amount: Number(amount),
    expected_by: expectedBy || null,
    reference: reference || null,
    reason: reason || null,
    reason_id: reasonId || null,
    from_bank_account_id: fromBankAccountId || null,
    to_bank_account_id: toBankAccountId || null,
    payment_method: paymentMethod || fresh.payment_method || "intercompany",
    // Passthrough grouping key. Only write it when the caller explicitly supplies
    // one; otherwise preserve the existing value (mirrors payment_method's
    // default-to-existing rule) so an ordinary edit can never wipe a check_group_id
    // that was set at create. No dialog passes this yet.
    check_group_id: checkGroupId !== undefined ? (checkGroupId || null) : (fresh.check_group_id ?? null),
    // Switching a pending cash-only row back to "apply to invoice": it now has an
    // invoice, which the cash_only CHECK forbids, so the type must flip with it.
    // Sent ONLY in that case, so an ordinary edit never carries the key (it keeps
    // working before the migration is applied).
    ...(isCashOnly(fresh) ? { settlement_type: SETTLEMENT_APPLY, resident_id: residentIdFromInvoice } : {}),
  });

  // (2) Move / re-sync the collections hold. Wrapped — the hold is recoverable
  //     and must never roll back the field edit.
  if (invoiceChanged) {
    // Clear the hold on the OLD invoice (mirror the cancel path).
    if (fresh.invoice_id) {
      try {
        await base44.entities.AccountingInvoice.update(fresh.invoice_id, {
          collections_hold_until: null,
          collections_hold_reason: null,
        });
      } catch (err) {
        console.warn("[ICT] Failed to clear collections hold on old invoice during edit:", err?.message);
      }
    }
    // Set the hold on the NEW invoice (mirror the create path).
    try {
      await base44.entities.AccountingInvoice.update(invoice.id, {
        collections_hold_until: expectedBy || null,
        collections_hold_reason: HOLD_REASON,
      });
    } catch (err) {
      console.warn("[ICT] Failed to set collections hold on new invoice during edit:", err?.message);
    }
  } else {
    // Same invoice — just keep collections_hold_until in sync (mirror markInTransit).
    try {
      await base44.entities.AccountingInvoice.update(invoice.id, {
        collections_hold_until: expectedBy || null,
      });
    } catch (err) {
      console.warn("[ICT] Failed to sync collections hold on edit:", err?.message);
    }
  }

  await logBillingAudit({
    resident_id: residentIdFromInvoice || fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_edited",
    notes: `${fmtAmount(amount)} ${fromLlcId || "?"} → ${toLlcId}, ref ${reference || "—"}.`
      + (invoiceChanged ? ` Invoice ${fresh.invoice_id || "—"} → ${invoice.id}.` : ` Invoice #${invoice.number || invoice.id}.`)
      + ` Expected by ${expectedBy || "—"}.`,
    performed_by: performedBy,
  });

  return { ok: true, ict: updated };
}

/**
 * MARK IN TRANSIT — the middle step. The OM has started the bank transfer and
 * records both the date she began it and a real expected-to-hit date that
 * OVERWRITES the original estimate. Posts NO payment; touches no balance.
 *
 *   (0) GUARD: re-read; only a pending row can be marked transferred.
 *   (1) Update the ICT: status → in_transit, transfer_started_date, expected_by.
 *   (2) Sync the invoice hold: collections_hold_until = newExpectedBy so
 *       collections suppression tracks the new date (reason left unchanged).
 *   (3) Audit.
 *
 * @returns {{ noop?, ok?, ict }}
 */
export async function markIntercompanyTransferInTransit({ ict, transferStartedDate, newExpectedBy, actor }) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status !== "pending") {
    return { noop: true, ict: fresh };
  }

  const user = await resolveCurrentActor(base44);
  const performedBy = actor || displayActor(user);

  // (1) Flip to in_transit and overwrite the expected date.
  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    status: "in_transit",
    transfer_started_date: transferStartedDate || null,
    expected_by: newExpectedBy || null,
  });

  // (2) Sync the invoice's collections hold to the new expected date so the
  //     shared collections predicate keeps suppressing it until then. Leave
  //     collections_hold_reason untouched. Wrapped — recoverable if it fails.
  if (fresh.invoice_id) {
    try {
      await base44.entities.AccountingInvoice.update(fresh.invoice_id, {
        collections_hold_until: newExpectedBy || null,
      });
    } catch (err) {
      console.warn("[ICT] Failed to sync collections hold on mark-in-transit:", err?.message);
    }
  }

  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_marked_in_transit",
    notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"}. Transfer started ${transferStartedDate || "—"}; expected to hit ${newExpectedBy || "—"}.`,
    performed_by: performedBy,
  });

  return { ok: true, ict: updated };
}

/**
 * CONFIRM, cash transfer only. Posts NO AccountingPayment, reads and writes NO
 * invoice, clears NO hold, syncs NO collection case.
 *
 * Order (owner decision 2026-11-25):
 *   (1) re-validate (both bank accounts + note + amount; the DB CHECK is the backstop)
 *   (2) write the AUDIT row first, in strict mode - if it fails, the error is
 *       thrown and the status is NOT flipped (the transfer stays pending/in_transit
 *       and retryable)
 *   (3) re-read, and flip to confirmed only if it is still open.
 *
 * Not transactional, by design (there is no RPC), so the double-click guarantee is
 * deliberately modest. What it IS: at most TWO audit rows, ONE confirmed state, and
 * NO payment (a cash-only confirm never creates one). What it is NOT: protection
 * against simultaneous clicks. The re-read in step (3) helps only when another
 * confirm has ALREADY finished writing `confirmed` before this one reaches it; two
 * clicks that overlap can both pass it and both write the same `confirmed` values
 * (two audit rows, two identical status writes). A click that arrives after the
 * first has finished returns alreadyConfirmed at the top of confirmIntercompanyTransfer
 * with no second audit row, and the page's own button is disabled while a confirm
 * is in flight. If the flip fails
 * AFTER the audit row was written, that row exists without a flip (the status
 * still shows pending/in_transit, which is the truth) and a retry writes a second
 * one. That is the accepted cost of audit-first.
 */
async function confirmCashOnlyTransfer(fresh) {
  if (!["pending", "in_transit"].includes(fresh.status)) {
    throw new Error(`Cannot confirm a ${fresh.status || "unknown-status"} transfer.`);
  }
  const problems = cashOnlyProblems({
    toLlcId: fresh.to_llc_id,
    fromLlcId: fresh.from_llc_id,
    fromBankAccountId: fresh.from_bank_account_id,
    toBankAccountId: fresh.to_bank_account_id,
    note: fresh.reason,
    amount: fresh.amount,
    invoiceId: fresh.invoice_id,
  });
  if (problems.length) throw new Error(`Cannot confirm: ${problems.join(" ")}`);

  const user = await resolveCurrentActor(base44);
  const actor = displayActor(user);

  // (2) Audit FIRST. strict: a failed write throws, so nothing below runs.
  await logBillingAudit({
    resident_id: fresh.resident_id || null,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_confirmed",
    notes: `CASH TRANSFER ONLY confirm: ${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"}. `
      + `No payment posted; no invoice touched. Note: ${String(fresh.reason).trim()}`,
    performed_by: actor,
    strict: true,
  });

  // (3) Re-read: skips the status write only if another confirm has ALREADY finished
  //     writing `confirmed`. It does NOT make simultaneous clicks safe (see above).
  const latest = await fetchOne("IntercompanyTransfer", fresh.id);
  if (!latest) throw new Error("Intercompany transfer not found.");
  if (latest.status === "confirmed") return { alreadyConfirmed: true, ict: latest, cashOnly: true };
  if (!["pending", "in_transit"].includes(latest.status)) {
    throw new Error(`Cannot confirm a ${latest.status || "unknown-status"} transfer.`);
  }

  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    status: "confirmed",
    confirmed_at: new Date().toISOString(),
    confirmed_by: actor,
    matched_by: "manual",
    // confirmed_payment_id stays null: there is no payment. The DB CHECK keeps a
    // cash-only row from ever carrying one.
  });
  return { ict: updated, cashOnly: true };
}

/**
 * CONFIRM — idempotent, safely ordered. The atomic core.
 *
 * Order is mandatory:
 *   (0) GUARD: re-read; if already confirmed (or a payment is linked), no-op.
 *   (1) Create ONE held AccountingPayment (invoice_id null).
 *   (2) Apply it via applyPaymentsToInvoice() (the canonical helper).
 *   (3) Clear the invoice's collections hold fields.
 *   (4) Audit: ICT-confirmed row + the standard payment_posted row.
 *   (5) LAST: flip the ICT to confirmed and stamp confirmed_payment_id.
 *
 * @returns {{ alreadyConfirmed?, ict, payment?, applyResult? }}
 */
export async function confirmIntercompanyTransfer({ ict }) {
  // (0) GUARD — re-read fresh so double-clicks / retries can't pay twice.
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status === "confirmed" || fresh.confirmed_payment_id) {
    return { alreadyConfirmed: true, ict: fresh };
  }

  // CASH TRANSFER ONLY: no invoice, no payment. Never reaches the invoice code
  // below, so it also works on an in_transit row whose invoice_id is null.
  if (isCashOnly(fresh)) return confirmCashOnlyTransfer(fresh);

  const user = await resolveCurrentActor(base44);
  const actor = displayActor(user);
  const today = format(new Date(), "yyyy-MM-dd");

  // A transfer with no invoice that is not cash-only is a legacy row (created
  // before cash-only existed). Say what to do instead of "not found".
  if (!fresh.invoice_id) {
    throw new Error(
      "This transfer has no target invoice, so there is nothing to apply a payment to. "
      + "Edit it and choose \"Cash transfer only\" (if the invoices were already paid), or cancel it."
    );
  }

  // The target invoice is the source of truth for facility / customer / payer.
  const invoice = await fetchOne("AccountingInvoice", fresh.invoice_id);
  if (!invoice) throw new Error("Target invoice not found.");

  // BALANCE-DRIFT GUARD — hard block. The invoice's balance can change between
  // ICT creation and confirm (a payment posted, a write-off, etc.). Re-check the
  // amount against the invoice's CURRENT open balance BEFORE any write. Same cap
  // rule as create/edit; no clamp, no auto-split. Must precede payment creation,
  // audit rows, and the ICT status flip so a blocked confirm leaves everything
  // untouched (still pending / retryable). An exact-balance confirm passes
  // (isTransferOverCap allows equality within epsilon).
  const cap = invoiceBalanceCap(invoice);
  if (cap == null) {
    throw new Error(`Cannot confirm: unable to read the current balance of invoice #${invoice.number}.`);
  }
  if (isTransferOverCap(fresh.amount, invoice)) {
    throw new Error(
      `Cannot confirm: invoice #${invoice.number} balance is now $${cap.toFixed(2)} but this transfer is $${Number(fresh.amount).toFixed(2)}. `
      + "The invoice balance changed after this transfer was created. Edit the transfer amount or review the invoice's payments before confirming."
    );
  }

  // (1) Create ONE held payment (unapplied — invoice_id null). If this fails the
  // invoice balance is untouched and still correct (recoverable held funds).
  const heldPayment = await base44.entities.AccountingPayment.create({
    invoice_id: null,
    resident_id: fresh.resident_id,
    llc_id: fresh.to_llc_id,
    facility_id: invoice.facility_id,
    customer_id: invoice.customer_id,
    payer_alias_id: invoice.payer_alias_id,
    amount: Number(fresh.amount),
    payment_date: today,
    method: "intercompany",
    reference_number: fresh.reference || undefined,
    // Carry the transfer's grouping key onto the payment (mirrors the
    // check-posting convention: check_group_id || undefined). Sibling ICTs from
    // one physical check share a check_group_id, so their confirmed payments
    // collapse into a single bank-reconciliation card. Null/absent → lone card,
    // exactly as today. `fresh` is a full-row select("*"), so this is populated.
    check_group_id: fresh.check_group_id || undefined,
    status: "completed",
    posted_by_email: user?.email,
    notes: `Intercompany transfer ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}${fresh.reference ? ` (Ref: ${fresh.reference})` : ""}.`,
  });

  // (2) Apply via the canonical helper — it owns balance / amount_paid / status.
  const applyResult = await applyPaymentsToInvoice({
    base44,
    invoice,
    payments: [heldPayment],
    user,
    residentId: fresh.resident_id,
  });

  // (3) Clear the invoice's collections hold — funds have landed.
  await base44.entities.AccountingInvoice.update(invoice.id, {
    collections_hold_until: null,
    collections_hold_reason: null,
  });

  // (4) Audit — ICT-specific row + the standard payment_posted row the other
  //     payment dialogs write.
  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_confirmed",
    notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"}`,
    performed_by: actor,
  });
  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "Payment",
    entity_id: heldPayment.id,
    action: "payment_posted",
    notes: `Payment of ${fmtAmount(fresh.amount)} via intercompany${fresh.reference ? ` (Ref: ${fresh.reference})` : ""} applied to invoice #${invoice.number}. New balance: ${fmtAmount(applyResult.newBalance)}.`,
    performed_by: actor,
  });

  // (5) LAST — flip the ICT to confirmed. Stamped after the money has moved so a
  //     failure before here leaves the ICT pending (retryable), not falsely done.
  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    status: "confirmed",
    confirmed_payment_id: heldPayment.id,
    confirmed_at: new Date().toISOString(),
    confirmed_by: actor,
    matched_by: "manual",
  });

  // Refresh the denormalized CollectionCase.balance_due (same as the payment
  // dialogs). Wrapped: a sync failure never rolls back the confirm.
  try {
    await syncCollectionBalanceFromInvoices(fresh.resident_id);
  } catch (err) {
    console.warn("[ICT] collection balance sync failed:", err?.message);
  }

  // Reminder: NO bank transaction / category-900 allocation is created here.
  // The two real bank rows are coded to category 900 later at bank-import time.

  return { ict: updated, payment: heldPayment, applyResult };
}

/**
 * CANCEL — abandon a pending or in-transit transfer. Clears the invoice hold
 * (so it reappears in collections immediately); creates NO payment.
 *
 * @returns {{ noop?, ict }}
 */
export async function cancelIntercompanyTransfer({ ict, cancelReason }) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (!["pending", "in_transit"].includes(fresh.status)) {
    return { noop: true, ict: fresh };
  }

  const user = await resolveCurrentActor(base44);
  const actor = displayActor(user);

  // Clear the invoice hold so the invoice re-enters collections right away.
  if (fresh.invoice_id) {
    try {
      await base44.entities.AccountingInvoice.update(fresh.invoice_id, {
        collections_hold_until: null,
        collections_hold_reason: null,
      });
    } catch (err) {
      console.warn("[ICT] Failed to clear collections hold on cancel:", err?.message);
    }
  }

  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    status: "canceled",
    canceled_at: new Date().toISOString(),
    cancel_reason: cancelReason || undefined,
  });

  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_canceled",
    notes: `Canceled ${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}${cancelReason ? ` — ${cancelReason}` : ""}`,
    performed_by: actor,
  });

  return { ict: updated };
}
