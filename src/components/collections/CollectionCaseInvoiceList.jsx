import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO, differenceInDays } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileText } from "lucide-react";
import { getPaymentStatus, PAYMENT_STATUS_COLORS, PAYMENT_STATUS_LABELS } from "@/lib/reportLogic";
import { isCollectibleInvoice } from "@/lib/collectionsPredicate";

/**
 * CollectionCaseInvoiceList
 *
 * Renders the resident's recent invoices, with a Paid / Unpaid / All filter.
 *
 * Queries the AccountingInvoice rows by resident_id (not CollectionCase
 * .invoice_id — that field is a single-string entry point and cases cover
 * multiple overdue invoices for the same resident). The same query loads
 * paid invoices too; we branch by view in the render layer rather than
 * issuing a second fetch. Cascading invalidation from the payment dialogs'
 * existing ["accounting-invoices"] invalidation keeps this list fresh.
 *
 * Sort: regardless of filter, overdue rows first (most-overdue at top),
 * then open by issue-date desc, then paid by issue-date desc. This
 * surfaces the rows that need attention even when a resident has
 * multiple billing profiles mixing paid and unpaid invoices.
 */
const FILTER_OPTIONS = [
  { value: "unpaid", label: "Unpaid" },
  { value: "paid",   label: "Paid" },
  { value: "all",    label: "All" },
];

function classifyInvoice(inv) {
  // "open" here means status in [open, overdue] AND balance > 0 AND not a
  // credit memo — the same predicate FinanceReports overdue_invoices uses.
  if (inv.invoice_type === "credit_memo") return "credit_memo";
  if (inv.status === "void") return "void";
  if (isCollectibleInvoice(inv)) return "open";
  return "paid"; // paid + write_off + zero-balance + held fall through here
}

function daysOverdueOf(inv) {
  if (!inv.due_date) return null;
  try {
    return differenceInDays(new Date(), parseISO(inv.due_date));
  } catch {
    return null;
  }
}

export default function CollectionCaseInvoiceList({ residentId }) {
  const [view, setView] = useState("unpaid");

  const { data: invoices = [], isLoading } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId, "for-collections"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
    staleTime: 30_000,
  });

  const { filtered, totalOpen } = useMemo(() => {
    const rows = (invoices || []).filter(i => i.invoice_type !== "credit_memo" && i.status !== "void");
    let out = rows;
    if (view === "unpaid") {
      out = rows.filter(i => classifyInvoice(i) === "open");
    } else if (view === "paid") {
      out = rows.filter(i => classifyInvoice(i) === "paid");
    }
    // else view === "all": keep everything (open + paid).

    // Sort: overdue first (most-overdue at top), then open by date desc,
    // then paid by date desc.
    const sorted = [...out].sort((a, b) => {
      const aClass = classifyInvoice(a);
      const bClass = classifyInvoice(b);
      const aDays = daysOverdueOf(a) ?? 0;
      const bDays = daysOverdueOf(b) ?? 0;
      const aIsOverdue = aClass === "open" && aDays > 0;
      const bIsOverdue = bClass === "open" && bDays > 0;

      // Tier 1: overdue rows before non-overdue rows
      if (aIsOverdue && !bIsOverdue) return -1;
      if (!aIsOverdue && bIsOverdue) return 1;
      if (aIsOverdue && bIsOverdue) return bDays - aDays; // most-overdue first

      // Tier 2: open rows before paid rows
      if (aClass === "open" && bClass !== "open") return -1;
      if (aClass !== "open" && bClass === "open") return 1;

      // Tier 3: within the same tier, newest issue date first
      const aDate = a.date || "";
      const bDate = b.date || "";
      return aDate > bDate ? -1 : aDate < bDate ? 1 : 0;
    });

    const openSum = rows
      .filter(i => classifyInvoice(i) === "open")
      .reduce((s, i) => s + (i.balance || 0), 0);

    return { filtered: sorted, totalOpen: openSum };
  }, [invoices, view]);

  if (isLoading) {
    return <div className="text-xs text-muted-foreground py-4">Loading invoices…</div>;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Select value={view} onValueChange={setView}>
          <SelectTrigger className="h-7 text-xs w-32"><SelectValue /></SelectTrigger>
          <SelectContent>
            {FILTER_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="text-xs text-muted-foreground">
          {filtered.length} shown · <span className="font-medium text-foreground">Total open: ${totalOpen.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">
          {view === "unpaid" ? "No open / overdue invoices." : view === "paid" ? "No paid invoices in the recent history." : "No invoices."}
        </div>
      ) : (
        <div className="space-y-1.5">
          {filtered.map(inv => {
            const ps = getPaymentStatus(inv);
            const psLabel = ps === "partial" ? "Partially Paid" : PAYMENT_STATUS_LABELS[ps];
            const psColor = PAYMENT_STATUS_COLORS[ps] || "bg-gray-100";
            const days = daysOverdueOf(inv);
            const isOverdue = classifyInvoice(inv) === "open" && days !== null && days > 0;
            return (
              <div key={inv.id} className="flex items-start gap-3 py-2 px-3 rounded-md border text-sm">
                <FileText className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{inv.number || "Draft"}</span>
                    {psLabel && <Badge className={`text-[10px] border-0 ${psColor}`}>{psLabel}</Badge>}
                    {isOverdue && (
                      <Badge variant="outline" className="text-[10px] bg-orange-50 text-orange-700 border-orange-200">{days}d overdue</Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground flex flex-wrap gap-3 mt-0.5">
                    {inv.date && <span>Issued {format(parseISO(inv.date), "MMM d, yyyy")}</span>}
                    {inv.due_date && <span>Due {format(parseISO(inv.due_date), "MMM d, yyyy")}</span>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-semibold">${(inv.balance || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
                  {inv.total !== inv.balance && (
                    <p className="text-[11px] text-muted-foreground">of ${(inv.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
