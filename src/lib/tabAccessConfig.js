// Available tabs that can be granted granular access
export const AVAILABLE_TABS = [
  "Workforce",
  "Billing",
  // Bank Activity + Setup were previously ungrantable (they had route entries in
  // permissions.TAB_ACCESS_PATHS but no AVAILABLE_TABS entry, so the grant UI
  // never surfaced them). Exposed here so they can be granted DELIBERATELY, the
  // same way every other finance group is — nav visibility is default-deny, so
  // adding them here does NOT grant anyone access; it only makes a grant possible.
  "Bank Activity",
  "Setup",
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
  "Bank Activity": "Bank import, expense coding, deposit matching, reconciliation, journal entries",
  "Setup": "Bank accounts, card holders, expense categories, vendors",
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

// ── Granular child access (Facilities, Workforce, Bank Activity, Setup) ──────
// Groups listed here support per-child grants; all other groups remain
// all-or-nothing. The union of a group's child `paths` MUST equal that group's
// TAB_ACCESS_PATHS entry in permissions.js — and to guarantee they can't drift,
// permissions.js DERIVES the group's path list from this registry (via the
// flattened child paths) for every group listed here. `paths` may include
// :param route patterns (e.g. "/staff/:id").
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
    { key: "training",              label: "Training",              paths: ["/training-dashboard"] },
    { key: "attendance-exceptions", label: "Attendance Exceptions", paths: ["/attendance-exceptions"] },
    { key: "attendance-alerts",     label: "Attendance Alerts",     paths: ["/attendance-alerts"] },
    { key: "staff-data-health",     label: "Staff Data Health",     paths: ["/staff-data-health"] },
    // NOTE: Payroll Dashboard, Disbursement Export, Payout Preview, and
    // Contractors are NO LONGER Workforce children. They live in the Payroll
    // section, gated STRICTLY by the pay-rate tier (canViewPayRates / PAYROLL_PATHS
    // in permissions.js). A Workforce tab grant must NOT open them — pay data is
    // role-locked, not obtainable via a Workforce grant.
  ],
  // The child `paths` unions below reproduce EXACTLY the former hardcoded
  // TAB_ACCESS_PATHS["Bank Activity"] / ["Setup"] lists (now derived from here),
  // so exposing these groups as grantable changes no route access — only who can
  // be granted them, and how granularly. Two Bank Activity routes have no nav
  // item of their own (/finance-reconciliation, /finance/recurring); they are
  // folded into the reconciliation and journal-entries children respectively so
  // the union stays complete.
  "Bank Activity": [
    { key: "overview",               label: "Overview",               paths: ["/bank-activity"] },
    { key: "bank-import",            label: "Import Bank CSV",        paths: ["/bank-import"] },
    { key: "expense-coding",         label: "Expense Coding",         paths: ["/expense-coding"] },
    { key: "deposit-matching",       label: "Deposit Matching",       paths: ["/deposit-matching"] },
    { key: "receipts-review",        label: "Receipts Review",        paths: ["/receipts-review"] },
    { key: "reconciliation",         label: "Reconciliation",         paths: ["/transaction-reconciliation", "/finance-reconciliation"] },
    { key: "check-register",         label: "Check Register",         paths: ["/check-register"] },
    { key: "payee-matching",         label: "Payee Matching",         paths: ["/payee-matching"] },
    { key: "intercompany-transfers", label: "Intercompany Transfers", paths: ["/intercompany-transfers"] },
    { key: "coded-transactions",     label: "Coded Transactions",     paths: ["/coded-transactions"] },
    { key: "journal-entries",        label: "Journal Entries",        paths: ["/finance-gl", "/finance/recurring"] },
  ],
  Setup: [
    { key: "bank-accounts",      label: "Bank Accounts",      paths: ["/bank-accounts"] },
    { key: "bank-connections",   label: "Bank Connections",   paths: ["/bank-connections"] },
    { key: "cardholders",        label: "Card Holders",       paths: ["/cardholders"] },
    { key: "expense-categories", label: "Expense Categories", paths: ["/expense-categories"] },
    { key: "vendor-rules",       label: "Vendor Rules",       paths: ["/vendor-rules"] },
    { key: "vendors",            label: "Vendors",            paths: ["/vendors"] },
    { key: "bulk-vendor-setup",  label: "Bulk Vendor Setup",  paths: ["/bulk-vendor-setup"] },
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