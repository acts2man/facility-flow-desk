import React, { useState, useEffect, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { PNI_CASHED_BY_OPTIONS, cashDispositionLabel, deriveCashedByChoice } from "@/lib/cashNotDeposited";
import { resolveResidentLlc } from "@/lib/residentLlcChain";
import { requireResidentLlcId } from "@/lib/pniResidentLlc";
import { pniPostingWarning, confirmPniPosting } from "@/lib/pniPostingCheck";
import { usePniPostingCheck } from "@/hooks/usePniPostingCheck";
import { PNI_PAYMENT_METHODS, pniMethodForForm, pniMethodMissing } from "@/lib/pniPaymentMethod";
import { todayLA } from "@/lib/dateLA";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { format } from "date-fns";
import { Loader2, X, FileText, Lock, Wallet, AlertTriangle } from "lucide-react";
import AttachImageButtons from "./AttachImageButtons";
import PaymentAllocationEditor from "@/components/billing/PaymentAllocationEditor";
import StorageLink from "@/components/ui/StorageLink";
import SignedImage from "@/components/ui/SignedImage";

// Does this URL point at something the browser can render as a thumbnail? PDFs
// and unknown extensions fall back to a file icon. Query strings (Supabase
// signed/public URLs carry them) must not defeat the match.
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif)(\?|$)/i;

/**
 * Add or edit a PNI (personal-needs / trust) transaction — deposit or purchase.
 * Completely decoupled from invoices/payments/credits: writes only to the
 * PniTransaction entity.
 *
 * Props:
 *   open, onOpenChange
 *   mode        — "deposit" | "purchase" (initial type when adding)
 *   residentId
 *   onRecorded  — optional callback(mode) fired after an ADD is saved (used for
 *                 PNI statement auto-generation / reimbursement reset). Not fired
 *                 for edits.
 *   prefill     — optional { amount, date, description } used ONLY in ADD mode,
 *                 to seed the form from the invoice forms' "Record as PNI
 *                 purchase" hand-off. Ignored when editEntry is present.
 *   editEntry   — optional existing PniTransaction row. When present the dialog
 *                 opens in EDIT mode: fields are prefilled and submit updates the
 *                 existing row instead of creating a new one. resident_id and the
 *                 reconciliation / write-off columns are never written.
 *
 * Balance is computed-on-read from the transaction list, so editing an amount
 * auto-corrects the running balance — there is no stored balance to adjust.
 */
