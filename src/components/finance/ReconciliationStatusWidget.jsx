import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { differenceInDays } from "date-fns";
import { AlertTriangle, CheckCircle2, AlertCircle } from "lucide-react";

export default function ReconciliationStatusWidget() {
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs-status"],
    queryFn: () => base44.entities.LLC.list(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: reconciliations = [] } = useQuery({
    queryKey: ["bank-reconciliations"],
    queryFn: () => base44.entities.BankReconciliation.list("-statement_end", 500),
    staleTime: 5 * 60 * 1000,
  });

  const statusByLLC = useMemo(() => {
    const map = {};
    for (const llc of llcs) {
      const key = llc.llc_id || llc.id;
      const lastRecon = reconciliations.find(r => r.llc_id === key);
      map[key] = {
        llc_name: llc.name,
        last_reconciled: lastRecon ? lastRecon.statement_end : null,
      };
    }
    return map;
  }, [llcs, reconciliations]);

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
                      {s.last_reconciled ? `Last: ${new Date(s.last_reconciled).toLocaleDateString()}` : "Never"}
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