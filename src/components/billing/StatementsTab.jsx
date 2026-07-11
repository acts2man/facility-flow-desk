import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Download, Printer, Mail } from "lucide-react";
import StatementFilters from "./StatementFilters";
import StatementLedger from "./StatementLedger";
import EmailStatementDialog from "./EmailStatementDialog";
import { format } from "date-fns";
import { buildAccountStatement, buildFacilityMeta, buildPayerLabels } from "@/lib/statementDisplay";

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

  // NOTE: the statement letterhead is the billing ORGANISATION, not the
  // resident's facility, so no per-resident facility record is fetched here.

  // All facilities for filter options (derived from invoices)
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities-list"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Billing entities resolve each home's short "make checks payable to" name —
  // the same source the invoice PDF uses.
  const { data: billingEntities = [] } = useQuery({
    queryKey: ["billing-entities"],
    queryFn: () => base44.entities.BillingEntity.list(),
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

  // Resolved filter labels for UI badge + PDF header
  const selectedPayer = payerFilter === "all" ? null : payerOptions.find(p => p.id === payerFilter);
  const selectedFacility = facilityFilter === "all" ? null : facilityOptions.find(f => f.id === facilityFilter);

  // Home metadata (name / billing entity / account label) + payer labels for the
  // statement builder.
  const facilityMeta = useMemo(() => buildFacilityMeta(allFacilities, billingEntities), [allFacilities, billingEntities]);
  const payerLabels = useMemo(() => buildPayerLabels(payerAliases), [payerAliases]);

  // Build the customer-facing statement view (grouped by home: charges /
  // payments / outstanding / subtotal per home + a combined Balance Due) AFTER
  // applying the payer / facility / date filters. Selecting a specific home
  // narrows to a single-home statement; "all" produces the grouped multi-home
  // statement. Payment facility derives from payment.facility_id, else the linked
  // invoice's facility (invoiceMap).
  const statement = useMemo(() => {
    const invMap = Object.fromEntries(invoices.map(i => [i.id, i]));
    const inRange = (dstr) => {
      if (dateRange.mode === "all" || !dateRange.startDate) return true;
      const t = new Date(dstr).getTime();
      const start = new Date(dateRange.startDate).getTime();
      const end = dateRange.endDate ? new Date(dateRange.endDate).getTime() + 86400000 : Infinity;
      return t >= start && t < end;
    };
    const fInvoices = invoices.filter(inv => {
      if (payerFilter !== "all" && (inv.payer_alias_id || null) !== payerFilter) return false;
      if (facilityFilter !== "all" && (inv.facility_id || null) !== facilityFilter) return false;
      return inRange(inv.date);
    });
    const fPayments = payments.filter(pmt => {
      if (payerFilter !== "all" && (pmt.payer_alias_id || null) !== payerFilter) return false;
      const facKey = pmt.facility_id || invMap[pmt.invoice_id]?.facility_id || null;
      if (facilityFilter !== "all" && facKey !== facilityFilter) return false;
      return inRange(pmt.payment_date);
    });
    // Default (no explicit date range) scopes to the current statement year so
    // prior-year history doesn't inflate the statement; an explicit date range
    // takes over and shows exactly what was picked.
    const year = dateRange.mode === "all" ? new Date().getFullYear() : null;
    return buildAccountStatement(fInvoices, fPayments, { year, facilityMeta, payerLabels });
  }, [invoices, payments, payerFilter, facilityFilter, dateRange, facilityMeta, payerLabels]);

  const isLoading = loadingInvoices || loadingPayments;

  // Email dialog state
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);

  // Build a human-readable "Showing:" label
  const showingParts = [];
  if (selectedFacility) showingParts.push(selectedFacility.label);
  if (selectedPayer) showingParts.push(selectedPayer.label);
  if (dateRange.mode !== "all" && dateRange.startDate && dateRange.endDate) {
    showingParts.push(`${format(new Date(dateRange.startDate), "MMM d")}–${format(new Date(dateRange.endDate), "MMM d, yyyy")}`);
  }
  const showingLabel = showingParts.length > 0 ? showingParts.join(" • ") : null;

  // Shared PDF payload builder — sends the PRE-BUILT statement view model plus
  // header display fields. No totals/ledger recomputation happens downstream.
  const buildPdfPayload = () => ({
    resident_id: resident.id,
    statement,
    statement_date: new Date().toISOString(),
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

      {showingLabel && (
        <p className="text-xs text-muted-foreground bg-blue-50 border border-blue-200 rounded px-3 py-1.5">
          <span className="font-semibold text-blue-700">Showing:</span> {showingLabel}
        </p>
      )}

      <StatementLedger statement={statement} isLoading={isLoading} />

      {/* Email Dialog */}
      <EmailStatementDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        resident={resident}
        selectedPayer={selectedPayer}
        dateRange={dateRange}
        statement={statement}
        billingProfiles={billingProfiles}
      />
    </div>
  );
}
