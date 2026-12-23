/**
 * Rules for tying a facility document to the worker it is about.
 * Staff association confirmations and LIC 500 personnel reports are each about one worker, so the upload asks which
 * (facility_document.staff_id, migration 20261221183700). Older rows have none and show "No worker linked".
 */

/** Document types that must name a worker on upload. */
export const WORKER_REQUIRED_TYPES = ["staff_association", "lic500"];

export function workerRequiredForType(documentType) {
  return WORKER_REQUIRED_TYPES.includes(documentType);
}

export function staffFullName(s) {
  if (!s) return "";
  return (s.full_name || `${s.first_name || ""} ${s.last_name || ""}`).trim();
}

/** Staff route for a worker. */
export function staffHref(staffId) {
  return staffId ? `/staff/${staffId}` : null;
}

/**
 * Options for the worker picker: people at this home first (assigned to it, or on a care-home assignment), then everyone else
 * who is not inactive. Sorted by name inside each group.
 * @returns {{value:string,label:string,group:'home'|'other'}[]}
 */
export function workerOptions(allStaff = [], { facilityId = null, careHomeId = null } = {}) {
  const byName = (a, b) => a.label.localeCompare(b.label);
  const home = [];
  const other = [];
  for (const s of allStaff) {
    if (!s?.id || s.status === "inactive" || s.status === "terminated") continue;
    const label = staffFullName(s);
    if (!label) continue;
    const atHome = (facilityId && s.assigned_facility_id === facilityId)
      || (careHomeId && Array.isArray(s.care_home_assignments) && s.care_home_assignments.includes(careHomeId));
    (atHome ? home : other).push({ value: s.id, label, group: atHome ? "home" : "other" });
  }
  return [...home.sort(byName), ...other.sort(byName)];
}

/** Message shown when the upload is blocked because no worker was chosen. */
export const WORKER_REQUIRED_MESSAGE = "Choose the worker this document is about.";
