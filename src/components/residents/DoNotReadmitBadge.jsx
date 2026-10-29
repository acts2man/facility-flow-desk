import React from "react";
import { Ban } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isDoNotReadmit, formatDoNotReadmitSetAt } from "@/lib/doNotReadmit";

// Red "DO NOT READMIT" chip for the resident header, the discharged banner and
// resident list rows. Spelled out in full — never a bare "DNR" — so it cannot
// be confused with the medical Do-Not-Resuscitate status (dnr_status on
// assessments). The reason shows on hover (title) and on tap (popover), so it
// works on phones too. Renders nothing unless the resident is flagged; the
// read is defensive, so it is safe pre-migration.
export default function DoNotReadmitBadge({ resident, className = "" }) {
  if (!isDoNotReadmit(resident)) return null;

  const reason = resident.do_not_readmit_reason || null;
  const setAt = formatDoNotReadmitSetAt(resident.do_not_readmit_set_at);
  const setBy = resident.do_not_readmit_set_by || null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={reason || "Do not readmit — no reason recorded"}
          // List rows navigate on click; the chip only opens its reason.
          onClick={(e) => e.stopPropagation()}
          className={`inline-flex items-center gap-1 rounded border border-red-600 bg-red-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white hover:bg-red-700 ${className}`}
        >
          <Ban className="h-3 w-3" />
          Do Not Readmit
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3" onClick={(e) => e.stopPropagation()}>
        <p className="text-xs font-bold uppercase tracking-wide text-red-700">Do Not Readmit</p>
        <p className="mt-1 text-sm text-foreground">{reason || "No reason recorded."}</p>
        {(setAt || setBy) && (
          <p className="mt-1 text-xs text-muted-foreground">
            {setAt ? `Set ${setAt}` : "Set date unknown"}
            {setBy ? ` by ${setBy}` : ""}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
