import React, { useState, useEffect, useRef, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { uploadPaymentProofs } from "@/lib/supabaseStorageClient";
import { paymentAttachmentLabel } from "@/lib/paymentAttachmentLabel";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { CASHED_BY_OPTIONS, cashCustodyFromChoice, cashDispositionLabel, deriveCashedByChoice } from "@/lib/cashNotDeposited";
import { createEnvelopePickupTasks, shouldCreatePickupTasks, writeThenPickup } from "@/lib/cashEnvelopePickup";
import PaymentAllocationEditor from "@/components/billing/PaymentAllocationEditor";
import { Loader2, Pencil, AlertCircle, Paperclip, X, FileText, Wallet } from "lucide-react";

// Attachment thumbnails treat these extensions as displayable images; anything
// else (pdf, etc.) shows a generic file icon.
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)(\?|$)/i;

// Method options mirror PostPaymentDialog so the editable set matches what can
// be posted.
const METHOD_OPTIONS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / Bank Transfer" },
  { value: "wire", label: "Wire Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "cash_check_undeposited", label: "Cash/Check — Undeposited" },
  { value: "other", label: "Other" },
];

const AMOUNT_EPS = 0.005; // cent tolerance for "did the amount change?"

/**
 * EditPaymentDialog — payment editing.
 *
 *  - Non-amount fields (payment_date, reference_number, method, notes) are edited
 *    with a plain AccountingPayment.update() — they touch no balance.
 *  - AMOUNT is money-touching (Slice 2, sub-slice 1). It is NEVER raw-updated;
 *    it is routed through the atomic edit_payment_amount RPC, which voids the old
 *    row, reposts a new one, and recomputes the invoice balance FROM SUM inside
 *    one transaction. After a successful amount edit the caller re-syncs
 *    CollectionCase balances (the same non-atomic pattern every posting path uses).
 *
 * Amount editing is only available for a payment APPLIED to an invoice and NOT
 * matched to a reconciled bank deposit; the RPC enforces both and its refusal
 * message is surfaced as a toast.
 *
 * Props:
 *   open, onOpenChange
 *   payment    — the AccountingPayment row being edited (required)
 *   residentId — for the audit log + collections re-sync
 */
