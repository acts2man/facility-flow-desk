import React from "react";
import { Alert } from "@/components/ui/alert";
import { PauseCircle } from "lucide-react";
import { HOLD_REASON_LABELS, computeDaysOut } from "@/lib/holdLogic";

// High-visibility, compact banner surfaced at the top of the resident detail
// page whenever the resident has an ACTIVE hold event. Mirrors the full-width
// sibling style of DischargedResidentBanner, but in an amber/warning tone to
// match the amber hold action buttons (Place/Update/Return).
//
// Read-only summary only — reason + duration (+ payer). Navigation to the
// Hold History sub-tab is deferred to the parent via onViewHistory so no tab
// logic lives here.

// hold_start → "Out 3 days" / "Out 14 hours" (whichever reads cleanly).
// Reuses computeDaysOut (the same helper HoldHistory uses) rather than
// re-deriving a duration. Guards against a missing hold_start.
function formatDuration(holdStart) {
  if (!holdStart) return null;
  const daysOut = computeDaysOut(holdStart);
  if (daysOut >= 1) {
    const d = Math.floor(daysOut);
    return `Out ${d} ${d === 1 ? "day" : "days"}`;
  }
  const h = Math.max(1, Math.round(daysOut * 24));
  return `Out ${h} ${h === 1 ? "hour" : "hours"}`;
}

export default function ActiveHoldBanner({ holdEvent, onViewHistory }) {
  if (!holdEvent) return null;

  const reasonLabel =
    HOLD_REASON_LABELS[holdEvent.hold_reason] || holdEvent.hold_reason || "On Hold";
  const durationText = formatDuration(holdEvent.hold_start);

  return (
    <Alert className="mb-4 w-full px-5 py-3 border-l-4 border-amber-500 bg-amber-50">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <PauseCircle className="h-5 w-5 shrink-0 !text-amber-600" />
        <span className="text-base font-bold text-amber-800">On Hold</span>
        <span className="text-sm font-medium text-amber-900">· {reasonLabel}</span>
        {durationText && <span className="text-sm text-amber-800">· {durationText}</span>}
        {holdEvent.payer_name && (
          <span className="text-sm text-amber-800">· {holdEvent.payer_name}</span>
        )}
        {onViewHistory && (
          <button
            type="button"
            onClick={onViewHistory}
            className="ml-auto text-sm font-medium text-amber-800 underline hover:text-amber-900"
          >
            View hold history
          </button>
        )}
      </div>
    </Alert>
  );
}
