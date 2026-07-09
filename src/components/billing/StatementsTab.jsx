import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Download, Printer, Mail } from "lucide-react";
import StatementFilters from "./StatementFilters";
import StatementSummary from "./StatementSummary";
import StatementLedger from "./StatementLedger";
import EmailStatementDialog from "./EmailStatementDialog";
import { format } from "date-fns";
import { invoiceServiceMonth, classifyPayment } from "@/lib/statementDisplay";

export default function StatementsTab({ resident }) {
  const residentId = resident?.id;
  const { toast } = useToast();
  const [payerFilter, setPayerFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [dateRange, setDateRange] = useState({ mode: "all", startDate: null, endDate: null });

  // Fetch invoices
  const { data: invoices = [], isLoading: loadingInvoices } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
  });

  // Fetch ALL payments for the resident — including soft-deleted/voided rows —
  // because visibility is now decided at the DISPLAY layer by classifyPayment():
  // internal voids are hidden, but returned/bounced checks stay visible as a
  // "Returned" reversal line. A dedicated query key (…, "statement-display")
  // keeps this superset out of the shared ["accounting-payments","by-resident"]
  // cache other tabs rely on. This array feeds the on-screen ledger, the summary
  // cards, AND every export path (PDF / Print / Email).
  const { data: payments = [], isLoading: loadingPayments } = useQuery({
    queryKey: ["accounting-payments", "by-resident", residentId, "statement-display"],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ resident_id: residentId }, "-payment_date", 200)
      .then(rows => rows || []),
    enabled: !!residentId,
  });

  // Fetch payer aliases for display
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  // Fetch billing profiles for payer options
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Fetch facility data
  const { data: facility = null } = useQuery({
    queryKey: ["facility", resident?.assigned_facility_id],
    queryFn: () => base44.entities.Facility.filter({ id: resident?.assigned_facility_id }).then(f => f[0] || null),
    enabled: !!resident?.assigned_facility_id,
  });

  // All facilities for filter options (derived from invoices)
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities-list"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Build facility options from invoices (only facilities that appear on this resident's invoices)
  const facilityOptions = useMemo(() => {
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const seen = new Set();
    const opts = [];
    for (const inv of invoices) {
      if (inv.facility_id && !seen.has(inv.facility_id)) {
        seen.add(inv.facility_id);
        const fac = facilityMap[inv.facility_id];
        if (fac) opts.push({ id: inv.facility_id, label: fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name });
      }
    }
    return opts;
  }, [invoices, allFacilities]);

  // Build payer options from profiles
  const payerOptions = useMemo(() => {
    const seen = new Set();
    const options = [];
    const aliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));

    for (const p of billingProfiles) {
      const key = p.payer_alias_id || p.payer_name;
      const alias = aliasMap[p.payer_alias_id];
      const label = p.payer_name || alias?.alias || null;
      if (key && label && !seen.has(key)) {
        seen.add(key);
        options.push({ id: key, label });
      }
    }
    return options;
  }, [billingProfiles, payerAliases]);

  // Build invoice lookup map for payment facility derivation
  const invoiceMap = useMemo(() => Object.fromEntries(invoices.map(i => [i.id, i])), [invoices]);

  // Convert a payment into a customer-facing ledger entry.
  //  - Hidden (internal void) → [] (dropped).
  //  - Returned/bounced/unpaid check → a de-emphasized "Returned" reversal that
  //    does NOT move the running balance (amount 0) and is excluded from Total
  //    Payments; returnedAmount drives the red/negative display only.
  //  - Normal payment → negative "payment" entry, reference normalized to a
  //    plain "Check {number}" (no method, ICT, LLC codes, or raw notes).
  // Facility attribution is unchanged: explicit facility_id, else via linked
  // invoice, else unattributed (null → shown in "all", excluded by facility filter).
  const expandPaymentEntries = (pmt) => {
    const cls = classifyPayment(pmt);
    if (!cls.visible) return [];

    const payerKey = pmt.payer_alias_id || null;
    const amountAbs = Math.abs(pmt.amount || 0);
    const facilityKey = pmt.facility_id
      ? pmt.facility_id
      : (pmt.invoice_id ? (invoiceMap[pmt.invoice_id]?.facility_id || null) : null);

    if (cls.returned) {
      return [{
        date: pmt.payment_date, type: "returned", payerKey, id: pmt.id,
        description: "Returned", reference: cls.checkLabel,
        amount: 0, returnedAmount: amountAbs, facilityKey,
      }];
    }

    return [{
      date: pmt.payment_date, type: "payment", payerKey, id: pmt.id,
      description: "Payment", reference: cls.checkLabel,
      amount: -amountAbs, facilityKey,
    }];
  };

  // Calculate summary values and opening balance
  const { openingBalance, totalCharges, totalPayments, totalAdjustments, endingBalance } = useMemo(() => {
    const allEntries = [];

    // Build ALL entries (unfiltered for opening balance calculation)
    for (const inv of invoices) {
      if (inv.status === "draft" || inv.status === "void") continue;
      const isWriteOff = inv.invoice_type === "write_off" || inv.status === "write_off";
      const isCreditMemo = !isWriteOff && (inv.invoice_type === "credit_memo" || inv.status === "credit_memo");
      let amount = isCreditMemo || isWriteOff ? -(Math.abs(inv.total || 0)) : (inv.total || 0);
      const payerKey = inv.payer_alias_id || null;
      allEntries.push({ date: inv.date, amount, type: isWriteOff ? "write_off" : isCreditMemo ? "credit_memo" : "invoice", payerKey, facilityKey: inv.facility_id || null });
    }

    for (const pmt of payments) {
      allEntries.push(...expandPaymentEntries(pmt));
    }

    // Apply payer + facility filters
    let filteredEntries = allEntries;
    if (payerFilter !== "all") filteredEntries = filteredEntries.filter(e => e.payerKey === payerFilter);
    if (facilityFilter !== "all") filteredEntries = filteredEntries.filter(e => e.facilityKey === facilityFilter);

    // Split entries into before and within date range
    let beforeRange = [];
    let withinRange = filteredEntries;

    if (dateRange.mode !== "all" && dateRange.startDate) {
      const startMs = new Date(dateRange.startDate).getTime();
      beforeRange = filteredEntries.filter(e => new Date(e.date).getTime() < startMs);
      withinRange = filteredEntries.filter(e => new Date(e.date).getTime() >= startMs);
    }

    const opening = beforeRange.reduce((s, e) => s + e.amount, 0);
    const charges = withinRange.filter(e => e.type === "invoice").reduce((s, e) => s + e.amount, 0);
    const pmts = Math.abs(withinRange.filter(e => e.type === "payment").reduce((s, e) => s + e.amount, 0));
    const adj = Math.abs(withinRange.filter(e => ["credit_memo", "write_off"].includes(e.type)).reduce((s, e) => s + e.amount, 0));
    const ending = opening + charges - pmts - adj;

    return {
      openingBalance: opening,
      totalCharges: charges,
      totalPayments: pmts,
      totalAdjustments: adj,
      endingBalance: ending,
    };
  }, [invoices, payments, payerFilter, facilityFilter, dateRange, invoiceMap]);

  // Build ledger rows with running balance starting from opening balance
  const ledgerRowsWithBalance = useMemo(() => {
    const entries = [];

    // Process invoices — skip drafts, voids, and unapplied credit memos
    for (const inv of invoices) {
      if (inv.status === "draft" || inv.status === "void") continue;

      const isWriteOff = inv.invoice_type === "write_off" || inv.status === "write_off";
      const isCreditMemo = !isWriteOff && (inv.invoice_type === "credit_memo" || inv.status === "credit_memo");

      // Skip unapplied credit memos (no applied_to_invoice_id)
      if (isCreditMemo && !inv.applied_to_invoice_id) continue;

      let type = "invoice";
      if (isWriteOff) type = "write_off";
      else if (isCreditMemo) type = "credit_memo";

      const amount = (isCreditMemo || isWriteOff) ? -(Math.abs(inv.total || 0)) : (inv.total || 0);
      const payerKey = inv.payer_alias_id || null;

      entries.push({
        id: inv.id,
        date: inv.date,
        type,
        description: isCreditMemo
          ? "Credit Memo (Applied)"
          : isWriteOff
            ? (inv.credit_reason === "bad_debt_write_off" ? "Write-Off (Bad Debt)" : "Write-Off")
            : invoiceServiceMonth(inv),
        reference: inv.number || "",
        amount,
        payerKey,
        facilityKey: inv.facility_id || null,
        credit_reason: inv.credit_reason,
      });
    }

    // Process payments — expand into facility-attributed entries
    for (const pmt of payments) {
      entries.push(...expandPaymentEntries(pmt));
    }

    // Filter by payer + facility
    let filtered = entries;
    if (payerFilter !== "all") filtered = filtered.filter(e => e.payerKey === payerFilter);
    if (facilityFilter !== "all") filtered = filtered.filter(e => e.facilityKey === facilityFilter);

    // Filter by date range
    if (dateRange.mode !== "all" && dateRange.startDate && dateRange.endDate) {
      const startMs = new Date(dateRange.startDate).getTime();
      const endMs = new Date(dateRange.endDate).getTime() + 86400000;
      filtered = filtered.filter(e => {
        const rowMs = new Date(e.date).getTime();
        return rowMs >= startMs && rowMs < endMs;
      });
    }

    // Sort chronologically
    filtered = filtered.sort((a, b) => new Date(a.date) - new Date(b.date));

    // Calculate running balance
    let runningBalance = openingBalance;
    return filtered.map(entry => ({
      ...entry,
      balance: (runningBalance += entry.amount),
    }));
  }, [invoices, payments, payerFilter, facilityFilter, dateRange, openingBalance, invoiceMap]);

  const isLoading = loadingInvoices || loadingPayments;

  // Email dialog state
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);

  // Resolved filter labels for UI badge + PDF header
  const selectedPayer = payerFilter === "all" ? null : payerOptions.find(p => p.id === payerFilter);
  const selectedFacility = facilityFilter === "all" ? null : facilityOptions.find(f => f.id === facilityFilter);

  // Build a human-readable "Showing:" label
  const showingParts = [];
  if (selectedFacility) showingParts.push(selectedFacility.label);
  if (selectedPayer) showingParts.push(selectedPayer.label);
  if (dateRange.mode !== "all" && dateRange.startDate && dateRange.endDate) {
    showingParts.push(`${format(new Date(dateRange.startDate), "MMM d")}–${format(new Date(dateRange.endDate), "MMM d, yyyy")}`);
  }
  const showingLabel = showingParts.length > 0 ? showingParts.join(" • ") : null;

  // Shared PDF payload builder
  const buildPdfPayload = () => ({
    resident_id: resident.id,
    facility_id: facility?.id,
    payer_alias_id: payerFilter !== "all" ? payerFilter : null,
    facility_filter_id: facilityFilter !== "all" ? facilityFilter : null,
    facility_filter_label: selectedFacility ? selectedFacility.label.replace(/^#\d+\s*/, '').trim() : null,
    payer_filter_label: selectedPayer?.label || null,
    date_range_label: (dateRange.mode !== "all" && dateRange.startDate && dateRange.endDate)
      ? `${format(new Date(dateRange.startDate), "MMM d")}–${format(new Date(dateRange.endDate), "MMM d, yyyy")}`
      : null,
    opening_balance: openingBalance,
    total_charges: totalCharges,
    total_payments: totalPayments,
    total_adjustments: totalAdjustments,
    ending_balance: endingBalance,
    ledger_rows: ledgerRowsWithBalance,
    statement_number: Math.abs(resident.id.split("").reduce((a, c) => a + c.charCodeAt(0), 0) % 10000).toString().padStart(4, "0"),
  });

  // Helper to invoke PDF generation and return base64
  const invokePdf = () => base44.functions.invoke('generateStatementDocument', buildPdfPayload());

  const handleGeneratePdf = async () => {
    try {
      const response = await invokePdf();
      const pdfBase64 = response.data?.pdf_base64;
      if (!pdfBase64) throw new Error('No PDF generated');
      const byteArray = new Uint8Array([...atob(pdfBase64)].map(c => c.charCodeAt(0)));
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Statement_${resident?.last_name || 'Resident'}_${format(new Date(), 'yyyy-MM-dd')}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: 'Error', description: err.message || 'Failed to generate PDF', variant: 'destructive' });
    }
  };

  const handlePrint = async () => {
    try {
      const response = await invokePdf();
      const pdfBase64 = response.data?.pdf_base64;
      if (!pdfBase64) throw new Error('No PDF generated');
      const byteArray = new Uint8Array([...atob(pdfBase64)].map(c => c.charCodeAt(0)));
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 600000);
    } catch (err) {
      toast({ title: 'Error', description: err.message || 'Failed to generate PDF', variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4">
      {/* Export/Print/Email Actions */}
      <div className="flex gap-2 justify-end flex-wrap">
        <Button variant="outline" size="sm" onClick={handleGeneratePdf} disabled={isLoading}>
          <Download className="w-4 h-4 mr-2" />
          Generate PDF
        </Button>
        <Button variant="outline" size="sm" onClick={handlePrint} disabled={isLoading}>
          <Printer className="w-4 h-4 mr-2" />
          Print
        </Button>
        <Button variant="outline" size="sm" onClick={() => setEmailDialogOpen(true)} disabled={isLoading}>
          <Mail className="w-4 h-4 mr-2" />
          Email Statement
        </Button>
      </div>

      <StatementFilters
        payerOptions={payerOptions}
        payerFilter={payerFilter}
        onPayerChange={setPayerFilter}
        facilityOptions={facilityOptions}
        facilityFilter={facilityFilter}
        onFacilityChange={setFacilityFilter}
        dateRange={dateRange}
        onDateRangeChange={setDateRange}
      />

      <StatementSummary
        openingBalance={openingBalance}
        totalCharges={totalCharges}
        totalPayments={totalPayments}
        totalAdjustments={totalAdjustments}
        endingBalance={endingBalance}
      />

      {showingLabel && (
        <p className="text-xs text-muted-foreground bg-blue-50 border border-blue-200 rounded px-3 py-1.5">
          <span className="font-semibold text-blue-700">Showing:</span> {showingLabel}
        </p>
      )}

      <StatementLedger rows={ledgerRowsWithBalance} isLoading={isLoading} />

      {/* Email Dialog */}
      <EmailStatementDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        resident={resident}
        selectedPayer={selectedPayer}
        dateRange={dateRange}
        openingBalance={openingBalance}
        totalCharges={totalCharges}
        totalPayments={totalPayments}
        totalAdjustments={totalAdjustments}
        endingBalance={endingBalance}
        ledgerRows={ledgerRowsWithBalance}
        billingProfiles={billingProfiles}
      />
    </div>
  );
}