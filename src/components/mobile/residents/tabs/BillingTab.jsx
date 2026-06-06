import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { DollarSign, Receipt, AlertCircle, FileText, CreditCard } from "lucide-react";
import { format, parseISO, differenceInDays } from "date-fns";
import { base44 } from "@/api/base44Client";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";

// Resident detail Billing tab — mobile.
// Queries BillingProfile + AccountingInvoice for the resident.
// Summary card: total outstanding (sum of invoice.balance), profile count.
// Below: invoice list (last 20) with status pill and balance.

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const USD2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function statusPill(inv, today) {
  if (inv.status === "paid") return { label: "Paid", chip: "bg-emerald-50 text-emerald-700 border-emerald-200" };
  if (inv.status === "void") return { label: "Void", chip: "bg-gray-100 text-gray-600 border-gray-200" };
  if (inv.due_date) {
    try {
      const days = differenceInDays(today, parseISO(inv.due_date));
      if (days > 0) return { label: `${days}d overdue`, chip: "bg-red-50 text-red-700 border-red-200" };
    } catch {
      // noop
    }
  }
  return { label: inv.status || "Open", chip: "bg-amber-50 text-amber-700 border-amber-200" };
}

export default function BillingTab({ resident }) {
  const residentId = resident?.id;

  const { data: profiles = [], isLoading: p1 } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const { data: invoices = [], isLoading: p2 } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
  });

  const today = new Date();
  const summary = useMemo(() => {
    let outstanding = 0;
    let overdue = 0;
    for (const inv of invoices) {
      if (inv.status === "paid" || inv.status === "void") continue;
      const bal = Number(inv.balance) || 0;
      if (bal <= 0) continue;
      outstanding += bal;
      if (inv.due_date) {
        try {
          if (differenceInDays(today, parseISO(inv.due_date)) > 0) overdue += bal;
        } catch {
          // noop
        }
      }
    }
    return { outstanding, overdue };
  }, [invoices, today]);

  const recent = useMemo(() => invoices.slice(0, 20), [invoices]);

  if (p1 || p2) {
    return <MobileListSkeleton rows={3} />;
  }

  return (
    <div className="space-y-3">
      {/* Summary */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-center gap-2 mb-2">
          <DollarSign className="w-4 h-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Account summary</h3>
        </div>
        <p className="text-2xl font-bold text-foreground tabular-nums">{USD.format(summary.outstanding)}</p>
        <p className="text-xs text-muted-foreground mt-0.5">Outstanding</p>
        {summary.overdue > 0 ? (
          <div className="mt-2 inline-flex items-center gap-1.5 text-xs">
            <AlertCircle className="w-3.5 h-3.5 text-destructive" />
            <span className="text-destructive font-medium tabular-nums">{USD.format(summary.overdue)} overdue</span>
          </div>
        ) : null}
        <p className="text-[11px] text-muted-foreground mt-3">
          {profiles.length} active payer profile{profiles.length === 1 ? "" : "s"}
        </p>
      </div>

      {/* Invoices */}
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">Recent invoices</p>
      {recent.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={Receipt}
            title="No invoices yet"
            subtitle="Invoices generated for this resident will appear here."
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {recent.map(inv => {
            const pill = statusPill(inv, today);
            return (
              <li key={inv.id} className="bg-card border border-border rounded-xl p-3">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {inv.invoice_number || `Invoice ${inv.id?.slice(0, 8) || ""}`}
                    </p>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                      {inv.date ? format(parseISO(inv.date), "MMM d, yyyy") : "—"}
                      {inv.due_date ? ` · due ${format(parseISO(inv.due_date), "MMM d")}` : ""}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold text-foreground tabular-nums">
                      {USD2.format(Number(inv.balance) || 0)}
                    </p>
                    <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${pill.chip} mt-1 inline-block`}>
                      {pill.label}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="grid grid-cols-2 gap-2 pt-1">
        <Link
          to={`/post-payment?resident=${residentId}`}
          className="min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium inline-flex items-center justify-center gap-1.5"
        >
          <CreditCard className="w-4 h-4" />
          Post payment
        </Link>
        <Link
          to={`/residents/${residentId}/statement`}
          className="min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground inline-flex items-center justify-center gap-1.5"
        >
          <FileText className="w-4 h-4" />
          View statement
        </Link>
      </div>
    </div>
  );
}
