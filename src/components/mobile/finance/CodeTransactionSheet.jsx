import { filterAll } from "@/lib/paginatedFetch";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, X, Check } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import { useToast } from "@/components/ui/use-toast";
import CameraCapture from "@/components/billing/CameraCapture";
import VendorCombobox from "@/components/finance/VendorCombobox";
import SignedImage from "@/components/ui/SignedImage";
import { useCanOpenStoredFile } from "@/hooks/useCanOpenStoredFile";
import { facilityOptionsForTransaction } from "@/lib/codingSort";

// Bottom sheet that codes a single BankTransaction with a single facility +
// expense-category allocation (full amount). Mirrors the
// `TransactionAllocation` create + `validateAndCodeTransaction` flow from the
// desktop `src/pages/ExpenseCoding.jsx`.
//
// Receipt photo uses the existing `CameraCapture` from
// `src/components/billing/CameraCapture.jsx` — no parallel component. Camera
// returns a File; this component uploads to Supabase Storage (billing-documents)
// and saves the URL to `BankTransaction.receipt_url`.

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Optional UUID columns reject "" — Postgres raises "invalid input syntax for
// type uuid". Normalize "" / null to a real NULL before the row hits Supabase.
const toUuidOrNull = (v) => (v == null || String(v).trim() === "" ? null : v);

