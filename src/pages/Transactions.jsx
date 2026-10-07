import { listAll, filterAll, paginate } from "@/lib/paginatedFetch";
import React, { useMemo, useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { parseISO, isAfter, isBefore, isEqual } from "date-fns";
import PageHeader from "@/components/PageHeader";
import ReportFilters from "@/components/transactions/ReportFilters";
import ReportSummaryMetrics from "@/components/transactions/ReportSummaryMetrics";
import ReportResultsTable from "@/components/transactions/ReportResultsTable";
import { getPrimaryProfile, aliasForProfile } from "@/lib/payerCanonical";
import { getOperatingFacilities } from "@/lib/facilityPicker";

const DEFAULT_FILTERS = {
  resident_id: "all",
  payer_alias_id: "all",
  facility_id: "all",
  llc_id: "all",
  tx_type: "all",
  scope: "company",
  date_from: "",
  date_to: "",
  search: "",
};

function parseDate(s) {
  if (!s) return null;
  try { return parseISO(s); } catch { return null; }
}

function inDateRange(dateStr, from, to) {
  if (!dateStr) return true;
  const d = parseDate(dateStr);
  if (!d) return true;
  const f = parseDate(from);
  const t = parseDate(to);
  if (f && isBefore(d, f) && !isEqual(d, f)) return false;
  if (t && isAfter(d, t) && !isEqual(d, t)) return false;
  return true;
}

// Fetch EVERY row of an entity via the ONE shared pagination helper
// (src/lib/paginatedFetch.js) — never a local offset-loop. The summary
// metrics MUST see the whole result set, so we page by a STABLE unique key
// (id asc) — successive .range() windows never overlap or skip on tie dates.
// Callers re-sort for display; order here is irrelevant because the summary
// only aggregates.
async function fetchAllPages(entity) {
  return (await paginate(entity, "list", ["id"])).rows;
}

export default function Transactions() {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [applied, setApplied] = useState(null); // null = not yet run
  const [hasRun, setHasRun] = useState(false);

  // Reference data
  const { data: invoices = [], isLoading: loadingI } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });
  // Summary-metrics data source: the COMPLETE invoice set (paged past the
  // backend row cap), independent of the capped fetch above that feeds the
  // table row list. The summary cards, AR aging, and collection rate are all
  // invoice-derived, so this is the only table that must be fetched in full for
  // the numbers to reflect the whole filtered result set rather than one page.
  const { data: summaryInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "summary-full"],
    queryFn: () => fetchAllPages(base44.entities.AccountingInvoice),
  });
  const { data: payments = [], isLoading: loadingP } = useQuery({
    queryKey: ["accounting-payments", "all"],
    queryFn: () => listAll("AccountingPayment", "-payment_date"),
  });
  // Only "deleted Invoice" rows feed this page (the deletionRows reconstruction
  // below) — billing_audit_log is an append-only log with no natural ceiling
  // (3,400+ rows and growing), so fetch the narrow slice this page actually
  // needs server-side instead of paging the whole table on every load.
  const { data: auditLogs = [] } = useQuery({
    queryKey: ["billing-audit-logs-deleted-invoices"],
    queryFn: () => filterAll("BillingAuditLog", { action: "deleted", entity_type: "Invoice" }, "-performed_at"),
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list("last_name"),
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["accounting-customers"],
    queryFn: () => base44.entities.AccountingCustomer.list(),
  });
  // Payer identity is NOT stored on invoices/payments — it is resolved through
  // the resident → active billing profile → payer alias chain. We load both so
  // the Payer dropdown, the Payer column, and the dropdown FILTER all use the
  // exact same resolution (and therefore can never drift).
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", "transactions-report"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date"),
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list("name"),
  });
  // Dropdown options only (operating homes, sorted numerically by
  // home_number) — facilityMap below still resolves every facility, bed-lease
  // included, so rows coded to a bed-lease home still display correctly.
  const operatingFacilities = useMemo(() => getOperatingFacilities(facilities), [facilities]);
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list("name"),
  });

  const isLoading = loadingI || loadingP;

  // Build lookup maps
  const residentMap  = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const customerMap  = useMemo(() => Object.fromEntries(customers.map(c => [c.id, c])), [customers]);
  const facilityMap  = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const aliasMap     = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const llcMap       = useMemo(() => {
    const m = {};
    llcs.forEach(l => { m[l.llc_id || l.id] = l; m[l.id] = l; });
    return m;
  }, [llcs]);

  // Group billing profiles by resident so we can resolve each resident's payer.
  const profilesByResident = useMemo(() => {
    const m = {};
    billingProfiles.forEach(p => {
      if (!p.resident_id) return;
      (m[p.resident_id] = m[p.resident_id] || []).push(p);
    });
    return m;
  }, [billingProfiles]);

  // SHARED resolver — the single source of truth for "who is the payer on this
  // row". Both the Payer column display and the Payer dropdown filter call this,
  // so the displayed value and the filtered value are guaranteed identical.
  // Returns the PayerAlias.id (canonical key — same key the dropdown options
  // use) and the human-readable alias name. Prefers the primary active profile,
  // falling back to any active profile so a resident's-portion-only resident
  // still resolves a payer for display.
  const resolveResidentPayer = useCallback((residentId) => {
    if (!residentId) return { payerAliasId: null, payerName: null };
    const profs = profilesByResident[residentId] || [];
    const chosen =
      getPrimaryProfile(profs, payerAliases) ||
      profs.find(p => p.status === "active") ||
      null;
    if (!chosen) return { payerAliasId: null, payerName: null };
    const alias = aliasForProfile(chosen, payerAliases);
    return {
      payerAliasId: chosen.payer_alias_id || null,
      payerName: alias?.alias || chosen.payer_name || null,
    };
  }, [profilesByResident, payerAliases]);

  // Invoice -> unified-row mapper. SHARED by the table's `allRows` and the
  // summary's full-set cohort so a row is built identically in both paths (the
  // two only ever differ in completeness, never in shape or filter semantics).
  const mapInvoiceRow = useCallback((inv) => {
    const resident = residentMap[inv.resident_id];
    const customer = customerMap[inv.customer_id];
    const facility = facilityMap[inv.facility_id];
    const llc = llcMap[inv.llc_id];
    const payer = resolveResidentPayer(inv.resident_id);
    let displayType = "invoice";
    if (inv.status === "void") displayType = "void";
    else if (inv.invoice_type === "credit_memo") displayType = "credit_memo";
    return {
      id: inv.id,
      source: "invoice",
      displayType,
      date: inv.date,
      // AR-aging basis: age each open invoice by today - (due_date, else the
      // billing period start, else the invoice date). due_date is null on many
      // legacy/imported invoices, so the fallbacks keep aging from collapsing
      // those balances into the wrong (or a zero-day) bucket.
      due_date: inv.due_date || null,
      period_start: inv.period_start || null,
      // Soft-deleted invoices are excluded from the summary metrics per the
      // reporting spec; carry the flag so the summary cohort can drop them.
      is_soft_deleted: inv.is_soft_deleted || false,
      resident_id: inv.resident_id,
      customer_id: inv.customer_id,
      // Filter key — prefer the invoice's OWN payer_alias_id so the Payer
      // filter matches the same payer the column displays. The billing-profile
      // chain (payer.payerAliasId) returns null for ended/inactive profiles,
      // which made MC Recup invoices for ended residents (e.g. Vickie Simmons,
      // Deborah Jones) invisible to the Payer filter even though they display
      // correctly. Fall back to the profile chain for legacy invoices that
      // have no payer_alias_id of their own.
      payer_alias_id: inv.payer_alias_id || payer.payerAliasId,
      facility_id: inv.facility_id,
      llc_id: inv.llc_id,
      residentName: resident ? `${resident.first_name} ${resident.last_name}` : null,
      // Resolve payer DIRECTLY from the invoice's own payer_alias_id first, so
      // invoices on residents with ended/inactive billing profiles still show
      // their payer (e.g. Vickie Simmons / Deborah Jones MC Recup invoices) —
      // the billing-profile chain (payer.payerName) returns nothing for ended
      // profiles. Then fall back to the resident's active-profile payer, the
      // AccountingCustomer name, the denormalized payer_name, then null.
      payerName: aliasMap[inv.payer_alias_id]?.alias || payer.payerName || customer?.name || inv.payer_name || null,
      facilityName: facility?.name || null,
      llcName: llc?.name || null,
      reference: inv.number,
      amount: inv.total || 0,
      total: inv.total || 0,
      balance: inv.balance || 0,
      // Payments applied TO this invoice — the summary's Total Collected and
      // collection rate sum amount_paid across the invoice cohort so numerator
      // and denominator stay on the same set (never cross-referenced against
      // window payment rows).
      amount_paid: inv.amount_paid || 0,
      status: inv.status,
      invoice_type: inv.invoice_type,
      notes: inv.notes,
      // Delivery fields drive the per-row "Send Now" action in
      // ReportResultsTable (mirrors the resident-detail billing screen).
      delivery_status: inv.delivery_status,
      delivery_email: inv.delivery_email,
    };
  }, [residentMap, customerMap, facilityMap, llcMap, resolveResidentPayer, aliasMap]);

  // Normalize all source records into a unified row shape
  const allRows = useMemo(() => {
    const invoiceRows = invoices.map(mapInvoiceRow);

    const paymentRows = payments.map(pmt => {
      const resident = residentMap[pmt.resident_id];
      const facility = facilityMap[pmt.facility_id];
      const llc = llcMap[pmt.llc_id];
      return {
        id: pmt.id,
        source: "payment",
        displayType: "payment",
        date: pmt.payment_date,
        resident_id: pmt.resident_id,
        customer_id: pmt.customer_id,
        // A payment's payer is its OWN payer_alias_id — the source of truth on
        // the AccountingPayment row, which already matches the payer_alias_id of
        // the invoice each payment is applied to. Do NOT inherit a single
        // resident-level / billing-profile payer: a resident can pay under two
        // aliases in the same month (e.g. Avis Moore — Private Pay resident's
        // portion AND MasterCare Long-Term), and the old resolveResidentPayer()
        // path forced every one of her payment rows into one bucket. Both the
        // Payer column and the Payer filter read this same per-row key, so they
        // can never disagree. Null → neutral (rendered as "—"), never forced
        // into any payer bucket.
        payer_alias_id: pmt.payer_alias_id || null,
        facility_id: pmt.facility_id,
        llc_id: pmt.llc_id,
        residentName: resident ? `${resident.first_name} ${resident.last_name}` : null,
        payerName: aliasMap[pmt.payer_alias_id]?.alias || null,
        facilityName: facility?.name || null,
        llcName: llc?.name || null,
        reference: pmt.transaction_id,
        amount: pmt.amount || 0,
        total: pmt.amount || 0,
        balance: 0,
        status: pmt.status,
        // accounting_payment has no 'void' status — voiding sets
        // is_soft_deleted (edit_payment_amount also sets status='reversed').
        // Carried so the Payments-view summary can exclude voided payments.
        is_soft_deleted: pmt.is_soft_deleted || false,
        invoice_type: null,
        notes: pmt.notes,
      };
    });

    // Deletion rows come from audit logs
    const deletionRows = auditLogs
      .filter(l => l.action === "deleted" && l.entity_type === "Invoice")
      .map(l => {
        const resident = residentMap[l.resident_id];
        return {
          id: l.id,
          source: "audit",
          displayType: "deleted",
          date: l.performed_at?.slice(0, 10),
          resident_id: l.resident_id,
          customer_id: null,
          payer_alias_id: null,
          facility_id: null,
          llc_id: null,
          residentName: resident ? `${resident.first_name} ${resident.last_name}` : null,
          payerName: null,
          facilityName: null,
          llcName: null,
          reference: l.entity_id,
          amount: 0,
          total: 0,
          balance: 0,
          status: "deleted",
          invoice_type: null,
          notes: l.notes,
        };
      });

    return [...invoiceRows, ...paymentRows, ...deletionRows]
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }, [invoices, payments, auditLogs, mapInvoiceRow, residentMap, facilityMap, llcMap, aliasMap]);

  // The row-filter predicate — the SINGLE source of truth for "does this row
  // match the current filters". Both the table's `reportRows` and the summary's
  // full-set cohort call it, so the summary can never drift from the table on
  // which rows count.
  const rowPassesFilters = useCallback((row, f) => {
    // Transaction type
    if (f.tx_type !== "all") {
      if (f.tx_type === "invoices"     && row.displayType !== "invoice")     return false;
      if (f.tx_type === "payments"     && row.displayType !== "payment")     return false;
      if (f.tx_type === "credit_memos" && row.displayType !== "credit_memo") return false;
      if (f.tx_type === "voids"        && row.displayType !== "void")        return false;
      if (f.tx_type === "deletions"    && row.displayType !== "deleted")     return false;
    }

    // Scope / dimension filters
    if (f.resident_id !== "all" && row.resident_id !== f.resident_id) return false;
    // Payer filter — match on the resolved PayerAlias.id (resident → active
    // billing profile → payer alias). This is the SAME key the dropdown
    // options use and the SAME resolution that populates row.payerName, so
    // the filter can never disagree with what the Payer column displays.
    if (f.payer_alias_id !== "all" && row.payer_alias_id !== f.payer_alias_id) return false;
    if (f.facility_id !== "all" && row.facility_id !== f.facility_id) return false;

    // LLC filter — handle both id and llc_id format
    if (f.llc_id !== "all") {
      const rowLlc = row.llc_id;
      if (rowLlc !== f.llc_id) return false;
    }

    // Scope filter auto-narrows if a specific facility/LLC is selected
    if (f.scope === "facility" && f.facility_id === "all") {
      // show all facilities but still require a facility on the row
      if (!row.facility_id) return false;
    }
    if (f.scope === "llc" && f.llc_id === "all") {
      if (!row.llc_id) return false;
    }

    // Date range
    if (!inDateRange(row.date, f.date_from, f.date_to)) return false;

    // Search
    if (f.search) {
      const q = f.search.toLowerCase();
      return [row.residentName, row.payerName, row.reference, row.notes, row.facilityName, row.llcName]
        .some(v => v?.toLowerCase().includes(q));
    }

    return true;
  }, []);

  // Apply filters only when Run Report is clicked (table row list — fed by the
  // capped fetch, unchanged).
  const reportRows = useMemo(() => {
    if (!applied) return [];
    return allRows.filter(row => rowPassesFilters(row, applied));
  }, [applied, allRows, rowPassesFilters]);

  // FULL filtered invoice cohort for the summary metrics — every invoice that
  // matches the active filters, built from the COMPLETE invoice fetch with the
  // same mapper + predicate the table uses, minus soft-deleted rows. This is
  // what decouples Total Invoiced / Total Collected / Outstanding / Collection
  // Rate / AR Aging / invoice count from the table's page cap so they reflect
  // the whole result set instead of the most-recent page.
  const summaryInvoiceRows = useMemo(() => {
    if (!applied) return [];
    return summaryInvoices
      .filter(inv => !inv.is_soft_deleted)
      .map(mapInvoiceRow)
      .filter(row => rowPassesFilters(row, applied));
  }, [applied, summaryInvoices, mapInvoiceRow, rowPassesFilters]);

  // Payments view: the invoice cohort is empty by definition, so the summary's
  // Total Collected is taken from the payment rows the table shows instead.
  const isPaymentsView = applied?.tx_type === "payments";

  const handleRun = useCallback(() => {
    setApplied({ ...filters });
    setHasRun(true);
  }, [filters]);

  const handleReset = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
    setApplied(null);
    setHasRun(false);
  }, []);

  // Compute scope label for metrics header
  const scopeLabel = useMemo(() => {
    if (!applied) return "";
    if (applied.facility_id !== "all") return facilityMap[applied.facility_id]?.name || "";
    if (applied.llc_id !== "all") return llcMap[applied.llc_id]?.name || "";
    if (applied.scope === "facility") return "By Facility";
    if (applied.scope === "llc") return "By LLC";
    return "Company-Wide";
  }, [applied, facilityMap, llcMap]);

  return (
    <div>
      <PageHeader
        title="Transactions & Reporting"
        description="Reporting layer — select filters and run a report. Billing operations occur in resident accounts."
      />

      <ReportFilters
        filters={filters}
        setFilters={setFilters}
        onRun={handleRun}
        onReset={handleReset}
        residents={residents}
        facilities={operatingFacilities}
        llcs={llcs}
        payerAliases={payerAliases}
        isLoading={isLoading}
      />

      {hasRun && (summaryInvoiceRows.length > 0 || isPaymentsView) && (
        <ReportSummaryMetrics
          rows={summaryInvoiceRows}
          paymentRows={isPaymentsView ? reportRows : null}
          scope={applied?.scope}
          scopeLabel={scopeLabel}
        />
      )}

      <ReportResultsTable
        rows={reportRows}
        isLoading={isLoading && hasRun}
        hasRun={hasRun}
        resetToken={applied}
      />
    </div>
  );
}