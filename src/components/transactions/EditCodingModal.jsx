import React, { useMemo, useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Plus, Minus, CheckCircle2, AlertTriangle, Upload, FileText, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { byResidentName, byStaffName, byFacilityOrder, facilityOptionsForTransaction } from "@/lib/codingSort";
import VendorCombobox from "@/components/finance/VendorCombobox";
import ReceiptLink from "@/components/billing/ReceiptLink";
import { isGiftCard1099Category, giftCardRowMissingWorker, allocationsHaveGiftCardWorkerGap } from "@/lib/contractorWelfare";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Optional UUID columns (facility_id, expense_category_id, resident_id,
// staff_id) reject "" — Postgres raises "invalid input syntax for type uuid".
// Unselected / "None" pickers hold "" or null; normalize both to a real NULL
// before the row hits Supabase.
const toUuidOrNull = (v) => (v == null || String(v).trim() === "" ? null : v);

function NotesDialog({ isOpen, notes, onClose, onSave }) {
  const [value, setValue] = useState(notes || "");
  useEffect(() => { setValue(notes || ""); }, [notes, isOpen]);
  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Edit Notes</DialogTitle></DialogHeader>
        <Textarea value={value} onChange={e => setValue(e.target.value)} placeholder="Who / what / why? For meals, list who it was for and the business reason." className="min-h-24" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { onSave(value); onClose(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AllocationRow({ alloc, categories, facilities, residents, staff, onChange, onRemove }) {
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const selectedFacility = facilities.find(f => f.id === alloc.facility_id);
  // Gift-card / cash (1099-reportable) allocations MUST name the worker.
  const selectedCategory = categories.find(c => c.id === alloc.expense_category_id);
  const needsWorker = isGiftCard1099Category(selectedCategory);
  const workerMissing = giftCardRowMissingWorker(categories, alloc);
  const sortedFacilities = [...facilities].sort(byFacilityOrder);
  const sortedResidents = [...residents].sort(byResidentName);
  const sortedStaff = [...staff].filter(s => s.status === "active").sort(byStaffName);
  // expense_category is GLOBAL (column is `active`, not `status`); the fetch
  // already returns active rows ordered by code. Dedupe + keep numeric order.
  const dedupedCategories = useMemo(() => {
    const deduped = new Map();
    categories.forEach(c => {
      const key = `${c.code}-${c.name}`.toLowerCase();
      if (!deduped.has(key)) deduped.set(key, c);
    });
    return Array.from(deduped.values()).sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [categories]);

  return (
    <>
      <div className="space-y-3 p-4 border border-border rounded-md bg-muted/20">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs mb-2 block font-semibold">Facility</Label>
            <Select value={alloc.facility_id || ""} onValueChange={v => onChange({ ...alloc, facility_id: v })}>
              <SelectTrigger className="h-9 text-sm">
                <SelectValue placeholder="Select facility">
                  {selectedFacility ? selectedFacility.name : "Select facility"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {sortedFacilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs mb-2 block font-semibold">Category</Label>
            <Select value={alloc.expense_category_id || ""} onValueChange={v => onChange({ ...alloc, expense_category_id: v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select category" /></SelectTrigger>
              <SelectContent>
                {dedupedCategories.map(c => (
                  <SelectItem key={c.id} value={c.id}>{c.code ? `${c.code} - ${c.name}` : c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs mb-2 block font-semibold">Resident (Optional)</Label>
            <Select
              value={alloc.resident_id || "none"}
              onValueChange={v => onChange({ ...alloc, resident_id: v === "none" ? null : v, staff_id: v !== "none" ? null : alloc.staff_id })}
            >
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="None" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {sortedResidents.map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className={`text-xs mb-2 block font-semibold ${needsWorker ? (workerMissing ? "text-red-600" : "text-foreground") : ""}`}>
              Staff / Contractor {needsWorker ? "(Required for 1099)" : "(Optional)"}
            </Label>
            <Select
              value={alloc.staff_id || "none"}
              onValueChange={v => onChange({ ...alloc, staff_id: v === "none" ? null : v, resident_id: v !== "none" ? null : alloc.resident_id })}
            >
              <SelectTrigger className={`h-9 text-sm ${workerMissing ? "border-red-400 ring-1 ring-red-300" : ""}`}><SelectValue placeholder="None" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {sortedStaff.map(s => (
                  <SelectItem key={s.id} value={s.id}>{s.full_name || `${s.first_name} ${s.last_name}`}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {workerMissing && (
              <p className="text-[11px] text-red-600 mt-1">
                Gift card/cash is 1099-reportable — select the worker it was for.
              </p>
            )}
          </div>
        </div>

        <div>
          <Label className="text-xs mb-2 block font-semibold">Amount</Label>
          <Input
            type="number" step="any" min="0" placeholder="0.00" className="h-9 text-sm"
            value={alloc.amount === 0 ? "" : alloc.amount}
            onChange={e => onChange({ ...alloc, amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
          />
        </div>

        <div className="flex gap-2 pt-1">
          <Button size="sm" variant="outline" className="gap-2" onClick={() => setNotesDialogOpen(true)}>
            <FileText className="w-4 h-4" />Notes
          </Button>
          <Button size="sm" variant="outline" className="gap-2 text-destructive hover:text-destructive" onClick={onRemove}>
            <Minus className="w-4 h-4" />Delete
          </Button>
        </div>
      </div>
      <NotesDialog
        isOpen={notesDialogOpen}
        notes={alloc.notes}
        onClose={() => setNotesDialogOpen(false)}
        onSave={text => onChange({ ...alloc, notes: text })}
      />
    </>
  );
}

/**
 * EditCodingModal — opens a coded transaction for editing.
 * Loads existing allocations, lets user modify them, then saves in-place
 * (deletes old allocations, writes new ones).
 */
export default function EditCodingModal({ transaction, categories, facilities, residents, staff, existingAllocations, onClose, onSaved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef(null);

  const [vendorName, setVendorName] = useState(transaction.vendor_name || "");
  const [payeeVendorId, setPayeeVendorId] = useState(transaction.payee_vendor_id || null);
  const [receiptUrl, setReceiptUrl] = useState(transaction.receipt_url || "");
  const [uploadingReceipt, setUploadingReceipt] = useState(false);

  // Scope the Facility picker to the transaction's LLC (single-LLC list, or the
  // full list as a safety fallback when llc_id is blank). autoFacilityId holds
  // the sole facility's id when this LLC has exactly one. Existing allocations
  // keep their already-coded facility (same-LLC by construction); auto-select
  // only supplies the default for brand-new rows.
  const { options: facilityOptions, autoFacilityId } = useMemo(
    () => facilityOptionsForTransaction(facilities, transaction),
    [facilities, transaction]
  );
  const newRowFacilityId = autoFacilityId || transaction.facility_id || "";

  // Pre-populate allocations from existing data
  const [allocations, setAllocations] = useState(() =>
    existingAllocations.length > 0
      ? existingAllocations.map(a => ({
          _existingId: a.id,
          facility_id: a.facility_id || "",
          expense_category_id: a.expense_category_id || "",
          resident_id: a.resident_id || null,
          staff_id: a.staff_id || null,
          amount: a.amount || 0,
          notes: a.notes || "",
        }))
      : [{ facility_id: newRowFacilityId, expense_category_id: "", resident_id: null, staff_id: null, amount: Math.abs(transaction.amount || 0), notes: "" }]
  );

  const txAmount = Math.abs(transaction.amount || 0);
  const totalAllocated = allocations.reduce((s, a) => s + (a.amount || 0), 0);
  const remaining = Math.round((txAmount - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const giftCardWorkerGap = allocationsHaveGiftCardWorkerGap(categories, allocations);

  const uploadReceiptMutation = useMutation({
    mutationFn: async (file) => {
      const ext = (file.name || "file").split(".").pop();
      const path = `receipts/${transaction.id}/${Date.now()}-0.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, file, { upsert: false });
      if (error) throw new Error(error.message);
      return supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
    },
    onSuccess: (url) => { setReceiptUrl(url); setUploadingReceipt(false); toast({ title: "Receipt uploaded" }); },
    onError: err => { setUploadingReceipt(false); toast({ title: "Upload failed", description: err.message, variant: "destructive" }); },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (transaction.reconciled) throw new Error("Reconciled transactions cannot be modified");
      const hasConflict = allocations.some(a => a.resident_id && a.staff_id);
      if (hasConflict) throw new Error("Cannot allocate to both resident and staff in the same row");
      if (allocationsHaveGiftCardWorkerGap(categories, allocations)) {
        throw new Error("Gift card/cash (1099) allocations require a worker. Select the staff member each gift-card row was for.");
      }

      // Sync vendor + receipt. Status is the function's job (cross-LLC + sum guards).
      await base44.entities.BankTransaction.update(transaction.id, {
        vendor_name: vendorName,
        payee_vendor_id: payeeVendorId || null,
        receipt_url: receiptUrl || null,
      });

      // Delete all old allocations, create fresh ones.
      await Promise.all(existingAllocations.map(a => base44.entities.TransactionAllocation.delete(a.id)));
      for (const alloc of allocations) {
        const { _existingId, ...data } = alloc;
        await base44.entities.TransactionAllocation.create({
          ...data,
          // Coerce any unselected/"None" optional UUID to NULL, never "".
          facility_id: toUuidOrNull(data.facility_id),
          expense_category_id: toUuidOrNull(data.expense_category_id),
          resident_id: toUuidOrNull(data.resident_id),
          staff_id: toUuidOrNull(data.staff_id),
          bank_transaction_id: transaction.id,
        });
      }

      // Server validates sum + cross-LLC, then flips status='coded'.
      const res = await base44.functions.invoke("validateAndCodeTransaction", {
        bank_transaction_id: transaction.id,
      });
      const data = res?.data ?? res;
      if (!data?.success) {
        const details = data?.details
          || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
              ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
              : "");
        throw new Error([data?.error || "Could not code transaction", details].filter(Boolean).join(" — "));
      }
    },
    onSuccess: () => {
      toast({ title: "Transaction updated" });
      // Single hierarchical-prefix invalidation cascades to every
      // BankTransaction view.
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      onSaved();
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Transaction Coding</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="p-3 bg-muted/30 rounded-md text-sm">
            <p className="font-medium">{transaction.description}</p>
            <p className="text-muted-foreground text-xs mt-1">
              {transaction.transaction_date ? format(parseISO(transaction.transaction_date), "MMM d, yyyy") : ""} · {fmt(transaction.amount)}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs mb-1 block">Vendor</Label>
              <VendorCombobox
                vendorId={payeeVendorId}
                vendorName={vendorName}
                onSelect={({ payee_vendor_id, vendor_name }) => {
                  setPayeeVendorId(payee_vendor_id);
                  setVendorName(vendor_name);
                }}
                hideContractors
                buttonClassName="h-8"
                placeholder="Search or add a vendor…"
              />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Receipt</Label>
              <div className="flex items-center gap-2">
                <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.gif" className="hidden"
                  onChange={e => { if (e.target.files?.[0]) { setUploadingReceipt(true); uploadReceiptMutation.mutate(e.target.files[0]); } }}
                />
                {receiptUrl ? (
                  <div className="flex items-center gap-2 flex-1">
                    <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs gap-1 flex-1 justify-start">
                      <FileText className="w-3 h-3" />
                      <ReceiptLink url={receiptUrl} className="underline truncate" fallback={<span className="truncate">Receipt on file</span>}>View Receipt</ReceiptLink>
                    </Badge>
                    <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" onClick={() => setReceiptUrl("")}>
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="h-8 text-xs gap-1 flex-1" onClick={() => fileRef.current?.click()} disabled={uploadingReceipt}>
                    {uploadingReceipt ? <><div className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />Uploading...</> : <><Upload className="w-3.5 h-3.5" />Upload Receipt</>}
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <Label className="text-xs font-semibold">Allocations</Label>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() =>
                setAllocations(a => [...a, { facility_id: newRowFacilityId, expense_category_id: "", resident_id: null, staff_id: null, amount: remaining > 0 ? remaining : 0, notes: "" }])
              }>
                <Plus className="w-3 h-3" />Add Row
              </Button>
            </div>
            <div className="space-y-2 mb-3">
              {allocations.map((a, i) => (
                <AllocationRow
                  key={i}
                  alloc={a}
                  categories={categories}
                  facilities={facilityOptions}
                  residents={residents}
                  staff={staff}
                  onChange={updated => setAllocations(prev => prev.map((x, j) => j === i ? updated : x))}
                  onRemove={() => setAllocations(prev => prev.filter((_, j) => j !== i))}
                />
              ))}
            </div>
            <div className="text-xs font-semibold text-muted-foreground">
              Remaining: <span className={remaining > 0.01 ? "text-amber-600" : "text-emerald-600"}>{fmt(remaining)}</span>
            </div>
          </div>

          <div className={`flex items-center justify-between p-3 rounded-md text-sm font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
            {balanced
              ? <span className="flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />Balanced — ready to save</span>
              : <span className="flex items-center gap-1"><AlertTriangle className="w-4 h-4" />Remaining: {fmt(remaining)}</span>
            }
            <span>Total: {fmt(txAmount)}</span>
          </div>

          {giftCardWorkerGap && (
            <div className="flex items-center gap-2 p-3 rounded-md bg-red-50 text-red-700 text-sm">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              A gift-card/cash (1099) allocation needs the worker it was for. Select a staff member on each flagged row.
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!balanced || giftCardWorkerGap || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {saveMutation.isPending ? "Saving..." : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}