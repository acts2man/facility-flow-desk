// Access rules for the My Homes Administrator Overseer portal (shell side).
// Contract: docs/overseer-portal/CONTRACT.md sections 1 and 8.
//
// Everything here is a pure function so it can be tested without a browser. The
// database decides what a person may really do; these helpers only decide what
// the screens show.

export const OVERSEER_ROLE = "home_overseer";

/** Tab ids the walkthrough builder's components are mounted under. */
export const OVERSEER_TODAY_TAB = "overseer-today";
export const OVERSEER_WALKTHROUGH_TAB = "overseer-walkthrough";
export const OVERSEER_TAB_IDS = [OVERSEER_TODAY_TAB, OVERSEER_WALKTHROUGH_TAB];

/**
 * Slice 2 pages (SLICE2 contract v1.3 section 7). Each is gated by the database setting page_open.<page> and, on top of that, by
 * who the person is. They are deliberately NOT in OVERSEER_TAB_IDS, so canSeeOverseerTabs() (which also admits leadership and
 * the maintenance group) never shows them.
 *   scorecard, mar_check: the overseer on her own home, or Practice. Nobody else.
 *   report: a section inside the existing Reports tab, for leadership only. Never for the overseer.
 */
export const OVERSEER_SCORECARD_TAB = "overseer-scorecard";
export const OVERSEER_MAR_CHECK_TAB = "overseer-mar-check";
export const OVERSEER_REPORT_SECTION = "overseer-report";
export const OVERSEER_SLICE2_TAB_PAGES = {
  [OVERSEER_SCORECARD_TAB]: "scorecard",
  [OVERSEER_MAR_CHECK_TAB]: "mar_check",
};
export const OVERSEER_SLICE2_TAB_IDS = Object.keys(OVERSEER_SLICE2_TAB_PAGES);

/**
 * Is the page switch on? `rules` is the `rules` object of overseer_rules_public(). The switch is true only for the boolean true or the
 * string "true" (the shipped default is 'false'); a missing rules object, a missing key or any other value is closed. Both the flat key
 * ("page_open.scorecard") and a nested object ({ page_open: { scorecard } }) are read, because the contract lists the keys as
 * page_open.<page> without fixing the JSON shape of the answer.
 */
export function pageOpen(rules, page) {
  if (!rules || typeof rules !== "object" || !page) return false;
  const flat = rules[`page_open.${page}`];
  const nested = rules.page_open && typeof rules.page_open === "object" ? rules.page_open[page] : undefined;
  const v = flat !== undefined ? flat : nested;
  return v === true || v === "true";
}

/**
 * Guided visit (SLICE2 contract v1.5, addendum V1): the overseer's walkthrough entry is GuidedVisit instead of WalkthroughForm only when
 * page_open.visit_guide is 'true'. Overseers only: leadership and every other role keep WalkthroughForm.
 * Returns null while the rules are still loading (the caller waits, so the choice is made once from a real answer), otherwise true/false.
 * A failed or missing rules answer is false, which is today's form.
 */
export const OVERSEER_VISIT_GUIDE_PAGE = "visit_guide";
export function guidedVisitFor({ role, rules, loading = false }) {
  if (loading) return null;
  return isOverseerRole(role) && pageOpen(rules, OVERSEER_VISIT_GUIDE_PAGE);
}

/** Leadership's report section inside Reports: switch on AND leadership AND not the overseer. */
export function canSeeLeadershipReport({ role, access, rules }) {
  return pageOpen(rules, "report") && !!(access && access.is_leadership) && !isOverseerRole(role);
}

/**
 * Existing home-page tabs an Administrator Overseer may open, in ADDITION to the two new ones.
 * This is an ALLOW-LIST: a tab that is not listed here is hidden for her, including any tab added to the care-home page
 * later. Each id was traced for money, pay rates and edit/delete controls (see the notes in the build report; the
 * Overview edit fields are switched to read-only for her in CareHomeDetail).
 *
 * Owner names -> tab ids: Overview=overview, Residents=residents, Schedule=schedule, Daily Operations=daily-ops,
 * Photos & Activities=photos, To-Do=todo, Training=training, Checklist=checklist, Appointments=appointments,
 * Meals=meals, Blank Forms=blank-forms, Reports=reports.
 */
