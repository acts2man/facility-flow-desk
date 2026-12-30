// ─────────────────────────────────────────────────────────────────────────────
// Care Home Reports (/care-home-reports) — the report list.
//
// ONE list, ONE entry per report. To add a report, add an entry to
// CARE_HOME_REPORT_TYPES below and nothing else (docs/CARE_HOME_REPORTS.md):
//
//   { id, label, group, roles, load }
//     id     the ?report= value and the key of the report's data
//     label  what the Report Type dropdown shows
//     group  the dropdown heading; the picker prints one heading per distinct group
//     roles  the PRIMARY functional roles that may open this report. This is the
//            report's own gate, not the page's: additional_roles, tab_access and
//            platform "admin" never widen it. A report backed by a database function
//            lists exactly the roles that function allows (a test reads the SQL).
//     load   () => import("...") of the report's screen (default export). It is a
//            dynamic import on purpose: this file is imported by permissions.js
//            (the route and the sidebar item are decided from `roles`), so it must
//            not statically import any screen, and it makes the report a separate
//            chunk that only loads when somebody opens it.
//
// This file imports NOTHING. permissions.js imports it; if it ever imported
// permissions.js back there would be a cycle (scripts/lint-import-cycles.mjs).
// The page-level rule falls out of the list: the page and its sidebar item are
// open to a seat exactly when at least one report's `roles` lists that seat.
// ─────────────────────────────────────────────────────────────────────────────

export const CARE_HOME_REPORTS_PATH = "/care-home-reports";

export const CARE_HOME_REPORT_TYPES = [
  {
    id: "overseer_accountability",
    label: "Overseer accountability",
    group: "Overseer Accountability",
    // Same list as public.can_view_overseer_accountability() (its /* exec_roles */ array).
    roles: ["executive_director", "app_manager"],
    load: () => import("@/components/careHomeReports/OverseerAccountabilityReport"),
  },
  {
    id: "lic501_missing",
    label: "Staff missing a LIC 501",
    group: "Staff Records",
    // Same seats as public.staff_lic501_report() for executives (is_exec(): executive_director, app_manager).
    roles: ["executive_director", "app_manager"],
    load: () => import("@/components/careHomeReports/Lic501Report"),
  },
  {
    id: "walkthrough_timing",
    label: "Walkthrough timing",
    group: "Overseer Accountability",
    // Same list as public.can_view_walkthrough_timing() (its /* timing_roles */ array) and WALKTHROUGH_TIMING_ROLES.
    roles: ["executive_director", "app_manager", "home_director", "compliance_manager"],
    load: () => import("@/components/careHomeReports/WalkthroughTimingReport"),
  },
  {
    id: "sba_missing",
    label: "Residents missing an SBA",
    group: "Resident Records",
    // Same list as public.can_view_sba_report() (its /* sba_report_roles */ array). The report shows billing rates.
    roles: ["resident_services_coordinator", "accounting_manager", "executive_director", "app_manager", "office_manager"],
    load: () => import("@/components/careHomeReports/SbaMissingReport"),
  },
];

/** Whether this PRIMARY functional role may open the report `entry`. */
export function canRunCareHomeReportEntry(entry, functionalRole) {
  return !!functionalRole && (entry?.roles || []).includes(functionalRole);
}

/** Whether this seat may open at least one report, which is what opens the page and shows the menu item. */
export function canOpenAnyCareHomeReport(functionalRole) {
  return CARE_HOME_REPORT_TYPES.some((r) => canRunCareHomeReportEntry(r, functionalRole));
}

/** Reports this seat may open, in picker order. `auth` is { functionalRole }. */
export function allowedCareHomeReports(auth) {
  return CARE_HOME_REPORT_TYPES.filter((r) => canRunCareHomeReportEntry(r, auth?.functionalRole));
}

/** The report to show: the ?report= value when allowed, else the first allowed one, else null. */
export function resolveCareHomeReport(requested, auth) {
  const allowed = allowedCareHomeReports(auth);
  return (allowed.find((r) => r.id === requested) || allowed[0] || null)?.id ?? null;
}

/** The roles of one report, or [] (permissions.js builds the per-report role sets from this). */
export function careHomeReportRoles(id) {
  return [...(CARE_HOME_REPORT_TYPES.find((r) => r.id === id)?.roles || [])];
}
