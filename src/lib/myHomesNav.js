// Shared helpers for the data-driven "My Homes" sidebar group, used by both the
// desktop sidebar (Layout.jsx) and the mobile drawer (MobileDrawer.jsx).
//
// The group is NOT part of ALL_NAV_ITEMS — it is injected at render time from
// user_facility_access scope (via FacilityContext), following the same
// inject-a-group precedent as buildNavGroups' Security group. These helpers keep
// the placement + active-detection logic in one testable place.

import { GROUP_ORDER } from "@/lib/navConfig";

export const MY_HOMES_LABEL = "My Homes";

// Functional roles that get the "My Homes" switcher. Single source of truth for
// the desktop sidebar (Layout.jsx), the mobile drawer (MobileDrawer.jsx), and
// the dashboard card (MyHomesCard.jsx). Deliberately role-gated: most
// unrestricted back-office roles (app_manager, executive_director, …) resolve
// allowedFacilityIds === null and would otherwise get an all-homes group. Inside
// this gate the group is still purely scope-driven (no tab_access dependency),
// so a newly provisioned home_admin sees their homes immediately.
//
// compliance_manager is the functional-role key for the "Team Lead" seat (a
// display-only relabel — see ROLE_LABELS in permissions.js). It is unscoped
// (not in FACILITY_SCOPED_ROLES), so it also resolves allowedFacilityIds ===
// null → all active care homes (bed_lease already excluded by resolveMyFacilities).
export const MY_HOMES_ROLES = new Set(["home_admin", "home_director", "compliance_manager", "home_overseer"]);

// Threshold above which the My Homes group shows a search/filter input. A
// home_director can supervise ~47 homes; an unfiltered list that long is
// unusable. Single source of truth — imported by Layout.jsx, MobileDrawer.jsx,
// and MyHomesCard.jsx (kept alongside MY_HOMES_ROLES on purpose).
export const MY_HOMES_SEARCH_THRESHOLD = 8;

// My Homes lists CARE HOMES ONLY — facility_type === 'main'. This is a POSITIVE
// allow-list, matching the "Care Homes" tab in Facilities.jsx (which tests
// facility_type === 'main'), so the sidebar switcher and that page can never
// drift apart. Both bed_lease (a separate leasing product) and room_and_board
// (which the Facilities page already shows in NEITHER tab) are excluded.
// A facility with no facility_type is NOT a care home under this definition.
// Applied once in FacilityContext.resolveMyFacilities so the sidebar, mobile
// drawer, and dashboard card all inherit it, and reused by Facilities.jsx.
export const CARE_HOME_FACILITY_TYPES = new Set(["main"]);

// Whether a facility belongs in the My Homes list (an operational care home).
export function isCareHomeFacility(f) {
  return CARE_HOME_FACILITY_TYPES.has(f?.facility_type);
}

// Whether the current user's (impersonation-aware) functional role gets the
// My Homes switcher. Callers still additionally require myFacilities.length > 0.
export function canSeeMyHomes(functionalRole) {
  return MY_HOMES_ROLES.has(functionalRole);
}

// Insert `sentinel` into a built navGroups array at the canonical GROUP_ORDER
// slot directly AFTER "Facilities" — whether or not a Facilities group is
// actually present (a newly-provisioned home_admin may not have the Facilities
// nav item, but must still see My Homes in the right position). Groups whose
// label is not in GROUP_ORDER (ungrouped items, the injected Security group) are
// skipped when scanning for the slot. Returns a new array; never mutates input.
export function insertMyHomesGroup(navGroups, sentinel) {
  if (!Array.isArray(navGroups)) return [sentinel];
  const out = [...navGroups];

  // If a Facilities group is present, place My Homes immediately after it.
  const facIdx = out.findIndex((g) => g.label === "Facilities");
  if (facIdx !== -1) {
    out.splice(facIdx + 1, 0, sentinel);
    return out;
  }

  // No Facilities group (e.g. a newly-provisioned home_admin without the
  // Facilities nav item) — insert at the canonical GROUP_ORDER slot: before the
  // first group ordered after Facilities. Groups whose label is not in
  // GROUP_ORDER (ungrouped items, injected Security) are skipped when scanning.
  const facOrder = GROUP_ORDER.indexOf("Facilities");
  let insertAt = out.length;
  for (let i = 0; i < out.length; i++) {
    const order = GROUP_ORDER.indexOf(out[i].label);
    if (order === -1) continue;
    if (order > facOrder) {
      insertAt = i;
      break;
    }
  }
  out.splice(insertAt, 0, sentinel);
  return out;
}

// When the user is on the care-home workspace, return the facility_id in the URL
// so the sidebar can highlight the matching home even before the context state
// catches up (e.g. deep link / plain navigation). Null otherwise.
export function activeCareHomeFacilityId(location) {
  if (!location || location.pathname !== "/care-home") return null;
  return new URLSearchParams(location.search || "").get("facility_id") || null;
}

// Case-insensitive name filter for the My Homes search box.
export function filterFacilitiesByName(facilities, query) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return facilities;
  return facilities.filter((f) => (f.name || "").toLowerCase().includes(q));
}

// Practice Home (My Homes overseer portal, CONTRACT section 8): a virtual entry, not a facility row. It is
// offered only to an Administrator Overseer whose access says practice_access, and links to /care-home?practice=1.
export const PRACTICE_HOME_LABEL = "Practice Home";
export const PRACTICE_HOME_PATH = "/care-home?practice=1";

export function showPracticeHome(functionalRole, access) {
  return functionalRole === "home_overseer" && !!(access && access.practice_access);
}

// True when the current URL is the Practice Home page (to highlight the entry).
export function isPracticeHomeActive(location) {
  if (!location || location.pathname !== "/care-home") return false;
  return new URLSearchParams(location.search || "").get("practice") === "1";
}

// Whether the My Homes group is shown. Existing roles: unchanged (role gate + at least one home).
// The overseer also gets the group when her only entry is Practice Home.
export function shouldShowMyHomes(functionalRole, homeCount, practiceHome = false) {
  return canSeeMyHomes(functionalRole) && (homeCount > 0 || (functionalRole === "home_overseer" && !!practiceHome));
}
