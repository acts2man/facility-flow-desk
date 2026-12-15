// Pure search/label rules for the Staff / Contractor picker (StaffPicker.jsx).
// Display/search only: nothing here decides WHO may be picked or what is saved.
import { staffRoleLabel } from "@/lib/staffRoles";

/** Lowercase, collapse runs of whitespace, trim. */
export function normalizeQuery(s) {
  return String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Same text the old dropdown showed for a person. */
export function staffDisplayName(s) {
  return (s?.full_name || `${s?.first_name || ""} ${s?.last_name || ""}`).replace(/\s+/g, " ").trim() || "Unnamed";
}

/**
 * Small second line from fields already on the staff row (role, payout LLC).
 * The staff table has no staff-vs-contractor column, so none is invented.
 * Returns "" when nothing useful is loaded.
 */
export function staffSubtitle(s) {
  const parts = [];
  if (s?.role) parts.push(staffRoleLabel(s.role));
  if (s?.payout_llc_override) parts.push(String(s.payout_llc_override));
  return parts.join(" · ");
}

/**
 * Every whitespace-separated token must appear somewhere in the name
 * (case-insensitive substring), so "mar" finds Maria, Marcus and Tamara and
 * "smith  ann" finds "Ann Smith". Empty query keeps the list unchanged.
 */
export function filterStaff(list, query) {
  const tokens = normalizeQuery(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return list;
  return list.filter((s) => {
    const hay = normalizeQuery(`${staffDisplayName(s)} ${s?.first_name || ""} ${s?.last_name || ""}`);
    return tokens.every((t) => hay.includes(t));
  });
}
