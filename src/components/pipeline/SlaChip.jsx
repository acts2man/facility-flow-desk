import React from "react";
import { Clock } from "lucide-react";
import { calcSlaStatus } from "@/lib/assessmentPipeline";

const SLA_COLORS = {
  green:  "bg-emerald-100 text-emerald-700 border-emerald-200",
  yellow: "bg-yellow-100 text-yellow-700 border-yellow-200",
  red:    "bg-red-100 text-red-700 border-red-200",
};

export default function SlaChip({ lead }) {
  const sla = calcSlaStatus(lead);
  if (!sla) return null;

  return (
    <div className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-medium ${SLA_COLORS[sla.status]}`}>
      <Clock className="w-3 h-3" />
      {sla.label}
    </div>
  );
}