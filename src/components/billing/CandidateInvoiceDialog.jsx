import { filterAll } from "@/lib/paginatedFetch";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { addDays, format, parseISO, subDays } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Loader2, Search, Building2, CheckCircle2, AlertTriangle, FileText, Users,
  CalendarX, ChevronDown, ChevronRight, Info, Link2,
} from "lucide-react";
import { isExactSum } from "@/lib/reconcileGrouping";
import { rankInvoiceCandidates, soleStrongCandidate } from "@/lib/invoiceCandidateScore";

function fmt(n) {
  return "$" + Math.abs(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function depositReference(t) {
  return t?.check_number || t?.description || "—";
}

// PostgREST caps a request at 1000 rows. There are ~900 open invoices live, so
// one page covers the whole pool — but the count() comparison below says so out
// loud if that ever stops being true, rather than quietly ranking a subset.
const INVOICE_PAGE_SIZE = 1000;

// Stable identity for the query's fallback, so an in-flight render doesn't hand
// every downstream useMemo a brand-new empty object.
const EMPTY_POOL = { rows: [], loaded: 0, total: 0 };

// How far either side of the deposit date to look for already-posted payments
// that were never linked to a bank deposit. 245 such payments totalling
// $755,673 exist in the live window — those deposits belong on Reconcile, and
// posting them through Match to Invoice would double-count the money.
const UNLINKED_PAYMENT_WINDOW_DAYS = 30;

/**
 * CandidateInvoiceDialog — step 1 of the AR-match flow.
 *
 * Replaces the blind "pick a resident from all 400 of them" Select with a RANKED
 * list of the open INVOICES this deposit could actually be paying. The operator
 * sees who the money is for before choosing anything; 182 of the 475 open
 * deposits have an invoice whose balance equals the deposit exactly inside their
 * own LLC, and those are meant to be one click.
 *
 * Selection is free-form MULTI-select with a live running total against the
 * deposit — the same card + running-total language as ReconcileDepositDialog, so
 * it reads as native. This dialog writes NOTHING: it only decides which posting
 * dialog opens next.
 *
 *   all selected invoices share one resident -> PostPaymentSplitDialog (pre-allocated)
 *   selection spans residents               -> PayerLumpBatchDialog (injected set)
 *   nothing suitable                        -> the old resident Select, via onFallback
 *
 * TWO GUARDS AGAINST A CONFIDENT WRONG ANSWER:
 *  1. Period mismatch — invoices whose period starts long after the deposit are
 *     demoted, badged, and folded under a collapsed divider. They stay
 *     selectable (prepayments are real) but need an explicit acknowledgement.
 *  2. Reconcile-first — if unlinked payments already exist in this LLC near this
 *     date, this deposit is probably a Reconcile, not a Match; posting it here
 *     would create a duplicate payment. Said out loud, with a handoff button.
 */
export default function CandidateInvoiceDialog({
  deposit,
  residentById = {},
  facilityMap = {},
  payerAliases = [],
  llcLabel = (x) => x,
  onPickResident,   // (residentId, invoices[]) => void
  onPickLump,       // (invoices[]) => void
  onFallback,       // () => void — open the legacy resident Select
  onUseReconcile,   // () => void — close this and open ReconcileDepositDialog
  onClose,
}) {
  const [search, setSearch] = useState("");
  // Copied verbatim from the reconcile flow: scope to the deposit's LLC by
  // default, with an escape hatch for the cross-LLC payer remittances.
  const [includeAllLLCs, setIncludeAllLLCs] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  // Later-period invoices are folded away by default — present, not prominent.
  const [showLaterPeriods, setShowLaterPeriods] = useState(false);
  // Explicit "yes, this really is a prepayment" acknowledgement. Required before
  // Continue enables whenever a period-mismatched invoice is selected.
  const [prepaymentAck, setPrepaymentAck] = useState(false);

  const depAmount = Math.abs(Number(deposit?.amount) || 0);
  const scopedLlcId = !includeAllLLCs ? (deposit?.llc_id || undefined) : undefined;

  const payerAliasById = useMemo(
    () => Object.fromEntries((payerAliases || []).map(a => [a.id, a])),
    [payerAliases],
  );

  // Candidate pool: every open/overdue invoice, LLC-scoped by default. Counted
  // with the SAME filter as the fetch so the truncation banner means what it says.
  const { data: pool = EMPTY_POOL, isLoading } = useQuery({
    queryKey: ["candidate-invoices", scopedLlcId || "all"],
    queryFn: async () => {
      const query = {
        status: { $in: ["open", "overdue"] },
        ...(scopedLlcId ? { llc_id: scopedLlcId } : {}),
      };
      const [rows, total] = await Promise.all([
        base44.entities.AccountingInvoice.filter(query, "-date", INVOICE_PAGE_SIZE),
        base44.entities.AccountingInvoice.count(query),
      ]);
      return { rows: rows || [], loaded: (rows || []).length, total };
    },
    enabled: !!deposit,
  });

  const isTruncated = !isLoading && pool.loaded < pool.total;

  // ── Reconcile-first hint ──────────────────────────────────────────────────
  // Payments posted on arrival (or imported from QuickBooks) sit unlinked until
  // the bank deposit is reconciled to them. If any exist in this LLC near this
  // date, Match to Invoice is very likely the wrong door: it would CREATE a new
  // payment beside the one already recorded.
  const nearbyWindow = useMemo(() => {
    if (!deposit?.transaction_date) return null;
    try {
      const d = parseISO(deposit.transaction_date);
      if (Number.isNaN(d.getTime())) return null;
      return {
        from: format(subDays(d, UNLINKED_PAYMENT_WINDOW_DAYS), "yyyy-MM-dd"),
        to: format(addDays(d, UNLINKED_PAYMENT_WINDOW_DAYS), "yyyy-MM-dd"),
      };
    } catch {
      return null;
    }
  }, [deposit?.transaction_date]);

  const { data: unlinkedNearby = [] } = useQuery({
    queryKey: ["candidate-unlinked-payments", deposit?.llc_id, nearbyWindow?.from, nearbyWindow?.to],
    queryFn: async () => {
      const rows = await filterAll("AccountingPayment", {
          bank_transaction_id: null,           // -> .is(col, null) in the adapter
          llc_id: deposit.llc_id,
          payment_date: { $gte: nearbyWindow.from, $lte: nearbyWindow.to },
        }, "-payment_date");
      // Soft-deleted and cash-never-deposited rows are excluded CLIENT-side, not
      // in the query: an equality filter would drop legacy NULLs, and a
      // cash-not-deposited payment will never surface as a bank deposit, so
      // counting it here would raise a false alarm. Same exclusions the
      // reconcile picker applies to its own candidate pool.
      return (rows || []).filter(p => !p.is_soft_deleted && !p.cash_not_deposited);
    },
    enabled: !!deposit?.id && !!deposit?.llc_id && !!nearbyWindow,
  });

  const unlinkedTotal = useMemo(
    () => Math.round(unlinkedNearby.reduce((s, p) => s + Math.abs(Number(p.amount) || 0), 0) * 100) / 100,
    [unlinkedNearby],
  );

  // Only invoices with money still owed can absorb a deposit.
  const openInvoices = useMemo(
    () => (pool.rows || []).filter(inv => (Number(inv.balance) || 0) > 0),
    [pool.rows],
  );

  // THE ranking. Unlike scoreCandidate() in the reconcile dialog — whose score is
  // computed and then discarded while the list sorts by date — this score IS the
  // sort order: score DESC, then invoice date ASC.
  const ranked = useMemo(
    () => rankInvoiceCandidates(openInvoices, deposit, payerAliasById),
    [openInvoices, deposit, payerAliasById],
  );

  // Auto-HIGHLIGHT (never auto-submit) the single unambiguous answer: one row,
  // and only one, scoring at or above the exact-amount threshold. Applied once
  // per deposit + LLC scope so a deliberate deselect stays deselected.
  const autoAppliedFor = useRef(null);
  useEffect(() => {
    if (!deposit || isLoading) return;
    const key = `${deposit.id}:${includeAllLLCs ? "all" : "scoped"}`;
    if (autoAppliedFor.current === key) return;
    autoAppliedFor.current = key;
    const sole = soleStrongCandidate(ranked);
    setSelectedIds(sole ? new Set([sole.invoice.id]) : new Set());
  }, [deposit, isLoading, includeAllLLCs, ranked]);

  const residentName = (rid) => {
    const r = residentById?.[rid];
    if (!r) return "Unknown resident";
    return `${r.last_name || ""}, ${r.first_name || ""}`.replace(/^,\s*|,\s*$/g, "").trim() || "Unnamed resident";
  };
  // UI label keeps the #NN prefix convention used across the queue (PDFs strip it).
  const facilityLabel = (fid) => {
    const f = facilityMap?.[fid];
    if (!f) return null;
    return f.home_number ? `#${f.home_number} ${f.name}` : f.name;
  };
  const periodLabel = (inv) => {
    const start = inv.period_start || inv.date;
    const end = inv.period_end || null;
    if (!start) return "—";
    try {
      const s = format(parseISO(start), end ? "MMM d" : "MMM d, yyyy");
      return end ? `${s} – ${format(parseISO(end), "MMM d, yyyy")}` : s;
    } catch {
      return "—";
    }
  };

  const q = search.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!q) return ranked;
    return ranked.filter(({ invoice }) => [
      residentName(invoice.resident_id),
      invoice.number || "",
      String(Math.abs(Number(invoice.balance) || 0).toFixed(2)),
    ].join(" ").toLowerCase().includes(q));
  }, [ranked, q, residentById]);

  // Split, not filter: later-period invoices are folded under a collapsed
  // divider so they never sit at the top wearing an "exact amount" badge, but
  // they are still there for the genuine prepayment.
  const inWindow = useMemo(() => visible.filter(r => !r.flags.periodMismatch), [visible]);
  const laterPeriods = useMemo(() => visible.filter(r => r.flags.periodMismatch), [visible]);

  // Selection math runs over the FULL ranked set, so the search box hiding a row
  // never silently drops it from the running total.
  const selectedInvoices = useMemo(
    () => ranked.filter(r => selectedIds.has(r.invoice.id)).map(r => r.invoice),
    [ranked, selectedIds],
  );
  const selectedTotal = useMemo(
    () => Math.round(selectedInvoices.reduce((s, inv) => s + Math.abs(Number(inv.balance) || 0), 0) * 100) / 100,
    [selectedInvoices],
  );
  // Positive => still short of the deposit; negative => selection exceeds it.
  const difference = Math.round((depAmount - selectedTotal) * 100) / 100;
  const isMatch = selectedInvoices.length > 0 && isExactSum(depAmount, selectedTotal);

  const residentIds = useMemo(
    () => [...new Set(selectedInvoices.map(inv => inv.resident_id).filter(Boolean))],
    [selectedInvoices],
  );
  // Single-resident only when EVERY selected invoice names that same resident —
  // an invoice with a null resident_id routes to the lump path instead.
  const singleResidentId =
    selectedInvoices.length > 0 &&
    residentIds.length === 1 &&
    selectedInvoices.every(inv => inv.resident_id)
      ? residentIds[0]
      : null;

  // Selected rows whose period starts after the deposit — each needs the
  // operator to say out loud that it is a prepayment.
  const selectedMismatched = useMemo(
    () => ranked.filter(r => selectedIds.has(r.invoice.id) && r.flags.periodMismatch),
    [ranked, selectedIds],
  );
  const needsPrepaymentAck = selectedMismatched.length > 0;

  // Deselecting the last mismatched row must retract the acknowledgement, so a
  // later mismatched pick can't inherit a stale "yes".
  useEffect(() => {
    if (!needsPrepaymentAck) setPrepaymentAck(false);
  }, [needsPrepaymentAck]);

  const toggle = (id) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const canContinue = selectedInvoices.length > 0 && (!needsPrepaymentAck || prepaymentAck);

  const handleContinue = () => {
    if (!canContinue) return;
    if (singleResidentId) onPickResident?.(singleResidentId, selectedInvoices);
    else onPickLump?.(selectedInvoices);
  };

  const depositDateLabel = deposit?.transaction_date
    ? format(parseISO(deposit.transaction_date), "MMM d, yyyy")
    : "undated";

  const renderRow = ({ invoice: inv, flags }) => {
    const checked = selectedIds.has(inv.id);
    const facLabel = facilityLabel(inv.facility_id);
    return (
      <label
        key={inv.id}
        className={`flex items-start gap-3 border rounded-md p-3 cursor-pointer transition-colors ${
          checked ? "border-emerald-500 bg-emerald-50/60 ring-1 ring-emerald-500" : "hover:bg-muted/40"
        }`}
      >
        <input type="checkbox" className="mt-1 shrink-0" checked={checked} onChange={() => toggle(inv.id)} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-medium truncate">{residentName(inv.resident_id)}</span>
              <span className="text-xs text-muted-foreground font-mono truncate">{inv.number || "—"}</span>
            </div>
            <span className={`text-sm font-semibold shrink-0 ${flags.exact ? "text-emerald-700" : "text-foreground"}`}>
              {fmt(inv.balance)}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-muted-foreground">
            <span>{periodLabel(inv)}</span>
            {facLabel && (
              <span className="inline-flex items-center gap-1">
                · <Building2 className="w-3 h-3 shrink-0" />{facLabel}
              </span>
            )}
            <span className="font-mono">· {llcLabel(inv.llc_id)}</span>
            {flags.exact && <Badge className="bg-emerald-100 text-emerald-700 text-[10px]">exact amount</Badge>}
            {flags.payer && <Badge className="bg-blue-100 text-blue-700 text-[10px]">payer</Badge>}
            {flags.period && <Badge className="bg-slate-100 text-slate-600 text-[10px]">period</Badge>}
            {flags.periodMismatch && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0}>
                    <Badge variant="destructive" className="text-[10px] gap-1">
                      <CalendarX className="w-2.5 h-2.5" />period mismatch
                    </Badge>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">
                  This invoice’s period starts after the deposit date. It probably isn’t what
                  this deposit paid.
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </label>
    );
  };

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose?.(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        {/* The page's TooltipProvider only wraps the deposit table, so the
            period-mismatch tooltips need their own inside the dialog. */}
        <TooltipProvider>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-emerald-600" />
            Match Deposit — Candidate Invoices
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
            Open invoices ranked by how well they fit this deposit — exact balance, payer named
            in the memo, service period, and LLC. Select one or more; the running total below
            has to account for the deposit.
          </p>

          {/* Reconcile-first: the payment may already exist, unlinked. */}
          {unlinkedNearby.length > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <Info className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="space-y-2 min-w-0">
                <span className="block">
                  <strong>{unlinkedNearby.length} payment{unlinkedNearby.length === 1 ? "" : "s"}</strong>
                  {" "}totalling <strong>{fmt(unlinkedTotal)}</strong> are already recorded in this LLC
                  near this date but not yet linked to a deposit. If this deposit is one of those,
                  close this and use <strong>Reconcile</strong> instead — Match to Invoice would create
                  a duplicate payment.
                </span>
                {onUseReconcile && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs border-blue-300 bg-white hover:bg-blue-100"
                    onClick={() => onUseReconcile()}
                  >
                    <Link2 className="w-3 h-3 mr-1" />Use Reconcile instead
                  </Button>
                )}
              </div>
            </div>
          )}

          {isTruncated && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Only {pool.loaded.toLocaleString()} of {pool.total.toLocaleString()} open invoices loaded.
                The ranking below covers the loaded rows only — narrow by LLC, or use
                “Pick by resident” to reach an invoice that isn’t listed.
              </span>
            </div>
          )}

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                placeholder="Search by resident, invoice number, or amount..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground whitespace-nowrap cursor-pointer">
              <input
                type="checkbox"
                checked={includeAllLLCs}
                onChange={e => { setIncludeAllLLCs(e.target.checked); setSelectedIds(new Set()); }}
              />
              All LLCs
            </label>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div>
              <Label className="text-xs text-muted-foreground">
                Select invoice(s) totaling {fmt(depAmount)}
              </Label>
              <div className="space-y-2 mt-2">
                {visible.length === 0 ? (
                  <div className="text-xs text-muted-foreground text-center py-5 px-4 border rounded-md bg-muted/20 space-y-2">
                    <p className="font-medium text-foreground">
                      {q ? "No invoice matches this search." : "No open invoice looks like a fit for this deposit."}
                    </p>
                    <p>
                      {!includeAllLLCs && "Try “All LLCs” above, "}
                      pick the resident by hand, or — if this isn’t a resident payment at all —
                      close this and use <strong>Code</strong> to book it as income or a refund.
                    </p>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onFallback?.()}>
                      Pick by resident
                    </Button>
                  </div>
                ) : (
                  <>
                    {inWindow.map(renderRow)}

                    {inWindow.length === 0 && laterPeriods.length > 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3 border rounded-md bg-muted/20">
                        No invoice whose period had started by {depositDateLabel}.
                        The only matches are from later periods — open them below if this is a prepayment.
                      </p>
                    )}

                    {/* Later periods: folded, never hidden. */}
                    {laterPeriods.length > 0 && (
                      <div className="border rounded-md">
                        <button
                          type="button"
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:bg-muted/40 rounded-md"
                          onClick={() => setShowLaterPeriods(v => !v)}
                          aria-expanded={showLaterPeriods}
                        >
                          {showLaterPeriods
                            ? <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                            : <ChevronRight className="w-3.5 h-3.5 shrink-0" />}
                          <CalendarX className="w-3.5 h-3.5 shrink-0 text-red-600" />
                          <span className="font-medium text-foreground">
                            Invoices from later periods ({laterPeriods.length})
                          </span>
                          <span className="truncate">
                            — period starts after {depositDateLabel}
                          </span>
                        </button>
                        {showLaterPeriods && (
                          <div className="border-t bg-muted/20 p-2 space-y-2">
                            {laterPeriods.map(renderRow)}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Live running total — the same strip the reconcile dialog uses. */}
          <div className={`rounded-md border px-3 py-2 text-sm flex items-center justify-between gap-2 ${
            isMatch ? "border-emerald-500 bg-emerald-50" : "bg-muted/30"
          }`}>
            <span className="text-muted-foreground">
              Selected: <strong className="text-foreground">{fmt(selectedTotal)}</strong> of{" "}
              <strong className="text-foreground">{fmt(depAmount)}</strong>
              {selectedInvoices.length > 0 && (
                <span> · {selectedInvoices.length} invoice{selectedInvoices.length === 1 ? "" : "s"}</span>
              )}
            </span>
            {selectedInvoices.length === 0 ? (
              <span className="text-muted-foreground">Select invoice(s) totaling {fmt(depAmount)}</span>
            ) : isMatch ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4" /> Exact match
              </span>
            ) : difference > 0 ? (
              <span className="text-amber-700 font-medium">Remaining {fmt(difference)}</span>
            ) : (
              <span className="text-red-700 font-medium">Over by {fmt(difference)}</span>
            )}
          </div>

          {/* Prepayment acknowledgement — Continue stays disabled until ticked. */}
          {needsPrepaymentAck && (
            <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 space-y-2">
              <div className="flex items-start gap-2">
                <CalendarX className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  You’re applying a <strong>{depositDateLabel}</strong> deposit to a{" "}
                  <strong>{periodLabel(selectedMismatched[0].invoice)}</strong> invoice
                  {selectedMismatched.length > 1 && (
                    <> (and {selectedMismatched.length - 1} other later-period invoice
                      {selectedMismatched.length - 1 === 1 ? "" : "s"})</>
                  )}. Continue only if this is a genuine prepayment.
                </span>
              </div>
              <label className="flex items-center gap-2 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={prepaymentAck}
                  onChange={e => setPrepaymentAck(e.target.checked)}
                />
                Yes — this is a prepayment for a future period.
              </label>
            </div>
          )}

          {residentIds.length > 1 && (
            <div className="flex items-start gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <Users className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                Selection spans {residentIds.length} residents — this opens the payer-lump screen,
                where the deposit is allocated across each invoice.
              </span>
            </div>
          )}

          {/* Nothing regresses: the old resident-first path is always one click away. */}
          <button
            type="button"
            className="text-xs text-emerald-700 hover:underline"
            onClick={() => onFallback?.()}
          >
            Can’t find it? Pick by resident →
          </button>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onClose?.()}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!canContinue}
            onClick={handleContinue}
          >
            {selectedInvoices.length === 0
              ? "Continue"
              : needsPrepaymentAck && !prepaymentAck
                ? "Confirm the prepayment above"
                : singleResidentId
                  ? `Continue — ${fmt(selectedTotal)}`
                  : `Continue — payer lump (${selectedInvoices.length})`}
          </Button>
        </DialogFooter>
        </TooltipProvider>
      </DialogContent>
    </Dialog>
  );
}