export default function EditPaymentDialog({ open, onOpenChange, payment, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [method, setMethod] = useState("");
  const [notes, setNotes] = useState("");
  const [amountReason, setAmountReason] = useState("");

  // "Cash — not deposited" retroactive tagging. Setting these NEVER touches the
  // amount, method, invoice application, or balances — it only writes the three
  // cash_* fields and prepends the notes stamp.
  const [cashNotDeposited, setCashNotDeposited] = useState(false);
  const [cashedByChoice, setCashedByChoice] = useState("");
  const [cashedByOther, setCashedByOther] = useState("");

  // Allocation (who the cash is SPLIT to — distinct from who took custody of
  // it). The rows are normally written by the apply_cash_allocation trigger;
  // this state only matters when the user edits them, in which case we persist
  // the whole split as source='manual' on save. `valid` blocks the save when
  // the split doesn't total the payment amount.
  const [alloc, setAlloc] = useState({ rows: [], dirty: false, valid: true, manual: false });
  const handleAllocChange = useCallback((next) => setAlloc(next), []);

  // Attachments / check images. `existingUrls` are the already-uploaded public
  // URLs from payment.attachment_urls (removable); `newFiles` are freshly picked
  // Files pending upload on Save. Both are reflected in the UI immediately.
  const [existingUrls, setExistingUrls] = useState([]);
  const [newFiles, setNewFiles] = useState([]);
  const fileInputRef = useRef(null);

  // Keep the latest newFiles reachable from the unmount cleanup so we can revoke
  // object-URL previews without re-running the effect on every add/remove.
  const newFilesRef = useRef(newFiles);
  newFilesRef.current = newFiles;
  useEffect(() => () => {
    newFilesRef.current.forEach(f => f.preview && URL.revokeObjectURL(f.preview));
  }, []);

  // Held cash-on-account (no invoice) can't have its amount edited in this
  // sub-slice — the RPC refuses it, so disable the field up front.
  const amountEditable = !!payment?.invoice_id;
  const originalAmount = payment?.amount ?? 0;
  const parsedAmount = parseFloat(amount);
  const amountChanged =
    amountEditable &&
    !isNaN(parsedAmount) &&
    Math.abs(parsedAmount - (originalAmount || 0)) > AMOUNT_EPS;

  // ── Cash — not deposited (retroactive tagging) ──────────────────────────────
  const { cashTakenBy, cashDisposition } = cashCustodyFromChoice(cashNotDeposited, cashedByChoice, cashedByOther);
  const cashSelectionValid =
    !cashNotDeposited ||
    (!!cashedByChoice &&
      (cashedByChoice !== "other" || cashedByOther.trim().length > 0) &&
      !!cashTakenBy);
  // Did the cash tag change vs what's stored?
  const cashFieldsChanged =
    !!cashNotDeposited !== !!payment?.cash_not_deposited ||
    (cashNotDeposited && ((cashTakenBy || "") !== (payment?.cash_taken_by || "") ||
      (cashDisposition || "") !== (payment?.cash_disposition || "")));

  // The amount the split has to add up to: the edited value once it parses,
  // otherwise the payment as posted.
  const allocAmount = !isNaN(parsedAmount) && parsedAmount > 0 ? parsedAmount : Number(originalAmount || 0);
  // Block save on an unbalanced split (only when the tag is actually on).
  const allocValid = !cashNotDeposited || alloc.valid;

  // Reset the form to the payment's current values each time it opens.
  useEffect(() => {
    if (open && payment) {
      setAmount(payment.amount != null ? String(payment.amount) : "");
      setPaymentDate(payment.payment_date || "");
      setReferenceNumber(payment.reference_number || "");
      setMethod(payment.method || "");
      setNotes(payment.notes || "");
      setAmountReason("");
      setCashNotDeposited(!!payment.cash_not_deposited);
      setAlloc({ rows: [], dirty: false, valid: true, manual: false });
      {
        const { choice, other } = deriveCashedByChoice(payment);
        setCashedByChoice(choice);
        setCashedByOther(other);
      }
      setExistingUrls(Array.isArray(payment.attachment_urls) ? payment.attachment_urls : []);
      // Revoke any lingering previews before clearing the pending list.
      setNewFiles(prev => {
        prev.forEach(f => f.preview && URL.revokeObjectURL(f.preview));
        return [];
      });
    }
  }, [open, payment]);

  // ── Attachment handlers (reflected in the modal immediately) ────────────────
  const addFiles = (files) => {
    const list = Array.from(files || []);
    if (!list.length) return;
    setNewFiles(prev => [
      ...prev,
      ...list.map(file => ({
        file,
        preview: file.type?.startsWith("image/") ? URL.createObjectURL(file) : null,
      })),
    ]);
  };
  const removeNewFile = (idx) => {
    setNewFiles(prev => {
      const next = [...prev];
      if (next[idx]?.preview) URL.revokeObjectURL(next[idx].preview);
      next.splice(idx, 1);
      return next;
    });
  };
  const removeExistingUrl = (idx) => {
    setExistingUrls(prev => prev.filter((_, i) => i !== idx));
  };

  // Envelope pickup tasks: raised only when this save moves the payment INTO
  // "cash not deposited + envelope" from anything else (the stored `payment`
  // is the before-value), and only after every payment write has succeeded.
  const pickupAfterEdit = async (res) => {
    const after = { cash_not_deposited: cashNotDeposited, cash_taken_by: cashTakenBy };
    if (!shouldCreatePickupTasks(payment, after)) return;
    const user = await resolveCurrentActor(base44);
    await createEnvelopePickupTasks(base44, {
      checkGroupId: payment.check_group_id || null,
      paymentId: res?.newPaymentId || payment.id,
      actor: user,
      edited: true,
    });
  };

  const editMutation = useMutation({
    mutationFn: () => writeThenPickup(async () => {
      if (!method) throw new Error("Please select a payment method");
      if (!paymentDate) throw new Error("Payment date is required");
      if (amountChanged && (isNaN(parsedAmount) || parsedAmount <= 0)) {
        throw new Error("Amount must be greater than $0");
      }
      if (cashNotDeposited && !cashSelectionValid) {
        throw new Error("Choose who took the cash (and enter a name for “Other”).");
      }
      if (cashNotDeposited && !alloc.valid) {
        throw new Error("The allocation must total the payment amount, with each recipient listed once.");
      }

      const user = await resolveCurrentActor(base44);

      // Cash-not-deposited stamp. Resolve the home name for the stamp (best
      // effort — falls back to the facility id). Prepend once (idempotent).
      let finalNotes = notes || "";
      if (cashNotDeposited && !/CASH NOT DEPOSITED/i.test(finalNotes)) {
        let facLabel = payment.facility_id || "—";
        try {
          if (payment.facility_id) {
            const facs = await base44.entities.Facility.filter({ id: payment.facility_id });
            facLabel = formatFacilityDisplayName(facs?.[0]?.name || "") || payment.facility_id || "—";
          }
        } catch (facErr) {
          console.warn("[EditPaymentDialog] facility lookup for cash stamp failed:", facErr?.message);
        }
        const dispLabel = cashDisposition === "owner_draw" ? "owner draw" : "1099";
        const stampDate = paymentDate || payment.payment_date || "";
        const stamp = `CASH NOT DEPOSITED — cashed by ${cashTakenBy || "unknown"} — ${dispLabel} — Home ${facLabel} — ${stampDate}`;
        finalNotes = finalNotes ? `${stamp} — ${finalNotes}` : stamp;
      }

      const nonAmountChanged =
        (payment.payment_date || "") !== paymentDate ||
        (payment.reference_number || "") !== (referenceNumber || "") ||
        (payment.method || "") !== method ||
        (payment.notes || "") !== (finalNotes || "");

      // Upload any freshly picked files first, then compose the final URL array
      // (surviving existing URLs + newly uploaded). Uses the SAME payment-proof
      // helper the Post Payment flow uses — bucket `billing-documents`, path
      // `payment-proofs/{payment_id}/...`.
      let uploadedUrls = [];
      if (newFiles.length > 0) {
        uploadedUrls = await uploadPaymentProofs(newFiles.map(f => f.file), payment.id);
      }
      const finalUrls = [...existingUrls, ...uploadedUrls];
      const originalUrls = Array.isArray(payment.attachment_urls) ? payment.attachment_urls : [];
      const attachmentsChanged =
        finalUrls.length !== originalUrls.length ||
        finalUrls.some((u, i) => u !== originalUrls[i]);

      // Cash-not-deposited tag fields. Only written when the tag is on or was
      // just changed, so an ordinary edit never touches these columns.
      const cashUpdate = {
        cash_not_deposited: cashNotDeposited,
        cash_taken_by: cashNotDeposited ? (cashTakenBy || null) : null,
        cash_disposition: cashNotDeposited ? (cashDisposition || null) : null,
      };
      const writeCash = cashNotDeposited || cashFieldsChanged;

      // Allocation persistence. The DATABASE owns the automatic split — the
      // accounting_payment trigger calls apply_cash_allocation() and writes
      // source='auto' rows. We only write when the user hand-edited the split,
      // and then we replace the whole set with source='manual' rows, which is
      // exactly what makes apply_cash_allocation() stop recomputing this
      // payment. Un-tagging clears everything: a payment that isn't
      // cash-not-deposited has no split to keep (the trigger drops the auto
      // rows on its own, but manual rows would otherwise linger).
      const replaceAllocation = async (targetPaymentId, rows) => {
        const existing = await base44.entities.PaymentAllocation
          .filter({ payment_id: targetPaymentId }, "created_at", 200) || [];
        for (const row of existing) {
          await base44.entities.PaymentAllocation.delete(row.id);
        }
        const clean = (rows || [])
          .filter(r => (r.recipient_name || "").trim())
          .map(r => ({
            payment_id: targetPaymentId,
            recipient_name: r.recipient_name.trim(),
            recipient_staff_id: r.recipient_staff_id || null,
            amount: Number(r.amount) || 0,
            pct: r.pct == null || r.pct === "" ? null : Number(r.pct),
            payout_type: r.payout_type,
            payout_class: r.payout_class,
            source: "manual",
            rule_id: r.rule_id || null,
          }));
        if (clean.length) await base44.entities.PaymentAllocation.bulkCreate(clean);
      };
      const syncAllocation = async (targetPaymentId) => {
        if (cashNotDeposited && alloc.dirty) {
          await replaceAllocation(targetPaymentId, alloc.rows);
        } else if (!cashNotDeposited && payment.cash_not_deposited) {
          await replaceAllocation(targetPaymentId, []);
        }
      };

      // 1. Non-amount / attachment / cash-tag fields → plain update of the safe
      //    fields. This NEVER changes amount, invoice application, or balances.
      //    When the amount is ALSO changing, do this FIRST so the RPC copies the
      //    fresh method/reference/date/notes into the new (reposted) row before
      //    it voids the old one.
      if (nonAmountChanged || attachmentsChanged || cashFieldsChanged) {
        await base44.entities.AccountingPayment.update(payment.id, {
          payment_date: paymentDate,
          reference_number: referenceNumber || null,
          method,
          notes: finalNotes || null,
          attachment_urls: finalUrls,
          ...(writeCash ? cashUpdate : {}),
        });
      }

      // 2. Amount change → atomic VOID + REPOST via the server RPC. Never a raw
      //    update. Business refusals come back as { ok:false, error } inside data.
      if (amountChanged) {
        const res = await base44.functions.invoke("editPaymentAmount", {
          payment_id: payment.id,
          new_amount: parsedAmount,
          reason: amountReason || null,
        });
        if (!res?.data?.ok) {
          throw new Error(res?.data?.error || "Amount edit failed.");
        }

        // The RPC voids the old row and reposts a NEW one (res.data.payment_id).
        // The step-1 update wrote attachments onto the now-voided row, so mirror
        // the final attachment list onto the reposted row too — this guarantees
        // the surviving payment reflects the user's attachment edits regardless
        // of whether the RPC copies attachment_urls forward. Non-fatal.
        if (res.data.payment_id && res.data.payment_id !== payment.id) {
          try {
            await base44.entities.AccountingPayment.update(res.data.payment_id, {
              attachment_urls: finalUrls,
              ...(writeCash ? cashUpdate : {}),
            });
          } catch (attErr) {
            console.warn("[EditPaymentDialog] carrying attachments to reposted row failed:", attErr?.message);
          }
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Payment",
          entity_id: res.data.payment_id,
          action: "payment_amount_edited",
          notes: `Payment amount edited $${Number(res.data.old_amount).toFixed(2)} → $${Number(res.data.new_amount).toFixed(2)} on invoice #${res.data.invoice_number}. New balance: $${Number(res.data.new_balance).toFixed(2)} (${res.data.new_status}).${amountReason ? ` Reason: ${amountReason}` : ""}`,
          performed_by: displayActor(user),
        });

        // The amount edit reposted the payment under a NEW id, and the trigger
        // has already written a fresh AUTO split against the new amount. A
        // hand-edited split has to be re-applied to that new row, or the manual
        // numbers would be silently replaced by the automatic ones.
        await syncAllocation(res.data.payment_id || payment.id);

        // Re-sync CollectionCase.balance_due from the now-correct invoice
        // balances. Wrapped — a sync failure never undoes the committed edit.
        try {
          await syncCollectionBalanceFromInvoices(residentId);
        } catch (syncErr) {
          console.warn("[EditPaymentDialog] collection balance sync failed:", syncErr?.message);
        }
        return { amountChanged: true, newPaymentId: res.data.payment_id || payment.id };
      }

      // 3. Allocation — same row id on a non-amount edit, so write it here.
      await syncAllocation(payment.id);

      // 4. Non-amount-only edit → audit the field changes (display-only).
      if (nonAmountChanged || cashFieldsChanged) {
        const changes = {};
        if ((payment.payment_date || "") !== paymentDate) changes.payment_date = { before: payment.payment_date || null, after: paymentDate };
        if ((payment.reference_number || "") !== (referenceNumber || "")) changes.reference_number = { before: payment.reference_number || null, after: referenceNumber || null };
        if ((payment.method || "") !== method) changes.method = { before: payment.method || null, after: method };
        if ((payment.notes || "") !== (finalNotes || "")) changes.notes = { before: payment.notes || null, after: finalNotes || null };
        if (cashFieldsChanged) {
          changes.cash_not_deposited = { before: !!payment.cash_not_deposited, after: !!cashNotDeposited };
          if (cashNotDeposited) {
            changes.cash_taken_by = { before: payment.cash_taken_by || null, after: cashTakenBy || null };
            changes.cash_disposition = { before: payment.cash_disposition || null, after: cashDisposition || null };
          }
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Payment",
          entity_id: payment.id,
          action: "payment_edited",
          notes: cashFieldsChanged
            ? `Payment of $${(payment.amount || 0).toFixed(2)} ${cashNotDeposited ? `tagged CASH NOT DEPOSITED (cashed by ${cashTakenBy || "unknown"} — ${cashDispositionLabel(cashDisposition)})` : "un-tagged as cash-not-deposited"}.`
            : `Payment of $${(payment.amount || 0).toFixed(2)} edited (non-amount fields).`,
          field_changes: Object.keys(changes).length ? changes : undefined,
          performed_by: displayActor(user),
        });
      }
      // The row id is unchanged on a non-amount edit, so hand the exact saved
      // values back to onSuccess for an in-place cache patch (see below).
      return {
        amountChanged: false,
        saved: {
          attachment_urls: finalUrls,
          payment_date: paymentDate,
          reference_number: referenceNumber || null,
          method,
          notes: finalNotes || null,
          ...(writeCash ? {
            cash_not_deposited: cashNotDeposited,
            cash_taken_by: cashNotDeposited ? (cashTakenBy || null) : null,
            cash_disposition: cashNotDeposited ? (cashDisposition || null) : null,
          } : {}),
        },
      };
    }, pickupAfterEdit),
    onSuccess: ({ amountChanged: didAmount, saved, pickupWarning } = {}) => {
      // The split changes on almost any of these paths (trigger-written or
      // hand-written), so always refetch it.
      qc.invalidateQueries({ queryKey: ["payment-allocations"] });
      qc.invalidateQueries({ queryKey: ["cash-not-deposited-allocations"] });
      if (didAmount) {
        // Amount edit VOIDS the old row and reposts a NEW one (new id), so an
        // in-place patch can't express it — refetch to pick up the reposted row
        // and the recomputed balances.
        qc.invalidateQueries({ queryKey: ["accounting-payments"] });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
        qc.invalidateQueries({ queryKey: ["collection-cases"] });
      } else if (saved && residentId) {
        // Non-amount edit keeps the SAME row id. Patch that row in the payments
        // cache with the exact saved values so the Payments-tab list reflects
        // the change immediately — the attachment chip appears (or disappears
        // when all images are removed), and edited date/method/reference/notes
        // update too. We deliberately do NOT force an immediate refetch here:
        // Base44 reads can be briefly behind a just-committed write, and a
        // refetch that returned the pre-write row would clobber this patch. The
        // patched values are authoritative (we just wrote them); mark the query
        // stale so the next natural refetch reconciles without a flicker.
        qc.setQueryData(
          ["accounting-payments", "by-resident", residentId],
          (old) => (Array.isArray(old)
            ? old.map((p) => (p.id === payment.id ? { ...p, ...saved } : p))
            : old),
        );
        qc.invalidateQueries({ queryKey: ["accounting-payments"], refetchType: "none" });
      }
      toast({ title: didAmount ? "Payment amount updated" : "Payment updated" });
      if (pickupWarning) {
        toast({ title: "Envelope pickup task not created", description: pickupWarning, variant: "destructive" });
      }
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error updating payment", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Widen when the allocation table is showing — it needs the columns. */}
      <DialogContent className={cashNotDeposited ? "max-w-2xl" : "max-w-md"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="w-4 h-4 text-emerald-600" />
            Edit Payment
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Amount */}
          <div>
            <Label>Payment Amount *</Label>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="text-sm text-muted-foreground">$</span>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                disabled={!amountEditable}
                className={`flex-1 ${!amountEditable ? "bg-muted/50 cursor-not-allowed" : ""}`}
              />
            </div>
            {!amountEditable ? (
              <p className="text-xs text-muted-foreground mt-1">
                Amount editing isn’t available for unapplied / cash-on-account payments yet.
              </p>
            ) : amountChanged && (
              <div className="flex gap-2 mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-md">
                <AlertCircle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-amber-800">
                  Changing the amount voids this payment and reposts it at ${parsedAmount.toFixed(2)} (was ${Number(originalAmount).toFixed(2)}), then recomputes the invoice balance. Bank-matched payments are refused — un-reconcile the deposit first.
                </p>
              </div>
            )}
          </div>

          {/* Reason — only relevant when the amount is actually changing. */}
          {amountChanged && (
            <div>
              <Label>Reason for amount change (optional)</Label>
              <Input
                value={amountReason}
                onChange={e => setAmountReason(e.target.value)}
                placeholder="e.g. keyed wrong amount, partial NSF..."
                className="mt-1.5"
              />
            </div>
          )}

          {/* Payment Date */}
          <div>
            <Label>Payment Date *</Label>
            <Input
              type="date"
              value={paymentDate}
              onChange={e => setPaymentDate(e.target.value)}
              className="mt-1.5"
            />
          </div>

          {/* Method */}
          <div>
            <Label>Payment Method *</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger className="mt-1.5">
                <SelectValue placeholder="Select method..." />
              </SelectTrigger>
              <SelectContent>
                {METHOD_OPTIONS.map(m => (
                  <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Reference Number */}
          <div>
            <Label>Reference / Check Number</Label>
            <Input
              value={referenceNumber}
              onChange={e => setReferenceNumber(e.target.value)}
              placeholder="e.g. Check #1042, ACH trace 123456..."
              className="mt-1.5"
            />
          </div>

          {/* Notes */}
          <div>
            <Label>Notes</Label>
            <Textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Optional notes..."
              className="mt-1.5 h-20"
            />
          </div>

          {/* Cash — not deposited (retroactive tagging). Sets only the cash_*
              fields + a notes stamp; never touches amount / balances. */}
          <div className={`rounded-lg border p-3 ${cashNotDeposited ? "border-rose-300 bg-rose-50/50" : "border-slate-200 bg-slate-50/40"}`}>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <Checkbox
                checked={cashNotDeposited}
                onCheckedChange={(v) => {
                  setCashNotDeposited(!!v);
                  if (!v) { setCashedByChoice(""); setCashedByOther(""); }
                }}
                className="mt-0.5"
              />
              <span className="text-sm">
                <span className="font-medium flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-rose-600" />
                  Cash — not deposited
                </span>
                <span className="text-xs text-muted-foreground">
                  Tag this already-posted payment as cashed &amp; kept. Excludes it from deposit matching and tracks owner-draw vs 1099. Amount, method, and balances are unchanged.
                </span>
              </span>
            </label>

            {cashNotDeposited && (
              <div className="mt-3 space-y-2">
                <div>
                  <Label className="text-xs">Cash taken by *</Label>
                  <Select value={cashedByChoice} onValueChange={setCashedByChoice}>
                    <SelectTrigger className="mt-1.5 h-8 text-sm">
                      <SelectValue placeholder="Who took the cash…" />
                    </SelectTrigger>
                    <SelectContent>
                      {CASHED_BY_OPTIONS.map(o => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Custody only — who physically took the cash. Who it is split to is the Allocation below.
                  </p>
                </div>
                {cashedByChoice === "other" && (
                  <div>
                    <Label className="text-xs">Name *</Label>
                    <Input
                      value={cashedByOther}
                      onChange={e => setCashedByOther(e.target.value)}
                      placeholder="Who physically took the cash…"
                      className="mt-1.5 h-8 text-sm"
                    />
                  </div>
                )}
                {cashDisposition && (
                  <p className="text-[11px] text-muted-foreground">
                    Disposition: <span className="font-medium">{cashDispositionLabel(cashDisposition)}</span>
                  </p>
                )}
                {!cashSelectionValid && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                    ✗ Choose who took the cash{cashedByChoice === "other" ? " and enter their name" : ""}.
                  </p>
                )}

                {/* Who the cash is SPLIT to. Written by the DB trigger from the
                    standing rules; editable here (which flips it to manual). */}
                <PaymentAllocationEditor
                  amount={allocAmount}
                  paymentId={payment?.id || null}
                  onStateChange={handleAllocChange}
                />
              </div>
            )}
          </div>

          {/* Attachments / Check Images */}
          <div>
            <Label className="flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5" /> Attachments / Check Images
            </Label>

            {(existingUrls.length > 0 || newFiles.length > 0) && (
              <div className="mt-2 space-y-1.5">
                {/* Already-uploaded attachments — open in a new tab, removable. */}
                {existingUrls.map((url, idx) => (
                  <div key={`u-${idx}`} className="flex items-center gap-2 p-2 bg-muted/40 rounded-md border text-xs">
                    <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 flex-1 min-w-0 text-blue-600 hover:text-blue-800 hover:underline">
                      {IMAGE_EXT.test(url)
                        ? <img src={url} alt="attachment" className="w-8 h-8 object-cover rounded border" />
                        : <FileText className="w-6 h-6 text-muted-foreground shrink-0" />}
                      <span className="truncate">{paymentAttachmentLabel(idx, existingUrls.length)}</span>
                    </a>
                    <Button type="button" variant="ghost" size="icon" className="h-5 w-5" onClick={() => removeExistingUrl(idx)} title="Remove attachment">
                      <X className="w-2.5 h-2.5" />
                    </Button>
                  </div>
                ))}
                {/* Pending (not-yet-uploaded) files — local preview, removable. */}
                {newFiles.map((item, idx) => (
                  <div key={`n-${idx}`} className="flex items-center gap-2 p-2 bg-emerald-50 rounded-md border border-emerald-200 text-xs">
                    {item.preview
                      ? <img src={item.preview} alt="preview" className="w-8 h-8 object-cover rounded border" />
                      : <FileText className="w-6 h-6 text-muted-foreground shrink-0" />}
                    <span className="flex-1 truncate">{item.file.name}</span>
                    <span className="text-[10px] text-emerald-700 shrink-0">pending</span>
                    <Button type="button" variant="ghost" size="icon" className="h-5 w-5" onClick={() => removeNewFile(idx)} title="Remove file">
                      <X className="w-2.5 h-2.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="mt-2 w-full text-xs"
            >
              <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach File(s)
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              multiple
              className="hidden"
              onChange={e => { addFiles(e.target.files); e.target.value = ""; }}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Images or PDFs. New files upload when you Save Changes.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => editMutation.mutate()}
            disabled={!paymentDate || !method || !cashSelectionValid || !allocValid || editMutation.isPending}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {editMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Saving...</>
              : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
