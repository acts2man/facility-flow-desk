import React from "react";
import { calcRecuperativeDays, calcRecuperativeStatus, RECUPERATIVE_STATUS_LABELS, RECUPERATIVE_STATUS_COLORS } from "@/lib/recuperative";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

export default function RecoupDaysPanel({ profile, allProfiles }) {
  const days = calcRecuperativeDays(profile, allProfiles);
  const status = calcRecuperativeStatus(profile, allProfiles);
  const maxDays = profile.recoup_override ? null : 90;
  const remaining = maxDays !== null ? Math.max(0, maxDays - (days || 0)) : null;
  const pct = maxDays ? Math.min(100, Math.round(((days || 0) / maxDays) * 100)) : 0;

  const barColor = {
    normal: "bg-emerald-500",
    warning: "bg-amber-400",
    critical: "bg-orange-500",
    exceeded: "bg-red-500",
  }[status] || "bg-emerald-500";

  return (
    <div className={`rounded-lg border p-3 ${RECUPERATIVE_STATUS_COLORS[status]}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          {status === "normal" ? (
            <CheckCircle2 className="w-4 h-4" />
          ) : (
            <AlertTriangle className="w-4 h-4" />
          )}
          <span className="text-sm font-semibold">Recuperative: {profile.payer_name}</span>
        </div>
        <div className="text-right text-xs">
          <span className="font-bold">{days ?? "—"}</span> days used
          {remaining !== null && (
            <span className="ml-2 opacity-70">({remaining} remaining)</span>
          )}
          {profile.recoup_override && (
            <span className="ml-2 bg-white/40 px-1.5 py-0.5 rounded text-xs font-medium">Override Active</span>
          )}
        </div>
      </div>
      {maxDays && (
        <div className="w-full bg-white/40 rounded-full h-2">
          <div
            className={`h-2 rounded-full transition-all ${barColor}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
      <p className="text-xs mt-1 opacity-80">{RECUPERATIVE_STATUS_LABELS[status]}</p>
    </div>
  );
}