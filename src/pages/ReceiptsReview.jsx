import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { CheckCircle2, AlertTriangle, FileText, Plus, Upload, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useActor } from "@/hooks/useActor";
import { AllocationRow } from "@/pages/ExpenseCoding";
import ReceiptLink from "@/components/billing/ReceiptLink";
import { allocationsHaveGiftCardWorkerGap } from "@/lib/contractorWelfare";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Resolve a human label for a receipt's card. CardHolder has no `name` column —
// it carries `card_nickname` + `card_last_four`. Prefer the nickname, then the
// holder's last-4, then the last-4 captured on the linked bank transaction.
function cardholderLabel(cardholder, transaction) {
  if (cardholder?.card_nickname) return cardholder.card_nickname;
  const last4 = cardholder?.card_last_four || transaction?.card_last_four;
  if (last4) return `Card ending in ${last4}`;
  return "Unknown";
}

// Render a GL code as "<code> — <category name>" by matching expense_category.code.
// Unmatched codes show the raw code with a subtle hint so the accountant notices.
function glCodeLabel(glCode, categoryByCode) {
  if (!glCode) return { code: "—", name: null, unrecognized: false };
  const cat = categoryByCode[glCode];
  return { code: glCode, name: cat?.name || null, unrecognized: !cat };
}

// Maps the cardholder-selected GL code string to an expense_category id.
// ChartOfAccounts and ExpenseCategory are the SAME `expense_category` table,
// which is GLOBAL (no llc_id column; active rows only — the column is `active`).
// We match on `.code`; the fetch already scopes to active rows. Only a single
// unambiguous match is auto-applied; 0 or >1 leaves it blank so the accountant picks.
function mapGlCodeToCategoryId(categories, glCode) {
  if (!glCode) return "";
  const matches = categories.filter(c => c.code === glCode);
  return matches.length === 1 ? matches[0].id : "";
}

// Suggest a distinctive merchant keyword for a "remember this category" rule.
// Pulls the first alphanumeric token of length >= 3 from the vendor/description
// (e.g. "CCLD*CHILD SUPPORT" -> "CCLD"). The accountant can edit it before save;
// the rule matches as a whole-word substring, so a short token is fine.
function defaultRuleKeyword(name) {
  const tokens = (name || "").toUpperCase().match(/[A-Z0-9]{3,}/g) || [];
  return tokens[0] || (name || "").trim();
}

