import { filterAll } from "@/lib/paginatedFetch";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, Layers, Building2, AlertTriangle, CheckCircle2, User } from "lucide-react";
import { resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { applyDepositAcrossInvoices } from "@/lib/applyDepositAcrossInvoices";

function fmt(n) {
  return "$" + Math.abs(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
function depositReference(t) {
  return t?.check_number || t?.external_id || t?.description || "";
}

/**
 * PayerLumpBatchDialog — apply ONE lump deposit across MANY open invoices
 * spanning residents and LLCs (the payer-remittance case; MasterCare is the
 * common one, hence the original name).
 *
 * Candidate set, either:
 *   (a) `invoices` prop supplied — the caller already picked the set (the
 *       CandidateInvoiceDialog multi-select spanning residents). Used as-is; the
 *       MasterCare query is skipped entirely.
 *   (b) no `invoices` prop — legacy behaviour, unchanged: every open/overdue
 *       MasterCare invoice with a positive balance, across all residents and
 *       LLCs (a lump is NOT LLC-scoped).
 *
 * Posting routes through the shared applyDepositAcrossInvoices helper, so each
 * payment is stamped with the deposit's bank_transaction_id + a shared reference
 * exactly like the single-resident path — keeping reversal/un-reconcile
 * consistent.
 *
 * Partial is allowed (with a warning): the operator can apply less than the full
 * deposit. On a partial apply the deposit is NOT reconciled — it stays in the
 * open queue with its applied payments linked, so a later run can finish it.
 * "Already applied" is recomputed from the linked payments on every open, so the
 * running total stays correct across re-runs.
 */
export default function PayerLumpBatchDialog({
  open,
  onOpenChange,
  deposit,
  payerAliases = [],
  facilityMap = {},
  residentById = {},
  llcLabel = (x) => x,
  invoices = null,
  onSuccess,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [allocations, setAllocations] = useState({}); // invoiceId -> amount string
  const [step, setStep] = useState("entry"); // "entry" | "partial_confirm"

  const depositAmount = useMemo(() => round2(Math.abs(Number(deposit?.amount) || 0)), [deposit]);

  // An injected set means the caller already chose the invoices (the ranked
  // candidate picker); the MasterCare discovery query is then skipped entirely.
  const hasInjectedSet = Array.isArray(invoices);

  // MasterCare = every payer alias whose canonical starts with "mastercare"
  // (covers mastercare_recuperative + mastercare_long_term).
  const masterCareAliasIds = useMemo(
    () => payerAliases.filter(a => (a.canonical || "").toLowerCase().startsWith("mastercare")).map(a => a.id),
    [payerAliases],
  );

  // All OPEN MasterCare invoices, across residents AND LLCs (no LLC scope).
  // Disabled when an invoice set was injected.
  const { data: queriedInvoices = [], isLoading: isLoadingQuery } = useQuery({
    queryKey: ["mastercare-open-invoices", masterCareAliasIds],
    queryFn: () => filterAll("AccountingInvoice", { payer_alias_id: { $in: masterCareAliasIds }, status: { $in: ["open", "overdue"] } }, "-date"),
    enabled: open && !hasInjectedSet && masterCareAliasIds.length > 0,
  });

  const rawInvoices = hasInjectedSet ? invoices : queriedInvoices;
  const isLoading = hasInjectedSet ? false : isLoadingQuery;

  // Payments already linked to THIS deposit (so re-runs show the right remaining).
  // Exclude soft-deleted (voided) allocations: a voided prior application should
  // free its budget back up, not keep counting against this deposit's remaining.
  const { data: linkedPayments = [], isLoading: loadingLinked } = useQuery({
    queryKey: ["deposit-linked-payments", deposit?.id],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ bank_transaction_id: deposit.id }, "-payment_date", 1000)
      .then(rows => (rows || []).filter(p => !p.is_soft_deleted)),
    enabled: open && !!deposit?.id,
  });

  const appliedSoFar = useMemo(
    () => round2(linkedPayments.reduce((s, p) => s + Math.abs(Number(p.amount) || 0), 0)),
    [linkedPayments],
  );
  // Budget available to allocate in THIS run.
  const runBudget = useMemo(() => round2(Math.max(0, depositAmount - appliedSoFar)), [depositAmount, appliedSoFar]);

  const eligibleInvoices = useMemo(
    () => rawInvoices
      .filter(inv => (inv.balance || 0) > 0)
      .sort((a, b) => new Date(a.date) - new Date(b.date)),
    [rawInvoices],
  );

  // An injected set means the operator ALREADY chose these invoices in the
  // candidate picker, so seed each at its full balance (greedily capped by the
  // run budget) instead of making them retype every amount. Seeded once per
  // open + set, and only after the linked-payment read settles so the budget is
  // real. Everything downstream is untouched: the per-invoice balance errors and
  // the over-budget hard block judge these seeded numbers exactly as typed ones.
  const seededFor = useRef(null);
  useEffect(() => {
    if (!open) { seededFor.current = null; return; }
    if (!hasInjectedSet || loadingLinked) return;
    const key = `${deposit?.id || ""}:${eligibleInvoices.map(i => i.id).join(",")}`;
    if (seededFor.current === key) return;
    seededFor.current = key;
    let room = runBudget;
    const next = {};
    for (const inv of eligibleInvoices) {
      const amt = round2(Math.min(inv.balance || 0, room));
      if (amt <= 0) break;
      next[inv.id] = amt.toFixed(2);
      room = round2(room - amt);
    }
    setAllocations(next);
  }, [open, hasInjectedSet, loadingLinked, deposit?.id, eligibleInvoices, runBudget]);

  // Group by resident for display.
  const groups = useMemo(() => {
    const byResident = new Map();
    for (const inv of eligibleInvoices) {
      const key = inv.resident_id || "__none__";
      if (!byResident.has(key)) byResident.set(key, []);
      byResident.get(key).push(inv);
    }
    return [...byResident.entries()].map(([residentId, invoices]) => ({ residentId, invoices }));
  }, [eligibleInvoices]);

  const totalAllocated = useMemo(
    () => round2(Object.values(allocations).reduce((s, v) => s + (parseFloat(v) || 0), 0)),
    [allocations],
  );
  const remaining = round2(runBudget - totalAllocated);

  const allocationErrors = useMemo(() => {
    const errs = {};
    for (const inv of eligibleInvoices) {
      const val = parseFloat(allocations[inv.id]) || 0;
      if (val > (inv.balance || 0) + 0.005) errs[inv.id] = `Exceeds balance ${fmt(inv.balance)}`;
    }
    return errs;
  }, [allocations, eligibleInvoices]);

  const hasErrors = Object.keys(allocationErrors).length > 0;
  const isOverBudget = totalAllocated > runBudget + 0.005;     // hard-blocked
  const hasAllocation = totalAllocated > 0.005;
  const isPartial = remaining > 0.005;                          // allowed + warned
  // Fully applied = this run closes out the whole deposit (prior + this run).
  const fullyApplied = round2(appliedSoFar + totalAllocated) >= depositAmount - 0.005;

  const canSubmit = hasAllocation && !hasErrors && !isOverBudget;

  const setAlloc = (id, v) => setAllocations(prev => ({ ...prev, [id]: v }));
  const applyFull = (inv) => {
    // Cap at the remaining run budget so a single click can't over-allocate.
    const already = parseFloat(allocations[inv.id]) || 0;
    const otherAllocated = round2(totalAllocated - already);
    const room = round2(Math.max(0, runBudget - otherAllocated));
    const amt = round2(Math.min(inv.balance || 0, room));
    if (amt > 0) setAlloc(inv.id, amt.toFixed(2));
  };

  const residentName = (rid) => {
    const r = residentById?.[rid];
    if (!r) return "Unknown resident";
    return `${r.last_name || ""}, ${r.first_name || ""}`.replace(/^,\s*|,\s*$/g, "").trim() || "Unnamed resident";
  };
  const facilityLabel = (fid) => {
    const f = facilityMap?.[fid];
    if (!f) return null;
    return f.home_number ? `#${f.home_number} ${f.name}` : f.name;
  };

  const submitMutation = useMutation({
    mutationFn: async () => {
      const user = await resolveCurrentActor(base44);
      const lines = eligibleInvoices
        .filter(inv => parseFloat(allocations[inv.id]) > 0)
        .map(inv => ({ invoice: inv, amount: round2(parseFloat(allocations[inv.id])) }));

      const { residentIds } = await applyDepositAcrossInvoices({
        deposit,
        lines,
        method: "ach",
        reference: depositReference(deposit) || undefined,
        paymentDate: deposit?.transaction_date || format(new Date(), "yyyy-MM-dd"),
        user,
        notes: "MasterCare batch",
        // Only flip the deposit to reconciled when this run closes it out. On a
        // partial apply we leave the deposit open (payments stay linked) so the
        // remainder can be matched later.
        reconcileDeposit: fullyApplied,
      });

      // Collections balance sync — once per distinct resident touched. Wrapped:
      // a sync failure never rolls back the posted payments.
      for (const rid of residentIds) {
        try { await syncCollectionBalanceFromInvoices(rid); }
        catch (e) { console.warn("[PayerLumpBatchDialog] collection sync failed for", rid, e?.message); }
      }
      return { count: lines.length, fullyApplied };
    },
    onSuccess: ({ count, fullyApplied: full }) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["mastercare-open-invoices"] });
      qc.invalidateQueries({ queryKey: ["candidate-invoices"] });
      qc.invalidateQueries({ queryKey: ["deposit-linked-payments", deposit?.id] });
      toast({
        title: "Payer lump applied",
        description: `${fmt(totalAllocated)} applied across ${count} invoice${count === 1 ? "" : "s"}.${
          full ? " Deposit fully reconciled." : ` Deposit stays open — ${fmt(remaining)} remaining.`
        }`,
      });
      onSuccess?.();
    },
    onError: (err) => {
      setStep("entry");
      toast({ title: "Batch apply failed", description: err.message, variant: "destructive" });
    },
  });

  const handleConfirmClick = () => {
    if (!canSubmit) return;
    if (isPartial) setStep("partial_confirm");
    else submitMutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-600" />
            {hasInjectedSet
              ? "Payer Lump — Apply Deposit Across Selected Invoices"
              : "Payer Lump — Apply Deposit Across MasterCare Invoices"}
          </DialogTitle>
        </DialogHeader>

        {/* ── PARTIAL CONFIRM ─────────────────────────────────────────── */}
        {step === "partial_confirm" && (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-800">Partial application</p>
                <p className="text-sm text-amber-700 mt-1">
                  Applying <strong>{fmt(totalAllocated)}</strong> of the {fmt(runBudget)} available.
                  {" "}<strong>{fmt(remaining)}</strong> will be left unapplied — the deposit stays open so
                  you can match the rest later. No cash-on-account is created.
                </p>
              </div>
            </div>
            <DialogFooter className="flex-col sm:flex-row gap-2 pt-2">
              <Button variant="outline" onClick={() => setStep("entry")}>← Go Back</Button>
              <Button
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={submitMutation.isPending}
                onClick={() => submitMutation.mutate()}
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : `Apply ${fmt(totalAllocated)} · leave ${fmt(remaining)} open`}
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* ── ENTRY ───────────────────────────────────────────────────── */}
        {step === "entry" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
              <Building2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                <strong className="text-emerald-700">{fmt(deposit?.amount)}</strong>
                {" · "}{deposit?.transaction_date ? format(parseISO(deposit.transaction_date), "MMM d, yyyy") : "—"}
                {" · "}{depositReference(deposit) || "—"}
                {appliedSoFar > 0.005 && (
                  <span className="ml-2 text-amber-700">· {fmt(appliedSoFar)} already applied</span>
                )}
              </span>
            </div>

            {!hasInjectedSet && masterCareAliasIds.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-8 border rounded-md bg-muted/20">
                No MasterCare payer alias found (canonical starting with “mastercare”).
              </div>
            ) : isLoading ? (
              <div className="flex justify-center py-10"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
            ) : eligibleInvoices.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-8 border rounded-md bg-muted/20">
                {hasInjectedSet
                  ? "None of the selected invoices still has a balance."
                  : "No open MasterCare invoices with a balance."}
              </div>
            ) : (
              <div className="space-y-4">
                {groups.map(({ residentId, invoices }) => (
                  <div key={residentId} className="border rounded-md overflow-hidden">
                    <div className="px-3 py-2 bg-muted/40 flex items-center gap-2 text-sm font-medium">
                      <User className="w-3.5 h-3.5 text-muted-foreground" />
                      {residentName(residentId)}
                    </div>
                    <div className="divide-y">
                      {invoices.map(inv => {
                        const facLabel = facilityLabel(inv.facility_id);
                        const allocated = parseFloat(allocations[inv.id]) || 0;
                        const error = allocationErrors[inv.id];
                        return (
                          <div key={inv.id} className={`px-3 py-2.5 ${error ? "bg-red-50" : allocated > 0 ? "bg-emerald-50/50" : ""}`}>
                            <div className="flex items-center gap-3">
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-medium">{inv.number || "—"}</span>
                                  <Badge variant="outline" className="text-xs bg-orange-50 text-orange-700 border-orange-200">
                                    {fmt(inv.balance)} due
                                  </Badge>
                                  {facLabel && (
                                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                      <Building2 className="w-3 h-3 shrink-0" />{facLabel}
                                    </span>
                                  )}
                                  <span className="text-[10px] text-muted-foreground font-mono">{llcLabel(inv.llc_id)}</span>
                                </div>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {inv.date ? format(new Date(inv.date), "MMM d, yyyy") : "—"}
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <Button
                                  type="button" variant="outline" size="sm"
                                  className="h-7 text-[11px] px-2"
                                  onClick={() => applyFull(inv)}
                                >
                                  Full
                                </Button>
                                <span className="text-sm text-muted-foreground">$</span>
                                <Input
                                  type="number" step="0.01" min="0" max={inv.balance || 0}
                                  value={allocations[inv.id] || ""}
                                  onChange={e => setAlloc(inv.id, e.target.value)}
                                  placeholder="0.00"
                                  className={`w-28 text-right ${error ? "border-red-400" : allocated > 0 ? "border-emerald-400" : ""}`}
                                />
                              </div>
                            </div>
                            {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Sticky running total */}
            <div className="sticky bottom-0 bg-background pt-2">
              <div className={`border rounded-md px-3 py-2.5 flex items-center justify-between text-sm font-semibold
                ${isOverBudget ? "bg-red-50 text-red-700" :
                  remaining <= 0.005 && hasAllocation ? "bg-emerald-50 text-emerald-700" :
                  hasAllocation ? "bg-amber-50 text-amber-700" : "text-foreground"}`}>
                <span className="flex items-center gap-1.5">
                  {isOverBudget ? <AlertTriangle className="w-3.5 h-3.5" />
                    : remaining <= 0.005 && hasAllocation ? <CheckCircle2 className="w-3.5 h-3.5" /> : null}
                  Applied {fmt(totalAllocated)} of {fmt(runBudget)}
                </span>
                <span>{isOverBudget ? `Over by ${fmt(-remaining)}` : `Remaining ${fmt(remaining)}`}</span>
              </div>
              {isOverBudget && (
                <p className="text-xs text-red-700 mt-1.5">✗ Allocations exceed the deposit. Reduce amounts.</p>
              )}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                onClick={handleConfirmClick}
                disabled={!canSubmit || submitMutation.isPending}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : isPartial ? `Review partial →` : `Apply ${fmt(totalAllocated)}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
