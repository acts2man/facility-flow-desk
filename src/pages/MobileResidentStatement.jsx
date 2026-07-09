import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileText, Download, Receipt } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useToast } from "@/components/ui/use-toast";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import { invoiceServiceMonth, classifyPayment } from "@/lib/statementDisplay";

// Mobile resident statement — read-only view.
//
// The desktop `src/components/billing/StatementsTab.jsx` is the canonical
// statement render and has payer / facility / date-range filters. Mobile
// keeps it simple: shows the ENTIRE activity ledger for the resident with
// a running balance, plus a "Generate PDF" button that invokes the same
// `generateStatementDocument` backend function the desktop uses.
//
// Per CLAUDE.md statement architecture:
//   - opening balance + charges + credits/write-offs + payments
//   - facility for payments derives from payment.facility_id, then
//     invoiceMap[payment.invoice_id]?.facility_id
//   - facility names in PDFs strip the `#NN` prefix

const USD2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export default function MobileResidentStatement() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [generating, setGenerating] = useState(false);

  const { data: resident } = useQuery({
    queryKey: ["resident", id],
    queryFn: () => base44.entities.Resident.get(id),
    enabled: !!id,
  });
  const { data: invoices = [], isLoading: l1 } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", id],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: id }, "-date", 500),
    enabled: !!id,
  });
  // Fetch ALL payments (including voided) — visibility is decided at the display
  // layer by classifyPayment(), same as the desktop StatementsTab: internal
  // voids are hidden, returned/bounced checks show as a "Returned" reversal. A
  // dedicated query key keeps this superset out of the shared
  // ["accounting-payments","by-resident"] cache. Feeds the on-screen ledger and
  // the generateStatementDocument PDF payload built from this array.
  const { data: payments = [], isLoading: l2 } = useQuery({
    queryKey: ["accounting-payments", "by-resident", id, "statement-display"],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ resident_id: id }, "-payment_date", 500)
      .then(rows => rows || []),
    enabled: !!id,
  });

  const fullName = resident
    ? (resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Statement")
    : "Statement";
  useMobileTitle("Statement");

  // Build the unified ledger (charges + payments) sorted ascending by date,
  // then layer a running balance on top.
  const { rows, totals } = useMemo(() => {
    const events = [];
    for (const inv of invoices) {
      if (inv.status === "void") continue;
      events.push({
        date: inv.date || inv.created_date || null,
        type: "invoice",
        // Customer-facing description = service month ("Month YYYY"), never the
        // stored invoice number / line-item memo.
        label: invoiceServiceMonth(inv),
        amount: Number(inv.total) || Number(inv.amount) || 0,
        sign: +1,
      });
      const adj = Number(inv.write_off_amount) || 0;
      if (adj > 0) {
        events.push({
          date: inv.date || inv.created_date || null,
          type: "write_off",
          label: "Write-off",
          amount: adj,
          sign: -1,
        });
      }
    }
    for (const pmt of payments) {
      const cls = classifyPayment(pmt);
      if (!cls.visible) continue; // internal void — hidden
      if (cls.returned) {
        // Returned check: shown as a reversal, does NOT reduce the balance
        // (sign 0) and is excluded from Total Payments.
        events.push({
          date: pmt.payment_date || pmt.created_date || null,
          type: "returned",
          label: "Returned",
          reference: cls.checkLabel,
          amount: Number(pmt.amount) || 0,
          sign: 0,
        });
        continue;
      }
      events.push({
        date: pmt.payment_date || pmt.created_date || null,
        type: "payment",
        // Reference normalized to a plain "Check {number}" — no method, ICT,
        // LLC codes, or raw notes.
        label: cls.checkLabel,
        amount: Number(pmt.amount) || 0,
        sign: -1,
      });
    }
    events.sort((a, b) => (a.date || "").localeCompare(b.date || ""));

    let runningBalance = 0;
    let totalCharges = 0;
    let totalPayments = 0;
    let totalAdjustments = 0;
    const annotated = events.map(e => {
      const delta = e.sign * e.amount;
      runningBalance += delta;
      if (e.type === "invoice") totalCharges += e.amount;
      else if (e.type === "payment") totalPayments += e.amount;
      else if (e.type === "write_off") totalAdjustments += e.amount;
      return { ...e, balance: runningBalance };
    });

    return {
      rows: annotated.reverse(), // newest first for display
      totals: {
        openingBalance: 0, // simple view: full history → opening is 0
        totalCharges,
        totalPayments,
        totalAdjustments,
        endingBalance: runningBalance,
      },
    };
  }, [invoices, payments]);

  const isLoading = !resident || l1 || l2;

  const handleGeneratePdf = async () => {
    if (!resident) return;
    setGenerating(true);
    try {
      const payload = {
        resident_id: resident.id,
        facility_id: resident.assigned_facility_id || null,
        payer_alias_id: null,
        facility_filter_id: null,
        facility_filter_label: null,
        payer_filter_label: null,
        date_range_label: null,
        opening_balance: totals.openingBalance,
        total_charges: totals.totalCharges,
        total_payments: totals.totalPayments,
        total_adjustments: totals.totalAdjustments,
        ending_balance: totals.endingBalance,
        ledger_rows: rows.slice().reverse().map(r => ({
          date: r.date,
          type: r.type,
          // The PDF generator reads `description` (not `label`); returned rows
          // carry `returnedAmount` and net 0 to the running balance.
          description: r.label,
          amount: r.amount * r.sign,
          returnedAmount: r.type === "returned" ? r.amount : undefined,
          balance: r.balance,
        })),
        statement_number: Math.abs(resident.id.split("").reduce((a, c) => a + c.charCodeAt(0), 0) % 10000)
          .toString()
          .padStart(4, "0"),
      };
      const res = await base44.functions.invoke("generateStatementDocument", payload);
      const pdfBase64 = res?.data?.pdf_base64;
      if (!pdfBase64) throw new Error("No PDF generated");
      // Decode base64 → blob → open in a new tab (mirrors StatementsTab.handlePrint).
      const byteArray = new Uint8Array([...atob(pdfBase64)].map(c => c.charCodeAt(0)));
      const blob = new Blob([byteArray], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 600000);
      toast({ title: "Statement generated", description: "Opening the PDF in a new tab." });
    } catch (err) {
      toast({ title: "Could not generate PDF", description: err.message, variant: "destructive" });
    } finally {
      setGenerating(false);
    }
  };

  return (
    <>
      {/* Header */}
      <div className="bg-card border border-border rounded-xl p-4 mb-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => navigate(`/residents/${id}`)}
            aria-label="Back to resident"
            className="h-11 w-11 -ml-2 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground truncate">Statement</h1>
            <p className="text-xs text-muted-foreground truncate">{fullName}</p>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2 animate-pulse">
          <div className="h-24 bg-muted rounded-xl" />
          <div className="h-40 bg-muted rounded-xl" />
        </div>
      ) : (
        <div className="space-y-3">
          {/* Totals summary */}
          <div className="bg-card border border-border rounded-xl p-4">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Account summary</p>
            <p className="text-3xl font-bold text-foreground tabular-nums mt-1">
              {USD2.format(totals.endingBalance)}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">Current balance</p>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Charges</dt>
                <dd className="text-xs font-semibold text-foreground tabular-nums">
                  {USD2.format(totals.totalCharges)}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Payments</dt>
                <dd className="text-xs font-semibold text-emerald-700 tabular-nums">
                  {USD2.format(totals.totalPayments)}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Write-offs</dt>
                <dd className="text-xs font-semibold text-foreground tabular-nums">
                  {USD2.format(totals.totalAdjustments)}
                </dd>
              </div>
            </dl>

            <button
              type="button"
              onClick={handleGeneratePdf}
              disabled={generating}
              className="mt-4 w-full min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              {generating ? "Generating PDF…" : "Generate PDF"}
            </button>
          </div>

          {/* Ledger */}
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">Activity</p>
          {rows.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-6">
              <MobileEmptyState
                icon={Receipt}
                title="No activity yet"
                subtitle="Invoices and payments will appear here as they happen."
              />
            </div>
          ) : (
            <ul className="space-y-2">
              {rows.map((r, idx) => (
                <li key={`${r.type}-${r.date}-${idx}`} className={`bg-card border border-border rounded-xl p-3 ${r.type === "returned" ? "opacity-70" : ""}`}>
                  <div className="flex items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">
                        {r.label}
                        {r.type === "returned" && r.reference ? ` · ${r.reference}` : ""}
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {r.date ? format(parseISO(r.date), "MMM d, yyyy") : "—"}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`text-sm font-semibold tabular-nums ${
                          r.type === "returned"
                            ? "text-red-500/80"
                            : r.sign > 0 ? "text-foreground" : "text-emerald-700"
                        }`}
                      >
                        {r.sign > 0 ? "" : "−"}
                        {USD2.format(r.amount)}
                      </p>
                      <p className="text-[10px] text-muted-foreground tabular-nums mt-0.5">
                        bal {USD2.format(r.balance)}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <p className="text-[11px] text-muted-foreground px-1 leading-relaxed">
            Payer and facility filters live on the desktop statements view. The PDF
            generated here represents all activity for this resident.
          </p>
        </div>
      )}
    </>
  );
}