function ApproveReceiptModal({ receipt, transaction, cardholder, categories, facilities, residents, staff, onClose, onApproved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useActor();

  const reconciled = transaction.reconciled || transaction.status === "reconciled";
  const alreadyCoded = transaction.status === "coded";

  const mappedCategoryId = useMemo(
    () => mapGlCodeToCategoryId(categories, receipt.gl_code_selected),
    [categories, receipt.gl_code_selected],
  );

  // The cardholder may have split the charge across homes/GL codes at submission
  // (receipt.cardholder_splits: [{ facility_id, gl_code, amount, resident_id?,
  // reimbursable? }]). When present, seed one allocation row per split (GL code
  // mapped to a category) so the accountant starts from the cardholder's intent —
  // still fully editable below. A resident-attributed line carries its resident_id
  // through (reimbursable lines already arrive as GL 960 → the 960 category), so a
  // 960 allocation with a resident_id is queryable later for back-billing. Older
  // splits without these keys read as resident_id=null (backward compatible).
  const initialAllocations = useMemo(() => {
    const splits = Array.isArray(receipt.cardholder_splits) ? receipt.cardholder_splits : [];
    if (splits.length > 0) {
      return splits.map(s => ({
        facility_id: s.facility_id || receipt.facility_id || transaction.facility_id || "",
        expense_category_id: mapGlCodeToCategoryId(categories, s.gl_code),
        resident_id: s.resident_id || null,
        staff_id: null,
        amount: Math.abs(Number(s.amount) || 0),
        notes: receipt.notes_from_cardholder || "",
      }));
    }
    return [
      {
        facility_id: receipt.facility_id || transaction.facility_id || "",
        expense_category_id: mappedCategoryId,
        resident_id: null,
        staff_id: null,
        amount: Math.abs(transaction.amount || 0),
        notes: receipt.notes_from_cardholder || "",
      },
    ];
  }, [receipt, transaction, categories, mappedCategoryId]);

  const [vendorName, setVendorName] = useState(transaction.vendor_name || receipt.vendor_name || "");
  const [allocations, setAllocations] = useState(initialAllocations);

  // (B) Replace-receipt: the live primary attachment URL, editable via re-upload.
  const fileRef = useRef(null);
  const [receiptUrl, setReceiptUrl] = useState(receipt.receipt_url || "");
  const [uploadingReceipt, setUploadingReceipt] = useState(false);

  // (A) Remember-this-category: optionally create/update a vendor_rule on approve.
  const [rememberRule, setRememberRule] = useState(false);
  const [ruleKeyword, setRuleKeyword] = useState(
    () => defaultRuleKeyword(transaction.vendor_name || transaction.description || receipt.vendor_name || ""),
  );

  const txAmount = Math.abs(transaction.amount || 0);
  const totalAllocated = allocations.reduce((s, a) => s + (a.amount || 0), 0);
  const remaining = Math.round((txAmount - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const allCategorized = allocations.every(a => a.expense_category_id && a.facility_id);
  const giftCardWorkerGap = allocationsHaveGiftCardWorkerGap(categories, allocations);

  // The rule remembers ONE category, so only offer it for a single categorized row.
  const ruleEligible = allocations.length === 1 && !!allocations[0].expense_category_id;

  const uploadReplacementMutation = useMutation({
    mutationFn: async (file) => {
      const ext = (file.name || "file").split(".").pop();
      // Same bucket + path convention as ReceiptSubmission / CodingModal.
      const path = `receipts/${receipt.id}/${Date.now()}-replace.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, file, { upsert: false });
      if (error) throw new Error(error.message);
      return supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
    },
    onMutate: () => setUploadingReceipt(true),
    onSuccess: (url) => {
      setReceiptUrl(url);
      setUploadingReceipt(false);
      toast({ title: "Receipt replaced" });
    },
    onError: (err) => {
      setUploadingReceipt(false);
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async () => {
      // Re-fetch the transaction so a parallel reconcile can't be raced past.
      const fresh = (await base44.entities.BankTransaction.filter({ id: transaction.id }))[0] || transaction;
      if (fresh.reconciled || fresh.status === "reconciled") {
        throw new Error("This transaction was reconciled and can no longer be coded.");
      }
      if (allocations.some(a => a.resident_id && a.staff_id)) {
        throw new Error("Cannot allocate to both resident and staff in the same row.");
      }
      if (allocationsHaveGiftCardWorkerGap(categories, allocations)) {
        throw new Error("Gift card/cash (1099) allocations require a worker. Select the staff member each gift-card row was for.");
      }

      // (a) Copy the receipt onto the bank transaction. Status flip is reserved
      // for validateAndCodeTransaction. Uses the (possibly replaced) receiptUrl.
      await base44.entities.BankTransaction.update(transaction.id, {
        receipt_url: receiptUrl || null,
        vendor_name: vendorName,
      });

      // (b) Idempotent: wipe any prior allocations before re-creating.
      const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: transaction.id });
      if (prior.length > 0) {
        await Promise.all(prior.map(a => base44.entities.TransactionAllocation.delete(a.id)));
      }

      // (c) Create the (possibly split) allocation rows.
      for (const alloc of allocations) {
        await base44.entities.TransactionAllocation.create({
          facility_id: alloc.facility_id,
          expense_category_id: alloc.expense_category_id,
          resident_id: alloc.resident_id || null,
          staff_id: alloc.staff_id || null,
          amount: alloc.amount,
          notes: alloc.notes || null,
          bank_transaction_id: transaction.id,
        });
      }

      // (d) Server validation: sum == amount + same-LLC; flips status='coded'.
      const res = await base44.functions.invoke("validateAndCodeTransaction", {
        bank_transaction_id: transaction.id,
      });
      const data = res?.data ?? res;
      if (data?.success !== true) {
        const details = data?.details
          || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
              ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
              : "");
        // STOP — leave the receipt 'submitted' so it stays retryable.
        throw new Error([data?.error || "Could not code transaction", details].filter(Boolean).join(" — "));
      }

      // (e) Only on success: mark the receipt approved (persist any replaced URL).
      await base44.entities.ReceiptPending.update(receipt.id, {
        status: "approved",
        approved_at: new Date().toISOString(),
        approved_by: user?.id || null,
        receipt_url: receiptUrl || receipt.receipt_url || null,
      });

      // (f) Optional: remember this category for future charges from this merchant.
      // Reuses the existing vendor_rule machinery (match_pattern/match_type/
      // category_id) that CodingModal + the importer already auto-suggest from.
      // Category-only (no facility_id) and substring match — suggests, never codes.
      if (rememberRule && ruleEligible) {
        const keyword = (ruleKeyword || "").trim();
        const categoryId = allocations[0].expense_category_id;
        if (keyword && categoryId) {
          try {
            const llc_id = transaction.llc_id || receipt.llc_id || null;
            const existing = await listAll("VendorRule", "-created_date");
            const dupe = existing.find(r =>
              (r.match_pattern || "").trim().toLowerCase() === keyword.toLowerCase() &&
              (r.llc_id || null) === llc_id,
            );
            if (dupe) {
              await base44.entities.VendorRule.update(dupe.id, { category_id: categoryId, active: true });
            } else {
              await base44.entities.VendorRule.create({
                match_pattern: keyword,
                match_type: "substring",
                category_id: categoryId,
                facility_id: null,
                llc_id,
                priority: 0,
                active: true,
                notes: "Created from Receipts Review approval",
              });
            }
          } catch (err) {
            // Non-fatal: the receipt is already approved; surface but don't roll back.
            console.warn("[ReceiptsReview] vendor rule save failed", err?.message);
          }
        }
      }
    },
    onSuccess: () => {
      // (g) Refresh every affected surface.
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      qc.invalidateQueries({ queryKey: ["receipts-pending"] });
      qc.invalidateQueries({ queryKey: ["receipts-review"] });
      qc.invalidateQueries({ queryKey: ["vendor-rules"] });
      toast({ title: "Receipt approved & transaction coded" });
      onApproved();
    },
    onError: err => toast({ title: "Approval failed", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Approve Receipt & Code Transaction</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="p-3 bg-muted/30 rounded-md text-sm">
            <p className="font-medium">{transaction.description || receipt.vendor_name}</p>
            <p className="text-muted-foreground text-xs mt-1">
              {transaction.transaction_date ? format(parseISO(transaction.transaction_date), "MMM d, yyyy") : ""} · {fmt(transaction.amount)} · {cardholderLabel(cardholder, transaction)}
            </p>
          </div>

          {reconciled && (
            <div className="flex items-center gap-2 p-3 rounded-md bg-red-50 text-red-700 text-sm">
              <AlertTriangle className="w-4 h-4" />
              This transaction is reconciled and can no longer be coded.
            </div>
          )}
          {!reconciled && alreadyCoded && (
            <div className="flex items-center gap-2 p-3 rounded-md bg-amber-50 text-amber-700 text-sm">
              <AlertTriangle className="w-4 h-4" />
              This transaction is already coded. Approving will overwrite its existing allocations.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs mb-1 block">Vendor Name (normalized)</Label>
              <Input className="h-8 text-sm" value={vendorName} onChange={e => setVendorName(e.target.value)} placeholder="e.g. Costco, PG&E" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Receipt</Label>
              <div className="flex items-center gap-2">
                {receiptUrl ? (
                  <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs gap-1 justify-start h-8 px-2">
                    <FileText className="w-3 h-3" />
                    <ReceiptLink url={receiptUrl} className="underline truncate" fallback={<span className="truncate">Receipt on file</span>}>View Receipt</ReceiptLink>
                  </Badge>
                ) : (
                  <p className="text-xs text-muted-foreground h-8 flex items-center">No receipt file attached</p>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1"
                  disabled={uploadingReceipt}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploadingReceipt ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                  {receiptUrl ? "Replace" : "Upload"}
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) uploadReplacementMutation.mutate(f);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>
          </div>

          <div className="text-xs text-muted-foreground">
            Cardholder selected GL code <span className="font-mono font-semibold">{receipt.gl_code_selected || "—"}</span>
            {!mappedCategoryId && receipt.gl_code_selected && (
              <span className="text-amber-600"> — no unique match in this LLC; pick a category below.</span>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <Label className="text-xs font-semibold">Allocations</Label>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() =>
                setAllocations(a => [...a, {
                  facility_id: receipt.facility_id || transaction.facility_id || "",
                  expense_category_id: "",
                  resident_id: null,
                  staff_id: null,
                  amount: remaining > 0 ? remaining : 0,
                  notes: "",
                }])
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
                  facilities={facilities}
                  residents={residents}
                  staff={staff}
                  onChange={updated => setAllocations(prev => prev.map((x, j) => j === i ? updated : x))}
                  onRemove={() => setAllocations(prev => prev.filter((_, j) => j !== i))}
                />
              ))}
            </div>
          </div>

          {/* (A) Remember-this-category: create/update a vendor rule on approve. */}
          {ruleEligible && (
            <div className="rounded-md border bg-muted/20 p-3 space-y-2">
              <div className="flex items-start gap-2">
                <Checkbox id="remember-rule" checked={rememberRule} onCheckedChange={v => setRememberRule(!!v)} className="mt-0.5" />
                <div className="space-y-2 flex-1">
                  <Label htmlFor="remember-rule" className="text-xs font-medium leading-snug cursor-pointer">
                    Remember: always suggest this category for{" "}
                    <span className="font-mono">{ruleKeyword || "this vendor"}</span> charges
                  </Label>
                  {rememberRule && (
                    <div>
                      <Label className="text-[11px] text-muted-foreground mb-1 block">Match keyword (substring)</Label>
                      <Input
                        className="h-8 text-sm font-mono"
                        value={ruleKeyword}
                        onChange={e => setRuleKeyword(e.target.value)}
                        placeholder="e.g. CCLD"
                      />
                      <p className="text-[11px] text-muted-foreground mt-1">
                        Future charges whose description contains this keyword will pre-fill this category for review (it suggests, never auto-codes). Facility is not remembered.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className={`flex items-center justify-between p-3 rounded-md text-sm font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
            {balanced ? (
              <span className="flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />Balanced — ready to approve</span>
            ) : (
              <span className="flex items-center gap-1"><AlertTriangle className="w-4 h-4" />Remaining: {fmt(remaining)}</span>
            )}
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
          <Button
            disabled={reconciled || !balanced || !allCategorized || giftCardWorkerGap || approveMutation.isPending}
            onClick={() => approveMutation.mutate()}
          >
            {approveMutation.isPending ? "Approving..." : "Approve & Code"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ReceiptsReview() {
  const [approving, setApproving] = useState(null); // { receipt, transaction, cardholder }

  const { data: receipts = [], isLoading } = useQuery({
    queryKey: ["receipts-review"],
    queryFn: () => base44.entities.ReceiptPending.filter({ status: "submitted" }, "-submitted_at"),
  });
  const { data: cardholders = [] } = useQuery({ queryKey: ["cardholders"], queryFn: () => base44.entities.CardHolder.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: categories = [] } = useQuery({ queryKey: ["expense-categories"], queryFn: () => filterAll("ExpenseCategory", { active: true }, "code") });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });

  const txIds = useMemo(
    () => [...new Set(receipts.map(r => r.bank_transaction_id).filter(Boolean))],
    [receipts],
  );
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "receipts-review", txIds],
    queryFn: () => base44.entities.BankTransaction.filter({ id: { $in: txIds } }),
    enabled: txIds.length > 0,
  });

  const cardholderMap = useMemo(() => Object.fromEntries(cardholders.map(c => [c.id, c])), [cardholders]);
  const txMap = useMemo(() => Object.fromEntries(transactions.map(t => [t.id, t])), [transactions]);
  // Last code wins on collisions, mirroring mapGlCodeToCategoryId's single-match intent.
  const categoryByCode = useMemo(() => Object.fromEntries(categories.map(c => [c.code, c])), [categories]);

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader
        title="Receipts Review"
        description="Approve cardholder-submitted receipts and code them into bank transactions."
      />

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : receipts.length === 0 ? (
        <EmptyState title="No receipts to review" description="Submitted receipts awaiting approval will appear here." />
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Submitted</TableHead>
                  <TableHead>Cardholder</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead>GL Code</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Receipt</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipts.map(r => {
                  const transaction = txMap[r.bank_transaction_id];
                  const cardholder = cardholderMap[r.cardholder_id];
                  const gl = glCodeLabel(r.gl_code_selected, categoryByCode);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.submitted_at ? format(parseISO(r.submitted_at), "MMM d, yyyy p") : "—"}
                      </TableCell>
                      <TableCell>{cardholderLabel(cardholder, transaction)}</TableCell>
                      <TableCell>{r.vendor_name || transaction?.description || "—"}</TableCell>
                      <TableCell className="text-xs">
                        <span className="font-mono">{gl.code}</span>
                        {gl.name ? (
                          <span className="text-muted-foreground"> — {gl.name}</span>
                        ) : gl.code !== "—" ? (
                          <span className="text-amber-600"> (unrecognized)</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right font-semibold">{fmt(r.amount)}</TableCell>
                      <TableCell>
                        {r.receipt_url ? (
                          <ReceiptLink url={r.receipt_url} className="text-primary underline text-xs" fallback={<span className="text-xs text-muted-foreground">On file</span>}>View</ReceiptLink>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {transaction ? (
                          <Button size="sm" onClick={() => setApproving({ receipt: r, transaction, cardholder })}>
                            Review &amp; code
                          </Button>
                        ) : (
                          <span className="text-xs text-amber-600">No linked transaction</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {approving && (
        <ApproveReceiptModal
          receipt={approving.receipt}
          transaction={approving.transaction}
          cardholder={approving.cardholder}
          categories={categories}
          facilities={facilities}
          residents={residents}
          staff={staff}
          onClose={() => setApproving(null)}
          onApproved={() => setApproving(null)}
        />
      )}
    </div>
  );
}
