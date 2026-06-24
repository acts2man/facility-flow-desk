import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import EmptyState from "@/components/EmptyState";
import { accountTypeOf } from "@/lib/financeUtils";

export default function BudgetAlertsList({ facilityId, month }) {
  const { data: rawAlerts = [], isLoading } = useQuery({
    queryKey: ["budget-alerts", facilityId, month],
    queryFn: () =>
      base44.entities.BudgetAlert.filter({
        facility_id: facilityId,
        budget_month: month,
        status: "active",
      }, "-created_date"),
    enabled: !!facilityId && !!month,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });

  // Budgets are an expense concept only. Drop alerts whose category is income
  // (6xx) or non-expense (9xx) — they should never have been budgeted.
  const alerts = useMemo(() => {
    const catById = new Map(categories.map(c => [c.id, c]));
    return rawAlerts.filter(a => accountTypeOf(catById.get(a.expense_category_id)) === "expense");
  }, [rawAlerts, categories]);

  const stats = useMemo(() => {
    const byThreshold = { 80: 0, 90: 0, 100: 0 };
    alerts.forEach(a => {
      if (a.threshold_percentage === 100) byThreshold[100]++;
      else if (a.threshold_percentage === 90) byThreshold[90]++;
      else if (a.threshold_percentage === 80) byThreshold[80]++;
    });
    return byThreshold;
  }, [alerts]);

  const thresholdColor = {
    80: "bg-amber-100 text-amber-700",
    90: "bg-orange-100 text-orange-700",
    100: "bg-red-100 text-red-700",
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  if (alerts.length === 0) {
    return (
      <Card>
        <CardContent className="p-8">
          <EmptyState icon={AlertTriangle} title="No alerts" description="All categories within budget." />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Budget Alerts ({alerts.length})</CardTitle>
        <div className="flex gap-2 mt-2">
          {Object.entries(stats).map(([threshold, count]) => (
            count > 0 && (
              <Badge key={threshold} className={thresholdColor[threshold]}>
                {threshold === "100" ? "Over" : threshold + "%"}: {count}
              </Badge>
            )
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {alerts.map(alert => {
          const category = categories.find(c => c.id === alert.expense_category_id);
          return (
            <div
              key={alert.id}
              className={`p-3 rounded-lg border-l-4 ${
                alert.threshold_percentage === 100
                  ? "bg-red-50 border-red-500"
                  : alert.threshold_percentage === 90
                    ? "bg-orange-50 border-orange-500"
                    : "bg-amber-50 border-amber-500"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium">{category?.name || "Unknown"}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {alert.percent_of_budget}% of ${alert.budgeted_amount.toLocaleString()} (${alert.actual_spend.toLocaleString()} spent)
                  </p>
                </div>
                <Badge className={thresholdColor[alert.threshold_percentage]}>
                  {alert.threshold_percentage === 100 ? "Over" : alert.threshold_percentage + "%"}
                </Badge>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}