import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileText, Download, Receipt } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useToast } from "@/components/ui/use-toast";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import { buildAccountStatement, buildFacilityMeta, buildPayerLabels } from "@/lib/statementDisplay";

// Mobile resident statement — read-only view.
//
// The desktop `src/components/billing/StatementsTab.jsx` is the canonical
// statement render and has payer / facility / date-range filters. Mobile
// keeps it simple: shows the ENTIRE activity ledger for the resident, plus a
// "Generate PDF" button that invokes the same `generateStatementDocument`
// backend shim the desktop uses. Both paths build their view with
// buildAccountStatement so charges/payments/totals always agree.

const USD2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function fmtShort(str) {
  if (!str) return "—";
  try {
    const d = parseISO(String(str));
    return isNaN(d.getTime()) ? "—" : format(d, "MMM d, yyyy");
  } catch {
    return "—";
  }
}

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
  // layer by classifyPayment inside buildAccountStatement: internal voids are
  // hidden, returned/bounced checks show as a "Returned" reversal. A dedicated
  // query key keeps this superset out of the shared
  // ["accounting-payments","by-resident"] cache.
  const { data: payments = [], isLoading: l2 } = useQuery({
    queryKey: ["accounting-payments", "by-resident", id, "statement-display"],
    queryFn: () => base44.entities.AccountingPayment
      .filter({ resident_id: id }, "-payment_date", 500)
      .then(rows => rows || []),
    enabled: !!id,
  });
  // Home metadata (name / billing entity) + payer labels for grouping.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities-list"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const { data: billingEntities = [] } = useQuery({
    queryKey: ["billing-entities"],
    queryFn: () => base44.entities.BillingEntity.list(),
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const fullName = resident
    ? (resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Statement")
    : "Statement";
  useMobileTitle("Statement");

  // Shared statement view model — grouped by home (sections), scoped to the
  // current statement year by default (matches the desktop view).
  const facilityMeta = useMemo(() => buildFacilityMeta(facilities, billingEntities), [facilities, billingEntities]);
  const payerLabels = useMemo(() => buildPayerLabels(payerAliases), [payerAliases]);
  const statement = useMemo(
    () => buildAccountStatement(invoices, payments, { year: new Date().getFullYear(), facilityMeta, payerLabels }),
    [invoices, payments, facilityMeta, payerLabels],
  );

  // Per-section newest-first activity list for the mobile card layout.
  const sectionActivity = (section) => {
    const rows = [];
    for (const c of section.charges) {
      rows.push({
        key: `c-${c.id}`, date: c.date, kind: "charge",
        label: c.description, sub: c.number ? `Invoice ${c.number} · ${c.status}` : c.status,
        amount: c.amount,
      });
    }
    for (const p of section.payments) {
      rows.push(
        p.returned
          ? {
              key: `p-${p.id}`, date: p.date, kind: "returned",
              label: `Returned · ${p.reference}`,
              sub: `${p.appliedTo} — unpaid ${fmtShort(p.returnedDate)}`,
              amount: p.amount,
            }
          : {
              key: `p-${p.id}`, date: p.date, kind: "payment",
              label: p.reference, sub: `Applied to ${p.appliedTo}`, amount: p.amount,
            },
      );
    }
    for (const a of section.adjustments || []) {
      rows.push({
        key: `a-${a.id}`, date: a.date, kind: "adjustment",
        label: a.label, sub: a.number ? `Invoice ${a.number} · ${a.appliedTo}` : a.appliedTo,
        amount: a.amount,
      });
    }
    rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    return rows;
  };
  const hasActivity = statement.sections.some((s) => s.charges.length || s.payments.length || s.adjustments?.length);

  const isLoading = !resident || l1 || l2;

  const handleGeneratePdf = async () => {
    if (!resident) return;
    setGenerating(true);
    try {
      const payload = {
        resident_id: resident.id,
        statement,
        statement_date: new Date().toISOString(),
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
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Balance Due</p>
            <p className="text-3xl font-bold tabular-nums mt-1" style={{ color: "#b02a2a" }}>
              {USD2.format(statement.totals.balanceDue)}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-center">
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Total Charges</dt>
                <dd className="text-xs font-semibold text-foreground tabular-nums">
                  {USD2.format(statement.totals.totalCharges)}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Payments Applied</dt>
                <dd className="text-xs font-semibold text-emerald-700 tabular-nums">
                  {USD2.format(statement.totals.totalPaymentsApplied)}
                </dd>
              </div>
              {Number(statement.totals.totalCredits || 0) > 0 && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Credits</dt>
                  <dd className="text-xs font-semibold text-foreground tabular-nums">
                    {USD2.format(statement.totals.totalCredits)}
                  </dd>
                </div>
              )}
              {Number(statement.totals.totalWriteOffs || 0) > 0 && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Write-offs</dt>
                  <dd className="text-xs font-semibold text-foreground tabular-nums">
                    {USD2.format(statement.totals.totalWriteOffs)}
                  </dd>
                </div>
              )}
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

          {/* Per-home sections */}
          {!hasActivity ? (
            <div className="bg-card border border-border rounded-xl p-6">
              <MobileEmptyState
                icon={Receipt}
                title="No activity yet"
                subtitle="Invoices and payments will appear here as they happen."
              />
            </div>
          ) : (
            statement.sections.map((section) => (
              <div key={section.facilityId || "none"} className="space-y-2">
                {(section.homeName || statement.multiHome) && (
                  <div className="flex items-baseline justify-between px-1 pt-1">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {section.homeName || section.displayName}
                    </p>
                    <p className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                      {USD2.format(section.subtotal.balance)}
                    </p>
                  </div>
                )}

                {section.outstanding.length > 0 && (
                  <div className="bg-card border border-border rounded-xl p-4">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">Outstanding by month</p>
                    <ul className="space-y-1.5">
                      {section.outstanding.map((row, i) => (
                        <li key={i} className="flex justify-between items-baseline text-sm">
                          <span className="text-foreground">
                            {row.label || row.month}
                            {row.note && <span className="ml-1.5 text-[11px] text-muted-foreground">({row.note})</span>}
                          </span>
                          <span className="tabular-nums text-foreground">{USD2.format(row.balance)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <ul className="space-y-2">
                  {sectionActivity(section).map((r) => (
                    <li key={r.key} className={`bg-card border border-border rounded-xl p-3 ${r.kind === "returned" ? "opacity-80" : ""}`}>
                      <div className="flex items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">{r.label}</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{r.sub}</p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">{fmtShort(r.date)}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p
                            className={`text-sm font-semibold tabular-nums ${
                              r.kind === "returned"
                                ? "text-red-600"
                                : r.kind === "charge" ? "text-foreground" : "text-emerald-700"
                            }`}
                          >
                            {r.kind === "returned" ? `(–${USD2.format(r.amount).replace(/^\$/, "")})`
                              : r.kind === "charge" ? USD2.format(r.amount)
                              : `− ${USD2.format(r.amount)}`}
                          </p>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))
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
