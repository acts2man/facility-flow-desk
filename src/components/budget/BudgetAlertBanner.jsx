import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export default function BudgetAlertBanner({ alert, onDismiss }) {
  const qc = useQueryClient();
  const [acknowledging, setAcknowledging] = useState(false);

  const acknowledgeMutation = useMutation({
    mutationFn: async () => {
      const user = await base44.auth.me();
      await base44.entities.BudgetAlert.update(alert.id, {
        status: "acknowledged",
        acknowledged_at: new Date().toISOString(),
        acknowledged_by: user.email,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["budget-alerts"] });
      onDismiss?.();
    },
  });

  const thresholdColor = {
    80: "bg-amber-50 border-amber-200 text-amber-800",
    90: "bg-orange-50 border-orange-200 text-orange-800",
    100: "bg-red-50 border-red-200 text-red-800",
  };

  const thresholdLabel = {
    80: "80% budget",
    90: "90% budget",
    100: "Over budget",
  };

  return (
    <div className={`border rounded-lg p-3 flex items-start justify-between gap-3 ${thresholdColor[alert.threshold_percentage]}`}>
      <div className="flex items-start gap-2 flex-1">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold">{thresholdLabel[alert.threshold_percentage]}</p>
          <p className="text-xs opacity-75 mt-0.5">
            {alert.percent_of_budget}% of ${alert.budgeted_amount.toLocaleString()} spent (${alert.actual_spend.toLocaleString()})
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <Button
          size="sm"
          variant="ghost"
          className="h-6 text-xs"
          onClick={() => acknowledgeMutation.mutate()}
          disabled={acknowledgeMutation.isPending}
        >
          {acknowledgeMutation.isPending ? "..." : "Got it"}
        </Button>
        <button onClick={onDismiss} className="opacity-60 hover:opacity-100 transition-opacity">
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}