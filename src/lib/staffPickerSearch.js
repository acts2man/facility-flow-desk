// Rules for the Staff / Contractor picker on the expense-coding forms.
//
// TWO OWNER DECISIONS (2026-11-23) LIVE HERE:
//
// 1. Inactive people are listed. A worker who has left was still paid this
//    year, and 1099s go to everyone who was paid, not only current staff. The
//    old picker listed `status === "active"` only, so the accountant could not
//    code a check to a caregiver who had gone inactive, and staff were being
//    reactivated by hand just to make the name appear. Active people still come
//    first; inactive people follow with an "Inactive" tag. Nobody's status is
//    changed by picking them.
//
// 2. It is searched by typing, like the Vendor box. Many names are similar, so
//    scrolling a long plain dropdown was slow. Typing matches any part of the
//    first, last, full or display name, or any "also known as" name, ignoring
//    case, accents and extra spaces ("mar" finds Maria, Marcus and Tamara).
//
// Pure functions only: no React, no Supabase. What gets saved is unchanged:
// the picker hands back the same staff id the old <Select> did.

import { byStaffName } from "@/lib/codingSort";
import { staffOptionLabels } from "@/lib/workerAdvances";
import { staffRoleLabel } from "@/lib/staffRoles";

/** Lowercase, strip accents, collapse whitespace. */
export function normalizeForSearch(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** staff.aka_names may be a text array, a JSON array string or a comma list. */
export function akaNamesOf(s) {
  const raw = s?.aka_names;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (str.startsWith("[")) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      /* fall through to a comma list */
    }
  }
  return str.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
}

export function isInactiveStaff(s) {
  return (s?.status || "").toLowerCase() !== "active";
}

/**
 * Every staff row, active first (by last name), then everyone else (by last
 * name). Each option carries its label, a short second line, the inactive flag
 * and a search haystack.
 */
export function prepareStaffOptions(staff) {
  const list = (Array.isArray(staff) ? staff : []).filter((s) => s && s.id);
  const active = list.filter((s) => !isInactiveStaff(s)).sort(byStaffName);
  const inactive = list.filter(isInactiveStaff).sort(byStaffName);
  const ordered = [...active, ...inactive];
  const labels = staffOptionLabels(ordered);
  return ordered.map((s) => {
    const aka = akaNamesOf(s);
    const role = s.role ? staffRoleLabel(s.role) : "";
    const sub = [role, aka.length ? `also ${aka.join(", ")}` : ""].filter(Boolean).join(" · ");
    const hay = normalizeForSearch(
      [s.first_name, s.last_name, s.full_name, s.display_name, `${s.first_name || ""} ${s.last_name || ""}`, ...aka]
        .filter(Boolean)
        .join(" | "),
    );
    return { id: s.id, label: labels.get(s.id), sub, inactive: isInactiveStaff(s), hay };
  });
}

/** Options whose names contain the typed text. Empty text keeps every option. */
export function filterStaffOptions(options, query) {
  const q = normalizeForSearch(query);
  if (!q) return options;
  return options.filter((o) => o.hay.includes(q));
}
