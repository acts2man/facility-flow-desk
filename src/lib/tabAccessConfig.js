// Available tabs that can be granted granular access
export const AVAILABLE_TABS = [
  "Workforce",
  "Billing",
  "Finance",
  "Compliance",
  "Communications",
  "Reports",
  "Documents",
  "Placement",
  "Residents",
  "Facilities",
  "System",
  "System Settings",
];

export const TAB_DESCRIPTIONS = {
  "Workforce": "Staff directory, scheduling, time tracking, payroll",
  "Billing": "Billing profiles, invoices, transactions, rates",
  "Finance": "Bank accounts, reconciliation, GL coding, reports",
  "Compliance": "LIC-602, wrap packets, assessments, documentation",
  "Communications": "Conversations, contacts, IVR, call recordings",
  "Reports": "Report center, analytics, dashboards",
  "Documents": "Document generators, templates",
  "Placement": "Pipeline, leads, pending activations, backfill",
  "Residents": "Resident directory, assignments, transfers, profiles",
  "Facilities": "Care homes, bed lease, partner facilities",
  "System": "Data audit, imports, migrations, IVR setup",
  "System Settings": "Users, roles, integrations, settings",
};

// ── Granular child access (Facilities & Workforce only) ──────────────────────
// Groups listed here support per-child grants; all other groups remain
// all-or-nothing. The union of a group's child `paths` MUST equal that group's
// TAB_ACCESS_PATHS entry in permissions.js — and to guarantee they can't drift,
// permissions.js DERIVES the group's path list from this registry (via the
// flattened child paths) for these two groups. `paths` may include :param route
// patterns (e.g. "/staff/:id").
//
// TOKEN MODEL (stored in user_profile.tab_access, JSONB array of strings):
//   • A bare group string ("Facilities" / "Workforce") = ALL children of the
//     group, including children added here later (keeps existing users working).
//   • A child grant is "Group:child-key" (colon delimiter), e.g.
//     "Facilities:bed-lease", "Workforce:scheduling".
//   • If the bare group string is present, child tokens for that group are
//     ignored (bare = full). When every child is selected the helpers collapse
//     back to the bare group; a subset stores only the child tokens.
export const TAB_CHILDREN = {
  Facilities: [
    { key: "care-homes",         label: "Care Homes",         paths: ["/facilities", "/facilities/:id", "/care-home", "/rooms/:id"] },
    { key: "bed-lease",          label: "Bed Lease",          paths: ["/bed-lease", "/bed-lease/payouts"] },
    { key: "partner-facilities", label: "Partner Facilities", paths: ["/partner-facilities"] },
  ],
  Workforce: [
    { key: "staff-directory",       label: "Staff Directory",       paths: ["/staff", "/staff/:id", "/staff-import"] },
    { key: "scheduling",            label: "Scheduling",            paths: ["/scheduling"] },
    { key: "time-clock",            label: "Time Clock",            paths: ["/timelogs"] },
    { key: "timesheets",            label: "Timesheets",            paths: ["/timesheets"] },
    { key: "timecard-approval",     label: "Timecard Approval",     paths: ["/timecard-approval"] },
    { key: "pto",                   label: "PTO",                   paths: ["/time-off"] },
    { key: "pto-balances",          label: "PTO Balances",          paths: ["/pto-balances"] },
    { key: "contractors",           label: "Contractors",           paths: ["/contractor-portal"] },
    { key: "training",              label: "Training",              paths: ["/training-dashboard"] },
    { key: "attendance-exceptions", label: "Attendance Exceptions", paths: ["/attendance-exceptions"] },
    // Payroll Dashboard + Disbursement Export are ALSO role-locked via
    // PAYROLL_PATHS / canAccessPayroll in permissions.js. Listing them here makes
    // a tab grant ADDITIONALLY open them (the payroll deny-guard now yields to a
    // covering tab grant) without removing the existing role-tier access.
    { key: "payroll-dashboard",     label: "Payroll Dashboard",     paths: ["/payroll-dashboard"] },
    { key: "disbursement-export",   label: "Disbursement Export",   paths: ["/contractor-disbursement-export"] },
  ],
};

/** Canonical child-grant token for a (group, childKey). */
export function childToken(group, key) {
  return `${group}:${key}`;
}

/** Child definitions for a group ([] if the group has no granular children). */
export function getChildren(group) {
  return TAB_CHILDREN[group] || [];
}

/** True when a stored route pattern (may contain :params) matches a concrete path. */
export function routePatternMatches(pattern, path) {
  if (pattern === path) return true;
  const rx = new RegExp(`^${pattern.replace(/:[^/]+/g, "[^/]+")}$`);
  return rx.test(path);
}

/** The child key of `group` that owns `path`, or null if none does. */
export function findChildKeyForPath(group, path) {
  const child = getChildren(group).find(c => c.paths.some(p => routePatternMatches(p, path)));
  return child ? child.key : null;
}

/** True when the bare group string is present (= full access to all children). */
export function isGroupFullyGranted(tabAccess, group) {
  return Array.isArray(tabAccess) && tabAccess.includes(group);
}

/**
 * The child keys currently granted for `group`:
 *   • bare group present  => every child key
 *   • otherwise           => keys whose "Group:key" token is present
 */
export function getGrantedChildKeys(tabAccess, group) {
  const children = getChildren(group);
  if (isGroupFullyGranted(tabAccess, group)) return children.map(c => c.key);
  if (!Array.isArray(tabAccess)) return [];
  return children.filter(c => tabAccess.includes(childToken(group, c.key))).map(c => c.key);
}

/**
 * Returns a NEW tab_access array with `group`'s grant set to exactly `childKeys`.
 * Every prior token for this group (bare group + all child tokens) is stripped
 * first; tokens for other groups are preserved untouched. Then:
 *   • no children selected      => nothing added (group removed)
 *   • every child selected      => add the bare group (collapse to full)
 *   • a non-empty subset        => add only those child tokens
 */
export function setGroupGrant(tabAccess, group, childKeys) {
  const children = getChildren(group);
  const groupTokens = new Set([group, ...children.map(c => childToken(group, c.key))]);
  const base = (Array.isArray(tabAccess) ? tabAccess : []).filter(t => !groupTokens.has(t));
  const selected = children.filter(c => childKeys.includes(c.key));
  if (selected.length === 0) return base;
  if (selected.length === children.length) return [...base, group];
  return [...base, ...selected.map(c => childToken(group, c.key))];
}