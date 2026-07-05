import React from "react";
import { Zap } from "lucide-react";
import { nextBestAction } from "@/lib/nextBestAction";
import { calcSlaStatus } from "@/lib/assessmentPipeline";

// Urgency-styled "Next Best Action" banner shown directly under the cockpit
// header. Reuses the pure helper from src/lib/nextBestAction.js (built in Phase 1)
// for the single action label and calcSlaStatus() for the matching urgency color,
// so the banner and the SLA chip never disagree. Renders nothing for terminal
// leads (placed / closed_lost) where there is no next action.
const URGENCY_STYLES = {
  red: "bg-red-50 border-red-200 text-red-800",
  yellow: "bg-amber-50 border-amber-200 text-amber-800",
  green: "bg-blue-50 border-blue-200 text-blue-800",
  snoozed: "bg-slate-50 border-slate-200 text-slate-700",
  default: "bg-blue-50 border-blue-200 text-blue-800",
};

export default function NextBestActionBanner({ lead }) {
  const action = nextBestAction(lead);
  if (!action) return null; // placed / closed_lost -> nothing to do

  const sla = calcSlaStatus(lead);
  const style = URGENCY_STYLES[sla?.status] || URGENCY_STYLES.default;

  return (
    <div className={`mb-5 flex items-center gap-2.5 rounded-lg border px-4 py-2.5 ${style}`}>
      <Zap className="w-4 h-4 shrink-0" />
      <span className="text-xs font-semibold uppercase tracking-wide opacity-70">Next best action</span>
      <span className="text-sm font-medium">{action}</span>
    </div>
  );
}
