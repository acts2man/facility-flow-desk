// Access rules for the My Homes Administrator Overseer portal (shell side).
// Contract: docs/overseer-portal/CONTRACT.md sections 1 and 8.
//
// Everything here is a pure function so it can be tested without a browser. The
// database decides what a person may really do; these helpers only decide what
// the screens show.

export const OVERSEER_ROLE = "home_overseer";

/**
 * The routes an Administrator Overseer may open. permissions.js uses THIS array as ROLE_NAV_ACCESS.home_overseer, so the router
 * guard, the phone tab bar, the phone Today screen and the drawer are all checked against one list (see src/lib/overseerRoutes.js).
 */
// "/scheduling" (Troy 2026-12-03): the existing scheduling board, view only for her (Scheduling.jsx readOnly; it reads the narrow
// view schedule_assignment_overseer, migration 20261204011000).
// "/documents" (owner 2026-12-15): Document Generators, narrowed on that page to a lead's admission packet
// (src/lib/overseerDocuments.js); the database decides generate + open (migration 20261216082000).
// "/team-chat" (2027-01-01): Internal Chat ONLY (src/pages/TeamChat.jsx renders Communications with chatOnly: no shared email inboxes,
// folders, contacts, drafts or compose). /communications itself stays off her list, so she gains no email inbox.
// "/my-calendar" (owner 2026-12-22): her calendar (src/pages/OverseerCalendar.jsx). The page and her phone tab show it only while
// overseer_rule page_open.calendar allows it (calendarOpenFor in src/lib/overseerCalendar.js); the database decides what she reads.
export const OVERSEER_ROUTE_ALLOW_LIST = Object.freeze(["/", "/care-home", "/residents", "/residents/:id", "/residents/:id/face-sheet", "/scheduling", "/documents", "/my-calendar", "/team-chat"]);

/**
 * Pages canAccess() opens to EVERY signed-in role before any role list is read (permissions.js: /team-hub, /support, /tasks,
 * /links). Listed here only so the overseer's phone tabs, Today screen and drawer are all checked through the same helper;
 * a path here grants nothing the router does not already grant (overseerCanOpen also asks canAccess).
 */
export const OVERSEER_ALWAYS_OPEN_PATHS = Object.freeze(["/tasks", "/team-hub", "/support", "/links"]);

/** Tab ids the walkthrough builder's components are mounted under. */
export const OVERSEER_TODAY_TAB = "overseer-today";
export const OVERSEER_WALKTHROUGH_TAB = "overseer-walkthrough";
export const OVERSEER_TAB_IDS = [OVERSEER_TODAY_TAB, OVERSEER_WALKTHROUGH_TAB];

/**
 * Tabs behind a database page switch (overseer_rules_public, key page_open.<page>). Deliberately NOT in OVERSEER_TAB_IDS, so
 * canSeeOverseerTabs() (which also admits leadership and the maintenance group) can never reveal them. Only the overseer sees one,
 * and only while its switch is 'true'. Two today (the weekly MAR check and the scorecards); a later page adds its own line here.
 */
export const OVERSEER_MAR_CHECK_TAB = "overseer-mar-check";
export const OVERSEER_SCORECARD_TAB = "overseer-scorecard";
export const OVERSEER_SWITCHED_TAB_PAGES = Object.freeze({ [OVERSEER_MAR_CHECK_TAB]: "mar_check", [OVERSEER_SCORECARD_TAB]: "scorecard" });
export const OVERSEER_SWITCHED_TAB_IDS = Object.keys(OVERSEER_SWITCHED_TAB_PAGES);

/**
 * The read-only "Scorecards" tab for Team Leads, Home Directors and Executives (a DIFFERENT tab from the overseer's own Scorecard tab, which
 * keeps its id and its gate). It shows one home's three scorecards week by week. Visible only when access.is_leadership is true (the
 * database's overseer__is_leadership(): executive_director, app_manager, home_director, compliance_manager) AND page_open.report is 'true'.
 * Never for the overseer, never for any other role, and deliberately NOT in OVERSEER_SWITCHED_TAB_PAGES, so the overseer's allow-list
 * and her switched-tab rules cannot reach it.
 */
export const LEADERSHIP_SCORECARD_TAB = "leadership-scorecard";
export const LEADERSHIP_SCORECARD_PAGE = "report";

/**
 * "My Reports" (stage 1): the Reports tab of a care home page shows the overseer's own weekly report instead of the old placeholder.
 * Only the overseer, and only while page_open.my_reports is 'true' (the shipped value is "false"). Deliberately NOT in
 * OVERSEER_SWITCHED_TAB_PAGES: it is not a tab of its own, it replaces the body of the existing "reports" tab.
 */
export const MY_REPORTS_PAGE = "my_reports";

