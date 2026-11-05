import { formatPT, formatHHMM, APP_TIMEZONE } from "@/lib/timezone";
import { rideCategoryLabel, rideDriverName } from "@/lib/transportRides";

// Explicit ALLOWLIST of non-financial columns. Rows are built only from these
// entries; a ride object is never spread or iterated.
export const TRANSPORT_RIDES_CSV_HEADERS = [
  "Ride Date",
  "Pickup Time",
  "Appointment Type",
  "Destination",
  "Driver",
  "Status",
  "Cancelled",
];

// Neutralise spreadsheet formulas even when hidden behind leading whitespace
// or invisible formatting characters. Preserve the original cell text.
export function safeCsvText(value) {
  const s = value === null || value === undefined ? "" : String(value);
  const formulaPrefix = /^[\\p{White_Space}\\p{Default_Ignorable_Code_Point}]*[=+\\-@]/u;
  return /^[\\t\\r]/.test(s) || formulaPrefix.test(s) ? `'${s}` : s;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Date-only values are formatted as written (no timezone shift). Full
// timestamps are converted to Pacific time.
function rideDateText(value) {
  if (!value) return "";
  const s = String(value);
  if (DATE_ONLY.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    return formatPT(new Date(Date.UTC(y, m - 1, d, 12)), {
      timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit",
    });
  }
  const out = formatPT(s, {
    timeZone: APP_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  });
  return out === "—" ? "" : out;
}

function pickupTimeText(value) {
  if (!value) return "";
  const out = formatHHMM(String(value));
  return out === "—" ? "" : out;
}

export function buildTransportRidesCsv(rides, driversById = {}) {
  const list = Array.isArray(rides) ? rides : [];
  const rows = list.filter(Boolean).map((ride) => {
    const cancelled = ride.status === "cancelled";
    return [
      safeCsvText(rideDateText(ride.appointment_date)),
      safeCsvText(pickupTimeText(ride.appointment_time)),
      safeCsvText(rideCategoryLabel(ride)),
      safeCsvText(ride.destination),
      safeCsvText(rideDriverName(ride, driversById || {})),
      safeCsvText(ride.status),
      cancelled ? "Yes" : "No",
    ];
  });
  return { headers: [...TRANSPORT_RIDES_CSV_HEADERS], rows };
}