export const OVERSEER_EXISTING_TAB_IDS = [
  "overview", "residents", "schedule", "daily-ops", "photos", "todo", "training", "checklist",
  "appointments", "meals", "blank-forms", "reports",
];

/** Tabs that must NEVER appear for her (pinned by a test, so a hidden id cannot slip into the allow-list). */
export const OVERSEER_HIDDEN_TAB_IDS = [
  "staff", "timecards", "operations", "facility-info", "licensing", "staff-association", "documents",
  "settings", "incidents", "maintenance", "walkthrough",
];

/**
 * Allow-listed tabs that show per-resident data (names, photos, diagnosis, appointments). They are hidden for the overseer
 * while the database setting resident_pages_open is not true (the shipped default), exactly like her resident list and
 * resident pages, and they come back when an administrator turns the setting on. A missing or failed access answer counts as closed.
 */
export const OVERSEER_RESIDENT_DATA_TAB_IDS = ["residents", "appointments"];

/** The legacy tab id that stays for every role except the overseer. */
export const LEGACY_WALKTHROUGH_TAB = "walkthrough";

export const PRACTICE_BANNER_TEXT = "PRACTICE HOME - nothing here is real and nothing is sent to anyone";
export const NOT_ASSIGNED_TEXT = "This home is not assigned to you.";
export const NOT_OPEN_FALLBACK_TEXT = "Your portal is not open yet.";

/** Existing tabs where the overseer sees a read-only copy (no save controls). */
export const OVERSEER_READ_ONLY_TAB_IDS = ["overview"];

/** Links the holding page shows so she can reach her homes (and the Walkthrough draft) before the portal opens. */
export function overseerHomeLinks(access) {
  return (Array.isArray(access?.homes) ? access.homes : [])
    .filter((h) => h && h.facility_id)
    .map((h) => ({
      facility_id: h.facility_id,
      label: `${h.home_number ? `#${h.home_number} ` : ""}${h.name || "Home"}`,
      to: `/care-home?facility_id=${encodeURIComponent(h.facility_id)}`,
    }));
}

/** Who sees the two new tabs (client rule; the RPCs enforce the real one). */
export function canSeeOverseerTabs(access) {
  return !!(access && (access.is_overseer || access.is_leadership || access.is_maintenance_member));
}

export function isOverseerRole(role) {
  return role === OVERSEER_ROLE;
}

/** Ids of the homes the access object lists. */
export function accessHomeIds(access) {
  return Array.isArray(access?.homes) ? access.homes.map((h) => h.facility_id).filter(Boolean) : [];
}

/** "This portal opens on <date>." text for a real home before the portal opens. */
export function portalOpensText(access) {
  return access?.portal_opens_on
    ? `This portal opens on ${access.portal_opens_on}.`
    : "This portal is not open yet.";
}

/** Holding-page sentence for the dashboard (access may be null when the RPC is missing). */
export function holdingMessage(access) {
  return (access && access.holding_message) || NOT_OPEN_FALLBACK_TEXT;
}

/**
 * Decide what the care-home page does for the current person.
 *
 * Only the Administrator Overseer is ever restricted. Every other role gets
 * `{ restricted: false, allowed: true }` and keeps its current page.
 *
 * @param {object} p
 * @param {string|null} p.role               effective functional role
 * @param {object|null} p.access             overseer_portal_my_access() result, or null
 * @param {boolean} [p.accessLoading]
 * @param {string|null} [p.requestedFacilityId]  facility the URL / care-home row points at (null = not known yet)
 * @param {string|null|undefined} [p.resolvedFacilityId]  facility_id of the care-home RECORD the page resolved and will show (undefined = none yet,
 *                                           null = a record with no facility). When given it decides, and it must equal requestedFacilityId.
 * @param {boolean} [p.practice]             ?practice=1
 * @returns {{restricted:boolean, allowed:boolean, loading?:boolean, practice:boolean, reason:string|null}}
 */
