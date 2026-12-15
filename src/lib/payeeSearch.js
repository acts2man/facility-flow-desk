// Payee pickers for expense coding / check coding / 1099 attribution.
//
// RULE: status must NEVER hide a person here. Anyone who was paid can need to be
// coded (1099s go to everyone paid during the year, not just current staff), so
// inactive staff and vendors are listed too. Active people sort first and
// inactive ones carry an "Inactive" tag. Do NOT use these for scheduling, task
// assignment or any "new work" picker, which stay active-only.
import { byStaffName } from "@/lib/codingSort";
import { akaList } from "@/lib/staffAka";

export const isInactiveStaff = (s) => !!s?.status && s.status !== "active";
// vendor.is_active is the only flag the app writes (vendor.active is deprecated
// and disagrees on ~70 rows), so it is the only one read here.
export const isInactiveVendor = (v) => v?.is_active === false;

/** All staff, active first then inactive, each group by last then first name. */
export function staffPayeeOptions(staff, { keepId = null } = {}) {
  void keepId; // kept for call-site compatibility: nobody is dropped any more
  const list = Array.isArray(staff) ? [...staff] : [];
  return list.sort((a, b) => {
    const ai = isInactiveStaff(a) ? 1 : 0;
    const bi = isInactiveStaff(b) ? 1 : 0;
    return ai - bi || byStaffName(a, b);
  });
}

export function staffPayeeName(s) {
  return (
    s?.full_name ||
    `${s?.first_name || ""} ${s?.last_name || ""}`.trim() ||
    s?.email ||
    "(unnamed staff)"
  );
}

/** Every string a staff search should match: name parts, full name, aka names. */
export function staffSearchText(s) {
  return [staffPayeeName(s), s?.first_name, s?.last_name, s?.email, ...akaList(s)]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** True when every whitespace-separated token of `query` appears in the staff row. */
export function staffMatchesQuery(s, query) {
  const tokens = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = staffSearchText(s);
  return tokens.every((t) => hay.includes(t));
}

/** Vendors: active first (by is_active), then inactive. Nobody is dropped. */
export function vendorPayeeOptions(vendors, labelOf) {
  const label = labelOf || ((v) => v?.display_name || v?.name || "");
  return [...(vendors || [])].sort((a, b) => {
    const ai = isInactiveVendor(a) ? 1 : 0;
    const bi = isInactiveVendor(b) ? 1 : 0;
    return ai - bi || label(a).localeCompare(label(b));
  });
}
