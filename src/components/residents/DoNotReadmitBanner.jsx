import React from "react";
import { Ban } from "lucide-react";
import { isDoNotReadmit, formatDoNotReadmitSetAt } from "@/lib/doNotReadmit";

// Prominent, non-collapsible red banner shown near the resident header when the
// resident is flagged do-not-readmit. Deliberately worded "DO NOT READMIT"
// (never a bare "DNR") to keep it distinct from the medical Do-Not-Resuscitate
// status. Renders nothing when the resident is not flagged or the columns don't
// exist yet (pre-migration) — the read is defensive via isDoNotReadmit().
// onRemove/canRemove: optional "Remove flag" link (Executive Director / App
// Manager; the database refuses anyone else).
export default function DoNotReadmitBanner({ resident, className = "", onRemove, canRemove = false }) {
  if (!isDoNotReadmit(resident)) return null;

  const setAt = formatDoNotReadmitSetAt(resident.do_not_readmit_set_at);
  const setBy = resident.do_not_readmit_set_by || null;
  const reason = resident.do_not_readmit_reason || null;

  return (
    <div
      role="alert"
      className={`mb-4 w-full rounded-md border-l-4 border-red-600 bg-red-50 px-5 py-4 ${className}`}
    >
      <div className="flex items-start gap-3">
        <Ban className="h-6 w-6 text-red-600 shrink-0" />
        <div className="min-w-0">
          <p className="text-lg font-extrabold uppercase tracking-wide text-red-800">
            Do Not Readmit
          </p>
          <p className="mt-1 text-sm font-semibold text-red-900">
            {reason
              ? reason
              : "This resident is flagged do-not-readmit. Do not admit or place them without executive review."}
          </p>
          {(setAt || setBy) && (
            <p className="mt-1 text-xs font-medium text-red-700">
              {setAt ? `Set ${setAt}` : "Set date unknown"}
              {setBy ? ` by ${setBy}` : ""}
            </p>
          )}
          {onRemove && canRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="mt-2 text-xs font-semibold text-red-700 underline underline-offset-2"
            >
              Remove flag
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
