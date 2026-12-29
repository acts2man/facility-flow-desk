// Sorting and date-range filtering for the Resident Roster (/roster).
// Pure functions so the page stays thin and the rules are testable.
import { parseISO, isValid, format } from "date-fns";
import { residentSearchText } from "@/lib/residentName";

export const ROSTER_DATE_FIELDS = [
  { key: "since", label: "Since (current bed)" },
  { key: "move_in", label: "Move-in date" },
  { key: "dob", label: "Date of birth" },
];

const naturalCmp = (a, b) => (a || "").localeCompare(b || "", undefined, { numeric: true });

// Value of one of the roster's date columns as a "YYYY-MM-DD" string, or "".
export function rosterDateValue(row, field) {
  let v = "";
  if (field === "since") v = row.assignment?.start_date;
  else if (field === "move_in") v = row.resident?.move_in_date;
  else if (field === "dob") v = row.resident?.date_of_birth;
  return typeof v === "string" ? v.slice(0, 10) : "";
}

// Show a stored calendar date without a timezone shift (new Date("2026-01-05") would read as UTC).
export function formatRosterDate(iso) {
  if (!iso) return "—";
  const d = parseISO(iso);
  return isValid(d) ? format(d, "MMM d, yyyy") : "—";
}

export function filterRosterRows(rows, { search = "", facilityId = "", dateField = "since", from = "", to = "" } = {}) {
  const q = search.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !residentSearchText(r.resident?).includes(q)) return false;
    if (facilityId && r.facility?.id !== facilityId) return false;
    if (from || to) {
      const v = rosterDateValue(r, dateField);
      if (!v) return false; // no date on file: cannot be inside a range
      if (from && v < from) return false;
      if (to && v > to) return false;
    }
    return true;
  });
}

// sort: { key, dir } with key one of resident | facility | room | since | move_in | dob.
// Empty dates always sort last, whichever direction.
export function sortRosterRows(rows, sort) {
  const dir = sort?.dir === "desc" ? -1 : 1;
  const key = sort?.key || "facility";
  const base = (a, b) =>
    naturalCmp(a.facility?.name, b.facility?.name) ||
    naturalCmp(a.room?.room_number, b.room?.room_number) ||
    naturalCmp(a.bed?.bed_label, b.bed?.bed_label);
  return [...rows].sort((a, b) => {
    let c = 0;
    if (key === "since" || key === "move_in" || key === "dob") {
      const av = rosterDateValue(a, key);
      const bv = rosterDateValue(b, key);
      if (!av && !bv) return base(a, b);
      if (!av) return 1;
      if (!bv) return -1;
      c = av < bv ? -1 : av > bv ? 1 : 0;
      return c ? c * dir : base(a, b);
    }
    if (key === "resident") {
      c = naturalCmp(a.resident?.last_name, b.resident?.last_name) || naturalCmp(a.resident?.first_name, b.resident?.first_name);
    } else if (key === "room") {
      c = naturalCmp(a.facility?.name, b.facility?.name) || naturalCmp(a.room?.room_number, b.room?.room_number) || naturalCmp(a.bed?.bed_label, b.bed?.bed_label);
    } else {
      c = base(a, b);
    }
    return c ? c * dir : base(a, b);
  });
}