export default function PniTransactionDialog({ open, onOpenChange, mode, residentId, onRecorded, editEntry, prefill }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser } = useAuth();

  const isEdit = !!editEntry;
  // A row already reconciled to a bank deposit: editing its amount would desync
  // the bank match, so the amount field is locked (never written on save).
  const isReconciled = isEdit && !!(editEntry.bank_transaction_id || editEntry.check_group_id);
  // TKT-01061: an existing, unflagged, unreconciled DEPOSIT may be marked
  // "Cash - not deposited" from Edit (the same way Edit Payment allows it). A
  // reconciled row is in the bank, so it cannot be cash that never reached it.
  // Turning the flag OFF from here is not offered.
  const canFlagCashOnEdit = isEdit && !editEntry.cash_not_deposited && !isReconciled;

  // In edit mode the type is user-toggleable; when adding it is fixed by `mode`.
  const [txnType, setTxnType] = useState(mode);
  const isPurchase = txnType === "purchase";

  const [amount, setAmount] = useState("");
  // P&I check (2026-12-16 collections meeting): a NEW deposit for a resident
  // with a payment arrangement or a past-due balance needs a yes first.
  const pniCheck = usePniPostingCheck([residentId], open && !isEdit);
  const [date, setDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  // How the deposit was paid. A check here opens a Check Deposits item (see src/lib/pniPaymentMethod.js).
  const [paymentMethod, setPaymentMethod] = useState("");
  const [reimbursable, setReimbursable] = useState(true);
  const [receiptUrl, setReceiptUrl] = useState("");
  const [receiptName, setReceiptName] = useState("");
  // Whether the attachment can be shown as a thumbnail. Taken from the picked
  // File's MIME type when we have one — some Android camera intents hand back a
  // file with no extension at all — and from the URL otherwise (edit prefill).
  const [receiptIsImage, setReceiptIsImage] = useState(false);
  const [uploading, setUploading] = useState(false);

  // "Cash — not deposited" (ADD, deposit only). Same three columns, same options
  // and same owner-draw/1099 disposition as the accounting_payment flag — see
  // src/lib/cashNotDeposited.js and PostPaymentSplitDialog.
  const [cashNotDeposited, setCashNotDeposited] = useState(false);
  const [cashedByChoice, setCashedByChoice] = useState(""); // "mark" | "javier" | "other"
  const [cashedByOther, setCashedByOther] = useState("");

  // The recipient SPLIT (payment_allocation rows), which is a different question
  // from custody. On ADD it is a read-only preview — the pni_transaction row does
  // not exist yet, so there is nothing for the trigger to have run against. On
  // EDIT of an already-flagged row it is the real thing and is editable; saving a
  // hand-edited split writes source='manual' rows, which is what makes
  // apply_cash_allocation_pni() stop recomputing this deposit. Identical to how
  // Post Payment / Edit Payment treat a cash-not-deposited payment.
  const [alloc, setAlloc] = useState({ rows: [], dirty: false, valid: true, manual: false });
  const handleAllocChange = useCallback((next) => setAlloc(next), []);

  // Save-blocking error shown INLINE in the dialog (kept open), in addition to
  // the toast — chiefly "this resident has no LLC", which the operator has to
  // read and act on rather than watch slide away.
  const [inlineError, setInlineError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setInlineError(null);
    if (editEntry) {
      // EDIT: prefill from the existing row.
      setTxnType(editEntry.txn_type || mode);
      setAmount(editEntry.amount != null ? String(editEntry.amount) : "");
      setDate(editEntry.transaction_date || format(new Date(), "yyyy-MM-dd"));
      setDescription(editEntry.description || "");
      setNotes(editEntry.notes || "");
      setSourceName(editEntry.source_name || "");
      setReferenceNumber(editEntry.reference_number || "");
      setPaymentMethod(pniMethodForForm(editEntry.payment_method));
      setReimbursable(editEntry.reimbursable !== false);
      setReceiptUrl(editEntry.receipt_url || "");
      setReceiptName("");
      setReceiptIsImage(IMAGE_EXT.test(editEntry.receipt_url || ""));
      setUploading(false);
      // Edit never WRITES the cash columns (see the edit payload below); the
      // state is prefilled only so the read-only banner can show what is stored.
      setCashNotDeposited(!!editEntry.cash_not_deposited);
      const derived = deriveCashedByChoice(editEntry, PNI_CASHED_BY_OPTIONS);
      setCashedByChoice(derived.choice);
      setCashedByOther(derived.other);
      setAlloc({ rows: [], dirty: false, valid: true, manual: false });
    } else {
      // ADD: clean slate, or the hand-off prefill when one was passed.
      setTxnType(mode);
      setAmount(prefill?.amount ? String(prefill.amount) : "");
      setDate(prefill?.date || format(new Date(), "yyyy-MM-dd"));
      setDescription(prefill?.description || "");
      setNotes("");
      setSourceName("");
      setReferenceNumber("");
      setPaymentMethod("");
      setReimbursable(true);
      setReceiptUrl("");
      setReceiptName("");
      setReceiptIsImage(false);
      setUploading(false);
      setCashNotDeposited(false);
      setCashedByChoice("");
      setCashedByOther("");
      setAlloc({ rows: [], dirty: false, valid: true, manual: false });
    }
  }, [open, mode, editEntry, prefill?.amount, prefill?.date, prefill?.description]);

  // Custody vs disposition, resolved exactly as the payment dialog does.
  const cashedByOpt = PNI_CASHED_BY_OPTIONS.find(o => o.value === cashedByChoice) || null;
  const cashDisposition = cashNotDeposited ? (cashedByOpt?.disposition || null) : null;
  const cashTakenBy = cashNotDeposited
    ? (cashedByChoice === "other" ? (cashedByOther.trim() || null) : (cashedByOpt?.name || null))
    : null;
  // Valid when off, or when a cashed-by is chosen (and "Other" carries a name).
  const cashSelectionValid =
    !cashNotDeposited ||
    (!!cashedByChoice &&
      (cashedByChoice !== "other" || cashedByOther.trim().length > 0) &&
      !!cashTakenBy);

  // One image/PDF per PNI row (deposit check image or purchase receipt), so only
  // the first file of a pick is used. Upload target and the column the URL lands
  // in (pni_transaction.receipt_url) are unchanged.
  const handleFiles = async (files) => {
    const file = files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (res.success && res.publicUrl) {
        setReceiptUrl(res.publicUrl);
        setReceiptName(file.name || "Attachment");
        setReceiptIsImage((file.type || "").startsWith("image/") || IMAGE_EXT.test(res.publicUrl));
      } else {
        throw new Error(res.error || "Upload failed");
      }
    } catch (err) {
      toast({ title: "Receipt upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  // Attached-file card: thumbnail for an image, file icon otherwise, plus Remove.
  const attachedPreview = (fallbackLabel) => (
    <div className="flex items-center gap-2 p-2 mt-1.5 bg-muted/40 rounded-md border text-xs">
      {receiptIsImage ? (
        <StorageLink value={receiptUrl} target="_blank" rel="noopener noreferrer" className="shrink-0">
          <SignedImage src={receiptUrl} alt="Attached" className="w-12 h-12 object-cover rounded border" />
        </StorageLink>
      ) : (
        <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
      )}
      <span className="flex-1 truncate">{receiptName || fallbackLabel}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-6 w-6"
        title="Remove"
        onClick={() => { setReceiptUrl(""); setReceiptName(""); setReceiptIsImage(false); }}
      >
        <X className="w-3 h-3" />
      </Button>
    </div>
  );

  // Cash - not deposited: stamp the notes exactly like the payment flow
  // (applyDepositAcrossInvoices). The home named in the stamp comes from the
  // placement chain (Assignment -> Bed -> Room -> Facility); it is a label for
  // the owner-draw / 1099 report, not the row's LLC. An unresolvable placement
  // does NOT block the save.
  const stampCashNotes = async (baseNotes) => {
    if (/CASH NOT DEPOSITED/i.test(baseNotes)) return baseNotes;
    const resolved = await resolveResidentLlc(residentId);
    let facName = "—";
    if (resolved.facilityId) {
      try {
        const facs = await base44.entities.Facility.filter({ id: resolved.facilityId });
        const raw = facs?.[0]?.name || "";
        facName = formatFacilityDisplayName(raw) || raw || resolved.facilityId;
      } catch {
        facName = resolved.facilityId;
      }
    }
    const dispLabel = cashDisposition === "owner_draw" ? "owner draw" : "1099";
    const stamp = `CASH NOT DEPOSITED — cashed by ${cashTakenBy || "unknown"} — ${dispLabel} — Home ${facName} — ${date}`;
    return baseNotes ? `${stamp} — ${baseNotes}` : stamp;
  };

  const saveMutation = useMutation({
    onMutate: () => setInlineError(null),
    mutationFn: async () => {
      const parsed = parseFloat(amount);
      if (isNaN(parsed) || parsed <= 0) throw new Error("Amount must be greater than $0");
      if (!date) throw new Error("Please enter a date");

      if (isEdit) {
        // A hand-edited split must still reconstruct the deposit, exactly as
        // Edit Payment requires of a payment's split.
        if (editEntry.cash_not_deposited && alloc.dirty && !alloc.valid) {
          throw new Error("The allocation must total the deposit amount, with each recipient listed once.");
        }
        // EDIT: update only the correctable fields. resident_id, receipt,
        // reconciliation (bank_transaction_id / check_group_id) and write-off
        // columns are intentionally left untouched.
        const payload = {
          txn_type: txnType,
          transaction_date: date,
          description: description || null,
          notes: notes || null,
          reimbursable,
        };
        // TKT-01061: mark an existing deposit "Cash - not deposited". Same
        // three columns and the same notes stamp as Add; the
        // pni_transaction_cash_allocation_aiu trigger (AFTER INSERT OR UPDATE)
        // writes the split, exactly as on insert.
        if (canFlagCashOnEdit && !isPurchase && cashNotDeposited) {
          if (!cashSelectionValid) throw new Error("Choose who took the cash");
          payload.cash_not_deposited = true;
          payload.cash_taken_by = cashTakenBy || null;
          payload.cash_disposition = cashDisposition || null;
          payload.notes = await stampCashNotes(notes || "");
        }
        // Amount is locked (and never written) when reconciled to a bank deposit.
        if (!isReconciled) payload.amount = parsed;
        // Source / reference are deposit-only metadata; clear them on purchases.
        if (isPurchase) {
          payload.source_name = null;
          payload.reference_number = null;
        } else {
          payload.source_name = sourceName || null;
          payload.reference_number = referenceNumber || null;
          // Only written when chosen: an old row with no method keeps it blank. Editing never adds a row to
          // Check Deposits (the queue acts on new rows only).
          if (pniMethodForForm(paymentMethod)) payload.payment_method = pniMethodForForm(paymentMethod);
        }
        await base44.entities.PniTransaction.update(editEntry.id, payload);

        // Allocation persistence, byte for byte the policy EditPaymentDialog
        // uses. The DATABASE owns the automatic split (the pni_transaction
        // trigger calls apply_cash_allocation_pni and writes source='auto'
        // rows); we write only when the user hand-edited it, and then we replace
        // the whole set with source='manual' rows — which is exactly what makes
        // apply_cash_allocation_pni() stop recomputing this deposit.
        if (editEntry.cash_not_deposited && alloc.dirty) {
          const existing = await base44.entities.PaymentAllocation
            .filter({ pni_transaction_id: editEntry.id }, "created_at", 200) || [];
          for (const row of existing) {
            await base44.entities.PaymentAllocation.delete(row.id);
          }
          const clean = (alloc.rows || [])
            .filter(r => (r.recipient_name || "").trim())
            .map(r => ({
              pni_transaction_id: editEntry.id,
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
        }
        return;
      }

      // ADD (unchanged create logic, plus the cash-not-deposited stamp below).
      if (isPurchase && !receiptUrl) throw new Error("A receipt is required for a purchase");
      // Only a DEPOSIT can be cash-not-deposited (a purchase is money out), and
      // the picker must be complete — mirrors the payment dialog's gate.
      const flagCash = !isPurchase && cashNotDeposited;
      if (flagCash && !cashSelectionValid) throw new Error("Choose who took the cash");

      // ── llc_id: from the RESIDENT, always, or the save is blocked ──────────
      // pni_transaction.llc_id is what ReconcileDepositDialog scopes candidates
      // by. This dialog used to write NULL on an ordinary deposit/purchase, and
      // a NULL row escaped that per-LLC scope — a Legacy Lane (LLC-0006)
      // resident's reimbursement was offered against an Abundant Peace
      // (LLC-0002) bank deposit. The resident record (resident.llc_id) is the
      // single authority: not the page's LLC, not a facility, not the placement
      // chain. No LLC on the resident → clear inline error naming them, nothing
      // written (the database refuses a live NULL as well).
      const llcId = await requireResidentLlcId(residentId);

      // Cash — not deposited: stamp the notes exactly like the payment flow
      // (applyDepositAcrossInvoices). The home named in the stamp still comes
      // from the placement chain (Assignment → Bed → Room → Facility) — it is a
      // label for the owner-draw / 1099 report, not the row's LLC. Unresolvable
      // placement does NOT block the deposit.
      const finalNotes = flagCash ? await stampCashNotes(notes || "") : (notes || "");

      await base44.entities.PniTransaction.create({
        resident_id: residentId,
        // Always the resident's LLC code — see requireResidentLlcId above.
        llc_id: llcId,
        txn_type: txnType,
        amount: parsed,
        transaction_date: date,
        description: description || undefined,
        notes: finalNotes || undefined,
        ...(isPurchase
          ? { receipt_url: receiptUrl }
          : {
              source_name: sourceName || undefined,
              reference_number: referenceNumber || undefined,
              payment_method: pniMethodForForm(paymentMethod) || undefined,
              // Optional check image for deposits — stored in the same field.
              receipt_url: receiptUrl || undefined,
            }),
        // Cash-not-deposited flag + disposition. Only written when the flag is on,
        // so an ordinary PNI deposit is byte-identical to before (the column
        // defaults to false in the DB).
        ...(flagCash ? {
          cash_not_deposited: true,
          cash_taken_by: cashTakenBy || undefined,
          cash_disposition: cashDisposition || undefined,
        } : {}),
        created_by_email: actualUser?.email ?? null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
      // The split lives in payment_allocation, which the report and the payout
      // summary read; refresh them the same way the payment dialogs do.
      qc.invalidateQueries({ queryKey: ["payment-allocations"] });
      qc.invalidateQueries({ queryKey: ["cash-not-deposited-allocations"] });
      toast({ title: isEdit ? "Transaction updated" : isPurchase ? "Purchase recorded" : "Deposit recorded" });
      onOpenChange(false);
      // Fire PNI statement auto-detection (owed increase / reimbursement reset)
      // only for new transactions — best-effort, non-blocking, handled by parent.
      if (!isEdit) Promise.resolve(onRecorded?.(txnType)).catch(() => {});
    },
    onError: (err) => {
      setInlineError(err?.message || "Could not save this transaction.");
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const parsedAmount = parseFloat(amount) || 0;
  const submitDisabled =
    saveMutation.isPending ||
    uploading ||
    !(parsedAmount > 0) ||
    !date ||
    // Receipt is required only when ADDING a purchase — edits leave the receipt as-is.
    (!isEdit && isPurchase && !receiptUrl) ||
    // A new deposit says how it was paid, so a check reaches Check Deposits.
    pniMethodMissing({ isEdit, isPurchase, method: paymentMethod }) ||
    // Cash — not deposited needs a custodian before it can be recorded. ADD only:
    // edit never writes the cash columns, so a legacy row with a blank custodian
    // must still be editable.
    (!isEdit && !cashSelectionValid) ||
    (canFlagCashOnEdit && !isPurchase && !cashSelectionValid) ||
    // A hand-edited split that does not reconstruct the deposit can't be saved.
    (isEdit && !!editEntry?.cash_not_deposited && alloc.dirty && !alloc.valid);

  const title = isEdit ? "Edit PNI Transaction" : isPurchase ? "Add PNI Purchase" : "Add PNI Deposit";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Widen when the allocation table is showing — it needs the columns.
          Mirrors EditPaymentDialog. */}
      <DialogContent className={(cashNotDeposited || editEntry?.cash_not_deposited) ? "max-w-2xl" : "max-w-md"}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Type toggle — edit mode only (add mode is fixed by the launch button) */}
          {isEdit && (
            <div>
              <Label>Type</Label>
              <div className="flex gap-2 mt-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={isPurchase ? "outline" : "default"}
                  className={!isPurchase ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
                  onClick={() => setTxnType("deposit")}
                >
                  Deposit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={isPurchase ? "default" : "outline"}
                  className={isPurchase ? "bg-rose-600 hover:bg-rose-700 text-white" : ""}
                  onClick={() => setTxnType("purchase")}
                >
                  Purchase
                </Button>
              </div>
            </div>
          )}

          {/* Amount */}
          <div>
            <Label>Amount *</Label>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="text-sm text-muted-foreground">$</span>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                className="flex-1"
                disabled={isReconciled}
              />
            </div>
            {isReconciled && (
              <p className="flex items-center gap-1 text-xs text-amber-600 mt-1">
                <Lock className="w-3 h-3" />
                Amount locked — this transaction is reconciled to a bank deposit.
              </p>
            )}
          </div>

          {/* Date */}
          <div>
            <Label>Date *</Label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="mt-1.5" />
          </div>

          {/* Description */}
          <div>
            <Label>Description</Label>
            <Input
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder={isPurchase ? "e.g. Toiletries, haircut..." : "e.g. Monthly allowance"}
              className="mt-1.5"
            />
          </div>

          {/* Deposit-only fields */}
          {!isPurchase && (
            <>
              <div>
                <Label>Source / Payee</Label>
                <Input
                  value={sourceName}
                  onChange={e => setSourceName(e.target.value)}
                  placeholder="e.g. Conservator, family member..."
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label>How was it paid?{!isEdit ? " *" : ""}</Label>
                <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                  <SelectTrigger className="mt-1.5" aria-label="How was it paid?">
                    <SelectValue placeholder="Choose…" />
                  </SelectTrigger>
                  <SelectContent>
                    {PNI_PAYMENT_METHODS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {paymentMethod === "check" && !isEdit && !cashNotDeposited && (
                  <p className="text-xs text-muted-foreground mt-1">
                    It will go to Check Deposits to be mobile deposited.
                  </p>
                )}
              </div>
              <div>
                <Label>Reference / Check #</Label>
                <Input
                  value={referenceNumber}
                  onChange={e => setReferenceNumber(e.target.value)}
                  placeholder="e.g. Check #1042"
                  className="mt-1.5"
                />
              </div>
              {/* Optional check image — does NOT block submit. Hidden while editing. */}
              {!isEdit && (
                <div>
                  <Label>Check image</Label>
                  {receiptUrl ? attachedPreview("Image attached") : (
                    <AttachImageButtons
                      className="mt-1.5"
                      busy={uploading}
                      onFiles={handleFiles}
                      takePhotoLabel="Take Photo"
                      chooseFileLabel="Choose File"
                    />
                  )}
                  <p className="text-xs text-muted-foreground mt-1">
                    Optional — photo or scan of the PNI check. Take Photo opens the camera on a phone.
                  </p>
                </div>
              )}
            </>
          )}

          {/* Purchase-only: reimbursable flag (edit mode only) */}
          {isEdit && isPurchase && (
            <div className="flex items-start gap-2">
              <input
                id="pni-reimbursable"
                type="checkbox"
                checked={reimbursable}
                onChange={e => setReimbursable(e.target.checked)}
                className="h-4 w-4 mt-0.5"
              />
              <Label htmlFor="pni-reimbursable" className="cursor-pointer font-normal">
                Reimbursable
                <span className="block text-xs text-muted-foreground">
                  Counts toward the owed balance. Uncheck to exclude this purchase.
                </span>
              </Label>
            </div>
          )}

          {/* Purchase-only: required receipt (add mode only) */}
          {isPurchase && !isEdit && (
            <div>
              <Label>Receipt *</Label>
              {receiptUrl ? attachedPreview("Receipt attached") : (
                <AttachImageButtons
                  className="mt-1.5"
                  busy={uploading}
                  onFiles={handleFiles}
                  takePhotoLabel="Take Photo"
                  chooseFileLabel="Choose File"
                />
              )}
              {!receiptUrl && (
                <p className="text-xs text-amber-600 mt-1">A receipt is required to record a purchase.</p>
              )}
            </div>
          )}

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

          {/* Cash — not deposited (ADD, deposits only). Mirrors the payment
              dialog's block verbatim: same checkbox, same helper text, same
              CASHED_BY_OPTIONS dropdown, same "Other" name field, same
              disposition line. A purchase is money OUT and can never be
              cash-not-deposited, so the block is deposit-only. */}
          {!isPurchase && (!isEdit || canFlagCashOnEdit) && (
            <div className={`rounded-lg border p-3 ${cashNotDeposited ? "border-rose-300 bg-rose-50/50" : "border-slate-200 bg-slate-50/40"}`}>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <Checkbox
                  checked={cashNotDeposited}
                  onCheckedChange={(v) => {
                    setCashNotDeposited(!!v);
                    if (!v) {
                      setCashedByChoice("");
                      setCashedByOther("");
                    }
                  }}
                  className="mt-0.5"
                />
                <span className="text-sm">
                  <span className="font-medium flex items-center gap-1.5">
                    <Wallet className="w-3.5 h-3.5 text-rose-600" />
                    Cash — not deposited
                  </span>
                  <span className="text-xs text-muted-foreground">
                    The check was cashed and the cash kept — it still posts to this resident&apos;s PNI balance but never hits the bank, so it is excluded from deposit matching and tracked for owner-draw vs 1099.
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
                        {PNI_CASHED_BY_OPTIONS.map(o => (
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
                      {" · "}Excluded from bank reconciliation; still posts to the resident&apos;s PNI ledger and statement.
                    </p>
                  )}
                  {!cashSelectionValid && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                      ✗ Choose who took the cash{cashedByChoice === "other" ? " and enter their name" : ""}.
                    </p>
                  )}

                  {/* Allocation PREVIEW — the same component, the same
                      previewAllocation() mirror of the SQL, and the same standing
                      cash_allocation_rule set the payment flow previews against.
                      Read-only here because the pni_transaction row does not
                      exist yet: the split is written by the
                      pni_transaction_cash_allocation_aiu trigger on insert, and
                      is editable afterwards from Edit Transaction. */}
                  <PaymentAllocationEditor amount={parsedAmount} paymentId={null} readOnly />
                  <p className="text-[11px] text-muted-foreground">
                    Written to the deposit when you save — same split, same owner-draw / 1099 report as a cash-not-deposited payment.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* EDIT: read-only reminder that this row is flagged. The edit payload
              never touches the cash columns, so there is nothing to change here —
              but the operator must be able to see it. */}
          {isEdit && editEntry?.cash_not_deposited && (
            <div className="rounded-lg border border-rose-300 bg-rose-50/50 p-3">
              <p className="text-sm font-medium flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-rose-600" />
                Cash — not deposited
              </p>
              <p className="text-[11px] text-muted-foreground mt-1">
                Cashed by <span className="font-medium">{editEntry.cash_taken_by || "unknown"}</span>
                {" · "}Disposition <span className="font-medium">{cashDispositionLabel(editEntry.cash_disposition)}</span>
                {" · "}Excluded from bank reconciliation. These fields are not editable here.
              </p>

              {/* The SPLIT is editable, unlike the custody fields above — same
                  as Edit Payment. Saving a changed split writes source='manual'
                  rows, which switches off apply_cash_allocation_pni() for this
                  deposit from then on. */}
              <div className="mt-3">
                <PaymentAllocationEditor
                  amount={parsedAmount > 0 ? parsedAmount : Number(editEntry.amount || 0)}
                  pniTransactionId={editEntry.id}
                  onStateChange={handleAllocChange}
                />
              </div>
            </div>
          )}
        </div>

        {/* Inline save error — stays until the next attempt. The one that
            matters most: the resident has no LLC, so no PNI row can be written
            for them until the resident record is fixed. */}
        {inlineError && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{inlineError}</span>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => {
              if (!isEdit && !isPurchase) {
                const info = pniCheck.data?.[residentId];
                const warning = info && pniPostingWarning({ residentName: "This resident", plans: info.plans,
                  invoices: info.invoices, today: todayLA() });
                if (!confirmPniPosting([warning])) return;
              }
              saveMutation.mutate();
            }}
            disabled={submitDisabled}
            className={isPurchase ? "bg-rose-600 hover:bg-rose-700 text-white" : "bg-emerald-600 hover:bg-emerald-700 text-white"}
          >
            {saveMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Saving...</>
              : isEdit ? "Save Changes" : isPurchase ? "Record Purchase" : "Record Deposit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
