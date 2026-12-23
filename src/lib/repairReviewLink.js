// The link a "repair waiting for approval" alert opens, and how the care-home page reads it back.
// The database builds the same text (public.repair_review_url, migration 20261212190600); repairReview.test.js fails if the two differ.
// Plain functions, no imports: the page and the tests both use them.

export const REPAIR_REVIEW_PATH = "/care-home";
export const REPAIR_REVIEW_TAB = "today";
// The care-home page's own id for the Today tab (CareHomeDetail TABS).
export const TODAY_TAB_ID = "overseer-today";
// A task's "Maintenance tab" link opens /care-home?facility_id=..&tab=maintenance.
export const MAINTENANCE_TAB = "maintenance";
// A leadership alert for a cited visit opens /care-home?facility_id=..&tab=visits.
export const VISITS_TAB = "visits";

/** @param {string|null|undefined} facilityId */
export function maintenanceTabUrl(facilityId) {
  return `${REPAIR_REVIEW_PATH}?${facilityId ? `facility_id=${facilityId}&` : ""}tab=${MAINTENANCE_TAB}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {string|null|undefined} facilityId @param {string} taskId */
export function repairReviewUrl(facilityId, taskId) {
  const f = facilityId ? `facility_id=${facilityId}&` : "";
  return `${REPAIR_REVIEW_PATH}?${f}tab=${REPAIR_REVIEW_TAB}&repair=${taskId}`;
}

/**
 * Reads ?tab= and ?repair= from a location.search string.
 * Only a well-formed id counts as a repair to focus (anything else is ignored, never put into the page or a query).
 * @returns {{ tabId: string|null, repairId: string|null }}
 */
export function parseRepairReviewParams(search) {
  const p = new URLSearchParams(search || "");
  const tab = p.get("tab");
  const repair = p.get("repair");
  return {
    tabId: tab === REPAIR_REVIEW_TAB ? TODAY_TAB_ID : tab === MAINTENANCE_TAB ? MAINTENANCE_TAB : tab === VISITS_TAB ? VISITS_TAB : null,
    repairId: repair && UUID.test(repair) ? repair.toLowerCase() : null,
  };
}