export default function CodeTransactionSheet({ open, onOpenChange, transaction }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [facilityId, setFacilityId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [payeeVendorId, setPayeeVendorId] = useState(null);
  const [notes, setNotes] = useState("");
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreview, setReceiptPreview] = useState(null);
  // A blob: preview of a freshly captured photo is always shown; a stored billing-documents receipt only to logins that
  // may read that bucket (src/lib/storageReadAccess.js). Others see a plain "Receipt on file" note.
  const canShowReceiptPreview = useCanOpenStoredFile(receiptPreview);
  const [cameraOpen, setCameraOpen] = useState(false);

  // Reset whenever a different transaction is opened.
  useEffect(() => {
    if (open && transaction) {
      setFacilityId(transaction.facility_id || "");
      setCategoryId("");
      setVendorName(transaction.vendor_name || transaction.description || "");
      setPayeeVendorId(transaction.payee_vendor_id || null);
      setNotes("");
      setReceiptFile(null);
      setReceiptPreview(transaction.receipt_url || null);
    }
  }, [open, transaction]);

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: open,
  });
  const { data: expenseCategories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: async () => {
      try {
        // expense_category is GLOBAL (shared across LLCs); column is `active`.
        return await filterAll("ExpenseCategory", { active: true }, "code");
      } catch {
        return [];
      }
    },
    enabled: open,
  });

  // Numbered GL codes — list in account-number order.
  const sortedCategories = useMemo(
    () => [...expenseCategories].sort((a, b) => (a.code || 0) - (b.code || 0)),
    [expenseCategories],
  );

  // Scope the Facility picker to the transaction's LLC. facilityOptions is that
  // LLC's facilities (or the full list as a fallback when llc_id is blank);
  // autoFacilityId is the sole facility's id when the LLC has exactly one.
  const { options: facilityOptions, autoFacilityId } = useMemo(
    () => facilityOptionsForTransaction(facilities, transaction),
    [facilities, transaction],
  );
  const sortedFacilities = useMemo(
    () => [...facilityOptions].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [facilityOptions],
  );

  // Facilities load async (enabled: open), so the reset effect above runs before
  // they arrive. Once loaded, if this LLC has exactly one facility and nothing is
  // chosen yet, auto-select it so the coder never scrolls a single-item list.
  useEffect(() => {
    if (open && autoFacilityId && !facilityId) setFacilityId(autoFacilityId);
  }, [open, autoFacilityId, facilityId]);

  const close = () => {
    if (receiptPreview && receiptFile) URL.revokeObjectURL(receiptPreview);
    onOpenChange(false);
  };

  const handlePhoto = (file) => {
    if (receiptPreview && receiptFile) URL.revokeObjectURL(receiptPreview);
    setReceiptFile(file);
    setReceiptPreview(URL.createObjectURL(file));
    setCameraOpen(false);
  };

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!transaction) throw new Error("No transaction selected");
      if (!facilityId) throw new Error("Pick a facility");
      if (!categoryId) throw new Error("Pick an expense category");

      // 1. Upload receipt if a new photo was captured.
      let receiptUrl = transaction.receipt_url || null;
      if (receiptFile) {
        const ext = (receiptFile.name || "file").split(".").pop();
        const path = `receipts/${transaction.id}/${Date.now()}-0.${ext}`;
        const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, receiptFile, { upsert: false });
        if (error) throw new Error(error.message);
        receiptUrl = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
      }

      // 2. Replace any prior allocations on this transaction with a single
      // full-amount allocation. (Matches the desktop pattern of clearing
      // priorAllocations before recreating.)
      const prior = await base44.entities.TransactionAllocation.filter({
        bank_transaction_id: transaction.id,
      });
      if (prior.length > 0) {
        await Promise.all(prior.map(p => base44.entities.TransactionAllocation.delete(p.id)));
      }
      await base44.entities.TransactionAllocation.create({
        bank_transaction_id: transaction.id,
        facility_id: toUuidOrNull(facilityId),
        expense_category_id: toUuidOrNull(categoryId),
        amount: Math.abs(Number(transaction.amount) || 0),
        notes: notes || undefined,
      });

      // 3. Save vendor name + receipt URL update directly to the transaction.
      // (validateAndCodeTransaction handles the actual status flip + audit.)
      const updates = {};
      if (vendorName && vendorName !== transaction.vendor_name) updates.vendor_name = vendorName;
      if ((payeeVendorId || null) !== (transaction.payee_vendor_id || null)) updates.payee_vendor_id = payeeVendorId || null;
      if (receiptUrl && receiptUrl !== transaction.receipt_url) updates.receipt_url = receiptUrl;
      if (Object.keys(updates).length > 0) {
        await base44.entities.BankTransaction.update(transaction.id, updates);
      }

      // 4. Server-side validation + status flip. Same function the desktop
      // ExpenseCoding page invokes — keeps cross-LLC + sum guards in one place.
      const res = await base44.functions.invoke("validateAndCodeTransaction", {
        bank_transaction_id: transaction.id,
      });
      if (res?.data?.error) throw new Error(res.data.error);
      return res?.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      toast({ title: "Charge coded", description: vendorName });
      close();
    },
    onError: (err) => toast({ title: "Could not code", description: err.message, variant: "destructive" }),
  });

  const sheetTitle = transaction ? (
    <span className="flex items-baseline gap-3">
      <span className="text-xl font-bold text-foreground tabular-nums">
        {USD.format(Math.abs(Number(transaction.amount) || 0))}
      </span>
      <span className="text-xs text-muted-foreground font-normal">
        {transaction.transaction_date
          ? format(parseISO(transaction.transaction_date), "MMM d, yyyy")
          : "—"}
        {transaction.card_last_four ? ` · •• ${transaction.card_last_four}` : ""}
      </span>
    </span>
  ) : "Code charge";

  const sheetFooter = transaction ? (
    <>
      <button
        type="button"
        onClick={close}
        className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={() => submitMutation.mutate()}
        disabled={!facilityId || !categoryId || submitMutation.isPending}
        className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
      >
        <Check className="w-4 h-4" />
        {submitMutation.isPending ? "Saving…" : "Code charge"}
      </button>
    </>
  ) : null;

  return (
    <>
      <MobileBottomSheet
        open={open}
        onOpenChange={v => (v ? null : close())}
        eyebrow="Code charge"
        title={sheetTitle}
        footer={sheetFooter}
        maxHeight="max-h-[92vh]"
      >
        {transaction ? (
          <div className="space-y-4">
                {/* Vendor */}
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Vendor *</p>
                  <VendorCombobox
                    vendorId={payeeVendorId}
                    vendorName={vendorName}
                    onSelect={({ payee_vendor_id, vendor_name }) => {
                      setPayeeVendorId(payee_vendor_id);
                      setVendorName(vendor_name);
                    }}
                    hideContractors
                    buttonClassName="h-11"
                    placeholder="Search or add a vendor…"
                  />
                </div>

                {/* Facility */}
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Facility *</p>
                  <select
                    value={facilityId}
                    onChange={e => setFacilityId(e.target.value)}
                    className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
                  >
                    <option value="">— pick a facility —</option>
                    {sortedFacilities.map(f => (
                      <option key={f.id} value={f.id}>
                        {f.name.replace(/^#\d+\s*/, "")}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Expense category */}
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Expense category *</p>
                  <select
                    value={categoryId}
                    onChange={e => setCategoryId(e.target.value)}
                    className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
                  >
                    <option value="">— pick a category —</option>
                    {sortedCategories.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.code ? `${c.code} - ${c.name || c.label || c.id}` : (c.name || c.label || c.id)}
                      </option>
                    ))}
                  </select>
                  {expenseCategories.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground mt-1">
                      No expense categories configured. Set them up on desktop first.
                    </p>
                  ) : null}
                </div>

                {/* Notes */}
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Notes</p>
                  <textarea
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Optional"
                    className="w-full min-h-[64px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-y focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                </div>

                {/* Receipt */}
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Receipt</p>
                  {receiptPreview ? (
                    <div className="relative">
                      {canShowReceiptPreview ? (
                        <SignedImage
                          src={receiptPreview}
                          alt="Receipt preview"
                          className="w-full max-h-64 object-contain rounded-md border border-border bg-muted"
                        />
                      ) : (
                        <div className="w-full min-h-[64px] rounded-md border border-border bg-muted/40 inline-flex items-center justify-center text-sm text-muted-foreground">
                          Receipt on file
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (receiptFile) URL.revokeObjectURL(receiptPreview);
                          setReceiptFile(null);
                          setReceiptPreview(transaction.receipt_url || null);
                        }}
                        aria-label="Remove receipt"
                        className="absolute top-2 right-2 h-8 w-8 inline-flex items-center justify-center rounded-md bg-card/90 border border-border text-foreground"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCameraOpen(true)}
                      className="w-full min-h-[64px] rounded-md border border-dashed border-border bg-muted/40 inline-flex items-center justify-center gap-2 text-sm text-muted-foreground hover:bg-muted/70"
                    >
                      <Camera className="w-4 h-4" />
                      Capture receipt
                    </button>
                  )}
                </div>
          </div>
        ) : null}
      </MobileBottomSheet>

      <CameraCapture
        open={cameraOpen}
        onOpenChange={setCameraOpen}
        onCapture={handlePhoto}
      />
    </>
  );
}