export function decideCareHomeAccess({ role, access, accessLoading = false, requestedFacilityId = null, resolvedFacilityId, practice = false }) {
  if (!isOverseerRole(role)) {
    return { restricted: false, allowed: true, practice: false, reason: null };
  }
  if (accessLoading) return { restricted: true, allowed: false, loading: true, practice: !!practice, reason: "loading" };
  if (practice) {
    if (access && access.practice_access) return { restricted: true, allowed: true, practice: true, reason: null };
    return { restricted: true, allowed: false, practice: true, reason: "no_practice_access" };
  }
  if (!access) return { restricted: true, allowed: false, practice: false, reason: "not_available" };
  // resolvedFacilityId: undefined = no care-home record was resolved yet (decide on the request alone);
  // null = a record was resolved and it has no facility (never hers); a uuid = the facility of the record the page will SHOW.
  // The home that is checked must be the home that is shown, so when a record exists its facility decides, and when the request
  // also named a facility (?facility_id=) the two must be the same home.
  const recordResolved = resolvedFacilityId !== undefined;
  const checked = recordResolved ? resolvedFacilityId : requestedFacilityId;
  if (!checked) return { restricted: true, allowed: false, practice: false, reason: "no_home" };
  if (recordResolved && requestedFacilityId && requestedFacilityId !== resolvedFacilityId) {
    return { restricted: true, allowed: false, practice: false, reason: "not_assigned" };
  }
  if (!accessHomeIds(access).includes(checked)) {
    return { restricted: true, allowed: false, practice: false, reason: "not_assigned" };
  }
  return { restricted: true, allowed: true, practice: false, reason: null };
}

/**
 * The ordered tab ids a person sees on the care-home page.
 *
 * @param {string[]} allTabIds  today's tab ids, in order, with the two overseer ids already in place
 * @returns {string[]}
 *
 * - Overseer, practice home: only the two overseer tabs.
 * - Overseer, real home: the fixed allow-list (the legacy walkthrough tab is hidden).
 * - Everyone else: today's tabs, plus the two overseer tabs only when canSeeOverseerTabs(access). The Slice 2 tabs never show for them.
 * - `rules` (optional): the overseer_rules_public() rules; without it, or with a page switch not 'true', no Slice 2 tab appears for anyone.
 */
export function visibleCareHomeTabIds({ role, access, practice = false, allTabIds, rules = null }) {
  const all = Array.isArray(allTabIds) ? allTabIds : [];
  if (isOverseerRole(role)) {
    // Slice 2 tabs: only for the overseer, only when the page switch is 'true'. The page has already refused a home that is not hers
    // (decideCareHomeAccess), so on a real home this list is only reached for one of her own; practice needs practice_access, decided there too.
    const slice2 = OVERSEER_SLICE2_TAB_IDS.filter((id) => pageOpen(rules, OVERSEER_SLICE2_TAB_PAGES[id]));
    if (practice) return all.filter((id) => OVERSEER_TAB_IDS.includes(id) || slice2.includes(id));
    const allow = new Set([...OVERSEER_EXISTING_TAB_IDS, ...OVERSEER_TAB_IDS, ...slice2]);
    if (!access || access.resident_pages_open !== true) {
      for (const id of OVERSEER_RESIDENT_DATA_TAB_IDS) allow.delete(id);
    }
    return all.filter((id) => allow.has(id));
  }
  const showNew = canSeeOverseerTabs(access);
  return all.filter((id) => !OVERSEER_SLICE2_TAB_IDS.includes(id) && (showNew || !OVERSEER_TAB_IDS.includes(id)));
}

/** Maintenance panels (CONTRACT section 8). */
export function canActOnRepairs(access) {
  return !!(access && access.is_maintenance_member);
}
export function canSeeRepairQueue(access) {
  return !!(access && (access.is_maintenance_member || access.is_leadership));
}
export function canSeeMaintenanceSettings(access) {
  return !!(access && access.is_leadership);
}
