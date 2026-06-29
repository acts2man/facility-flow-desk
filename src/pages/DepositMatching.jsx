import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format, parseISO, differenceInCalendarDays } from "date-fns";
import { Search, ArrowDownToLine, Building2, Loader2, Plus, X, Tag, Link2, Unlink, CheckCircle2, Layers } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import PostPaymentSplitDialog from "@/components/billing/PostPaymentSplitDialog";
import MasterCareBatchDialog from "@/components/billing/MasterCareBatchDialog";
import { isDepositTransaction, accountTypeOf } from "@/lib/financeUtils";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// The deposit's best human-readable reference, mirroring the prefill order the
// PostPaymentSplitDialog uses for reference_number (#252).
function depositReference(t) {
  return t.check_number || t.external_id || t.description || "—";
}

// Resolved-state of a deposit, used to drive the mutually-exclusive actions.
// AR-matched (payments posted) and income/refund-coded (allocations posted) are
// DB-guarded to be mutually exclusive; this mirrors that block in the UI.
function depositState(t, codedTxIds) {
  if (t.has_matched_payments || t.status === "reconciled") return "ar_matched";
  if (t.status === "coded" || codedTxIds.has(t.id)) return "coded";
  return "open";
}

// ── Code Deposit dialog ──────────────────────────────────────────────────────
// Code an incoming deposit to income (real other-income: placement/consulting)
// OR to an expense category (a REFUND, which nets that expense down in the
// reports). Mirrors the expense-coding write path: wipe prior allocations →
// create new → validateAndCodeTransaction. On RPC rejection the just-created
// allocations are deleted so a rejected coding leaves NO phantom rows polluting
// the Profitability nets.
function CodeDepositDialog({ deposit, facilities, categories, onClose, onSuccess }) {
  const { toast } = useToast();
  const depositAmount = useMemo(() => Math.abs(Number(deposit?.amount) || 0), [deposit]);

  const [lines, setLines] = useState([
    { facility_id: deposit?.facility_id || "", category_id: "", amount: depositAmount.toFixed(2), notes: "" },
  ]);

  const setLine = (i, patch) => setLines(prev => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const addLine = () => setLines(prev => [...prev, { facility_id: "", category_id: "", amount: "", notes: "" }]);
  const removeLine = (i) => setLines(prev => prev.filter((_, idx) => idx !== i));

  const totalAllocated = useMemo(
    () => lines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0),
    [lines]
  );
  const remaining = depositAmount - totalAllocated;
  const balanced = Math.abs(remaining) < 0.005;
  const allLinesComplete = lines.every(l => l.facility_id && l.category_id && parseFloat(l.amount) > 0);
  const canSubmit = balanced && allLinesComplete && lines.length > 0;

  const facilityById = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const mutation = useMutation({
    mutationFn: async () => {
      // 1. Idempotent wipe of any prior allocations for this txn.
      const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: deposit.id });
      if (prior.length > 0) {
        await Promise.all(prior.map(p => base44.entities.TransactionAllocation.delete(p.id)));
      }

      // 2. Create the new allocation rows (amount stored POSITIVE, like expenses).
      const created = [];
      for (const l of lines) {
        const row = await base44.entities.TransactionAllocation.create({
          bank_transaction_id: deposit.id,
          facility_id: l.facility_id,
          expense_category_id: l.category_id,
          amount: parseFloat(l.amount),
          notes: l.notes || undefined,
        });
        created.push(row);
      }

      // 3. Validate + commit on the server (flips status to 'coded'). If the RPC
      // rejects (e.g. mixed account-types, sum mismatch, or the deposit is
      // already AR-matched), roll back the rows we just created so nothing
      // lingers to pollute Other Income / expense nets.
      let data;
      try {
        const res = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: deposit.id });
        data = res?.data ?? res;
      } catch (e) {
        data = { success: false, error: e?.message };
      }
      if (!data?.success) {
        await Promise.all(created.map(c => base44.entities.TransactionAllocation.delete(c.id).catch(() => {})));
        throw new Error(data?.error || data?.details || "Coding was rejected — no changes saved.");
      }
      return data;
    },
    onSuccess: () => {
      toast({ title: "Deposit coded", description: `${fmt(depositAmount)} coded across ${lines.length} line${lines.length === 1 ? "" : "s"}.` });
      onSuccess();
    },
    onError: (err) => {
      toast({ title: "Could not code deposit", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-emerald-600" />
            Code Deposit — Income or Refund
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              <strong className="text-emerald-700">{fmt(deposit?.amount)}</strong>
              {" · "}{deposit?.transaction_date ? format(parseISO(deposit.transaction_date), "MMM d, yyyy") : "—"}
              {" · "}{depositReference(deposit || {})}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Pick an <strong>income</strong> category for real income (placement / consulting / etc.), or the matching{" "}
            <strong>expense</strong> category for a refund — a refund nets that expense down in the reports.
          </p>

          <div className="space-y-3">
            {lines.map((l, i) => (
              <div key={i} className="border rounded-md p-3 space-y-2 relative">
                {lines.length > 1 && (
                  <Button
                    type="button" variant="ghost" size="icon"
                    className="h-6 w-6 absolute top-2 right-2 text-muted-foreground"
                    onClick={() => removeLine(i)}
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Facility *</Label>
                    <Select value={l.facility_id} onValueChange={v => setLine(i, { facility_id: v })}>
                      <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select facility..." /></SelectTrigger>
                      <SelectContent>
                        {[...facilities].sort((a, b) => (a.name || "").localeCompare(b.name || "")).map(f => (
                          <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Category *</Label>
                    <Select value={l.category_id} onValueChange={v => setLine(i, { category_id: v })}>
                      <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Income or expense..." /></SelectTrigger>
                      <SelectContent>
                        {categories.map(c => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.code} — {c.name}
                            <span className={`ml-1 text-[10px] ${accountTypeOf(c) === "income" ? "text-emerald-600" : "text-muted-foreground"}`}>
                              · {accountTypeOf(c) === "income" ? "income" : "refund/expense"}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Amount *</Label>
                    <Input
                      type="number" step="0.01" min="0"
                      value={l.amount}
                      onChange={e => setLine(i, { amount: e.target.value })}
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Note</Label>
                    <Input
                      value={l.notes}
                      onChange={e => setLine(i, { notes: e.target.value })}
                      placeholder="Optional..."
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between">
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={addLine}>
              <Plus className="w-3.5 h-3.5 mr-1" />Split line
            </Button>
            <div className={`text-xs font-medium ${balanced ? "text-emerald-700" : "text-amber-700"}`}>
              Allocated {fmt(totalAllocated)} / {fmt(depositAmount)}
              {!balanced && ` · ${remaining > 0 ? "under" : "over"} by ${fmt(remaining)}`}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!canSubmit || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Coding...</>
              : `Code ${fmt(depositAmount)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Reconcile Deposit dialog ─────────────────────────────────────────────────
// The THIRD money-in disposition: link this deposit (a bank credit) to an
// ALREADY-POSTED AccountingPayment — e.g. a check posted on arrival and
// deposited days later, or a legacy QuickBooks payment. Reconcile creates
// NOTHING client-side: it calls reconcile_deposit_to_payment(deposit, payment),
// which only sets payment.bank_transaction_id + flips the deposit to reconciled.
// No new payment, no allocation, no invoice change.
//
// Candidate ranking (best-first), 1:1 single-select for this build:
//   (1) exact amount  — |payment.amount| === |deposit.amount| within $0.005 (required for a top suggestion)
//   (2) check#/ref match — deposit.check_number === payment.reference_number (strongest tiebreaker)
//   (3) date proximity — deposit deposited 0–14 days AFTER payment_date (posted, then banked later)
function scoreCandidate(payment, deposit) {
  const depAmt = Math.abs(Number(deposit?.amount) || 0);
  const payAmt = Math.abs(Number(payment?.amount) || 0);
  const exactAmount = Math.abs(payAmt - depAmt) < 0.005;

  const depRef = (deposit?.check_number || "").trim();
  const payRef = (payment?.reference_number || "").trim();
  const checkMatch = !!depRef && !!payRef && depRef.toLowerCase() === payRef.toLowerCase();

  // Days between the posted payment and the bank deposit. Positive = deposit is
  // AFTER the payment (the expected check workflow); 0–14d is the sweet spot.
  let dayGap = null;
  if (deposit?.transaction_date && payment?.payment_date) {
    try { dayGap = differenceInCalendarDays(parseISO(deposit.transaction_date), parseISO(payment.payment_date)); }
    catch { dayGap = null; }
  }
  const datedWindow = dayGap !== null && dayGap >= 0 && dayGap <= 14;

  let score = 0;
  if (exactAmount) score += 100;
  if (checkMatch) score += 50;
  if (datedWindow) score += 20 - Math.min(20, Math.abs(dayGap)); // closer = higher
  else if (dayGap !== null) score += Math.max(0, 8 - Math.min(8, Math.abs(dayGap))); // partial credit near the window

  return { score, exactAmount, checkMatch, dayGap, datedWindow };
}

function ReconcileDepositDialog({ deposit, residentById, facilityMap, llcLabel, onClose, onSuccess }) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [includeAllLLCs, setIncludeAllLLCs] = useState(false);
  const [selectedId, setSelectedId] = useState("");

  const depAmount = Math.abs(Number(deposit?.amount) || 0);
  const scopedLlcId = !includeAllLLCs ? (deposit?.llc_id || undefined) : undefined;

  // Unlinked, non-soft-deleted payments are the reconcile candidates. Scope to
  // the deposit's LLC by default (clearable via the manual-search toggle).
  // bank_transaction_id: null -> PostgREST `.is(col, null)` in the entity adapter.
  const { data: candidates = [], isLoading } = useQuery({
    queryKey: ["reconcile-candidates", deposit?.id, scopedLlcId || "all"],
    queryFn: () => base44.entities.AccountingPayment.filter(
      { bank_transaction_id: null, ...(scopedLlcId ? { llc_id: scopedLlcId } : {}) },
      "-payment_date",
      1000,
    ),
    enabled: !!deposit,
  });

  const residentName = (rid) => {
    const r = residentById?.[rid];
    if (!r) return "Unknown resident";
    return `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed resident";
  };
  const contextLabel = (p) => {
    const fac = facilityMap?.[p.facility_id];
    // UI label keeps the #NN prefix convention used elsewhere in the queue.
    const facName = fac ? (fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name) : null;
    return facName || llcLabel(p.llc_id);
  };

  // Score every unlinked payment, then split into ranked suggestions (exact
  // amount) vs. the long tail surfaced only via manual search.
  const scored = useMemo(() => {
    const visible = (candidates || []).filter(p => !p.is_soft_deleted);
    return visible
      .map(p => ({ p, ...scoreCandidate(p, deposit) }))
      .sort((a, b) => b.score - a.score);
  }, [candidates, deposit]);

  const q = search.trim().toLowerCase();
  const matchesSearch = (row) => {
    if (!q) return true;
    const p = row.p;
    const hay = [
      residentName(p.resident_id),
      String(Math.abs(Number(p.amount) || 0).toFixed(2)),
      p.reference_number || "",
      p.method || "",
    ].join(" ").toLowerCase();
    return hay.includes(q);
  };

  // Suggestions = exact-amount candidates (the safe 1:1 set). Manual search
  // widens to ANY unlinked payment (amount need not match) so an operator can
  // still find an oddball.
  const suggestions = useMemo(
    () => scored.filter(r => r.exactAmount && matchesSearch(r)),
    [scored, q, deposit],
  );
  const searchResults = useMemo(
    () => (q ? scored.filter(r => !r.exactAmount && matchesSearch(r)) : []),
    [scored, q],
  );

  const mutation = useMutation({
    mutationFn: async (paymentId) => {
      // Reconcile is a pure server-side link. No client-side create/update of
      // payments, allocations, or invoices — the RPC owns all writes + guards.
      const res = await base44.functions.invoke("reconcileDepositToPayment", {
        deposit_id: deposit.id,
        payment_id: paymentId,
      });
      const data = res?.data ?? res;
      if (!data?.ok) {
        throw new Error(data?.error || "Reconcile was rejected — no changes saved.");
      }
      return data;
    },
    onSuccess: () => {
      toast({ title: "Deposit reconciled", description: `${fmt(depAmount)} linked to the posted payment. No new payment created.` });
      onSuccess();
    },
    onError: (err) => {
      toast({ title: "Could not reconcile", description: err.message, variant: "destructive" });
    },
  });

  const renderRow = (row) => {
    const { p, exactAmount, checkMatch, dayGap, datedWindow } = row;
    const selected = selectedId === p.id;
    return (
      <button
        key={p.id}
        type="button"
        onClick={() => setSelectedId(p.id)}
        className={`w-full text-left border rounded-md p-3 transition-colors ${
          selected ? "border-emerald-500 bg-emerald-50/60 ring-1 ring-emerald-500" : "hover:bg-muted/40"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {selected && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
            <span className="text-sm font-medium truncate">{residentName(p.resident_id)}</span>
            <span className="text-xs text-muted-foreground truncate">— {contextLabel(p)}</span>
          </div>
          <span className={`text-sm font-semibold shrink-0 ${exactAmount ? "text-emerald-700" : "text-foreground"}`}>
            {fmt(p.amount)}
          </span>
        </div>
        <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-muted-foreground">
          <span>{p.payment_date ? format(parseISO(p.payment_date), "MMM d, yyyy") : "—"}</span>
          {p.reference_number && <span>· Ref: {p.reference_number}</span>}
          {p.method && <span>· {p.method}</span>}
          {checkMatch && <Badge className="bg-emerald-100 text-emerald-700 text-[10px]">check # match</Badge>}
          {datedWindow && dayGap !== null && (
            <Badge className="bg-slate-100 text-slate-600 text-[10px]">
              deposited +{dayGap}d
            </Badge>
          )}
          {p.is_legacy_import && <Badge className="bg-amber-100 text-amber-700 text-[10px]">legacy</Badge>}
        </div>
      </button>
    );
  };

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-emerald-600" />
            Reconcile Deposit — Link to a Posted Payment
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              <strong className="text-emerald-700">{fmt(deposit?.amount)}</strong>
              {" · "}{deposit?.transaction_date ? format(parseISO(deposit.transaction_date), "MMM d, yyyy") : "—"}
              {" · "}{depositReference(deposit || {})}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            This deposit is the bank-side confirmation of a payment that was{" "}
            <strong>already posted</strong> (a check posted on arrival, or a legacy import).
            Linking it creates <strong>no new payment</strong> and does not change any invoice.
          </p>

          {/* Manual search fallback */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                placeholder="Search posted payments by resident, amount, or reference..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground whitespace-nowrap cursor-pointer">
              <input
                type="checkbox"
                checked={includeAllLLCs}
                onChange={e => { setIncludeAllLLCs(e.target.checked); setSelectedId(""); }}
              />
              All LLCs
            </label>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <Label className="text-xs text-muted-foreground">
                  Suggested matches (exact amount {fmt(depAmount)})
                </Label>
                <div className="space-y-2 mt-2">
                  {suggestions.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-4 border rounded-md bg-muted/20">
                      No exact-amount unlinked payments{q ? " for this search" : ""}.
                      {!includeAllLLCs && " Try enabling “All LLCs” or search manually below."}
                    </p>
                  ) : (
                    suggestions.map(renderRow)
                  )}
                </div>
              </div>

              {searchResults.length > 0 && (
                <div>
                  <Label className="text-xs text-muted-foreground">
                    Other unlinked payments matching “{search}” (amount differs — verify carefully)
                  </Label>
                  <div className="space-y-2 mt-2">
                    {searchResults.slice(0, 25).map(renderRow)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!selectedId || mutation.isPending}
            onClick={() => mutation.mutate(selectedId)}
          >
            {mutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Linking...</>
              : "Reconcile to selected payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function DepositMatching() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState("");
  // AR-match flow: deposit → resident → PostPaymentSplitDialog (#252).
  const [matchDeposit, setMatchDeposit] = useState(null);
  const [residentId, setResidentId] = useState("");
  // Income/refund coding flow.
  const [codeDeposit, setCodeDeposit] = useState(null);
  // Reconcile flow: link a deposit to an ALREADY-POSTED payment.
  const [reconcileDeposit, setReconcileDeposit] = useState(null);
  // MasterCare batch flow: apply one lump deposit across many payer invoices.
  const [batchDeposit, setBatchDeposit] = useState(null);

  // Credit deposits in any of the three relevant states so resolved deposits stay
  // visible with their state (the hard-block affordance), not just the open ones.
  const { data: pending = [], isLoading } = useQuery({
    queryKey: ["bank-transactions", "deposit-queue"],
    queryFn: () => base44.entities.BankTransaction.filter(
      { status: { $in: ["pending_coding", "coded", "reconciled"] } },
      "-transaction_date",
      2000,
    ),
  });

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: payerAliases = [] } = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  const { data: bankAccounts = [] } = useQuery({ queryKey: ["bank-accounts", "all"], queryFn: () => base44.entities.BankAccount.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const { data: allCategories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.filter({ active: true }, "code", 1000),
  });
  // All allocations → which deposits are already coded (have allocation rows).
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => base44.entities.TransactionAllocation.list("", 10000),
  });

  // Open invoices for the resident chosen in the match flow.
  const { data: residentInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const residentById = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bankAccountById = useMemo(() => Object.fromEntries(bankAccounts.map(b => [b.id, b])), [bankAccounts]);
  const codedTxIds = useMemo(() => new Set(allocations.map(a => a.bank_transaction_id)), [allocations]);
  // Categories codeable for a deposit: income (real income) + expense (refunds).
  // non_expense (9xx) is excluded — those are transfers/AR-settlement, not coding targets.
  const codeableCategories = useMemo(() => {
    const seen = new Map();
    allCategories
      .filter(c => { const t = accountTypeOf(c); return t === "income" || t === "expense"; })
      .forEach(c => { const k = `${c.code}-${c.name}`.toLowerCase(); if (!seen.has(k)) seen.set(k, c); });
    return [...seen.values()].sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [allCategories]);

  const llcLabel = useMemo(() => {
    const byCode = new Map();
    llcs.forEach(l => { byCode.set(l.llc_id, l); byCode.set(l.id, l); });
    return (id) => byCode.get(id)?.name || id || "—";
  }, [llcs]);

  const sortedResidents = useMemo(
    () => [...residents].sort((a, b) =>
      `${a.last_name || ""} ${a.first_name || ""}`.trim().localeCompare(`${b.last_name || ""} ${b.first_name || ""}`.trim())
    ),
    [residents]
  );

  // Credit deposits, optionally text-filtered. Resolved ones are kept (badged).
  const deposits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pending
      .filter(t => isDepositTransaction(t))
      .filter(t => !q
        || (t.description || "").toLowerCase().includes(q)
        || (t.vendor_name || "").toLowerCase().includes(q)
        || (t.check_number || "").toLowerCase().includes(q));
  }, [pending, search]);

  const openDeposits = useMemo(
    () => deposits.filter(t => depositState(t, codedTxIds) === "open"),
    [deposits, codedTxIds]
  );
  const totalOpen = useMemo(() => openDeposits.reduce((s, t) => s + Math.abs(t.amount || 0), 0), [openDeposits]);

  const selectedResident = useMemo(
    () => residents.find(r => r.id === residentId) || null,
    [residents, residentId]
  );

  const startMatch = (deposit) => {
    // Friendly pre-check mirroring the DB guard: an already-coded deposit cannot
    // be AR-matched. Surface a clean message instead of a raw DB error.
    if (depositState(deposit, codedTxIds) === "coded") {
      toast({
        title: "Already coded",
        description: "This deposit is coded to income/expense. Reverse the coding before matching it to invoices.",
        variant: "destructive",
      });
      return;
    }
    setMatchDeposit(deposit);
    setResidentId("");
  };

  const closeMatch = () => {
    setMatchDeposit(null);
    setResidentId("");
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
  };

  const closeCode = () => setCodeDeposit(null);
  const onCodeSuccess = () => {
    setCodeDeposit(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
  };

  const closeReconcile = () => setReconcileDeposit(null);
  const onReconcileSuccess = () => {
    setReconcileDeposit(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["accounting-payments"] });
  };

  // MasterCare lump: skip the single-resident picker and open the batch dialog.
  const startBatch = () => {
    if (!matchDeposit) return;
    setBatchDeposit(matchDeposit);
    setMatchDeposit(null);
    setResidentId("");
  };
  const closeBatch = () => setBatchDeposit(null);
  const onBatchSuccess = () => {
    setBatchDeposit(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    qc.invalidateQueries({ queryKey: ["accounting-payments"] });
  };

  // Un-reconcile: unlink the deposit from its payment(s) WITHOUT deleting them.
  // The RPC clears payment.bank_transaction_id and returns the deposit to
  // pending_coding so it re-enters the open queue.
  const unreconcileMutation = useMutation({
    mutationFn: async (deposit) => {
      const res = await base44.functions.invoke("unreconcileDeposit", { deposit_id: deposit.id });
      const data = res?.data ?? res;
      if (!data?.ok) throw new Error(data?.error || "Un-reconcile failed.");
      return data;
    },
    onSuccess: (data) => {
      toast({
        title: "Deposit un-reconciled",
        description: `${data?.payments_unlinked ?? 0} payment(s) unlinked (not deleted). Deposit returned to the queue.`,
      });
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
    },
    onError: (err) => toast({ title: "Could not un-reconcile", description: err.message, variant: "destructive" }),
  });

  const handleUnreconcile = (deposit) => {
    if (window.confirm("Un-reconcile this deposit? This unlinks it from the posted payment(s) — the payment is NOT deleted — and returns the deposit to the queue.")) {
      unreconcileMutation.mutate(deposit);
    }
  };

  return (
    <div>
      <PageHeader
        title="Deposit Matching"
        description={`${openDeposits.length} unresolved deposit${openDeposits.length === 1 ? "" : "s"} · ${fmt(totalOpen)} incoming`}
      />

      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search description, vendor, or check #..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : deposits.length === 0 ? (
            <EmptyState
              icon={ArrowDownToLine}
              title="No deposits"
              description="Incoming deposits to match to invoices or code as income/refunds will appear here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Description / Reference</TableHead>
                  <TableHead>Source Account</TableHead>
                  <TableHead>LLC</TableHead>
                  <TableHead className="w-64">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deposits.map(t => {
                  const ba = bankAccountById[t.bank_account_id];
                  const state = depositState(t, codedTxIds);
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-sm text-emerald-600">
                        +{fmt(t.amount)}
                      </TableCell>
                      <TableCell className="text-sm max-w-xs">
                        <div className="truncate">{t.description || "—"}</div>
                        {(t.check_number || t.external_id) && (
                          <div className="text-xs text-muted-foreground truncate">
                            Ref: {t.check_number || t.external_id}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {ba?.account_name || ba?.account_number || "—"}
                      </TableCell>
                      <TableCell className="text-sm">{llcLabel(t.llc_id)}</TableCell>
                      <TableCell>
                        {state === "ar_matched" ? (
                          <div className="flex items-center gap-2">
                            <Badge className="bg-emerald-100 text-emerald-700 text-xs">Matched / Reconciled</Badge>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => handleUnreconcile(t)}
                              disabled={unreconcileMutation.isPending}
                            >
                              <Unlink className="w-3 h-3 mr-1" />Un-reconcile
                            </Button>
                          </div>
                        ) : state === "coded" ? (
                          <div className="flex items-center gap-2">
                            <Badge className="bg-blue-100 text-blue-700 text-xs">Coded</Badge>
                            <Button size="sm" variant="outline" className="h-7 text-xs" disabled>Match</Button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                              onClick={() => setReconcileDeposit(t)}
                            >
                              <Link2 className="w-3 h-3 mr-1" />Reconcile
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => startMatch(t)}
                            >
                              Match to Invoice
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => setCodeDeposit(t)}
                            >
                              Code
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* AR-match — Step 1: choose the resident this deposit belongs to. */}
      <Dialog open={!!matchDeposit && !residentId} onOpenChange={(o) => { if (!o) closeMatch(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
              Match Deposit — Select Resident
            </DialogTitle>
          </DialogHeader>
          {matchDeposit && (
            <div className="space-y-4 py-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  <strong className="text-emerald-700">{fmt(matchDeposit.amount)}</strong>
                  {" · "}{matchDeposit.transaction_date ? format(parseISO(matchDeposit.transaction_date), "MMM d, yyyy") : "—"}
                  {" · "}{depositReference(matchDeposit)}
                </span>
              </div>
              <div>
                <Label>Resident</Label>
                <Select value={residentId} onValueChange={setResidentId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select the resident this deposit pays..." />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedResidents.map(r => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.last_name}, {r.first_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Next, allocate the full deposit across this resident's open invoices.
                </p>
              </div>

              <div className="border-t pt-3">
                <p className="text-xs text-muted-foreground mb-2">
                  Or, for a payer lump (e.g. one MasterCare ACH covering many residents):
                </p>
                <Button variant="outline" className="w-full justify-start gap-2" onClick={startBatch}>
                  <Layers className="w-4 h-4 text-emerald-600" />
                  Match across payer (MasterCare lump)
                </Button>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeMatch}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AR-match — Step 2: the shared posting engine (#252). */}
      {matchDeposit && residentId && (
        <PostPaymentSplitDialog
          open={!!matchDeposit && !!residentId}
          onOpenChange={(o) => { if (!o) closeMatch(); }}
          residentId={residentId}
          resident={selectedResident}
          invoices={residentInvoices}
          facilityMap={facilityMap}
          payerAliases={payerAliases}
          bankTransaction={matchDeposit}
        />
      )}

      {/* Income / refund coding. */}
      {codeDeposit && (
        <CodeDepositDialog
          deposit={codeDeposit}
          facilities={facilities}
          categories={codeableCategories}
          onClose={closeCode}
          onSuccess={onCodeSuccess}
        />
      )}

      {/* Reconcile — link to an already-posted payment (creates nothing). */}
      {reconcileDeposit && (
        <ReconcileDepositDialog
          deposit={reconcileDeposit}
          residentById={residentById}
          facilityMap={facilityMap}
          llcLabel={llcLabel}
          onClose={closeReconcile}
          onSuccess={onReconcileSuccess}
        />
      )}

      {/* MasterCare lump — apply one deposit across many payer invoices. */}
      {batchDeposit && (
        <MasterCareBatchDialog
          open={!!batchDeposit}
          onOpenChange={(o) => { if (!o) closeBatch(); }}
          deposit={batchDeposit}
          payerAliases={payerAliases}
          facilityMap={facilityMap}
          residentById={residentById}
          llcLabel={llcLabel}
          onSuccess={onBatchSuccess}
        />
      )}
    </div>
  );
}
