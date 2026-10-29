import React from "react";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LogOut, Pencil } from "lucide-react";
import { format, parseISO } from "date-fns";
import { getResidentStatus } from "@/lib/residentStatus";
import { isDoNotReadmit } from "@/lib/doNotReadmit";
import DoNotReadmitBadge from "@/components/residents/DoNotReadmitBadge";

// Lifecycle statuses that mean the resident is no longer actively placed.
// Mirrors DISCHARGE_STATUSES in ResidentEditDialog. The discharge RPC maps
// these down to status 'discharged'/'deceased', but we key off the broader set
// so the banner is robust to whichever value lands on resident.status.
const DISCHARGE_STATUSES = new Set(["discharged", "deceased", "voluntary_left", "evicted"]);

// discharge_type is the value sent to discharge_resident's p_discharge_type
// param — a SEPARATE vocabulary from resident.status / RESIDENT_STATUSES, so it
// is humanized as a plain string here, NOT routed through getResidentStatus.
function humanizeDischargeType(value) {
  if (!value) return null;
  return String(value)
    .split("_")
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// Actions are optional so the banner still renders read-only anywhere it is
// dropped without handlers.
//   onEditDischarge — opens the Edit discharge dialog
//   onFlagDnr       — opens the "Flag do not readmit" reason dialog
//   onRemoveDnr     — opens the "Remove flag" dialog (exec only; also enforced
//                     in the database)
export default function DischargedResidentBanner({
  resident,
  onEditDischarge,
  onFlagDnr,
  onRemoveDnr,
  canFlagDnr = false,
  canRemoveDnr = false,
}) {
  if (!resident || !DISCHARGE_STATUSES.has(resident.status)) return null;

  const isDeceased = resident.status === "deceased";
  const flagged = isDoNotReadmit(resident);
  // STATUS label/color comes from getResidentStatus (correct vocabulary).
  const statusLabel = getResidentStatus(resident.status).label;
  const typeLabel = humanizeDischargeType(resident.discharge_type);
  const dateStr = resident.discharge_date
    ? format(parseISO(resident.discharge_date), "MMM d, yyyy")
    : null;

  // Bold, impossible-to-miss status header. Discharge/voluntary/evicted read as
  // a high-visibility RED alert; deceased uses a somber, dignified dark zinc
  // (red would be the wrong tone) — equally prominent. Both use a thick left
  // accent, heavy padding, a bold title, and clearly readable body text.
  const toneClass = isDeceased
    ? "border-l-4 border-zinc-700 bg-zinc-100"
    : "border-l-4 border-red-600 bg-red-50";
  const iconToneClass = isDeceased ? "!text-zinc-700" : "!text-red-600";
  const titleToneClass = isDeceased ? "text-zinc-900" : "text-red-800";
  const descToneClass = isDeceased ? "text-zinc-800" : "text-red-900";
  const linkToneClass = isDeceased ? "text-zinc-700" : "text-red-700";

  return (
    <Alert className={`mb-4 w-full px-5 py-4 ${toneClass}`}>
      <LogOut className={`h-5 w-5 ${iconToneClass}`} />
      <AlertTitle className={`flex flex-wrap items-center gap-2 text-base font-bold ${titleToneClass}`}>
        <span>
          {statusLabel}
          {dateStr ? ` · ${dateStr}` : " · no discharge date"}
        </span>
        <DoNotReadmitBadge resident={resident} />
      </AlertTitle>
      <AlertDescription className={`text-sm font-medium ${descToneClass}`}>
        {typeLabel && typeLabel !== statusLabel && <p>Type: {typeLabel}</p>}
        {resident.discharge_reason ? (
          <p className="whitespace-pre-line">{resident.discharge_reason}</p>
        ) : (
          <p>This resident has been discharged and has no active placement.</p>
        )}
        {(onEditDischarge || (onFlagDnr && canFlagDnr && !flagged) || (onRemoveDnr && canRemoveDnr && flagged)) && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            {onEditDischarge && (
              <Button size="sm" variant="outline" className="h-8 bg-white" onClick={onEditDischarge}>
                <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit discharge
              </Button>
            )}
            {onFlagDnr && canFlagDnr && !flagged && (
              <button type="button" onClick={onFlagDnr} className={`text-xs font-semibold underline underline-offset-2 ${linkToneClass}`}>
                Flag do not readmit
              </button>
            )}
            {onRemoveDnr && canRemoveDnr && flagged && (
              <button type="button" onClick={onRemoveDnr} className={`text-xs font-semibold underline underline-offset-2 ${linkToneClass}`}>
                Remove flag
              </button>
            )}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
