/**
 * BillingActivityTab — unified chronological financial ledger for a resident.
 *
 * SOURCE OF TRUTH RULES:
 * ─────────────────────────────────────────────────────────────────────────────
 * Outstanding A/R  = SUM(invoice.balance WHERE status IN ['open','overdue'] AND balance > 0)
 *   • invoice.balance is the authoritative remaining balance, already reduced by
 *     payments and credit memos at write time.
 *
 * Ledger running balance  = cumulative sum of activity amounts (chronological).
 *   • Invoices:      +inv.total  (original charge)
 *   • Payments:      -pmt.amount
 *   • Credit memos:  -Math.abs(inv.total)
 *   • Void invoices:  $0 contribution (strikethrough display only)
 *
 * The ledger running balance (activity view) will NOT necessarily equal the
 * outstanding A/R because credit memos and payments also reduce invoice.balance
 * at write time — the ledger shows the *history* while A/R shows the *current state*.
 *
 * The "Outstanding A/R" KPI always reads directly from open invoice balances.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FileText, DollarSign, AlertTriangle, TrendingUp, Paperclip, Building2 } from "lucide-react";
import BillingFiltersBar from "./BillingFiltersBar";
import { isCarePayment } from "@/lib/paymentKind";

const TYPE_COLORS = {
  invoice:    "bg-blue-50 text-blue-700 border-blue-200",
  payment:    "bg-emerald-50 text-emerald-700 border-emerald-200",
  late_fee:   "bg-red-50 text-red-700 border-red-200",
  credit_memo:"bg-purple-50 text-purple-700 border-purple-200",
  write_off:  "bg-red-100 text-red-700 border-red-300",
  void:       "bg-gray-100 text-gray-500 border-gray-200",
};

const TYPE_LABELS = {
  invoice:    "invoice",
  payment:    "payment",
  late_fee:   "late fee",
  credit_memo:"credit memo",
  write_off:  "write-off",
  void:       "void",
};

function PayerCell({ payer }) {
  if (!payer) return <span className="text-muted-foreground italic text-xs">—</span>;
  return <span className="font-medium text-foreground">{payer}</span>;
}

function safeDate(str) {
  if (!str) return null;
  try { return parseISO(str); } catch { return null; }
}

function fmt(dateStr) {
  const d = safeDate(dateStr);
  return d ? format(d, "MMM d, yyyy") : "—";
}

function fmtAmount(n, positive) {
  const abs = Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return positive ? `+$${abs}` : `-$${abs}`;
}

export default function BillingActivityTab({ residentId, payerFilter = "all", payerOptions = [], onPayerFilterChange, facilityFilter = "all", facilityOptions = [], onFacilityFilterChange, facilityMap = {} }) {
  // Loads the resident's full invoice history (paginated past the 1,000-row
  // PostgREST cap) — a hardcoded limit here would silently drop the oldest
  // (e.g. legacy QuickBooks-import) invoices once history grows past it.
  const { data: invoices = [], isLoading: loadingInvoices } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => filterAll("AccountingInvoice", { resident_id: residentId }, "-date"),
    enabled: !!residentId,
  });

  // Exclude soft-deleted (voided) payments from the activity ledger. Filtered at
  // source to match the shared ["accounting-payments","by-resident",id] cache
  // (InvoiceList / ResidentCollectionsTab use the same key + filter).
  const { data: payments = [], isLoading: loadingPayments } = useQuery({
    queryKey: ["accounting-payments", "by-resident", residentId],
    queryFn: () => filterAll("AccountingPayment", { resident_id: residentId }, "-payment_date")
      .then(rows => (rows || []).filter(p => !p.is_soft_deleted)),
    enabled: !!residentId,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  // Map id → full alias record so we can show alias + payer_type
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Build unified ledger rows, excluding drafts and properly handling voids
  const rows = useMemo(() => {
    const entries = [];

    for (const inv of invoices) {
      if (inv.status === "draft") continue; // drafts are not financial events

      const isLateFee = inv.invoice_type === "late_fee";
      const isWriteOff = inv.invoice_type === "write_off" || inv.status === "write_off";
      const isCreditMemo = !isWriteOff && (inv.invoice_type === "credit_memo" || inv.status === "credit_memo");
      const isVoid = inv.status === "void";

      let type = "invoice";
      if (isLateFee) type = "late_fee";
      else if (isWriteOff) type = "write_off";
      else if (isCreditMemo) type = "credit_memo";
      else if (isVoid) type = "void";

      // Void invoices contribute $0 to the running balance (they are shown strikethrough for audit history only).
      // Credit memos are negative (they reduce what's owed).
      // All other invoices contribute their original total as a positive charge.
      let amount;
      if (isVoid) amount = 0;
      else if (isCreditMemo || isWriteOff) amount = -(Math.abs(inv.total || 0));
      else amount = (inv.total || 0);

      const aliasRecord = aliasMap[inv.payer_alias_id];
      const payerLabel = aliasRecord?.alias || null;
      const payerType = aliasRecord?.category || null;

      entries.push({
        id: inv.id,
        date: inv.date,
        type,
        description: inv.notes || (isLateFee ? "Late Fee" : isWriteOff ? `Bad Debt Write-Off — ${inv.number || ""}` : isCreditMemo ? `Credit Memo — ${inv.number || ""}` : `Invoice ${inv.number || ""}`),
        number: inv.number,
        payer: payerLabel,
        payerType,
        facility_id: inv.facility_id || null,
        amount,
        isCharge: !isCreditMemo && !isWriteOff && !isVoid,
        raw: inv,
      });
    }

    for (const pmt of payments) {
      // PR2: skip surcharge / processing-fee rows. This ledger is a running
      // balance of what the resident was CHARGED against what they PAID — every
      // payment entry below is pushed as a negative that draws the balance down.
      // A fee row is neither: it is cost recovery coded to 550, and admitting it
      // would understate the running balance and overstate Total Paid.
      if (!isCarePayment(pmt)) continue;
      const aliasRecord = aliasMap[pmt.payer_alias_id];
      const payerLabel = aliasRecord?.alias || null;
      const payerType = aliasRecord?.category || null;
      entries.push({
        id: pmt.id,
        date: pmt.payment_date,
        type: "payment",
        description: pmt.notes || `Payment — ${pmt.method ? pmt.method.charAt(0).toUpperCase() + pmt.method.slice(1) : ""}${pmt.reference_number ? ` #${pmt.reference_number}` : ""} ($${Math.abs(pmt.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })})`,
        number: pmt.reference_number || pmt.transaction_id || "",
        payer: payerLabel,
        payerType,
        amount: -(Math.abs(pmt.amount || 0)),
        isCharge: false,
        raw: pmt,
      });
    }

    // Sort chronologically ascending (oldest first)
    return entries.sort((a, b) => {
      const da = safeDate(a.date);
      const db = safeDate(b.date);
      if (!da && !db) return 0;
      if (!da) return 1;
      if (!db) return -1;
      return da - db;
    });
  }, [invoices, payments, aliasMap]);

  // Running balance for the full ledger (unfiltered — preserves historical accuracy)
  const rowsWithBalance = useMemo(() => {
    let balance = 0;
    return rows.map(row => {
      balance += row.amount;
      return { ...row, runningBalance: balance };
    });
  }, [rows]);

  // Apply payer + facility filters to displayed rows (KPIs remain unfiltered)
  const displayedRows = useMemo(() =>
    rowsWithBalance.filter(r => {
      if (payerFilter !== "all" && r.raw?.payer_alias_id !== payerFilter) return false;
      if (facilityFilter !== "all" && r.facility_id !== facilityFilter) return false;
      return true;
    }),
    [rowsWithBalance, payerFilter, facilityFilter]
  );

  // ─── KPI calculations ────────────────────────────────────────────────────────
  // Outstanding A/R = authoritative source of truth.
  // Reads directly from stored invoice.balance on open/overdue invoices.
  // This is the same number shown in InvoiceList as "Outstanding".
  const outstandingAR = useMemo(
    () => invoices
      .filter(i => (i.status === "open" || i.status === "overdue") && (i.balance || 0) > 0)
      .reduce((s, i) => s + (i.balance || 0), 0),
    [invoices]
  );

  // Total charged = sum of all non-void, non-credit original invoice totals
  const totalCharged = rows.filter(r => r.isCharge).reduce((s, r) => s + r.amount, 0);
  // Total paid = sum of all payment records
  const totalPaid = rows.filter(r => r.type === "payment").reduce((s, r) => s + Math.abs(r.amount), 0);

  const isLoading = loadingInvoices || loadingPayments;

  return (
    <div className="space-y-4">
      {/* Summary KPIs */}
      <div className="grid grid-cols-3 gap-3">
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
            <FileText className="w-3.5 h-3.5" /> Total Charged
          </p>
          <p className="font-bold text-sm text-blue-700">${totalCharged.toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
        </div>
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
            <DollarSign className="w-3.5 h-3.5" /> Total Paid
          </p>
          <p className="font-bold text-sm text-emerald-700">${totalPaid.toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
        </div>
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
            <TrendingUp className="w-3.5 h-3.5" /> Outstanding A/R
          </p>
          {/* Source of truth: SUM(invoice.balance WHERE status = open/overdue AND balance > 0) */}
          <p className={`font-bold text-sm ${outstandingAR > 0 ? "text-red-600" : "text-emerald-600"}`}>
            ${outstandingAR.toLocaleString("en-US", { minimumFractionDigits: 2 })}
            {outstandingAR === 0 && <span className="text-xs font-normal ml-1 text-emerald-600"> ✓ Paid</span>}
          </p>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Billing Activity — Chronological Ledger</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="px-4 pt-4">
            <BillingFiltersBar
              payerOptions={payerOptions}
              payerValue={payerFilter}
              onPayerChange={onPayerFilterChange || (() => {})}
              facilityOptions={facilityOptions}
              facilityValue={facilityFilter}
              onFacilityChange={onFacilityFilterChange || (() => {})}
            />
          </div>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : displayedRows.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">{payerFilter !== "all" || facilityFilter !== "all" ? "No activity for selected filters." : "No billing activity recorded."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground">Date</th>
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground">Type</th>
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground">Payer</th>
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground">Facility</th>
                    <th className="text-left px-4 py-2 font-medium text-muted-foreground">Description</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">Amount</th>
                    <th className="text-right px-4 py-2 font-medium text-muted-foreground">Ledger Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedRows.map((row) => {
                    const fac = row.facility_id ? facilityMap[row.facility_id] : null;
                    const facLabel = fac ? (fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name) : null;
                    return (
                      <tr key={`${row.type}-${row.id}`} className={`border-b hover:bg-muted/20 transition-colors ${row.type === "void" ? "opacity-50" : ""}`}>
                        <td className="px-4 py-2.5 text-muted-foreground whitespace-nowrap">{fmt(row.date)}</td>
                        <td className="px-4 py-2.5">
                          <Badge variant="outline" className={`text-xs ${TYPE_COLORS[row.type] || ""}`}>
                            {TYPE_LABELS[row.type] || row.type.replace("_", " ")}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5"><PayerCell payer={row.payer} /></td>
                        <td className="px-4 py-2.5">
                          {facLabel ? (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded font-medium whitespace-nowrap">
                              <Building2 className="w-3 h-3 shrink-0" />{facLabel}
                            </span>
                          ) : <span className="text-muted-foreground">—</span>}
                        </td>
                        <td className="px-4 py-2.5 max-w-xs">
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="truncate">{row.description}</span>
                            {row.raw?.is_legacy_import && (
                              <Badge className="text-[10px] border-0 bg-amber-100 text-amber-900 font-semibold tracking-wide shrink-0">QB LEGACY</Badge>
                            )}
                            {row.type === "payment" && row.raw?.attachment_urls?.length > 0 && (
                              <a href={row.raw.attachment_urls[0]} target="_blank" rel="noopener noreferrer" title={`${row.raw.attachment_urls.length} attachment(s)`} className="shrink-0 inline-flex items-center gap-1 text-blue-600 hover:text-blue-800" onClick={e => e.stopPropagation()}>
                                <Paperclip className="w-3.5 h-3.5" />
                                <span className="text-xs font-medium">({row.raw.attachment_urls.length})</span>
                              </a>
                            )}
                          </div>
                        </td>
                        <td className={`px-4 py-2.5 text-right font-mono font-medium whitespace-nowrap ${row.amount >= 0 ? "text-foreground" : "text-emerald-600"}`}>
                          {row.amount >= 0 ? fmtAmount(row.amount, true) : fmtAmount(row.amount, false)}
                        </td>
                        <td className={`px-4 py-2.5 text-right font-mono font-semibold whitespace-nowrap ${row.runningBalance > 0 ? "text-red-600" : row.runningBalance < 0 ? "text-purple-600" : "text-emerald-600"}`}>
                          ${Math.abs(row.runningBalance).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                          {row.runningBalance < 0 && <span className="text-xs font-normal ml-0.5">CR</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {outstandingAR > 0 && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>Outstanding balance of ${outstandingAR.toLocaleString("en-US", { minimumFractionDigits: 2 })} — check Collections tab to log activity or create a promise to pay.</span>
        </div>
      )}
    </div>
  );
}