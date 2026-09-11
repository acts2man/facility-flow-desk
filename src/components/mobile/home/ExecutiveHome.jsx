import { listAll } from "@/lib/paginatedFetch";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { DollarSign, AlertTriangle } from "lucide-react";
import { differenceInDays, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import HomeCard from "./HomeCard";
import MobileEmptyState from "../MobileEmptyState";
import AdministratorHome from "./AdministratorHome";

// Executive home screen.
// Per the brief: same as Administrator but **portfolio-wide** (all facilities)
// with a financial-snapshot card pinned at the top.
//
// We force `portfolio` on AdministratorHome so allowedFacilityIds is ignored
// for the occupancy / holds / shifts cards. Other queries (alerts, leads,
// backfills) are already portfolio-wide in AdministratorHome.

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function FinancialSnapshotCard() {
  const { data: invoices = [], isLoading } = useQuery({
    queryKey: ["accounting-invoices"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });
  const summary = useMemo(() => {
    const today = new Date();
    let outstanding = 0;
    let overdue = 0;
    for (const inv of invoices) {
      if (inv.status === "paid" || inv.status === "void") continue;
      const bal = Number(inv.balance) || 0;
      if (bal <= 0) continue;
      outstanding += bal;
      if (!inv.due_date) continue;
      try {
        if (differenceInDays(today, parseISO(inv.due_date)) > 0) overdue += bal;
      } catch {
        // skip
      }
    }
    return { outstanding, overdue };
  }, [invoices]);

  return (
    <HomeCard
      title="Financial Snapshot"
      subtitle="Portfolio A/R"
      icon={DollarSign}
      to="/finance-dashboard"
      loading={isLoading}
    >
      {invoices.length === 0 ? (
        <MobileEmptyState title="No invoices in system" />
      ) : (
        <>
          <p className="text-2xl font-bold text-foreground tabular-nums">{USD.format(summary.outstanding)}</p>
          <p className="text-xs text-muted-foreground mt-1">Outstanding across all LLCs</p>
          <div className="mt-3 flex items-center gap-2 text-xs">
            <AlertTriangle className="w-3.5 h-3.5 text-destructive" />
            <span className="text-muted-foreground">Overdue:</span>
            <span className="font-semibold text-destructive tabular-nums">{USD.format(summary.overdue)}</span>
          </div>
        </>
      )}
    </HomeCard>
  );
}

export default function ExecutiveHome() {
  return (
    <div className="space-y-3">
      <FinancialSnapshotCard />
      <AdministratorHome portfolio />
    </div>
  );
}
