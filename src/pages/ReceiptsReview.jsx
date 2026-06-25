import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { CheckCircle2, AlertTriangle, FileText, Plus } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useActor } from "@/hooks/useActor";
import { AllocationRow } from "@/pages/ExpenseCoding";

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

  const [vendorName, setVendorName] = useState(transaction.vendor_name || receipt.vendor_name || "");
  const [allocations, setAllocations] = useState([
    {
      facility_id: receipt.facility_id || transaction.facility_id || "",
      expense_category_id: mappedCategoryId,
      resident_id: null,
      staff_id: null,
      amount: Math.abs(transaction.amount || 0),
      notes: receipt.notes_from_cardholder || "",
    },
  ]);

  const txAmount = Math.abs(transaction.amount || 0);
  const totalAllocated = allocations.reduce((s, a) => s + (a.amount || 0), 0);
  const remaining = Math.round((txAmount - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const allCategorized = allocations.every(a => a.expense_category_id && a.facility_id);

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

      // (a) Copy the receipt onto the bank transaction. Status flip is reserved
      // for validateAndCodeTransaction.
      await base44.entities.BankTransaction.update(transaction.id, {
        receipt_url: receipt.receipt_url || null,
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

      // (e) Only on success: mark the receipt approved.
      await base44.entities.ReceiptPending.update(receipt.id, {
        status: "approved",
        approved_at: new Date().toISOString(),
        approved_by: user?.id || null,
      });
    },
    onSuccess: () => {
      // (f) Refresh every affected surface.
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      qc.invalidateQueries({ queryKey: ["receipts-pending"] });
      qc.invalidateQueries({ queryKey: ["receipts-review"] });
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
              {receipt.receipt_url ? (
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs gap-1 justify-start h-8 px-2">
                  <FileText className="w-3 h-3" />
                  <a href={receipt.receipt_url} target="_blank" rel="noopener noreferrer" className="underline truncate">View Receipt</a>
                </Badge>
              ) : (
                <p className="text-xs text-muted-foreground h-8 flex items-center">No receipt file attached</p>
              )}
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

          <div className={`flex items-center justify-between p-3 rounded-md text-sm font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
            {balanced ? (
              <span className="flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />Balanced — ready to approve</span>
            ) : (
              <span className="flex items-center gap-1"><AlertTriangle className="w-4 h-4" />Remaining: {fmt(remaining)}</span>
            )}
            <span>Total: {fmt(txAmount)}</span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={reconciled || !balanced || !allCategorized || approveMutation.isPending}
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
  const { data: categories = [] } = useQuery({ queryKey: ["expense-categories"], queryFn: () => base44.entities.ExpenseCategory.filter({ active: true }, "code", 1000) });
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
                          <a href={r.receipt_url} target="_blank" rel="noopener noreferrer" className="text-primary underline text-xs">View</a>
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
