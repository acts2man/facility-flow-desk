import { splitProblem, partReference } from "@/lib/intercompanyTransferList";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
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
 * allocations. The two real bank rows (the sending LLC's outflow and the
 * receiving LLC's inflow) are coded to category 900 LATER, at bank-import time.
 * That step lives in the bank-import / reconciliation flow, not here.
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
  fromBankAccountId, toBankAccountId, checkGroupId,
}) {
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
  fromBankAccountId, toBankAccountId, actor, checkGroupId,
}) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status !== "pending") {
    return { noop: true, ict: fresh };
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
    resident_id: fresh.resident_id,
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
 * SPLIT + MARK IN TRANSIT — the money goes out in several bank transfers (a bank
 * caps one transfer per day). The pending transfer keeps the first deposit's
 * amount; each other deposit becomes its own transfer row with the same companies,
 * accounts, resident, invoice and reason. Every row is then marked in transit with
 * its own expected date, so each gets its own "Confirm arrived" task and is
 * confirmed on its own. The amounts must add up to the original, so the total
 * moving between the companies does not change. No payment is posted here.
 */
export async function splitAndMarkIntercompanyTransferInTransit({ ict, transferStartedDate, parts }) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status !== "pending") return { noop: true, ict: fresh };
  const problem = splitProblem(fresh.amount, parts);
  if (problem) throw new Error(problem);

  const user = await resolveCurrentActor(base44);
  const performedBy = displayActor(user);
  const n = parts.length;

  const first = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    amount: Number(parts[0].amount),
    reference: partReference(fresh.reference, 1, n),
  });
  const rows = [first];
  for (let i = 1; i < n; i += 1) {
    const row = await base44.entities.IntercompanyTransfer.create({
      from_llc_id: fresh.from_llc_id || null,
      to_llc_id: fresh.to_llc_id,
      resident_id: fresh.resident_id || null,
      invoice_id: fresh.invoice_id || null,
      amount: Number(parts[i].amount),
      expected_by: parts[i].expected || null,
      reference: partReference(fresh.reference, i + 1, n),
      reason: fresh.reason || null,
      reason_id: fresh.reason_id || null,
      from_bank_account_id: fresh.from_bank_account_id || null,
      to_bank_account_id: fresh.to_bank_account_id || null,
      check_deposit_id: fresh.check_deposit_id || null,
      // The MasterCare deposit it came from (migration 20270103203100); only sent when set, so a split still works
      // before that column exists.
      ...(fresh.bank_transaction_id ? { bank_transaction_id: fresh.bank_transaction_id } : {}),
      status: "pending",
      payment_method: fresh.payment_method || "intercompany",
      created_by_email: fresh.created_by_email || user?.email || null,
    });
    rows.push(row);
  }

  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_split",
    notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id} split into ${n} deposits: `
      + parts.map(p => `${fmtAmount(p.amount)} due ${p.expected}`).join(", ") + ".",
    performed_by: performedBy,
  });

  for (let i = 0; i < n; i += 1) {
    await markIntercompanyTransferInTransit({
      ict: rows[i],
      transferStartedDate,
      newExpectedBy: parts[i].expected,
      actor: performedBy,
    });
  }
  return { ok: true, count: n };
}

/**
 * BACK TO PENDING — undo "Transfer" (mark in transit) when the money was not
 * actually sent at the bank yet. in_transit -> pending, started date cleared;
 * the expected date is kept. Database triggers cancel the "Confirm arrived"
 * task and reopen the send task. No money record changes.
 */
export async function moveIntercompanyTransferBackToPending({ ict, actor }) {
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status !== "in_transit" || fresh.confirmed_payment_id) {
    return { noop: true, ict: fresh };
  }

  const user = await resolveCurrentActor(base44);
  const performedBy = actor || displayActor(user);

  const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
    status: "pending",
    transfer_started_date: null,
  });

  await logBillingAudit({
    resident_id: fresh.resident_id,
    entity_type: "IntercompanyTransfer",
    entity_id: fresh.id,
    action: "intercompany_transfer_back_to_pending",
    notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"}. Moved back to pending (was started ${fresh.transfer_started_date || "—"}).`,
    performed_by: performedBy,
  });

  return { ok: true, ict: updated };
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
export async function confirmIntercompanyTransfer({ ict, cashOnlyAlreadyPaid = false }) {
  // (0) GUARD — re-read fresh so double-clicks / retries can't pay twice.
  const fresh = await fetchOne("IntercompanyTransfer", ict?.id);
  if (!fresh) throw new Error("Intercompany transfer not found.");
  if (fresh.status === "confirmed" || fresh.confirmed_payment_id) {
    return { alreadyConfirmed: true, ict: fresh };
  }

  const user = await resolveCurrentActor(base44);
  const actor = displayActor(user);
  const today = format(new Date(), "yyyy-MM-dd");

  // NO INVOICE — a cash-only transfer (for example a check deposited into the
  // wrong company's bank account, drafted by the Check Deposits queue). Nothing
  // to pay: audit, then flip to confirmed. No payment row, no invoice write.
  if (!fresh.invoice_id) {
    await logBillingAudit({
      resident_id: fresh.resident_id,
      entity_type: "IntercompanyTransfer",
      entity_id: fresh.id,
      action: "intercompany_transfer_confirmed",
      notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"} (cash transfer only, no invoice, no payment posted)`,
      performed_by: actor,
    });
    const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
      status: "confirmed",
      confirmed_at: new Date().toISOString(),
      confirmed_by: actor,
      matched_by: "manual",
    });
    return { ict: updated, cashOnly: true };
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

  // INVOICE ALREADY PAID — the payment that paid it was recorded earlier (for
  // example a check posted to the right company's invoice but deposited into
  // another company's bank). This transfer only moves that cash, so posting a
  // payment would count the money twice. Only on an explicit ask from the
  // screen, and only while the invoice owes nothing: audit, then confirm with
  // no payment and no invoice write (same as the no-invoice path above).
  if (cashOnlyAlreadyPaid) {
    if (cap > AMOUNT_CAP_EPSILON) {
      throw new Error(
        `Cannot record as cash only: invoice #${invoice.number} still owes $${cap.toFixed(2)}. Confirm it normally so the payment is applied.`
      );
    }
    await logBillingAudit({
      resident_id: fresh.resident_id,
      entity_type: "IntercompanyTransfer",
      entity_id: fresh.id,
      action: "intercompany_transfer_confirmed",
      notes: `${fmtAmount(fresh.amount)} ${fresh.from_llc_id || "?"} → ${fresh.to_llc_id}, ref ${fresh.reference || "—"} `
        + `(invoice #${invoice.number} was already paid in full, so this records the cash arriving only; no payment posted)`,
      performed_by: actor,
    });
    const updated = await base44.entities.IntercompanyTransfer.update(fresh.id, {
      status: "confirmed",
      confirmed_at: new Date().toISOString(),
      confirmed_by: actor,
      matched_by: "manual",
    });
    return { ict: updated, cashOnly: true, alreadyPaidInvoice: invoice.number };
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

/**
 * Mark (or un-mark) a PENDING transfer as waiting for the receiving account to be added to the bank's payee
 * list. Marking it gives accounting one send task due 3 business days later; any open send task for the
 * transfer is replaced, so only one person is asked to send the money. Runs in the database
 * (intercompany_transfer_set_payee_wait) so the flag and the task change together.
 */
export async function setIntercompanyPayeeWait({ ict, waiting = true }) {
  const { data, error } = await supabase.rpc("intercompany_transfer_set_payee_wait", {
    p_id: ict.id,
    p_waiting: waiting,
  });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(data?.error || "Could not change the transfer.");
  return data;
}
