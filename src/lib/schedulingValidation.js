// Pure scheduling-validation helpers (no I/O, no React) so the double-pay
// guard and the paying-LLC parse are unit-testable in isolation.

// Double-pay guard (step 4): a staff member assigned to 2+ DISTINCT homes in
// the SAME LLC on the SAME date is flagged. The SAME staff working two homes
// in DIFFERENT LLCs on the same day is explicitly allowed and never flagged.
//
// Returns:
//   gridSet  Set of "staffId|serviceDate" — for highlighting grid chips.
//   byDate   { serviceDate -> Set(staffId) } — for the cell dialog.
export function computeDoublePayWarnings(assignments = [], facById = {}) {
  const gridSet = new Set();
  const byDate = {};
  // "staffId|date" -> { llcId -> Set(facilityId) }
  const byStaffDate = {};

  for (const r of assignments) {
    if (!r || !r.staff_id) continue;
    const fac = facById[r.facility_id];
    if (!fac) continue;
    const key = `${r.staff_id}|${r.service_date}`;
    const llc = fac.llc_id || "none";
    const m = byStaffDate[key] || (byStaffDate[key] = {});
    (m[llc] || (m[llc] = new Set())).add(r.facility_id);
  }

  for (const [key, byLlc] of Object.entries(byStaffDate)) {
    const doubled = Object.values(byLlc).some((set) => set.size >= 2);
    if (!doubled) continue;
    gridSet.add(key);
    const sep = key.lastIndexOf("|");
    const staffId = key.slice(0, sep);
    const date = key.slice(sep + 1);
    (byDate[date] || (byDate[date] = new Set())).add(staffId);
  }

  return { gridSet, byDate };
}

// Pull the LLC code embedded in a payout "worked_at" string, e.g.
// "H20 (LLC-0001)" -> "LLC-0001". Returns null when absent.
export function workedAtLlc(workedAt) {
  const m = /\(([^)]+)\)/.exec(workedAt || "");
  return m ? m[1] : null;
}
