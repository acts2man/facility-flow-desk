import React, { useState, useEffect, useMemo } from "react";
import { isCollectibleInvoice } from "@/lib/collectionsPredicate";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { format, parseISO } from "date-fns";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { resolveChildPayer } from "@/lib/collectionsPayer";

/**
 * AddPTPDialog — create a new promise to pay covering one or more invoices.
 *
 * Design (Collections PR-B):
 *   - Always-on invoice picker (not hidden behind a toggle).
 *   - Top section: amount + date + optional notes.
 *   - Invoice section lists the resident's open / overdue invoices with
 *     per-row checkbox + amount field. Checking an invoice defaults the
 *     amount to its full balance; user can edit. Unchecking clears + disables
 *     the amount input.
 *   - "Select All & Distribute" auto-fills oldest invoice first until the
 *     promise amount is exhausted (surplus stays unallocated).
 *   - Allocation indicator at the bottom of the invoice list turns green
 *     when allocated == promised, red otherwise. On save with mismatch a
 *     confirm dialog gates the write.
 *   - Save creates one PromiseToPay row per checked invoice, all sharing
 *     one promise_group_id (UUID). The PTPs tab groups by that field.
 *     Per-row kept/broken/partial status is derived in report logic; the old
 *     collectionsAutomation backend status flip was not ported into the
 *     restored run_collections_automation RPC (case creation/rollup only).
 *
 * No edit mode — clicking "Add PTP" always opens a fresh create flow. Edit /
 * void of existing promises is a separate future PR (tracked).
 */

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function genPromiseGroupId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Defensive fallback for older runtimes — matches the FacilityMatching
  // pattern's use of crypto.randomUUID but degrades cleanly if unavailable.
  return `pg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

export default function AddPTPDialog({ open, onOpenChange, collectionCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  // ── Form state ──────────────────────────────────────────────────────────
  const [amount, setAmount] = useState("");
  const [promiseDate, setPromiseDate] = useState("");
  const [notes, setNotes] = useState("");
  // allocations: { [invoiceId]: { checked: boolean, amount: string } }
  // Only stores entries for invoices the user has interacted with. Lookups
  // treat a missing entry as { checked: false, amount: "" }.
  const [allocations, setAllocations] = useState({});
  const [mismatchConfirmOpen, setMismatchConfirmOpen] = useState(false);
  const [submitError, setSubmitError] = useState(null);

  useEffect(() => {
    if (open) {
      setAmount("");
      setPromiseDate("");
      setNotes("");
      setAllocations({});
      setMismatchConfirmOpen(false);
      setSubmitError(null);
    }
  }, [open]);

  // ── Load the resident's recent invoices ────────────────────────────────
  // Same query key as CollectionCaseInvoiceList so the dialog shares cache —
  // opening the dialog right after viewing the Invoices tab is instant.
  const { data: rawInvoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", collectionCase?.resident_id, "for-collections"],
    queryFn: () => base44.entities.AccountingInvoice.filter(
      { resident_id: collectionCase.resident_id },
      "-date",
      200,
    ),
    enabled: open && !!collectionCase?.resident_id,
    staleTime: 30_000,
  });

  // Filter: same predicate the Invoices tab's "Unpaid" view uses — open or
  // overdue, positive balance, not a credit memo.
  const openInvoices = useMemo(() => {
    // Excludes invoices with funds in transit (intercompany transfer hold).
    return (rawInvoices || []).filter(i => isCollectibleInvoice(i));
  }, [rawInvoices]);

  // Sort oldest first so distribution order matches visual order.
  const sortedInvoices = useMemo(() => {
    return [...openInvoices].sort((a, b) => (a.date || "") > (b.date || "") ? 1 : -1);
  }, [openInvoices]);

  // Payer alias names, used to fill promise_to_pay.payer_name from the invoice's
  // payer_alias_id (accounting_invoice has no payer_name column). Shared
  // ["payer-aliases"] key, so this is usually already in cache.
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });
  const aliasNameById = useMemo(
    () => Object.fromEntries(payerAliases.map(a => [a.id, a.alias])),
    [payerAliases]
  );

  // ── Derived totals ──────────────────────────────────────────────────────
  const promisedAmount = useMemo(() => round2(amount), [amount]);

  const allocatedTotal = useMemo(() => {
    let sum = 0;
    for (const inv of sortedInvoices) {
      const alloc = allocations[inv.id];
      if (alloc?.checked) sum += parseFloat(alloc.amount) || 0;
    }
    return round2(sum);
  }, [allocations, sortedInvoices]);

  const checkedCount = useMemo(() => {
    let n = 0;
    for (const inv of sortedInvoices) {
      const alloc = allocations[inv.id];
      if (alloc?.checked && (parseFloat(alloc.amount) || 0) > 0) n += 1;
    }
    return n;
  }, [allocations, sortedInvoices]);

  const isMatched = Math.abs(allocatedTotal - promisedAmount) < 0.005;
  const overAllocated = allocatedTotal > promisedAmount + 0.005;
  const unassigned = round2(promisedAmount - allocatedTotal);

  // ── Per-invoice handlers ────────────────────────────────────────────────
  const toggleInvoice = (inv) => {
    setAllocations(prev => {
      const cur = prev[inv.id];
      if (cur?.checked) {
        return { ...prev, [inv.id]: { checked: false, amount: "" } };
      }
      return { ...prev, [inv.id]: { checked: true, amount: String(round2(inv.balance)) } };
    });
  };

  const updateAmount = (invId, val) => {
    // Edit auto-checks the row (a manually entered amount implies intent).
    setAllocations(prev => ({ ...prev, [invId]: { checked: true, amount: val } }));
  };

  // Select All & Distribute — oldest invoice first, fill each up to its
  // balance until the promise amount is exhausted. Surplus is left
  // unallocated; the indicator will show it.
  const selectAllAndDistribute = () => {
    let remaining = promisedAmount;
    const next = {};
    for (const inv of sortedInvoices) {
      if (remaining <= 0) {
        next[inv.id] = { checked: false, amount: "" };
        continue;
      }
      const balance = round2(inv.balance);
      const allocAmt = round2(Math.min(balance, remaining));
      if (allocAmt > 0) {
        next[inv.id] = { checked: true, amount: String(allocAmt) };
        remaining = round2(remaining - allocAmt);
      } else {
        next[inv.id] = { checked: false, amount: "" };
      }
    }
    setAllocations(next);
  };

  // ── Validation ──────────────────────────────────────────────────────────
  const validationError = useMemo(() => {
    if (!promisedAmount || promisedAmount <= 0) return "Promise amount is required.";
    if (!promiseDate) return "Promise date is required.";
    if (sortedInvoices.length === 0) return "No open invoices to apply a promise to.";
    if (checkedCount === 0) return "Select at least one invoice with a non-zero amount.";
    return null;
  }, [promisedAmount, promiseDate, sortedInvoices.length, checkedCount]);

  // ── Save mutation ───────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);

      const promiseGroupId = genPromiseGroupId();

      const me = await base44.auth.me().catch(() => null);
      const createdBy = me?.email || "system";

      // Build rows from checked allocations with positive amounts.
      const rows = sortedInvoices
        .map(inv => {
          const alloc = allocations[inv.id];
          if (!alloc?.checked) return null;
          const amt = parseFloat(alloc.amount) || 0;
          if (amt <= 0) return null;
          return { inv, amt };
        })
        .filter(Boolean);

      const successes = [];
      const failures = [];

      // Per-row try/catch: a single failure doesn't abort the rest. Operator
      // gets a clear count in the toast and can retry the partial.
      for (const { inv, amt } of rows) {
        try {
          // Payer comes from THIS invoice, never from the case. The case's
          // payer is only whoever owned its oldest overdue invoice, so copying
          // it here would mis-attribute every row on a multi-payer case. Null
          // when the invoice itself has no payer — see @/lib/collectionsPayer.
          const { payer_alias_id, payer_name } = resolveChildPayer({ invoice: inv, aliasNameById });
          const created = await base44.entities.PromiseToPay.create({
            collection_case_id: collectionCase.id,
            resident_id: collectionCase.resident_id,
            payer_alias_id,
            payer_name,
            llc_id: collectionCase.llc_id,
            invoice_id: inv.id,
            amount: amt,
            promise_date: promiseDate,
            status: "pending",
            notes: notes || undefined,
            promise_group_id: promiseGroupId,
            created_by: createdBy,
          });
          successes.push({ invoice: inv, amount: amt, ptp: created });
        } catch (err) {
          console.warn(`[AddPTPDialog] PromiseToPay create failed for invoice ${inv.id}:`, err?.message);
          failures.push({ invoice: inv, amount: amt, error: err?.message || String(err) });
        }
      }

      // Match the existing PR #160 convention: flip case status when a new
      // promise is created against an active case. Skip if case is already
      // payment_plan / final_demand / etc.
      if (successes.length > 0 && collectionCase.status === "active") {
        await base44.entities.CollectionCase.update(collectionCase.id, { status: "payment_plan" })
          .catch(err => console.warn(`[AddPTPDialog] CollectionCase status update failed: ${err?.message}`));
      }

      return {
        successes,
        failures,
        promiseGroupId,
        mismatch: !isMatched
          ? { promised: promisedAmount, allocated: allocatedTotal, unassigned }
          : null,
      };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["case-ptps", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["case-ptps"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });

      const { successes, failures, mismatch } = result;
      const n = successes.length;
      const totalSaved = successes.reduce((s, r) => s + (r.amount || 0), 0);
      let description = `$${totalSaved.toFixed(2)} across ${n} invoice${n === 1 ? "" : "s"}`;
      if (mismatch) {
        const lbl = mismatch.unassigned >= 0 ? "unassigned" : "over-allocated";
        description += ` · $${Math.abs(mismatch.unassigned).toFixed(2)} ${lbl}`;
      }
      if (failures.length > 0) {
        description += ` · ${failures.length} row${failures.length === 1 ? "" : "s"} failed`;
      }
      toast({
        title: failures.length > 0 ? "Promise to pay added (with errors)" : "Promise to pay added",
        description,
        variant: failures.length > 0 ? "destructive" : undefined,
      });
      onOpenChange(false);
    },
    onError: (err) => {
      setSubmitError(err?.message || String(err));
    },
  });

  const handleSaveClick = () => {
    if (validationError) {
      setSubmitError(validationError);
      return;
    }
    if (!isMatched) {
      setMismatchConfirmOpen(true);
      return;
    }
    saveMutation.mutate();
  };

  const confirmAndSave = () => {
    setMismatchConfirmOpen(false);
    saveMutation.mutate();
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add Promise to Pay</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-1">
            {/* TOP SECTION */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-sm">Promise amount <span className="text-red-500">*</span></Label>
                <div className="relative mt-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                  <Input type="number" min="0" step="0.01" className="pl-6" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" />
                </div>
              </div>
              <div>
                <Label className="text-sm">Promise date <span className="text-red-500">*</span></Label>
                <Input type="date" className="mt-1" value={promiseDate} onChange={e => setPromiseDate(e.target.value)} />
              </div>
            </div>
            <div>
              <Label className="text-sm">Notes</Label>
              <Textarea rows={2} className="mt-1" value={notes} onChange={e => setNotes(e.target.value)} placeholder='e.g. "Email confirmation from MasterCare for invoice 155135"' />
            </div>

            {/* INVOICE SECTION */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-sm">Apply to invoices <span className="text-red-500">*</span></Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={selectAllAndDistribute}
                  disabled={promisedAmount <= 0 || sortedInvoices.length === 0}
                >
                  Select All &amp; Distribute
                </Button>
              </div>

              {invoicesLoading ? (
                <div className="text-xs text-muted-foreground py-3">Loading invoices…</div>
              ) : sortedInvoices.length === 0 ? (
                <div className="text-xs text-muted-foreground py-3 px-3 rounded border bg-muted/30 text-center">
                  No open / overdue invoices to promise against.
                </div>
              ) : (
                <div className="border rounded-md divide-y max-h-64 overflow-y-auto">
                  {sortedInvoices.map(inv => {
                    const alloc = allocations[inv.id] || { checked: false, amount: "" };
                    const balanceFmt = `$${(inv.balance || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
                    return (
                      <div key={inv.id} className="flex items-start gap-3 py-2 px-3 text-sm">
                        <Checkbox
                          className="mt-1 shrink-0"
                          checked={alloc.checked}
                          onCheckedChange={() => toggleInvoice(inv)}
                          id={`ptp-inv-${inv.id}`}
                        />
                        <label htmlFor={`ptp-inv-${inv.id}`} className="flex-1 min-w-0 cursor-pointer">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-medium">{inv.number || "Draft"}</span>
                            <span className="text-xs text-muted-foreground">{balanceFmt} balance</span>
                          </div>
                          <div className="text-xs text-muted-foreground flex flex-wrap gap-3 mt-0.5">
                            {inv.date && <span>Issued {format(parseISO(inv.date), "MMM d, yyyy")}</span>}
                            {inv.due_date && <span>Due {format(parseISO(inv.due_date), "MMM d, yyyy")}</span>}
                          </div>
                        </label>
                        <div className="w-28 shrink-0">
                          <div className="relative">
                            <span className={`absolute left-2.5 top-1/2 -translate-y-1/2 text-xs ${alloc.checked ? "text-muted-foreground" : "text-muted-foreground/50"}`}>$</span>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              className="pl-5 h-8 text-xs text-right"
                              value={alloc.amount}
                              onChange={e => updateAmount(inv.id, e.target.value)}
                              disabled={!alloc.checked}
                              placeholder="0.00"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Allocation indicator */}
              {sortedInvoices.length > 0 && (
                <div
                  className={`flex items-center justify-between text-sm rounded border p-2 ${
                    promisedAmount <= 0
                      ? "border-border text-muted-foreground bg-muted/30"
                      : isMatched
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                      : "border-red-300 bg-red-50 text-red-800"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {promisedAmount > 0 && (isMatched ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />)}
                    <span>
                      Allocated <strong>${allocatedTotal.toFixed(2)}</strong> of promised <strong>${promisedAmount.toFixed(2)}</strong>
                      {!isMatched && promisedAmount > 0 && (
                        overAllocated
                          ? ` · $${(allocatedTotal - promisedAmount).toFixed(2)} over`
                          : ` · $${(promisedAmount - allocatedTotal).toFixed(2)} unassigned`
                      )}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {submitError && (
              <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              onClick={handleSaveClick}
              disabled={saveMutation.isPending || !!validationError}
              title={validationError || ""}
            >
              {saveMutation.isPending ? "Saving…" : "Save Promise"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Allocation mismatch confirm dialog */}
      <AlertDialog open={mismatchConfirmOpen} onOpenChange={setMismatchConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Allocation doesn't match promise</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <p>
                  You promised <strong>${promisedAmount.toFixed(2)}</strong> but allocated <strong>${allocatedTotal.toFixed(2)}</strong>
                  {overAllocated
                    ? <> across the selected invoices — <strong>${(allocatedTotal - promisedAmount).toFixed(2)}</strong> more than promised.</>
                    : <> — <strong>${(promisedAmount - allocatedTotal).toFixed(2)}</strong> unassigned.</>
                  }
                </p>
                <p className="mt-2">Save anyway? The promise will be recorded with the per-invoice amounts you entered.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go Back</AlertDialogCancel>
            <AlertDialogAction onClick={confirmAndSave}>Save Anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