/**
 * Is the page switch on? `rules` is the `rules` object of overseer_rules_public(). True only for the boolean true or the string
 * "true" (the shipped value is "false"). A missing rules object, a missing key or any other value is closed. Both the flat key
 * ("page_open.mar_check") and a nested object ({ page_open: { mar_check } }) are read.
 */
export function pageOpen(rules, page) {
  if (!rules || typeof rules !== "object" || !page) return false;
  const flat = rules[`page_open.${page}`];
  const nested = rules.page_open && typeof rules.page_open === "object" ? rules.page_open[page] : undefined;
  const v = flat !== undefined ? flat : nested;
  return v === true || v === "true";
}

/**
 * Existing home-page tabs an Administrator Overseer may open, in ADDITION to the two new ones.
 * This is an ALLOW-LIST: a tab that is not listed here is hidden for her, including any tab added to the care-home page
 * later. Each id was traced for money, pay rates and edit/delete controls (see the notes in the build report; the
 * Overview edit fields are switched to read-only for her in CareHomeDetail).
 *
 * Owner names -> tab ids: Overview=overview, Residents=residents, Schedule=schedule, Daily Operations=daily-ops,
 * Photos & Activities=photos, To-Do=todo, Training=training, Checklist=checklist, Appointments=appointments,
 * Visits=visits (added 2026-12-22: Licensing & Ombudsman Visits, her own homes, add / edit through facility_visit_save()), Meals=meals, Blank Forms=blank-forms, Reports=reports, Maintenance=maintenance (added 2026-12-17: read-only list of her home's repairs, `home_repairs_read()`), Staff=staff (added 2026-12-04: view only, name / role / status / phone / email of the
 * people at her homes; StaffTab draws the read-only list for her and the database returns nothing else, migration 20261204014000).
 */
export const OVERSEER_EXISTING_TAB_IDS = [
  "overview", "residents", "staff", "schedule", "daily-ops", "photos", "todo", "training", "checklist",
  "appointments", "meals", "blank-forms", "reports", "maintenance", "compliance-docs", "home-setup", "visits",
];

/** Tabs that must NEVER appear for her (pinned by a test, so a hidden id cannot slip into the allow-list). */
export const OVERSEER_HIDDEN_TAB_IDS = [
  "timecards", "operations", "facility-info", "licensing", "staff-association", "documents",
  "settings", "incidents", "walkthrough",
];

/**
 * Allow-listed tabs that show per-resident data (names, photos, diagnosis, appointments). They are hidden for the overseer
 * while the database setting resident_pages_open is not true (the shipped default), exactly like her resident list and
 * resident pages, and they come back when an administrator turns the setting on. A missing or failed access answer counts as closed.
 */
export const OVERSEER_RESIDENT_DATA_TAB_IDS = ["residents", "appointments", "compliance-docs"];

/** The legacy tab id that stays for every role except the overseer. */
export const LEGACY_WALKTHROUGH_TAB = "walkthrough";

export const PRACTICE_BANNER_TEXT = "PRACTICE HOME - nothing here is real and nothing is sent to anyone";
export const NOT_ASSIGNED_TEXT = "This home is not assigned to you.";
export const NOT_OPEN_FALLBACK_TEXT = "Your portal is not open yet.";

/** Existing tabs where the overseer sees a read-only copy (no save controls). Empty since 2026-12-16: she edits the Overview. */
export const OVERSEER_READ_ONLY_TAB_IDS = [];

/**
 * Overview fields she sees but cannot change (owner decision 2026-12-16: she edits the contact facts of her home, not its identity).
 * The database allows the same short list (migration 20261216224500): care_home admin_staff / address / notes / region and
 * facility phone / facility_email. Region and the contact boxes are editable; these two are not.
 */
export const OVERSEER_OVERVIEW_LOCKED_FIELDS = ["name", "care_home_license_number"];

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

/** Does this person see My Reports inside the Reports tab? `rules` is the `rules` object of overseer_rules_public(); null keeps it closed. */
export function canSeeMyReports({ role = null, rules = null } = {}) {
  return isOverseerRole(role) && pageOpen(rules, MY_REPORTS_PAGE);
}

/** Does this person get the leadership Scorecards tab? `rules` is the `rules` object of overseer_rules_public(); null keeps it closed. */
export function canSeeLeadershipScorecardTab({ role = null, access = null, rules = null } = {}) {
  return !isOverseerRole(role) && !!access && access.is_leadership === true && pageOpen(rules, LEADERSHIP_SCORECARD_PAGE);
}

/** The care-home page asks for the page switches for the overseer (her own tabs) and for leadership (the Scorecards tab). Nobody else makes the request. */
export function needsOverseerRules({ role = null, access = null } = {}) {
  return isOverseerRole(role) || (!!access && access.is_leadership === true);
}

