import React from "react";
import { AlertTriangle } from "lucide-react";

/**
 * Shows a persistent amber warning banner when a resident has an
 * unresolved discharge override (discharge_pending_doc=true).
 * Display in: Billing tab, Hold History header, Resident Alerts.
 */
export default function DischargePendingBanner({ holdEvents = [] }) {
  const pendingHolds = holdEvents.filter(h => h.discharge_pending_doc);
  if (pendingHolds.length === 0) return null;

  return (
    <div className="mb-4 flex items-start gap-3 p-4 rounded-lg bg-amber-50 border-2 border-amber-400 shadow-sm">
      <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
      <div>
        <p className="text-sm font-bold text-amber-800">
          ⚠ This return was completed without discharge documentation. Compliance follow-up required.
        </p>
        {pendingHolds.map(h => (
          <p key={h.id} className="text-xs text-amber-700 mt-1">
            Override by {h.discharge_override_by || "unknown"} on {h.discharge_override_at ? new Date(h.discharge_override_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "unknown date"}.
            {h.discharge_override_expected_date && ` Expected upload: ${h.discharge_override_expected_date}.`}
            {h.discharge_doc_reminders_sent?.length > 0 && ` Reminders sent: ${h.discharge_doc_reminders_sent.join(", ")}.`}
          </p>
        ))}
      </div>
    </div>
  );
}