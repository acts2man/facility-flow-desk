import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { format } from "date-fns";
import { Loader2, X, FileText, Lock } from "lucide-react";
import AttachImageButtons from "./AttachImageButtons";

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
 *   editEntry   — optional existing PniTransaction row. When present the dialog
 *                 opens in EDIT mode: fields are prefilled and submit updates the
 *                 existing row instead of creating a new one. resident_id and the
 *                 reconciliation / write-off columns are never written.
 *
 * Balance is computed-on-read from the transaction list, so editing an amount
 * auto-corrects the running balance — there is no stored balance to adjust.
 */
export default function PniTransactionDialog({ open, onOpenChange, mode, residentId, onRecorded, editEntry }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser } = useAuth();

  const isEdit = !!editEntry;
  // A row already reconciled to a bank deposit: editing its amount would desync
  // the bank match, so the amount field is locked (never written on save).
  const isReconciled = isEdit && !!(editEntry.bank_transaction_id || editEntry.check_group_id);

  // In edit mode the type is user-toggleable; when adding it is fixed by `mode`.
  const [txnType, setTxnType] = useState(mode);
  const isPurchase = txnType === "purchase";

  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [reimbursable, setReimbursable] = useState(true);
  const [receiptUrl, setReceiptUrl] = useState("");
  const [receiptName, setReceiptName] = useState("");
  // Whether the attachment can be shown as a thumbnail. Taken from the picked
  // File's MIME type when we have one — some Android camera intents hand back a
  // file with no extension at all — and from the URL otherwise (edit prefill).
  const [receiptIsImage, setReceiptIsImage] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editEntry) {
      // EDIT: prefill from the existing row.
      setTxnType(editEntry.txn_type || mode);
      setAmount(editEntry.amount != null ? String(editEntry.amount) : "");
      setDate(editEntry.transaction_date || format(new Date(), "yyyy-MM-dd"));
      setDescription(editEntry.description || "");
      setNotes(editEntry.notes || "");
      setSourceName(editEntry.source_name || "");
      setReferenceNumber(editEntry.reference_number || "");
      setReimbursable(editEntry.reimbursable !== false);
      setReceiptUrl(editEntry.receipt_url || "");
      setReceiptName("");
      setReceiptIsImage(IMAGE_EXT.test(editEntry.receipt_url || ""));
      setUploading(false);
    } else {
      // ADD: clean slate.
      setTxnType(mode);
      setAmount("");
      setDate(format(new Date(), "yyyy-MM-dd"));
      setDescription("");
      setNotes("");
      setSourceName("");
      setReferenceNumber("");
      setReimbursable(true);
      setReceiptUrl("");
      setReceiptName("");
      setReceiptIsImage(false);
      setUploading(false);
    }
  }, [open, mode, editEntry]);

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
        <a href={receiptUrl} target="_blank" rel="noopener noreferrer" className="shrink-0">
          <img src={receiptUrl} alt="Attached" className="w-12 h-12 object-cover rounded border" />
        </a>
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

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsed = parseFloat(amount);
      if (isNaN(parsed) || parsed <= 0) throw new Error("Amount must be greater than $0");
      if (!date) throw new Error("Please enter a date");

      if (isEdit) {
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
        // Amount is locked (and never written) when reconciled to a bank deposit.
        if (!isReconciled) payload.amount = parsed;
        // Source / reference are deposit-only metadata; clear them on purchases.
        if (isPurchase) {
          payload.source_name = null;
          payload.reference_number = null;
        } else {
          payload.source_name = sourceName || null;
          payload.reference_number = referenceNumber || null;
        }
        await base44.entities.PniTransaction.update(editEntry.id, payload);
        return;
      }

      // ADD (unchanged create logic).
      if (isPurchase && !receiptUrl) throw new Error("A receipt is required for a purchase");

      await base44.entities.PniTransaction.create({
        resident_id: residentId,
        llc_id: null,
        txn_type: txnType,
        amount: parsed,
        transaction_date: date,
        description: description || undefined,
        notes: notes || undefined,
        ...(isPurchase
          ? { receipt_url: receiptUrl }
          : {
              source_name: sourceName || undefined,
              reference_number: referenceNumber || undefined,
              // Optional check image for deposits — stored in the same field.
              receipt_url: receiptUrl || undefined,
            }),
        created_by_email: actualUser?.email ?? null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
      toast({ title: isEdit ? "Transaction updated" : isPurchase ? "Purchase recorded" : "Deposit recorded" });
      onOpenChange(false);
      // Fire PNI statement auto-detection (owed increase / reimbursement reset)
      // only for new transactions — best-effort, non-blocking, handled by parent.
      if (!isEdit) Promise.resolve(onRecorded?.(txnType)).catch(() => {});
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const parsedAmount = parseFloat(amount) || 0;
  const submitDisabled =
    saveMutation.isPending ||
    uploading ||
    !(parsedAmount > 0) ||
    !date ||
    // Receipt is required only when ADDING a purchase — edits leave the receipt as-is.
    (!isEdit && isPurchase && !receiptUrl);

  const title = isEdit ? "Edit PNI Transaction" : isPurchase ? "Add PNI Purchase" : "Add PNI Deposit";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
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
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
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
