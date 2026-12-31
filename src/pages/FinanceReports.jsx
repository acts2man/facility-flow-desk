import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import {
  format, parseISO, differenceInDays,
  startOfMonth, endOfMonth, isPast,
} from "date-fns";
import {
  Download, MoreHorizontal, ExternalLink,
  Phone, CheckSquare, Calendar,
} from "lucide-react";
import {
  getPaymentStatus, computePTPStatus, getLastActivity,
  PAYMENT_STATUS_COLORS, PAYMENT_STATUS_LABELS,
} from "@/lib/reportLogic";
import { ptpStatusBadgeClass, ptpStatusLabel, isPromise } from "@/lib/ptpStatus";
import InvoiceDrawer from "@/components/finance/InvoiceDrawer";
import { isCollectibleInvoice } from "@/lib/collectionsPredicate";
import { openBalanceOf, OPEN_BALANCE_EPSILON } from "@/lib/openBalance";
import { calculateDueDate } from "@/lib/invoiceDueDate";
import { isBadDebtInvoice, isLegacyBadDebtMemo, badDebtWriteOffAmount } from "@/lib/badDebt";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import { useLLC } from "@/components/finance/LLCContext";
import { formatCurrency, safeFormat, exportToCSV, invoiceServicePeriod } from "@/lib/financeUtils";
import { buildScopedLLCCodes, facilitiesInScope, COMPLIANCE_STATUS_OPTIONS, NON_LICENSED_FACILITY_TYPES } from "@/lib/reportScope";
import ReportTypeSelector, { REPORT_TYPES, getAllowedGroups } from "@/components/finance/ReportTypeSelector";
import { useAuth } from "@/lib/AuthContext";
import InlineCollectionsPanel from "@/components/finance/InlineCollectionsPanel";
import InsuranceReport from "@/components/finance/InsuranceReport.jsx";
import ResidentsByPayerType from "@/components/finance/ResidentsByPayerType.jsx";
import RevenueAtRisk from "@/components/finance/RevenueAtRisk.jsx";
import TransportationReport from "@/components/finance/TransportationReport.jsx";
import LIC602Report from "@/components/finance/LIC602Report.jsx";
import LIC603Report from "@/components/finance/LIC603Report.jsx";
import LIC625Report from "@/components/finance/LIC625Report.jsx";
import ResidentsByBillingContact from "@/components/finance/ResidentsByBillingContact";
import ResidentsByLlcReport from "@/components/finance/ResidentsByLlcReport.jsx";
import ResidentsByPcpPharmacyReport from "@/components/finance/ResidentsByPcpPharmacyReport.jsx";
import CollectionsReviewReport from "@/components/finance/CollectionsReviewReport";
import { readReviewState, writeReviewState } from "@/lib/collectionsReviewState";
import ReportSmartFilter from "@/components/finance/ReportSmartFilter";
import ReportDateFilter, { getReportDateMode } from "@/components/finance/ReportDateFilter";
import DeliveryStatusBadge from "@/components/invoice/DeliveryStatusBadge";
import InvoiceDeliveryActions from "@/components/invoice/InvoiceDeliveryActions";
import { isCarePayment } from "@/lib/paymentKind";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";

// ─── constants ────────────────────────────────────────────────────────────────

const AGING_BUCKETS = ["current", "0-30", "31-60", "61-90", "91-120", "120+"];

// ─── helper functions ─────────────────────────────────────────────────────────

// calculateDueDate was previously duplicated verbatim here; it now lives in
// @/lib/invoiceDueDate so this page, the FinanceAlerts page, and the Billing Hub
// cannot drift apart.

function isOverdue(invoice, payerAlias, asOf) {
  const dueDate = calculateDueDate(invoice, payerAlias);
  if (!dueDate) return false;
  return dueDate < new Date(asOf);
}

function getBucket(invoice, payerAlias, asOf) {
  if (!invoice.date && !invoice.due_date) return "current";
  const dueDate = calculateDueDate(invoice, payerAlias);
  if (!dueDate) return "current";
  const today = new Date(asOf);
  const daysPast = differenceInDays(today, dueDate);

  if (daysPast <= 0) return "current";
  if (daysPast <= 30) return "0-30";
  if (daysPast <= 60) return "31-60";
  if (daysPast <= 90) return "61-90";
  if (daysPast <= 120) return "91-120";
  return "120+";
}

const BUCKET_BADGE = {
  current:  "bg-emerald-50 text-emerald-700 border-emerald-200",
  "0-30":   "bg-yellow-50 text-yellow-700 border-yellow-200",
  "31-60":  "bg-orange-50 text-orange-700 border-orange-200",
  "61-90":  "bg-orange-100 text-orange-800 border-orange-300",
  "91-120": "bg-red-50 text-red-700 border-red-200",
  "120+":   "bg-red-100 text-red-800 border-red-300",
};

const CASE_STATUS_COLORS = {
  active:              "bg-blue-50 text-blue-700 border-blue-200",
  payment_plan:        "bg-amber-50 text-amber-700 border-amber-200",
  final_demand:        "bg-orange-50 text-orange-700 border-orange-200",
  sent_to_collections: "bg-red-50 text-red-700 border-red-200",
  closed:              "bg-gray-100 text-gray-600 border-gray-200",
};

const PAYER_TYPE_LABELS = {
  medi_cal: "Medi-Cal", private_pay: "Private Pay", family: "Family",
  agency: "Agency", insurance: "Insurance", other: "Other",
};

const STATUS_COLORS = {
  draft:       "bg-gray-50 text-gray-700 border-gray-200",
  open:        "bg-blue-50 text-blue-700 border-blue-200",
  paid:        "bg-emerald-50 text-emerald-700 border-emerald-200",
  void:        "bg-red-50 text-red-700 border-red-200",
  overdue:     "bg-orange-50 text-orange-700 border-orange-200",
  credit_memo: "bg-purple-50 text-purple-700 border-purple-200",
  write_off:   "bg-red-100 text-red-800 border-red-300",
};

// Map status values to display labels
const STATUS_LABELS = {
  draft:       "Draft",
  open:        "Open",
  paid:        "Paid",
  void:        "Void",
  overdue:     "Overdue",
  credit_memo: "Credit Memo",
  write_off:   "Bad Debt Write-Off",
};

// ─── local helpers ────────────────────────────────────────────────────────────

function PayerCell({ alias }) {
  if (!alias) return <span className="text-muted-foreground text-xs">—</span>;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-xs">{alias.alias}</span>
      {alias.payer_type && (
        <span className="text-muted-foreground text-xs">{PAYER_TYPE_LABELS[alias.payer_type] || alias.payer_type}</span>
      )}
    </div>
  );
}

/**
 * A promise's status, in the column. Labels and colours come from lib/ptpStatus
 * so all six values render — including `recorded`, which is a remittance line
 * and reads "Payment recorded" in neutral grey rather than as a promise kept or
 * broken.
 */
function PTPCell({ computedStatus, ptp }) {
  if (!ptp || !computedStatus) return <span className="text-muted-foreground text-xs">—</span>;
  return (
    <div className="flex flex-col gap-0.5">
      <Badge variant="outline" className={`text-xs w-fit ${ptpStatusBadgeClass(computedStatus)}`}>
        {ptpStatusLabel(computedStatus)}
      </Badge>
      <span className="text-xs text-muted-foreground">{safeFormat(ptp.promise_date)} · {formatCurrency(ptp.amount)}</span>
    </div>
  );
}

// ─── KPI summary bar ──────────────────────────────────────────────────────────

