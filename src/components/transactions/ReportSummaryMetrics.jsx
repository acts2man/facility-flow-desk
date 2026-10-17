import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { differenceInDays, parseISO } from "date-fns";

function fmt(n) {
  return "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function Metric({ label, value, color = "text-foreground", sub }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className={`text-xl font-bold ${color}`}>{value}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

// Days an open invoice has been outstanding: today - (due_date, else the
// billing period start, else the invoice date). due_date is null on many
// legacy/imported invoices, so the fallbacks keep those balances in a real
// bucket instead of collapsing to 0 days.
function invoiceAgeDays(r, today) {
  const basis = r.due_date || r.period_start || r.date;
  if (!basis) return 0;
  const d = parseISO(basis);
  return isNaN(d.getTime()) ? 0 : differenceInDays(today, d);
}

// AR aging: SUM(balance) of OPEN invoices bucketed by days outstanding.
function computeAgingBuckets(invoiceRows, today) {
  const buckets = { current: 0, d30: 0, d60: 0, d90: 0, over90: 0 };
  invoiceRows
    .filter(r => (r.status === "open" || r.status === "overdue") && (r.balance || 0) > 0)
    .forEach(r => {
      const days = invoiceAgeDays(r, today);
      if (days <= 30) buckets.current += r.balance || 0;
      else if (days <= 60) buckets.d30 += r.balance || 0;
      else if (days <= 90) buckets.d60 += r.balance || 0;
      else if (days <= 120) buckets.d90 += r.balance || 0;
      else buckets.over90 += r.balance || 0;
    });
  return buckets;
}

// `rows` is the FULL filtered invoice cohort — every invoice matching the active
// filters, fetched independently of the table's page cap (see Transactions.jsx
// `summaryInvoiceRows`). Every metric below is therefore computed over the whole
// result set, not the one page the backend returns. All figures are invoice-
// derived; the component defensively re-filters to invoice, non-soft-deleted
// rows so it is correct even if handed a mixed array.
//
// `paymentRows` is passed ONLY in the Payments view (Transaction Type =
// Payments), where the invoice cohort is empty. There, Total Collected is the
// SUM(amount) of the payment rows shown, excluding voided payments
// (is_soft_deleted / status 'reversed'), and Collection Rate has no invoice
// denominator so it shows "—". In every other view it is null and nothing
// below changes.
export default function ReportSummaryMetrics({ rows, paymentRows = null, scope, scopeLabel }) {
  const invoiceRows = rows.filter(r => r.source === "invoice" && !r.is_soft_deleted);

  // Billable cohort for Invoiced/Collected/Rate excludes voided invoices and
  // credit memos (cancelled / negative documents are not "invoiced revenue").
  const billableRows = invoiceRows.filter(r => r.status !== "void" && r.invoice_type !== "credit_memo");

  // Total Invoiced = SUM(total) over filtered invoices.
  const totalInvoiced  = billableRows.reduce((s, r) => s + (r.total || 0), 0);
  // Total Collected = SUM(amount_paid) over the SAME invoice cohort (payments
  // applied to these invoices), NOT the separate payment/transaction rows —
  // those may pay down invoices outside the set, which produced the wrong
  // (often $0 / 0.0%) figure off the page-capped array.
  const livePayments = paymentRows
    ? paymentRows.filter(r => r.source === "payment" && !r.is_soft_deleted && r.status !== "reversed")
    : null;
  const totalCollected = livePayments
    ? livePayments.reduce((s, r) => s + (r.amount || 0), 0)
    : billableRows.reduce((s, r) => s + (r.amount_paid || 0), 0);
  // Outstanding (AR) = SUM(balance) over filtered invoices (paid/void rows carry
  // a 0 balance and so contribute nothing).
  const outstanding    = invoiceRows.reduce((s, r) => s + (r.balance || 0), 0);

  const totalVoided    = invoiceRows.filter(r => r.status === "void").reduce((s, r) => s + (r.total || 0), 0);
  const totalCredited  = invoiceRows.filter(r => r.invoice_type === "credit_memo").reduce((s, r) => s + Math.abs(r.total || 0), 0);

  // Collection Rate = Total Collected / Total Invoiced * 100, guarded against
  // divide-by-zero. Numerator and denominator are the SAME billable cohort, so
  // the rate is always in [0, 100].
  const collectionRate = totalInvoiced > 0 ? ((totalCollected / totalInvoiced) * 100).toFixed(1) : "0.0";

  // Full count of filtered invoices (never the page size).
  const invoiceCount = invoiceRows.length;

  const aging = computeAgingBuckets(invoiceRows, new Date());

  return (
    <div className="space-y-3 mb-5">
      <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wide">
        Summary Metrics {scopeLabel ? `— ${scopeLabel}` : ""}
      </p>

      {/* Main metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Metric label="Total Invoiced"     value={fmt(totalInvoiced)}  color="text-blue-600" />
        <Metric label="Total Collected"    value={fmt(totalCollected)} color="text-emerald-600" />
        <Metric label="Outstanding (AR)"   value={fmt(outstanding)}    color={outstanding > 0 ? "text-orange-600" : "text-emerald-600"} />
        <Metric label="Total Voided"       value={fmt(totalVoided)}    color="text-red-600" />
        <Metric label="Total Credited"     value={fmt(totalCredited)}  color="text-purple-600" />
        {livePayments ? (
          <Metric label="Collection Rate"  value="—" sub={`${livePayments.length} payments`} />
        ) : (
          <Metric label="Collection Rate"  value={`${collectionRate}%`} color={parseFloat(collectionRate) >= 85 ? "text-emerald-600" : "text-orange-600"} sub={`${invoiceCount} invoices`} />
        )}
      </div>

      {/* AR Aging */}
      {outstanding > 0 && (
        <div>
          <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wide mb-2">AR Aging</p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <Card><CardContent className="p-3"><p className="text-sm font-bold text-emerald-600">{fmt(aging.current)}</p><p className="text-xs text-muted-foreground">0–30 days</p></CardContent></Card>
            <Card><CardContent className="p-3"><p className="text-sm font-bold text-yellow-600">{fmt(aging.d30)}</p><p className="text-xs text-muted-foreground">31–60 days</p></CardContent></Card>
            <Card><CardContent className="p-3"><p className="text-sm font-bold text-orange-600">{fmt(aging.d60)}</p><p className="text-xs text-muted-foreground">61–90 days</p></CardContent></Card>
            <Card><CardContent className="p-3"><p className="text-sm font-bold text-red-500">{fmt(aging.d90)}</p><p className="text-xs text-muted-foreground">91–120 days</p></CardContent></Card>
            <Card><CardContent className="p-3"><p className="text-sm font-bold text-red-700">{fmt(aging.over90)}</p><p className="text-xs text-muted-foreground">&gt;120 days</p></CardContent></Card>
          </div>
        </div>
      )}
    </div>
  );
}
