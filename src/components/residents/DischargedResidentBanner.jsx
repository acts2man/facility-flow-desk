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

  return (
    <Alert className={`mb-4 w-full px-5 py-4 ${toneClass}`}>
      <LogOut className={`h-5 w-5 ${iconToneClass}`} />
      <AlertTitle className={`text-base font-bold ${titleToneClass}`}>
        {statusLabel}
        {dateStr ? ` · ${dateStr}` : ""}
      </AlertTitle>
      <AlertDescription className={`text-sm font-medium ${descToneClass}`}>
        {typeLabel && typeLabel !== statusLabel && <span>Type: {typeLabel}. </span>}
        {resident.discharge_reason
          ? resident.discharge_reason
          : "This resident has been discharged and has no active placement."}
      </AlertDescription>
    </Alert>
  );
}