function KPIBar({ allInvoices, payments, scopeLLCIds, startDate, endDate, asOf }) {
  // Source of truth: use invoice.balance only for open/overdue non-credit-memo invoices.
  // credit_memo invoice_type must be excluded — they are reductions already baked into invoice.balance.
  const totalAR = useMemo(() =>
    allInvoices.filter(i => scopeLLCIds.includes(i.llc_id) && isCollectibleInvoice(i))
      .reduce((s, i) => s + (i.balance || 0), 0),
    [allInvoices, scopeLLCIds]);

  const overdueAR = useMemo(() => {
    const aliasMap = {};
    // would need to pass aliasMap in, but KPIBar doesn't have it. Create minimal version here
    return allInvoices.filter(i => scopeLLCIds.includes(i.llc_id) && isCollectibleInvoice(i))
      .filter(i => {
        const dueDate = calculateDueDate(i, null); // null alias uses defaults
        return dueDate && dueDate < new Date(asOf);
      })
      .reduce((s, i) => s + (i.balance || 0), 0);
  }, [allInvoices, scopeLLCIds, asOf]);

  const pctOverdue = totalAR > 0 ? ((overdueAR / totalAR) * 100).toFixed(1) : "0.0";

  const periodPayments = useMemo(() =>
    payments.filter(p => scopeLLCIds.includes(p.llc_id) && p.status === "completed" &&
      p.payment_date >= startDate && p.payment_date <= endDate)
      .reduce((s, p) => s + (p.amount || 0), 0),
    [payments, scopeLLCIds, startDate, endDate]);

  const kpis = [
    { label: "Total AR",         value: formatCurrency(totalAR),          color: "text-foreground" },
    { label: "Overdue AR",       value: formatCurrency(overdueAR),         color: overdueAR > 0 ? "text-red-600" : "text-emerald-600" },
    { label: "% Overdue",        value: `${pctOverdue}%`,                  color: overdueAR > 0 ? "text-orange-600" : "text-emerald-600" },
    { label: "Payments (period)",value: formatCurrency(periodPayments),    color: "text-emerald-700" },
  ];

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
      {kpis.map(k => (
        <div key={k.label} className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground">{k.label}</p>
          <p className={`text-xl font-bold mt-0.5 ${k.color}`}>{k.value}</p>
        </div>
      ))}
    </div>
  );
}

// ─── AR Aging summary ─────────────────────────────────────────────────────────

function ARAgingSummary({ invoices, asOf, aliasMap }) {
  const byBucket = AGING_BUCKETS.map(b => ({
    bucket: b,
    total: invoices.filter(i => getBucket(i, aliasMap[i.payer_alias_id], asOf) === b).reduce((s, i) => s + (i.balance || 0), 0),
    count: invoices.filter(i => getBucket(i, aliasMap[i.payer_alias_id], asOf) === b).length,
  }));
  const grandTotal = byBucket.reduce((s, b) => s + b.total, 0);

  return (
    <div className="mb-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Aging Summary</p>
      <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
        {byBucket.map(({ bucket, total, count }) => (
          <div key={bucket} className={`rounded-lg border p-3 text-center ${BUCKET_BADGE[bucket]}`}>
            <p className="text-xs font-bold uppercase tracking-wide opacity-80">{bucket === "current" ? "Current" : bucket}</p>
            <p className="text-sm font-bold mt-0.5">{formatCurrency(total)}</p>
            <p className="text-xs opacity-70">{count} inv</p>
          </div>
        ))}
        <div className="rounded-lg border p-3 text-center bg-foreground text-background">
          <p className="text-xs font-bold uppercase tracking-wide opacity-80">Total</p>
          <p className="text-sm font-bold mt-0.5">{formatCurrency(grandTotal)}</p>
        </div>
      </div>
    </div>
  );
}

// ─── P&L summary ──────────────────────────────────────────────────────────────

function PLSummary({ invoices, payments, startDate, endDate, scopeLLCIds }) {
  // Revenue is bucketed by SERVICE PERIOD (COALESCE(period_start, date)), not by
  // the issue date, so revenue lands in the month it was earned — an invoice
  // billed ahead or in arrears no longer falls into the wrong reporting window.
  // (AR aging / outstanding below still keys off the issue/due date, which is
  // correct for collections.)
  const revenue = useMemo(() =>
    invoices.filter(i => {
      if (!scopeLLCIds.includes(i.llc_id) || i.status === "void" || i.status === "draft" || i.invoice_type === "credit_memo") return false;
      const sp = invoiceServicePeriod(i);
      return (!startDate || (sp && sp >= startDate)) && (!endDate || (sp && sp <= endDate));
    }).reduce((s, i) => s + (i.total || 0), 0),
    [invoices, startDate, endDate, scopeLLCIds]);

  const collected = useMemo(() =>
    payments.filter(p => scopeLLCIds.includes(p.llc_id) && p.status === "completed" && (!startDate || p.payment_date >= startDate) && (!endDate || p.payment_date <= endDate))
      .reduce((s, p) => s + (p.amount || 0), 0),
    [payments, startDate, endDate, scopeLLCIds]);

  // Outstanding = SUM(invoice.balance) for open/overdue invoices in period — single source of truth.
  // Do NOT compute as revenue - collected: credit memos are already reflected in invoice.balance.
  const outstanding = useMemo(() =>
    invoices.filter(i => scopeLLCIds.includes(i.llc_id) && isCollectibleInvoice(i) && (!startDate || i.date >= startDate) && (!endDate || i.date <= endDate))
      .reduce((s, i) => s + (i.balance || 0), 0),
    [invoices, startDate, endDate, scopeLLCIds]);

  return (
    <div className="space-y-4 p-4">
      <div className="grid grid-cols-3 gap-4">
        <div className="border rounded-lg p-4 bg-card">
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Revenue Billed</p>
          <p className="text-2xl font-bold text-blue-700">{formatCurrency(revenue)}</p>
          <p className="text-xs text-muted-foreground mt-0.5">revenue earned in period (by service month)</p>
        </div>
        <div className="border rounded-lg p-4 bg-card">
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Collected</p>
          <p className="text-2xl font-bold text-emerald-700">{formatCurrency(collected)}</p>
          <p className="text-xs text-muted-foreground mt-0.5">payments completed in period</p>
        </div>
        <div className="border rounded-lg p-4 bg-card">
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Net Outstanding</p>
          <p className={`text-2xl font-bold ${outstanding > 0 ? "text-red-600" : "text-emerald-600"}`}>{formatCurrency(outstanding)}</p>
          <p className="text-xs text-muted-foreground mt-0.5">billed minus collected</p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground italic">Expense tracking coming in a future phase.</p>
    </div>
  );
}

// ─── Payment Summary ──────────────────────────────────────────────────────────

