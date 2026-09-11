import { listAll } from "@/lib/paginatedFetch";
import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { differenceInDays } from "date-fns";
import { AlertTriangle, CheckCircle2, AlertCircle } from "lucide-react";

// Per-LLC "how current is our bank reconciliation" widget.
//
// This used to read base44.entities.BankReconciliation — a table that does NOT
// exist in Supabase — so the query returned empty and EVERY LLC showed "Never"
// / 999 days / critical on two live dashboards. It now reads the real
// bank_statement_balance table: per LLC, the most recent period whose CLOSING
// balance has actually been entered is the last statement reconciled. LLCs with
// no entered closing still show "Never", but now truthfully.
export default function ReconciliationStatusWidget() {
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs-status"],
    queryFn: () => base44.entities.LLC.list(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: balances = [] } = useQuery({
    queryKey: ["bank-reconciliations"],
    queryFn: () => listAll("BankStatementBalance", "-period_end"),
    staleTime: 5 * 60 * 1000,
  });

  const statusByLLC = useMemo(() => {
    // Most recent period_end with a closing balance entered, per llc_id.
    const lastByLLC = {};
    for (const b of balances) {
      if (b.closing_balance === null || b.closing_balance === undefined) continue;
      const key = b.llc_id;
      if (!key || !b.period_end) continue;
      if (!lastByLLC[key] || b.period_end > lastByLLC[key]) lastByLLC[key] = b.period_end;
    }
    const map = {};
    for (const llc of llcs) {
      // bank_statement_balance.llc_id stores the canonical code (e.g. LLC-0002),
      // matching how bank_account/bank_transaction store it; fall back to id.
      const key = llc.llc_id || llc.id;
      map[key] = {
        llc_name: llc.name,
        last_reconciled: lastByLLC[llc.llc_id] || lastByLLC[llc.id] || null,
      };
    }
    return map;
  }, [llcs, balances]);

  const now = new Date();
  const statuses = Object.entries(statusByLLC).map(([key, data]) => {
    const days = data.last_reconciled ? differenceInDays(now, new Date(data.last_reconciled)) : 999;
    let status = "current";
    if (days >= 60) status = "critical";
    else if (days >= 30) status = "warning";
    return { ...data, days, status, key };
  }).sort((a, b) => b.days - a.days);

  const critical = statuses.filter(s => s.status === "critical").length;
  const warning = statuses.filter(s => s.status === "warning").length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center justify-between">
          Reconciliation Status
          {critical > 0 && <Badge className="bg-red-100 text-red-700">{critical} critical</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-xs text-muted-foreground">Current</p>
            <p className="text-lg font-bold text-emerald-600">{statuses.filter(s => s.status === "current").length}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">30+ Days</p>
            <p className="text-lg font-bold text-amber-600">{warning}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">60+ Days</p>
            <p className="text-lg font-bold text-red-600">{critical}</p>
          </div>
        </div>

        <div className="space-y-2 pt-2 border-t max-h-64 overflow-y-auto">
          {statuses.map(s => {
            const colors = {
              current: "border-emerald-200 bg-emerald-50",
              warning: "border-amber-200 bg-amber-50",
              critical: "border-red-200 bg-red-50",
            };
            const icons = {
              current: <CheckCircle2 className="w-3 h-3 text-emerald-600" />,
              warning: <AlertCircle className="w-3 h-3 text-amber-600" />,
              critical: <AlertTriangle className="w-3 h-3 text-red-600" />,
            };
            return (
              <div key={s.key} className={`text-xs p-2 rounded border flex items-center justify-between ${colors[s.status]}`}>
                <div className="flex items-center gap-2 min-w-0">
                  {icons[s.status]}
                  <div className="min-w-0">
                    <p className="font-medium truncate">{s.llc_name}</p>
                    <p className="text-muted-foreground">
                      {s.last_reconciled ? `Last statement: ${new Date(s.last_reconciled).toLocaleDateString()}` : "Never"}
                    </p>
                  </div>
                </div>
                <span className="font-semibold text-right shrink-0 ml-2">{s.days}d</span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
