import React from "react";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { LogOut } from "lucide-react";
import { format, parseISO } from "date-fns";
import { getResidentStatus } from "@/lib/residentStatus";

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

export default function DischargedResidentBanner({ resident }) {
  if (!resident || !DISCHARGE_STATUSES.has(resident.status)) return null;

  const isDeceased = resident.status === "deceased";
  // STATUS label/color comes from getResidentStatus (correct vocabulary).
  const statusLabel = getResidentStatus(resident.status).label;
  const typeLabel = humanizeDischargeType(resident.discharge_type);
  const dateStr = resident.discharge_date
    ? format(parseISO(resident.discharge_date), "MMM d, yyyy")
    : null;

  // Deceased gets a more somber gray; routine discharges use slate.
  const toneClass = isDeceased
    ? "border-gray-400 bg-gray-100 text-gray-800"
    : "border-slate-300 bg-slate-50 text-slate-800";
  const iconToneClass = isDeceased ? "!text-gray-500" : "!text-slate-500";
  const descToneClass = isDeceased ? "text-gray-700" : "text-slate-700";

  return (
    <Alert className={`mb-4 ${toneClass}`}>
      <LogOut className={`h-4 w-4 ${iconToneClass}`} />
      <AlertTitle>
        {statusLabel}
        {dateStr ? ` · ${dateStr}` : ""}
      </AlertTitle>
      <AlertDescription className={descToneClass}>
        {typeLabel && typeLabel !== statusLabel && <span>Type: {typeLabel}. </span>}
        {resident.discharge_reason
          ? resident.discharge_reason
          : "This resident has been discharged and has no active placement."}
      </AlertDescription>
    </Alert>
  );
}
