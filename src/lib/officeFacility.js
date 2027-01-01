// Company offices (Sacramento Senior Care's main office, Sacramento Senior Placement's office) are stored as
// `facility` rows with facility_type 'office' so they can hold the same operations records a care home does
// (utilities, insurance, services, maintenance, associations, documents, taxes, company filings).
// An office is NOT a care home: it has no rooms, beds, residents, staff roster or walkthroughs, it is not in
// My Homes, the scheduler, occupancy or billing lists, and it never appears as an operating home.
// Imports nothing, so permissions / pickers can use it without a cycle.

export const OFFICE_FACILITY_TYPE = "office";

export function isOfficeFacility(f) {
  return f?.facility_type === OFFICE_FACILITY_TYPE;
}

// The care-home tabs an office shows, in the care-home page's own order. Everything else on that page is about
// residents, staff, schedules or walkthroughs and does not apply to an office.
export const OFFICE_TAB_IDS = ["operations", "facility-info", "documents", "taxes", "company-filings", "w9", "anthem"];

// Narrows the tab ids the page already decided are visible (role rules still apply) to the office tabs.
export function officeTabIds(visibleTabIds = []) {
  const allowed = new Set(OFFICE_TAB_IDS);
  return (visibleTabIds || []).filter((id) => allowed.has(id));
}
