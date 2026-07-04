import React from "react";
import { Ban } from "lucide-react";
import { isDoNotReadmit } from "@/lib/doNotReadmit";

// Small red "No Readmit" badge for resident lists/rows. Wording is "No Readmit"
// (NOT "DNR") to stay visually and verbally distinct from the medical
// Do-Not-Resuscitate status (dnr_status on assessments). Renders nothing unless
// the resident is flagged — read is defensive, so it's safe pre-migration.
export default function DoNotReadmitBadge({ resident, className = "" }) {
  if (!isDoNotReadmit(resident)) return null;

  return (
    <span
      title={resident.do_not_readmit_reason || "Do not readmit"}
      className={`inline-flex items-center gap-1 rounded border border-red-300 bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-700 ${className}`}
    >
      <Ban className="h-3 w-3" />
      No Readmit
    </span>
  );
}
