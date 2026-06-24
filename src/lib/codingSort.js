/**
 * Shared dropdown sort helpers for the expense-coding modals.
 *
 * Residents sort by last name, then first name (falls back to full/display
 * name when a last_name isn't present). Keeps the Resident picker in the same
 * alphabetical order across the desktop coding + edit-coding modals.
 */
export function byResidentName(a, b) {
  const key = (r) =>
    (r.last_name || r.full_name || r.display_name || `${r.first_name || ""} ${r.last_name || ""}`)
      .trim()
      .toLowerCase();
  const cmp = key(a).localeCompare(key(b));
  if (cmp !== 0) return cmp;
  return (a.first_name || "").toLowerCase().localeCompare((b.first_name || "").toLowerCase());
}
