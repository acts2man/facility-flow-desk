import React, { useEffect, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Loader2, Search, Building2, CheckCircle2, AlertTriangle, FileText, Users } from "lucide-react";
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
  onClose,
}) {
  const [search, setSearch] = useState("");
  // Copied verbatim from the reconcile flow: scope to the deposit's LLC by
  // default, with an escape hatch for the cross-LLC payer remittances.
  const [includeAllLLCs, setIncludeAllLLCs] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());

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

  const toggle = (id) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const handleContinue = () => {
    if (selectedInvoices.length === 0) return;
    if (singleResidentId) onPickResident?.(singleResidentId, selectedInvoices);
    else onPickLump?.(selectedInvoices);
  };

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
          </div>
        </div>
      </label>
    );
  };

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose?.(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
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
                  visible.map(renderRow)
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
            disabled={selectedInvoices.length === 0}
            onClick={handleContinue}
          >
            {selectedInvoices.length === 0
              ? "Continue"
              : singleResidentId
                ? `Continue — ${fmt(selectedTotal)}`
                : `Continue — payer lump (${selectedInvoices.length})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