function PaymentSummaryReport({ payments, residents, facilities, aliasMap, scopeLLCIds, startDate, endDate }) {
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const filtered = useMemo(() =>
    payments.filter(p => p.status === "completed" && scopeLLCIds.includes(p.llc_id) && (!startDate || p.payment_date >= startDate) && (!endDate || p.payment_date <= endDate)),
    [payments, startDate, endDate, scopeLLCIds]);
  const total = filtered.reduce((s, p) => s + (p.amount || 0), 0);
  const sortCols = useMemo(() => ({
    date: { filter: false, get: p => p.payment_date },
    resident: { get: p => { const r = residentMap[p.resident_id]; return r ? `${r.last_name || ""} ${r.first_name || ""}`.trim() : null; } },
    payer: { get: p => aliasMap[p.payer_alias_id]?.alias },
    method: { get: p => p.method },
    reference: { get: p => p.reference_number },
    amount: { filter: false, get: p => p.amount },
  }), [residentMap, aliasMap]);
  const tbl = useTableSort(filtered, sortCols);
  const sortedPayments = tbl.sorted;

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm text-muted-foreground">{filtered.length} payments · <span className="font-semibold text-emerald-700">{formatCurrency(total)}</span></p>
        <Button size="sm" variant="outline" onClick={() => exportToCSV(sortedPayments.map(p => {
          const r = residentMap[p.resident_id]; const a = aliasMap[p.payer_alias_id];
          return { date: p.payment_date, resident: r ? `${r.first_name} ${r.last_name}` : "—", payer: a?.alias || "—", method: p.method, amount: p.amount, ref: p.reference_number };
        }), "payment_summary.csv")}><Download className="w-3.5 h-3.5 mr-1" />CSV</Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead id="date" {...tbl}>Date</SortableHead><SortableHead id="resident" {...tbl}>Resident</SortableHead><SortableHead id="payer" {...tbl}>Payer</SortableHead>
            <SortableHead id="method" {...tbl}>Method</SortableHead><SortableHead id="reference" {...tbl}>Reference</SortableHead><SortableHead id="amount" {...tbl} className="text-right">Amount</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sortedPayments.map(p => {
            const r = residentMap[p.resident_id]; const a = aliasMap[p.payer_alias_id];
            return (
              <TableRow key={p.id}>
                <TableCell className="text-xs">{safeFormat(p.payment_date)}</TableCell>
                <TableCell className="text-xs font-medium">{r ? `${r.first_name} ${r.last_name}` : "—"}</TableCell>
                <TableCell className="text-xs"><PayerCell alias={a} /></TableCell>
                <TableCell className="text-xs">{p.method || "—"}</TableCell>
                <TableCell className="text-xs font-mono">{p.reference_number || "—"}</TableCell>
                <TableCell className="text-right font-mono text-xs font-semibold text-emerald-700">{formatCurrency(p.amount)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

// ─── Outstanding by Payer (grouped summary) ───────────────────────────────────

function OutstandingByPayerSummary({ groups }) {
  return (
    <div className="p-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 mb-4">
        {groups.map((g, i) => (
          <div key={i} className="border rounded-lg p-3 bg-card">
            <p className="text-xs font-semibold truncate">{g.alias?.alias || "Unknown Payer"}</p>
            {g.alias?.payer_type && <p className="text-xs text-muted-foreground">{PAYER_TYPE_LABELS[g.alias.payer_type] || g.alias.payer_type}</p>}
            <p className="text-xl font-bold text-red-600 mt-1">{formatCurrency(g.total)}</p>
            <p className="text-xs text-muted-foreground">{g.count} invoices</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground mb-2 font-medium">Invoice Detail</p>
    </div>
  );
}

// ─── Invoice row with dropdown actions + drill-down drawer ────────────────────

function InvoiceRow({ inv, resident, facility, payerAlias, collectionCase, ptp, caseEfforts, residentPayments, selected, onSelect, asOf }) {
  const [drawerOpen, setDrawerOpen]         = useState(false);
  const [showCollections, setShowCollections] = useState(false);

  const bucket         = getBucket(inv, payerAlias, asOf);
  const paymentStatus  = getPaymentStatus(inv);
  const computedPTP    = computePTPStatus(ptp, residentPayments, asOf);
  const lastActivity   = getLastActivity(inv, residentPayments, caseEfforts);
  const residentName   = resident ? `${resident.first_name} ${resident.last_name}` : "—";

  const daysSinceActivity = lastActivity
    ? differenceInDays(new Date(), parseISO(lastActivity.date))
    : null;

  return (
    <>
      <TableRow
        className={`hover:bg-muted/30 cursor-pointer ${selected ? "bg-primary/5" : ""} ${drawerOpen ? "bg-muted/20" : ""}`}
        onClick={() => setDrawerOpen(p => !p)}
      >
        <TableCell className="w-8 pr-0" onClick={e => e.stopPropagation()}>
          <input type="checkbox" className="w-4 h-4 rounded" checked={selected} onChange={() => onSelect(inv.id)} />
        </TableCell>
        <TableCell className="font-mono text-xs">{inv.number || <span className="text-muted-foreground italic">Draft</span>}</TableCell>
        <TableCell className="text-xs">
          {resident ? (
            <span className="text-primary font-medium">{residentName}</span>
          ) : <span className="text-muted-foreground">—</span>}
        </TableCell>
        <TableCell className="text-xs text-muted-foreground">{facility?.name || "—"}</TableCell>
        <TableCell><PayerCell alias={payerAlias} /></TableCell>
        <TableCell className="text-xs">{safeFormat(inv.date)}</TableCell>
        <TableCell className="text-xs">{safeFormat(inv.due_date) || "—"}</TableCell>
         <TableCell className="text-right font-mono text-xs font-semibold">{formatCurrency(inv.balance || 0)}</TableCell>
         <TableCell>
           <Badge variant="outline" className={`text-xs ${BUCKET_BADGE[bucket]}`}>
             {bucket === "current" ? "Current" : bucket}
           </Badge>
         </TableCell>
         <TableCell>
           <Badge className={`text-xs border-0 ${PAYMENT_STATUS_COLORS[paymentStatus] || "bg-gray-100"}`}>
             {PAYMENT_STATUS_LABELS[paymentStatus] || paymentStatus}
           </Badge>
         </TableCell>
         <TableCell>
           <DeliveryStatusBadge status={inv.delivery_status} />
         </TableCell>
        <TableCell className="text-xs">
          {daysSinceActivity !== null ? (
            <span className={daysSinceActivity >= 7 ? "text-amber-600 font-medium" : "text-muted-foreground"}>
              {daysSinceActivity === 0 ? "Today" : `${daysSinceActivity}d ago`}
              <span className="text-muted-foreground ml-1 text-xs">({lastActivity.source})</span>
            </span>
          ) : <span className="text-muted-foreground">—</span>}
        </TableCell>
        <TableCell className="text-xs">
          {collectionCase?.next_follow_up_date ? (
            <span className={isPast(parseISO(collectionCase.next_follow_up_date)) ? "text-red-600 font-medium" : "text-amber-600"}>
              {safeFormat(collectionCase.next_follow_up_date)}
            </span>
          ) : "—"}
        </TableCell>
        <TableCell><PTPCell computedStatus={computedPTP} ptp={ptp} /></TableCell>
        <TableCell className="w-10" onClick={e => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7">
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem asChild>
                <a href={`/residents/${inv.resident_id}`} className="flex items-center gap-2">
                  <ExternalLink className="w-3.5 h-3.5" />Open Resident
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setShowCollections(p => !p)}>
                <Phone className="w-3.5 h-3.5 mr-2" />{showCollections ? "Hide Panel" : "Log Activity / PTP"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

      {/* Drill-down drawer */}
      {drawerOpen && (
        <InvoiceDrawer
          invoice={inv}
          residentId={inv.resident_id}
          collectionCase={collectionCase}
          onClose={() => setDrawerOpen(false)}
          colSpan={14}
        />
      )}

      {/* Collections log panel (from dropdown action) */}
      {showCollections && !drawerOpen && (
        <TableRow>
          <TableCell colSpan={14} className="p-0 bg-muted/10">
            {collectionCase ? (
              <InlineCollectionsPanel collectionCase={collectionCase} onClose={() => setShowCollections(false)} />
            ) : (
              <p className="text-xs text-muted-foreground italic px-4 py-2">No collection case linked.</p>
            )}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// ─── Collection row with dropdown actions ─────────────────────────────────────

function CollectionRow({ c, resident, facility, payerAlias, ptp, caseEfforts, residentPayments, selected, onSelect, asOf }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showPanel, setShowPanel]   = useState(false);

  const residentName  = resident ? `${resident.first_name} ${resident.last_name}` : "—";
  const computedPTP   = computePTPStatus(ptp, residentPayments, asOf);
  const lastActivity  = getLastActivity(null, residentPayments, caseEfforts);
  const daysSince     = lastActivity ? differenceInDays(new Date(), parseISO(lastActivity.date)) : null;

  return (
    <>
      <TableRow
        className={`hover:bg-muted/30 cursor-pointer ${selected ? "bg-primary/5" : ""} ${drawerOpen ? "bg-muted/20" : ""}`}
        onClick={() => setDrawerOpen(p => !p)}
      >
        <TableCell className="w-8 pr-0" onClick={e => e.stopPropagation()}>
          <input type="checkbox" className="w-4 h-4 rounded" checked={selected} onChange={() => onSelect(c.id)} />
        </TableCell>
        <TableCell className="text-xs font-medium">
          <span className="text-primary font-medium">{residentName}</span>
        </TableCell>
        <TableCell className="text-xs text-muted-foreground">{facility?.name || "—"}</TableCell>
        <TableCell><PayerCell alias={payerAlias} /></TableCell>
        <TableCell>
          <Badge variant="outline" className={`text-xs ${CASE_STATUS_COLORS[c.status] || ""}`}>
            {c.status?.replace(/_/g, " ")}
          </Badge>
        </TableCell>
        <TableCell className="text-right font-mono text-xs font-semibold text-red-600">{formatCurrency(c.balance_due)}</TableCell>
        <TableCell className="text-xs">
          {daysSince !== null ? (
            <span className={daysSince >= 7 ? "text-amber-600 font-medium" : "text-muted-foreground"}>
              {daysSince === 0 ? "Today" : `${daysSince}d ago`}
              <span className="text-muted-foreground ml-1 text-xs">({lastActivity.source})</span>
            </span>
          ) : <span className="text-red-500 italic text-xs">Never</span>}
        </TableCell>
        <TableCell className="text-xs">
          {c.next_follow_up_date ? (
            <span className={isPast(parseISO(c.next_follow_up_date)) ? "text-red-600 font-medium" : "text-amber-600"}>
              {safeFormat(c.next_follow_up_date)}
            </span>
          ) : "—"}
        </TableCell>
        <TableCell><PTPCell computedStatus={computedPTP} ptp={ptp} /></TableCell>
        <TableCell className="w-10" onClick={e => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7">
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem asChild>
                <a href={`/residents/${c.resident_id}`} className="flex items-center gap-2">
                  <ExternalLink className="w-3.5 h-3.5" />Open Resident
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setShowPanel(p => !p)}>
                <Phone className="w-3.5 h-3.5 mr-2" />{showPanel ? "Hide Panel" : "Log Activity / PTP"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

      {/* Drill-down drawer — fetches the linked invoice for this case */}
      {drawerOpen && c.invoice_id && (
        <InvoiceDrawer
          invoice={{ id: c.invoice_id, number: null, total: c.amount_owed, balance: c.balance_due }}
          residentId={c.resident_id}
          collectionCase={c}
          onClose={() => setDrawerOpen(false)}
          colSpan={10}
        />
      )}
      {drawerOpen && !c.invoice_id && (
        <tr>
          <td colSpan={10} className="px-4 py-2 bg-muted/10 text-xs text-muted-foreground italic border-b">
            No invoice linked to this case. Log activity below.
          </td>
        </tr>
      )}

      {showPanel && !drawerOpen && (
        <TableRow>
          <TableCell colSpan={10} className="p-0 bg-muted/10">
            <InlineCollectionsPanel collectionCase={c} onClose={() => setShowPanel(false)} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// ─── Bulk actions bar ─────────────────────────────────────────────────────────

function BulkActionsBar({ selectedIds, allIds, onSelectAll, onClear, onBulkFollowUp, onBulkReviewed }) {
  const { toast } = useToast();
  if (selectedIds.size === 0) return null;
  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-primary/5 border-b border-primary/20">
      <span className="text-xs font-medium text-primary">{selectedIds.size} selected</span>
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onSelectAll}>Select All ({allIds.length})</Button>
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onClear}>Clear</Button>
      <div className="flex-1" />
      <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={onBulkFollowUp}>
        <Calendar className="w-3 h-3" />Assign Follow-Up
      </Button>
      <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={onBulkReviewed}>
        <CheckSquare className="w-3 h-3" />Mark Reviewed
      </Button>
    </div>
  );
}

// ─── Main workspace ───────────────────────────────────────────────────────────

function FinanceReportsInner() {
  const { scopeLLCIds, allLLCs, selectedLLCId, setSelectedLLCId, selectedFacilityId } = useLLC();
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();

  const functionalRole = user?.functional_role;
  const platformRole   = user?.role;
  const allowedGroups  = getAllowedGroups(functionalRole, platformRole);
  const canSeeFinance  = allowedGroups.includes("AR / Billing") || allowedGroups.includes("Collections") || allowedGroups.includes("Financial");

  const urlParams = new URLSearchParams(window.location.search);
  // Default to first allowed report type for this role
  const defaultReport = useMemo(() => {
    const fromUrl = urlParams.get("report");
    if (fromUrl) return fromUrl;
    return ""; // No default — user must select a report
  }, []);
  const [reportType, setReportType]   = useState(defaultReport);
  const [startDate, setStartDate]     = useState("");
  const [endDate, setEndDate]         = useState("");
  const [asOf, setAsOf]               = useState(format(new Date(), "yyyy-MM-dd"));
  const [search, setSearch]           = useState("");
  const [payerFilter, setPayerFilter] = useState("all");
  const [openOnly, setOpenOnly]       = useState(false); // "Open only" toggle — off by default, unchanged behavior
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [homeFilter, setHomeFilter]   = useState("all"); // single-home filter for resident-data reports
  const [complianceStatus, setComplianceStatus] = useState("all"); // LIC 602/603/625 row filter
  const [smartFilter, setSmartFilter] = useState(null); // { resident_id, facility_id, llc_id, payer_alias_id, invoice_id }
  const [selectedIds, setSelectedIds] = useState(new Set());
  // Collections Review "Include MasterCare" — kept for this browser tab only
  // (sessionStorage), so Back from a resident page keeps it; a new tab opens OFF.
  const [reviewIncludeMasterCare, setReviewIncludeMasterCare] = useState(() => !!readReviewState().includeMasterCare);
  useEffect(() => { writeReviewState({ includeMasterCare: reviewIncludeMasterCare }); }, [reviewIncludeMasterCare]);
  // Keep the chosen report in the address bar (?report=), so Back from a
  // resident page opens the same report instead of the empty picker.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if ((p.get("report") || "") === (reportType || "")) return;
    if (reportType) p.set("report", reportType); else p.delete("report");
    const qs = p.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, [reportType]);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const r = p.get("report");
    if (r) setReportType(r);
  }, []);

  // reset selection and facility filter when report changes
  useEffect(() => {
    setSelectedIds(new Set());
    setFacilityFilter("all");
    setSmartFilter(null);
    setHomeFilter("all");
    setComplianceStatus("all");
  }, [reportType]);

  // A new LLC scope invalidates a home picked from the previous scope.
  useEffect(() => {
    setHomeFilter("all");
  }, [selectedLLCId]);

  const handleSmartFilter = (filters) => {
    setSmartFilter(filters);
    if (!filters) {
      // Cleared — reset dependent filters
      setSearch("");
      setFacilityFilter("all");
      return;
    }
    // Auto-populate LLC scope if we have an llc_id
    if (filters.llc_id) setSelectedLLCId(filters.llc_id);
    // Auto-populate facility filter for resident-data reports
    if (filters.facility_id) setFacilityFilter(filters.facility_id);
  };

  // ── data queries — finance data only loaded for roles with finance access ──
  const { data: invoices = [] }        = useQuery({ queryKey: ["accounting-invoices", "all"],        queryFn: () => listAll("AccountingInvoice", "-date"),        enabled: canSeeFinance });
  // Exclude soft-deleted (voided) payments — a voided payment is not money
  // received and must not count toward revenue / P&L / payment-summary totals or
  // the broken-PTP computation below.
  //
  // PR2: fee rows (card surcharge / ACH processing) are excluded on the SAME
  // grounds and at the same gate. They are cost recovery coded to expense
  // category 550, not care revenue — folding them into "Collected" would inflate
  // the P&L with money that exists only to offset a Stripe fee, and list them as
  // resident payments in the payment summary and its CSV export. Filtering here
  // covers every consumer downstream (periodPayments, collected,
  // PaymentSummaryReport) from one place.
  const { data: payments = [] }        = useQuery({ queryKey: ["accounting-payments", "report"], queryFn: () => listAll("AccountingPayment", "-payment_date").then(rows => (rows || []).filter(p => !p.is_soft_deleted && isCarePayment(p))), enabled: canSeeFinance });
  const { data: collectionCases = [] } = useQuery({ queryKey: ["collection-cases", "all"], queryFn: () => base44.entities.CollectionCase.list("-created_date", 500),     enabled: canSeeFinance });
  const { data: efforts = [] }         = useQuery({ queryKey: ["report-efforts"],           queryFn: () => listAll("CollectionEffort", "-contact_date"),  enabled: canSeeFinance });
  const { data: ptps = [] }            = useQuery({ queryKey: ["report-ptps"],             queryFn: () => base44.entities.PromiseToPay.list("-created_date", 500),        enabled: canSeeFinance });
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],               queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] }      = useQuery({ queryKey: ["facilities"],              queryFn: () => base44.entities.Facility.list() });
  const { data: payerAliases = [] }    = useQuery({ queryKey: ["payer-aliases"],           queryFn: () => base44.entities.PayerAlias.list(),                             enabled: canSeeFinance });

  // ── maps ──
  const residentMap    = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap    = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const aliasMap       = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const caseByResident = useMemo(() => {
    const m = {};
    for (const c of collectionCases) {
      if (!m[c.resident_id] || c.created_date > m[c.resident_id].created_date) m[c.resident_id] = c;
    }
    return m;
  }, [collectionCases]);
  // Only ACTUAL promises feed the PTP column and the Promise to Pay / Broken
  // Promises reports. A `recorded` row is a MasterCare remittance line — money
  // already sent, which nobody promised and nobody can break — so counting one
  // as a promise is what made this report read $1.6M outstanding against a real
  // figure of $6,339. `isPromise` is the single guard (lib/ptpStatus).
  //
  // Filtering here, before the indexes, also stops a recent remittance row from
  // SHADOWING an older real promise: "most recent per case" would otherwise
  // hand back the remittance line and hide a broken promise behind it.
  const promises = useMemo(() => ptps.filter(isPromise), [ptps]);

  // Promises indexed by collection_case_id AND by resident_id as fallback
  // (PTPs created from the resident UI may have null collection_case_id)
  const ptpByCase = useMemo(() => {
    const m = {};
    for (const p of promises) {
      if (p.collection_case_id) {
        if (!m[p.collection_case_id] || p.created_date > m[p.collection_case_id].created_date) m[p.collection_case_id] = p;
      }
    }
    return m;
  }, [promises]);

  // Fallback: most recent promise per resident (catches PTPs without a case_id)
  const ptpByResident = useMemo(() => {
    const m = {};
    for (const p of promises) {
      if (!m[p.resident_id] || p.created_date > m[p.resident_id].created_date) m[p.resident_id] = p;
    }
    return m;
  }, [promises]);

  // efforts grouped by collection_case_id
  const effortsByCase = useMemo(() => {
    const m = {};
    for (const e of efforts) {
      if (!m[e.collection_case_id]) m[e.collection_case_id] = [];
      m[e.collection_case_id].push(e);
    }
    return m;
  }, [efforts]);

  // payments grouped by resident_id
  const paymentsByResident = useMemo(() => {
    const m = {};
    for (const p of payments) {
      if (!m[p.resident_id]) m[p.resident_id] = [];
      m[p.resident_id].push(p);
    }
    return m;
  }, [payments]);

  const uniquePayers = useMemo(() => [...new Set(invoices.map(i => i.payer_alias_id).filter(Boolean))].map(id => aliasMap[id]).filter(Boolean), [invoices, aliasMap]);

  const isBillingContactReport = reportType === "residents_by_billing_contact";
  const isCollectionsReview  = reportType === "collections_review";
  const isCollectionsReport  = ["collections_activity","followup_required","promise_to_pay","broken_promises"].includes(reportType);
  const isPLReport           = reportType === "pl";
  const isPaymentSummary     = reportType === "payment_summary";
  const isResidentsByPayerType = reportType === "residents_by_payer_type";
  const isRevenueAtRisk      = reportType === "revenue_at_risk";
  const isARReport           = ["ar_aging","ar_detail"].includes(reportType);
  const isBadDebtReport      = reportType === "bad_debt";
  const isResidentsByLlc     = reportType === "residents_by_llc";
  const isResidentsPcpPharmacy = reportType === "residents_pcp_pharmacy";
  const isInsuranceReport    = reportType === "insurance_policies";
  const isTransportationReport = reportType === "transportation";
  const isLIC602Report       = reportType === "lic_602_compliance";
  const isLIC603Report       = reportType === "lic_603_compliance";
  const isLIC625Report       = reportType === "lic_625_compliance";
  // Reports whose component narrows its rows by the typed `search` text.
  const isResidentSearchReport = isInsuranceReport || isTransportationReport || isResidentsByPayerType || isRevenueAtRisk || isResidentsByLlc || isResidentsPcpPharmacy || isLIC602Report || isLIC603Report || isLIC625Report;
  const isResidentDataReport = isInsuranceReport || isTransportationReport || isLIC602Report || isLIC603Report || isLIC625Report || isBillingContactReport || isResidentsByLlc || isResidentsPcpPharmacy;
  // LIC compliance reports take the Status filter.
  const isLICComplianceReport = isLIC602Report || isLIC603Report || isLIC625Report;
  // Reports that render one row per resident and accept an external home filter.
  // (Residents by Billing Contact is excluded — it ships its own Facility select.)
  const isHomeScopedReport = isInsuranceReport || isTransportationReport || isResidentsByPayerType || isRevenueAtRisk || isResidentsByLlc || isResidentsPcpPharmacy || isLICComplianceReport;
  // Reports rendered as a plain invoice table (mirrors the render gate below) —
  // where "Open only" applies. Excludes bad debt (already write-offs, not opens).
  const isInvoiceTableReport = !!reportType && !isPLReport && !isPaymentSummary && !isResidentsByPayerType
    && !isRevenueAtRisk && !isCollectionsReport && !isResidentDataReport && !isBadDebtReport && !isCollectionsReview;

  // Home picker options — active homes inside the current LLC scope. Facility.llc_id
  // is an LLC code string, so it goes through the same scoping helper the reports use.
  // The LIC 602/603/625 reports drop the non-licensed homes (bed-lease and
  // room-and-board) — SSC does not hold those LIC records. Every other report
  // keeps the full home list.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);
  const homeOptions    = useMemo(
    () => facilitiesInScope(facilities, scopedLLCCodes,
      isLICComplianceReport ? { excludeTypes: NON_LICENSED_FACILITY_TYPES } : {}),
    [facilities, scopedLLCCodes, isLICComplianceReport],
  );

  // A home carried over from a non-LIC report (stale state) may be non-licensed
  // — it is not an option here, so fall back to "All Homes".
  useEffect(() => {
    if (!isLICComplianceReport || homeFilter === "all") return;
    if (NON_LICENSED_FACILITY_TYPES.includes(facilityMap[homeFilter]?.facility_type)) setHomeFilter("all");
  }, [isLICComplianceReport, homeFilter, facilityMap]);

  // Facility passed down to the resident-data reports.
  // Precedence: smart filter > Home picker > ScopeSelector's "By Facility" scope.
  const reportFacilityId =
    smartFilter?.facility_id ||
    (homeFilter !== "all" ? homeFilter : null) ||
    selectedFacilityId ||
    null;

  // ── filtered invoices ──
  const preOpenInvoices = useMemo(() => {
    let result = invoices;
    // For bad debt, skip scope filtering to show all write-offs
    if (reportType !== "bad_debt") {
      result = result.filter(i => scopeLLCIds.includes(i.llc_id));
    }
    if (reportType === "open_invoices")             result = result.filter(i => isCollectibleInvoice(i));
    else if (reportType === "outstanding_by_payer") result = result.filter(i => isCollectibleInvoice(i));
    else if (reportType === "overdue_invoices")     result = result.filter(i => isCollectibleInvoice(i) && isOverdue(i, aliasMap[i.payer_alias_id], asOf));
    else if (reportType === "ar_aging")             result = result.filter(i => isCollectibleInvoice(i));
    else if (reportType === "ar_detail")            result = result.filter(i => isCollectibleInvoice(i));
    else if (reportType === "bad_debt")             result = result.filter(i =>
      // Any invoice with a written-off part (see lib/badDebt.js), incl. partial write-offs on paid invoices
      isBadDebtInvoice(i) && (!startDate || i.date >= startDate) && (!endDate || i.date <= endDate));
    else if (reportType === "all_invoices" && (startDate || endDate)) result = result.filter(i => (!startDate || i.date >= startDate) && (!endDate || i.date <= endDate));
    // Smart filter — auto-populated from resident/facility/payer/invoice selection
    if (smartFilter?.resident_id)    result = result.filter(i => i.resident_id === smartFilter.resident_id);
    if (smartFilter?.facility_id)    result = result.filter(i => i.facility_id === smartFilter.facility_id);
    if (smartFilter?.payer_alias_id) result = result.filter(i => i.payer_alias_id === smartFilter.payer_alias_id);
    if (smartFilter?.invoice_id)     result = result.filter(i => i.id === smartFilter.invoice_id);
    // Legacy payer dropdown (still works alongside smart filter)
    if (!smartFilter?.payer_alias_id && payerFilter !== "all") result = result.filter(i => i.payer_alias_id === payerFilter);
    return result;
  }, [invoices, scopeLLCIds, reportType, startDate, endDate, asOf, payerFilter, smartFilter, aliasMap]);

  // Open-balance stats over the current filter combination (payer, date range, smart
  // filter, etc.) BEFORE the "Open only" toggle is applied, so the count/total next
  // to the toggle reflects what turning it on would show regardless of its state.
  const openStats = useMemo(() => {
    let count = 0, sum = 0;
    for (const i of preOpenInvoices) {
      const bal = openBalanceOf(i);
      if (bal > OPEN_BALANCE_EPSILON) { count += 1; sum += bal; }
    }
    return { count, sum };
  }, [preOpenInvoices]);

  const filteredInvoices = useMemo(() => {
    const result = openOnly ? preOpenInvoices.filter(i => openBalanceOf(i) > OPEN_BALANCE_EPSILON) : preOpenInvoices;
    return [...result].sort((a, b) => (a.date || "") < (b.date || "") ? 1 : -1);
  }, [preOpenInvoices, openOnly]);

  // ── filtered cases ──
  const filteredCases = useMemo(() => {
    // For scope: include cases whose llc_id matches OR is empty/missing (older cases may lack llc_id)
    let result = collectionCases.filter(c => !c.llc_id || scopeLLCIds.includes(c.llc_id));
    if (reportType === "followup_required")         result = result.filter(c => c.status !== "closed" && c.next_follow_up_date && c.next_follow_up_date <= asOf);
    else if (reportType === "promise_to_pay")       result = result.filter(c => !!(ptpByCase[c.id] || ptpByResident[c.resident_id]));
    else if (reportType === "broken_promises")      result = result.filter(c => {
      const ptp = ptpByCase[c.id] || ptpByResident[c.resident_id];
      return computePTPStatus(ptp, paymentsByResident[c.resident_id] || [], asOf) === "broken";
    });
    else if (reportType === "collections_activity") result = result.filter(c => c.status !== "closed");
    // Smart filter
    if (smartFilter?.resident_id) result = result.filter(c => c.resident_id === smartFilter.resident_id);
    if (smartFilter?.facility_id) result = result.filter(c => c.facility_id === smartFilter.facility_id);
    return result.sort((a, b) => (b.balance_due || 0) - (a.balance_due || 0));
  }, [collectionCases, scopeLLCIds, reportType, ptpByCase, smartFilter, residentMap]);

  // ── click-to-sort headers (display order only; no number changes) ──
  const nameOf = (r) => (r ? `${r.last_name || ""} ${r.first_name || ""}`.trim() : null);
  const BUCKET_ORDER = ["current", "0-30", "31-60", "61-90", "91-120", "120+"];
  const invoiceSortCols = useMemo(() => ({
    number: { get: i => i.number },
    resident: { get: i => nameOf(residentMap[i.resident_id]) },
    facility: { get: i => facilityMap[i.facility_id]?.name },
    payer: { get: i => aliasMap[i.payer_alias_id]?.alias },
    date: { filter: false, get: i => i.date },
    dueDate: { filter: false, get: i => i.due_date },
    balance: { filter: false, get: i => i.balance || 0 },
    writeOffDate: { filter: false, get: i => (i.voided_at ? i.voided_at.slice(0, 10) : (i.updated_date ? i.updated_date.slice(0, 10) : i.date)) },
    original: { filter: false, get: i => Math.abs(i.total || 0) },
    writeOff: { filter: false, get: i => badDebtWriteOffAmount(i) },
    aging: { get: i => BUCKET_ORDER.indexOf(getBucket(i, aliasMap[i.payer_alias_id], asOf)), filterText: i => BUCKET_ORDER[BUCKET_ORDER.indexOf(getBucket(i, aliasMap[i.payer_alias_id], asOf))] },
    status: { get: i => getPaymentStatus(i) },
    delivery: { get: i => i.delivery_status },
    lastActivity: { filter: false, get: i => {
      const cc = caseByResident[i.resident_id];
      return getLastActivity(i, paymentsByResident[i.resident_id] || [], cc ? (effortsByCase[cc.id] || []) : [])?.date;
    } },
    followUp: { filter: false, get: i => caseByResident[i.resident_id]?.next_follow_up_date },
    ptp: { get: i => {
      const cc = caseByResident[i.resident_id];
      const ptp = (cc ? ptpByCase[cc.id] : null) || ptpByResident[i.resident_id] || null;
      return computePTPStatus(ptp, paymentsByResident[i.resident_id] || [], asOf);
    } },
  }), [residentMap, facilityMap, aliasMap, caseByResident, ptpByCase, ptpByResident, paymentsByResident, effortsByCase, asOf]);
  const invTbl = useTableSort(filteredInvoices, invoiceSortCols);
  const sortedInvoices = invTbl.sorted;

  const caseSortCols = useMemo(() => ({
    resident: { get: c => nameOf(residentMap[c.resident_id]) },
    facility: { get: c => facilityMap[c.facility_id]?.name },
    payer: { get: c => aliasMap[c.payer_alias_id]?.alias || c.payer_name },
    status: { get: c => c.status },
    balance: { filter: false, get: c => c.balance_due || 0 },
    lastContact: { filter: false, get: c => getLastActivity(null, paymentsByResident[c.resident_id] || [], effortsByCase[c.id] || [])?.date },
    followUp: { filter: false, get: c => c.next_follow_up_date },
    ptp: { get: c => computePTPStatus(ptpByCase[c.id] || ptpByResident[c.resident_id] || null, paymentsByResident[c.resident_id] || [], asOf) },
  }), [residentMap, facilityMap, aliasMap, ptpByCase, ptpByResident, paymentsByResident, effortsByCase, asOf]);
  const caseTbl = useTableSort(filteredCases, caseSortCols);
  const sortedCases = caseTbl.sorted;

  // ── outstanding by payer groups ──
  const outstandingGroups = useMemo(() => {
    if (reportType !== "outstanding_by_payer") return [];
    const groups = {};
    for (const inv of filteredInvoices) {
      const key = inv.payer_alias_id || "__none__";
      if (!groups[key]) groups[key] = { alias: aliasMap[key], total: 0, count: 0 };
      groups[key].total += inv.balance || 0; groups[key].count += 1;
    }
    return Object.values(groups).sort((a, b) => b.total - a.total);
  }, [filteredInvoices, reportType, aliasMap]);

  // For bad debt report, show the written-off amount (lib/badDebt.js); for all others use invoice.balance.
  const totalBalance = isBadDebtReport
    ? filteredInvoices.reduce((s, i) => s + badDebtWriteOffAmount(i), 0)
    : filteredInvoices.reduce((s, i) => s + (i.balance || 0), 0);
  const totalCasesBalance= filteredCases.reduce((s, c) => s + (c.balance_due || 0), 0);
  const reportInfo       = REPORT_TYPES.find(r => r.id === reportType);

  // active row IDs for bulk
  const activeIds = isCollectionsReport ? filteredCases.map(c => c.id) : filteredInvoices.map(i => i.id);
  const toggleSelect = (id) => setSelectedIds(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });

  // bulk follow-up
  const handleBulkFollowUp = async () => {
    const date = window.prompt("Set follow-up date for selected (YYYY-MM-DD):", format(new Date(), "yyyy-MM-dd"));
    if (!date) return;
    const ids = isCollectionsReport
      ? filteredCases.filter(c => selectedIds.has(c.id)).map(c => c.id)
      : filteredInvoices.filter(i => selectedIds.has(i.id)).map(i => caseByResident[i.resident_id]?.id).filter(Boolean);
    await Promise.all(ids.map(id => base44.entities.CollectionCase.update(id, { next_follow_up_date: date })));
    qc.invalidateQueries({ queryKey: ["collection-cases"] });
    setSelectedIds(new Set());
    toast({ title: `Follow-up set for ${ids.length} case(s)` });
  };

  // bulk mark reviewed (just clears follow-up date)
  const handleBulkReviewed = async () => {
    const ids = isCollectionsReport
      ? filteredCases.filter(c => selectedIds.has(c.id)).map(c => c.id)
      : filteredInvoices.filter(i => selectedIds.has(i.id)).map(i => caseByResident[i.resident_id]?.id).filter(Boolean);
    await Promise.all(ids.map(id => base44.entities.CollectionCase.update(id, { next_follow_up_date: null })));
    qc.invalidateQueries({ queryKey: ["collection-cases"] });
    setSelectedIds(new Set());
    toast({ title: `${ids.length} case(s) marked reviewed` });
  };

  return (
    <div>
      <PageHeader title="Financial Reports" description="Unified reporting workspace">
        <div className="ring-2 ring-primary rounded-md">
          <ScopeSelector />
        </div>
      </PageHeader>

      {/* KPI Bar — only for roles with finance access */}
      {canSeeFinance && <KPIBar allInvoices={invoices} payments={payments} scopeLLCIds={scopeLLCIds} startDate={startDate} endDate={endDate} asOf={asOf} />}

      {/* Controls */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            <ReportTypeSelector value={reportType} onChange={setReportType} functionalRole={functionalRole} platformRole={platformRole} />

            <ReportDateFilter
              reportType={reportType}
              asOf={asOf}
              startDate={startDate}
              endDate={endDate}
              onAsOfChange={setAsOf}
              onStartDateChange={setStartDate}
              onEndDateChange={setEndDate}
            />

            {isHomeScopedReport && (
              <div className="min-w-52">
                <Label className="text-xs mb-1 block">Home</Label>
                <Select value={homeFilter} onValueChange={setHomeFilter}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Homes</SelectItem>
                    {/* An LLC of only bed-lease / room-and-board homes has nothing to
                        offer a LIC report — say so instead of showing a bare list. */}
                    {homeOptions.length === 0 && isLICComplianceReport ? (
                      <SelectItem value="__none__" disabled>No licensed homes in this entity</SelectItem>
                    ) : homeOptions.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {isLICComplianceReport && (
              <div className="min-w-44">
                <Label className="text-xs mb-1 block">Status</Label>
                <Select value={complianceStatus} onValueChange={setComplianceStatus}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {COMPLIANCE_STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="flex-1 min-w-64">
              <Label className="text-xs mb-1 block">Search &amp; Filter</Label>
              <ReportSmartFilter
                residents={residents}
                facilities={facilities}
                invoices={invoices}
                payerAliases={payerAliases}
                llcs={allLLCs}
                onFilterChange={handleSmartFilter}
                onTextChange={setSearch}
                textHint={isResidentSearchReport ? "" : "Pick a suggestion to filter this report."}
              />
            </div>

            {isInvoiceTableReport && (
              <div>
                <Label className="text-xs mb-1 block">&nbsp;</Label>
                <div className="flex items-center gap-2 h-9">
                  <Switch id="open-only" checked={openOnly} onCheckedChange={setOpenOnly} />
                  <Label htmlFor="open-only" className="text-sm font-normal cursor-pointer whitespace-nowrap">Open only</Label>
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {openStats.count} open · {formatCurrency(openStats.sum)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* P&L — summary only, no table */}
      {isPLReport && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">{reportInfo?.label}</CardTitle></CardHeader>
          <CardContent className="p-0">
            <PLSummary invoices={invoices} payments={payments} startDate={startDate} endDate={endDate} scopeLLCIds={scopeLLCIds} />
          </CardContent>
        </Card>
      )}

      {/* Payment Summary */}
      {isPaymentSummary && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">{reportInfo?.label}</CardTitle></CardHeader>
          <CardContent className="p-0">
            <PaymentSummaryReport payments={payments} residents={residents} facilities={facilities} aliasMap={aliasMap} scopeLLCIds={scopeLLCIds} startDate={startDate} endDate={endDate} />
          </CardContent>
        </Card>
      )}

      {/* Collections Review — read-only meeting report (own component, not the invoice table) */}
      {isCollectionsReview && canSeeFinance && (
        <CollectionsReviewReport
          invoices={invoices}
          payments={payments}
          efforts={efforts}
          residents={residents}
          facilities={facilities}
          aliasMap={aliasMap}
          allLLCs={allLLCs}
          scopeLLCIds={scopeLLCIds}
          residentId={smartFilter?.resident_id || null}
          includeMasterCare={reviewIncludeMasterCare}
          onIncludeMasterCareChange={setReviewIncludeMasterCare}
        />
      )}

      {/* Invoice-based reports (including bad debt) */}
      {reportType && !isPLReport && !isPaymentSummary && !isResidentsByPayerType && !isRevenueAtRisk && !isCollectionsReport && !isResidentDataReport && !isCollectionsReview && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">{reportInfo?.label}</CardTitle>
                <p className="text-xs text-muted-foreground mt-0.5">{filteredInvoices.length} {isBadDebtReport ? "write-offs" : "invoices"} · {formatCurrency(totalBalance)} {isBadDebtReport ? "written off" : "balance"}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => exportToCSV(sortedInvoices.map(i => {
              const r = residentMap[i.resident_id]; const a = aliasMap[i.payer_alias_id]; const f = facilityMap[i.facility_id];
              return isBadDebtReport 
              ? { invoice: i.number, resident: r ? `${r.first_name} ${r.last_name}` : "—", facility: f?.name || "—", payer: a?.alias || "—", writeoff_date: i.voided_at ? i.voided_at.slice(0,10) : (i.updated_date ? i.updated_date.slice(0,10) : i.date), original_amount: i.total || 0, writeoff_amount: badDebtWriteOffAmount(i), status: i.status }
              : { invoice: i.number, resident: r ? `${r.first_name} ${r.last_name}` : "—", facility: f?.name || "—", payer: a?.alias || "—", date: i.date, due_date: i.due_date, total: i.total, balance: i.balance, status: i.status, aging: getBucket(i, aliasMap[i.payer_alias_id], asOf) };
              }), `${reportType}.csv`)}><Download className="w-3.5 h-3.5 mr-1" />CSV</Button>
            </div>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            {/* Grouped summary for Outstanding by Payer */}
            {reportType === "outstanding_by_payer" && <OutstandingByPayerSummary groups={outstandingGroups} />}

            {/* AR Aging summary always shown for ar_aging */}
            {reportType === "ar_aging" && (
              <div className="px-4 pt-4">
                <ARAgingSummary invoices={filteredInvoices} asOf={asOf} aliasMap={aliasMap} />
              </div>
            )}

            <BulkActionsBar
              selectedIds={selectedIds} allIds={activeIds}
              onSelectAll={() => setSelectedIds(new Set(activeIds))} onClear={() => setSelectedIds(new Set())}
              onBulkFollowUp={handleBulkFollowUp} onBulkReviewed={handleBulkReviewed}
            />

            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8"></TableHead>
                    <SortableHead id="number" {...invTbl}>Invoice #</SortableHead><SortableHead id="resident" {...invTbl}>Resident</SortableHead><SortableHead id="facility" {...invTbl}>Facility</SortableHead>
                         <SortableHead id="payer" {...invTbl}>Payer</SortableHead>
                         {isBadDebtReport ? <><SortableHead id="date" {...invTbl}>Invoice Date</SortableHead><SortableHead id="writeOffDate" {...invTbl}>Write-Off Date</SortableHead><SortableHead id="original" {...invTbl} className="text-right">Original Amount</SortableHead><SortableHead id="writeOff" {...invTbl} className="text-right">Write-Off Amount</SortableHead></> : <><SortableHead id="date" {...invTbl}>Invoice Date</SortableHead><SortableHead id="dueDate" {...invTbl}>Due Date</SortableHead><SortableHead id="balance" {...invTbl} className="text-right">Balance</SortableHead><SortableHead id="aging" {...invTbl}>Aging</SortableHead><SortableHead id="status" {...invTbl}>Status</SortableHead><SortableHead id="delivery" {...invTbl}>Delivery</SortableHead><SortableHead id="lastActivity" {...invTbl}>Last Activity</SortableHead><SortableHead id="followUp" {...invTbl}>Follow-Up</SortableHead><SortableHead id="ptp" {...invTbl}>PTP Status</SortableHead></>}
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredInvoices.length === 0 ? (
                    <TableRow><TableCell colSpan={isBadDebtReport ? 9 : 14} className="text-center text-sm text-muted-foreground py-8">No results for the selected filters.</TableCell></TableRow>
                  ) : sortedInvoices.map(inv => {
                    if (isBadDebtReport) {
                      const r = residentMap[inv.resident_id];
                      const a = aliasMap[inv.payer_alias_id];
                      const f = facilityMap[inv.facility_id];
                      const writeOffDate = inv.voided_at ? inv.voided_at.slice(0, 10) : (inv.updated_date ? inv.updated_date.slice(0, 10) : inv.date);
                      const isLegacy = isLegacyBadDebtMemo(inv);
                      return (
                        <TableRow key={inv.id} className="hover:bg-muted/30">
                          <TableCell className="w-8 pr-0" />
                          <TableCell className="font-mono text-xs">{inv.number || <span className="text-muted-foreground italic">—</span>}</TableCell>
                          <TableCell className="text-xs font-medium">{r ? `${r.first_name} ${r.last_name}` : "—"}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{f?.name || "—"}</TableCell>
                          <TableCell><PayerCell alias={a} /></TableCell>
                          <TableCell className="text-xs">{safeFormat(inv.date)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{safeFormat(writeOffDate)}</TableCell>
                          <TableCell className="text-right font-mono text-xs font-semibold">{formatCurrency(Math.abs(inv.total || 0))}</TableCell>
                          <TableCell className="text-right font-mono text-xs font-semibold text-red-600">{formatCurrency(badDebtWriteOffAmount(inv))}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs bg-red-100 text-red-800 border-red-300">
                              Bad Debt{isLegacy ? " (legacy)" : ""}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      );
                    }
                    const cc = caseByResident[inv.resident_id];
                    const ptp = (cc ? ptpByCase[cc.id] : null) || ptpByResident[inv.resident_id] || null;
                    return (
                      <InvoiceRow
                        key={inv.id} inv={inv}
                        resident={residentMap[inv.resident_id]}
                        facility={facilityMap[inv.facility_id]}
                        payerAlias={aliasMap[inv.payer_alias_id]}
                        collectionCase={cc}
                        ptp={ptp}
                        caseEfforts={cc ? (effortsByCase[cc.id] || []) : []}
                        residentPayments={paymentsByResident[inv.resident_id] || []}
                        selected={selectedIds.has(inv.id)}
                        onSelect={toggleSelect}
                        asOf={asOf}
                      />
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Residents by Billing Contact */}
      {isBillingContactReport && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Residents by Billing Contact</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">Group residents by billing contact (CEPS, Fiduciary, etc.) for targeted collections outreach</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <ResidentsByBillingContact scopeLLCIds={scopeLLCIds} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — Residents by LLC */}
      {isResidentsByLlc && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Residents by LLC</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">Every resident grouped under the LLC that owns them, with a count per LLC and a grand total</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <ResidentsByLlcReport residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — Residents by PCP and Pharmacy */}
      {isResidentsPcpPharmacy && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Residents by PCP and Pharmacy</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">The PCP (Cheema, an existing doctor or clinic, Medicare, Bypass) and the pharmacy recorded for each resident, with a count for each</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <ResidentsByPcpPharmacyReport residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — Insurance */}
      {isInsuranceReport && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Insurance Policies</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">Insurance policy status and expiration dates for all residents</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <InsuranceReport residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* AR / Billing — Residents by Payer Type */}
      {isResidentsByPayerType && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Residents by Payer Type</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">Billing profiles grouped by payer, with recuperative Day-90 and charity-setup worklists</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <ResidentsByPayerType residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* AR / Billing — Lost Income / Revenue at Risk */}
      {isRevenueAtRisk && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Lost Income / Revenue at Risk</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">Recoverable revenue at risk (recup→LT gaps, insurance lapses) and forgone charity subsidy — all dollar figures are estimates</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <RevenueAtRisk residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — Transportation */}
      {isTransportationReport && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Transportation</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">MotiveCare appointments and PCS status for all residents</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <TransportationReport residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — 602s */}
      {isLIC602Report && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">602s Compliance</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">LIC 602 records on file and expiration status for all residents</p>
            <p className="text-xs text-muted-foreground mt-0.5">Bed-lease and room-and-board homes are excluded — SSC does not hold those records.</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <LIC602Report residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} complianceStatus={complianceStatus} onComplianceStatusChange={setComplianceStatus} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — 603s */}
      {isLIC603Report && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">603s Compliance</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">LIC 603 records on file and expiration status for all residents</p>
            <p className="text-xs text-muted-foreground mt-0.5">Bed-lease and room-and-board homes are excluded — SSC does not hold those records.</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <LIC603Report residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} complianceStatus={complianceStatus} onComplianceStatusChange={setComplianceStatus} />
          </CardContent>
        </Card>
      )}

      {/* Resident Data — 625s */}
      {isLIC625Report && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">625s Compliance</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">LIC 625 records on file and expiration status for all residents</p>
            <p className="text-xs text-muted-foreground mt-0.5">Bed-lease and room-and-board homes are excluded — SSC does not hold those records.</p>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <LIC625Report residents={residents} scopeLLCIds={scopeLLCIds} allLLCs={allLLCs} asOf={asOf} search={search} facilityId={reportFacilityId} residentId={smartFilter?.resident_id || null} facilities={facilities} complianceStatus={complianceStatus} onComplianceStatusChange={setComplianceStatus} />
          </CardContent>
        </Card>
      )}

      {/* Collections reports */}
      {isCollectionsReport && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">{reportInfo?.label}</CardTitle>
                <p className="text-xs text-muted-foreground mt-0.5">{filteredCases.length} cases · {formatCurrency(totalCasesBalance)} outstanding</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => exportToCSV(sortedCases.map(c => {
                const r = residentMap[c.resident_id]; const a = aliasMap[c.payer_alias_id]; const ptp = ptpByCase[c.id];
                return { resident: r ? `${r.first_name} ${r.last_name}` : "—", payer: a?.alias || c.payer_name, status: c.status, balance: c.balance_due, last_contact: c.last_attempt_date, next_followup: c.next_follow_up_date, ptp_status: ptp?.status || "—" };
              }), "collections.csv")}><Download className="w-3.5 h-3.5 mr-1" />CSV</Button>
            </div>
          </CardHeader>
          <CardContent className="p-0 pb-2">
            <BulkActionsBar
              selectedIds={selectedIds} allIds={activeIds}
              onSelectAll={() => setSelectedIds(new Set(activeIds))} onClear={() => setSelectedIds(new Set())}
              onBulkFollowUp={handleBulkFollowUp} onBulkReviewed={handleBulkReviewed}
            />
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8"></TableHead>
                    <SortableHead id="resident" {...caseTbl}>Resident</SortableHead><SortableHead id="facility" {...caseTbl}>Facility</SortableHead><SortableHead id="payer" {...caseTbl}>Payer</SortableHead>
                    <SortableHead id="status" {...caseTbl}>Status</SortableHead><SortableHead id="balance" {...caseTbl} className="text-right">Balance</SortableHead>
                    <SortableHead id="lastContact" {...caseTbl}>Last Contact</SortableHead><SortableHead id="followUp" {...caseTbl}>Next Follow-Up</SortableHead><SortableHead id="ptp" {...caseTbl}>PTP</SortableHead>
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredCases.length === 0 ? (
                    <TableRow><TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">No cases match the current filters.</TableCell></TableRow>
                  ) : sortedCases.map(c => (
                    <CollectionRow
                      key={c.id} c={c}
                      resident={residentMap[c.resident_id]}
                      facility={facilityMap[c.facility_id]}
                      payerAlias={aliasMap[c.payer_alias_id]}
                      ptp={ptpByCase[c.id] || ptpByResident[c.resident_id] || null}
                      caseEfforts={effortsByCase[c.id] || []}
                      residentPayments={paymentsByResident[c.resident_id] || []}
                      selected={selectedIds.has(c.id)}
                      onSelect={toggleSelect}
                      asOf={asOf}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function FinanceReports() {
  return <FinanceWrapper><FinanceReportsInner /></FinanceWrapper>;
}