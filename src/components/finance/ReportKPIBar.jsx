import React from "react";
import { formatCurrency } from "@/lib/financeUtils";

export default function ReportKPIBar({ totalAR, overdueAR, paymentsInPeriod }) {
  const pctOverdue = totalAR > 0 ? ((overdueAR / totalAR) * 100).toFixed(1) : "0.0";

  const kpis = [
    { label: "Total AR", value: formatCurrency(totalAR), color: "text-blue-700" },
    { label: "Overdue AR", value: formatCurrency(overdueAR), color: overdueAR > 0 ? "text-red-600" : "text-emerald-600" },
    { label: "% Overdue", value: `${pctOverdue}%`, color: parseFloat(pctOverdue) > 20 ? "text-red-600" : parseFloat(pctOverdue) > 10 ? "text-amber-600" : "text-emerald-600" },
    { label: "Collected (Period)", value: formatCurrency(paymentsInPeriod), color: "text-emerald-700" },
  ];

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
      {kpis.map(k => (
        <div key={k.label} className="bg-card border rounded-lg px-4 py-3">
          <p className="text-xs text-muted-foreground uppercase tracking-wide">{k.label}</p>
          <p className={`text-xl font-bold mt-0.5 ${k.color}`}>{k.value}</p>
        </div>
      ))}
    </div>
  );
}