/**
 * The care-home page's back button. The Administrator Overseer may not open /facilities (it is not on her route list),
 * so hers goes to /care-home ("My Homes"). Every other role keeps exactly what it had.
 * @returns {{to:string, label:string}}
 */
export function careHomeBackLink(role) {
  return isOverseerRole(role)
    ? { to: "/care-home", label: "Back to My Homes" }
    : { to: "/facilities", label: "Back to Facilities" };
}

/** Link from her care-home Schedule tab into the existing scheduling board, opened on that home (view only). */
export function overseerScheduleHref(facilityId) {
  return facilityId ? `/scheduling?home=${encodeURIComponent(facilityId)}` : "/scheduling";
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
 * - Everyone else: today's tabs, plus the two overseer tabs only when canSeeOverseerTabs(access). A switched tab never shows for them.
 * - `rules` (optional, the overseer_rules_public() rules): a switched tab (MAR Check, Scorecard) appears for the overseer only while its page_open
 *   switch is 'true'. Without `rules`, or with the switch not 'true', the list is exactly what it was before.
 * - The leadership "Scorecards" tab (LEADERSHIP_SCORECARD_TAB) appears only for access.is_leadership === true while page_open.report is 'true'.
 */
export function visibleCareHomeTabIds({ role, access, practice = false, allTabIds, rules = null }) {
  const all = Array.isArray(allTabIds) ? allTabIds : [];
  if (isOverseerRole(role)) {
    const switched = OVERSEER_SWITCHED_TAB_IDS.filter((id) => pageOpen(rules, OVERSEER_SWITCHED_TAB_PAGES[id]));
    if (practice) return all.filter((id) => OVERSEER_TAB_IDS.includes(id) || switched.includes(id));
    const allow = new Set([...OVERSEER_EXISTING_TAB_IDS, ...OVERSEER_TAB_IDS, ...switched]);
    if (!access || access.resident_pages_open !== true) {
      for (const id of OVERSEER_RESIDENT_DATA_TAB_IDS) allow.delete(id);
    }
    return all.filter((id) => allow.has(id));
  }
  const showNew = canSeeOverseerTabs(access);
  const showLeadershipScorecards = canSeeLeadershipScorecardTab({ role, access, rules });
  // The office manager gets the Today tab too, but only to reach the Maintenance group (see isMaintenanceGroupOnly).
  const groupOnly = isMaintenanceGroupOnly(role, access);
  return all.filter((id) => !OVERSEER_SWITCHED_TAB_IDS.includes(id)
    && (id !== LEADERSHIP_SCORECARD_TAB || showLeadershipScorecards)
    && (showNew || !OVERSEER_TAB_IDS.includes(id) || (groupOnly && id === OVERSEER_TODAY_TAB)));
}

/**
 * Who may CHANGE the Maintenance group (add a member, make a member the Primary, remove a member).
 * Database twin: maintenance_member_add / _set_primary / _remove allow public.is_role_admin() (a platform admin, or an
 * app_manager) or overseer__role() in ('executive_director', 'office_manager'). overseerMaintenanceGroup.test.js fails if the
 * two lists drift. The screen only decides what to show; the database decides what is allowed.
 */
export const MAINTENANCE_GROUP_EDIT_ROLES = Object.freeze(["executive_director", "office_manager"]);

export function canEditMaintenanceGroup({ platformRole = null, functionalRole = null } = {}) {
  return platformRole === "admin" || functionalRole === "app_manager" || MAINTENANCE_GROUP_EDIT_ROLES.includes(functionalRole);
}

/**
 * The office manager is not in the portal's "leadership" group (that group also opens the walkthrough lists and every home),
 * so for her the Today tab holds ONLY the Maintenance group section. Anyone who already sees the overseer tabs keeps the
 * full Today tab, office manager or not.
 */
export const MAINTENANCE_GROUP_ONLY_ROLES = Object.freeze(["office_manager"]);

export function isMaintenanceGroupOnly(role, access) {
  return MAINTENANCE_GROUP_ONLY_ROLES.includes(role) && !canSeeOverseerTabs(access);
}

/** Maintenance panels (CONTRACT section 8). */
export function canActOnRepairs(access) {
  return !!(access && access.is_maintenance_member);
}
export function canSeeRepairQueue(access) {
  return !!(access && (access.is_maintenance_member || access.is_leadership));
}
// Leadership sees the Maintenance group list; so does the office manager (second argument, her role). One argument = unchanged.
export function canSeeMaintenanceSettings(access, role = null) {
  return !!(access && (access.is_leadership || MAINTENANCE_GROUP_ONLY_ROLES.includes(role)));
}
