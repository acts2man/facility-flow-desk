/**
 * AUTHORITATIVE Role-Based Access Control
 * Single source of truth for all role permissions and nav access.
 *
 * Full-access roles (null = unrestricted):
 *   executive_director, compliance_manager, app_manager
 *
 * Facility-scoped roles (must have UserFacilityAccess entries):
 *   caregiver, home_admin, home_director
 *
 * Domain-scoped roles (all facilities, limited domain):
 *   accounting_manager, placement_agent
 */

import { TAB_CHILDREN, canonicalChildKey } from "@/lib/tabAccessConfig";
import { NAMED_APPROVER_ROLES } from "@/lib/taskApprovals";
import { OVERSEER_ROUTE_ALLOW_LIST } from "@/lib/overseerAccess";
import { CARE_HOME_REPORTS_PATH, careHomeReportRoles, canOpenAnyCareHomeReport } from "@/lib/careHomeReports";
import { CALENDAR_PATH, canViewOverseerCalendar } from "@/lib/overseerCalendar";
import { isWalkthroughItemTask, canCancelWalkthroughTask } from "@/lib/walkthroughTaskCancel";
import { heldInFull, getDualRoles } from "@/lib/dualRoles";

// Flatten a granular group's child paths into the single path list used by
// TAB_ACCESS_PATHS. Deriving the Facilities/Workforce entries from TAB_CHILDREN
// (rather than re-listing them here) guarantees the two files can never drift.
function flattenChildPaths(group) {
  return (TAB_CHILDREN[group] || []).flatMap(c => c.paths);
}

// ── Role permissions (what each role CAN DO) ─────────────────────────────────
export const ROLE_PERMISSIONS = {
  // Administrator Overseer: the same transportation permission the staff PCP & Transportation tab uses (Troy 2026-12-04).
  // The database limits it to residents in her own homes (overseer_can_access_resident); nothing else is granted here.
  home_overseer: ["manage_transportation"],
  caregiver: [
    "clock_in_out",
    "view_own_timesheet",
    "view_assigned_care_home",
    "view_residents_basic",
    "upload_activity_photos",
    "report_unavailability",
  ],
  home_admin: [
    // inherits caregiver
    "clock_in_out",
    "view_own_timesheet",
    "view_assigned_care_home",
    "view_residents_basic",
    "upload_activity_photos",
    "report_unavailability",
    // home_admin specific
    "approve_timesheet_edits",
    "manage_staff_schedules",
    "verify_compliance_tasks",
    "view_staff",
    "view_documents",
  ],
  home_director: [
    // inherits home_admin (all of the above)
    "clock_in_out",
    "view_own_timesheet",
    "view_assigned_care_home",
    "view_residents_basic",
    "upload_activity_photos",
    "report_unavailability",
    "approve_timesheet_edits",
    "manage_staff_schedules",
    "verify_compliance_tasks",
    "view_staff",
    "view_documents",
    // home_director specific
    "override_compliance",
    "publish_schedules",
    "escalate_incidents",
    "view_reports",
    "view_transfers",
    "view_occupancy",
    "view_compliance_reports",
  ],
  executive_director: [
    "full_system_access",
    "view_all_residents",
    "view_all_compliance",
    "view_executive_reports",
  ],
  office_manager: [
    "full_system_access",
    "view_all_residents",
    "view_all_compliance",
    "view_executive_reports",
  ],
  compliance_manager: [
    "full_system_access",
    "view_all_residents",
    "view_all_compliance",
    "view_executive_reports",
    // NOTE: compliance_manager does NOT have payroll access
  ],
  accounting_manager: [
    "view_accounting",
    "view_resident_billing",
    "manage_invoices",
    "manage_payments",
    "view_collections",
    "manage_gl",
    "view_residents_full",
    "view_wrappacket_status",
    "view_pending_activations",
    "manage_insurance",
    "manage_transportation",
  ],

  resident_services_coordinator: [
    // Full billing (same as accounting_manager)
    "view_accounting",
    "view_resident_billing",
    "manage_invoices",
    "manage_payments",
    "view_collections",
    "manage_gl",
    "manage_insurance",
    "manage_transportation",
    // RSC-specific
    "view_residents_full",
    "edit_residents",
    "view_pending_activations",
    "manage_pending_activations",
    "view_wrappacket",
    "upload_wrappacket",
    "complete_activation_wizard",
    "view_all_care_homes",
    "verify_compliance_tasks",
    "manage_resident_documents",
    "receive_activation_alerts",
  ],
  placement_agent: [
    "view_leads",
    "manage_leads",
    "view_assessments",
    "create_assessments",
    "view_care_homes_basic",
    "view_pipeline",
    "view_residents_basic",
  ],
  app_manager: [
    "full_system_access",
    "manage_users",
    "configure_system_settings",
  ],
  it_department: [
    "full_system_access",
    "manage_users",
    "configure_system_settings",
  ],
};

export function hasPermission(functionalRole, platformRole, permission, additionalRoles = []) {
  if (functionalRole === "app_manager" || functionalRole === "it_department") return true;
  if (functionalRole === "executive_director" || functionalRole === "office_manager" || functionalRole === "compliance_manager") return true;
  if (!functionalRole && platformRole === "admin") return true;
  const allRoles = [functionalRole, ...additionalRoles].filter(Boolean);
  return allRoles.some(role => (ROLE_PERMISSIONS[role] || []).includes(permission));
}

export function canAccessPath(functionalRole, platformRole, path, additionalRoles = []) {
  return canAccess(functionalRole, platformRole, path, additionalRoles);
}

// ── Navigation access per role ────────────────────────────────────────────────
// NOTE: "/residents/:id" on the four home-level seats opens the ROUTE only; ResidentDetail then shows the limited care view
// (src/lib/limitedResidentView.js) and refuses residents outside the person's own homes.
export const ROLE_NAV_ACCESS = {
  caregiver: ["/", "/residents/:id"],
  care_home_staff: ["/", "/residents/:id"],
  care_home_admin: ["/", "/residents/:id"],
  // care_home_director is normalized to home_director at auth time
  // (AuthContext LEGACY_ROLE_ALIASES), so the effective role that reaches
  // canAccess is always home_director. This entry is a defensive fallback for
  // any un-normalized value; kept in sync with home_director below.
  care_home_director: ["/", "/training-dashboard", "/attendance-alerts", "/staff-data-health", "/timecard-approval", "/reports/birthdays", "/documents"],

  // /attendance-alerts is the home-scoped attendance surface for this seat (the
  // Home Admin dashboard links to it). It is operational, never pay data.
  home_admin: ["/", "/attendance-alerts", "/residents/:id"],
  // Administrator Overseer (My Homes overseer portal): the dashboard and the care-home page only.
  // The tabs inside a home are narrowed in CareHomeDetail (src/lib/overseerAccess.js); the database
  // enforces what she may really read or write.
  // Resident pages (CONTRACT_RESIDENT.md): the list, one profile and its face sheet. ResidentDetail / Residents /
  // ResidentFaceSheet narrow every one of them to her own homes (src/lib/overseerResident.js).
  // The list itself lives in overseerAccess.js (OVERSEER_ROUTE_ALLOW_LIST) so the phone tab bar and Today screen are checked
  // against the same array. Copied, so nothing that holds ROLE_NAV_ACCESS can change the shared list.
  home_overseer: [...OVERSEER_ROUTE_ALLOW_LIST],
  // Home Directors manage their own staff's training. Training is a Workforce
  // page (compliance/training hours), gated by the standard route ACL — NOT
  // pay data (canViewPayRates is unchanged; no payroll access granted).
  // /attendance-alerts surfaces the workforce attendance alerts assigned to
  // home_director (no-show / absent / late), scoped to their own homes. This is
  // operational (not pay) data, so it is intentionally NOT payroll-gated.
  // /staff-data-health surfaces contact/pay-SETUP completeness (Set/MISSING
  // only — never a pay amount, so it is safe for this non-pay-rate role).
  // /timecard-approval is the pending-timecard queue, SCOPED to this seat's own
  // homes and stripped of every pay figure — approving a card asks "did this
  // person work this shift?", which is exactly this seat's knowledge, and needs
  // no rate. See lib/timecardApprovalAccess.js. canViewPayRates is UNCHANGED:
  // home_director still cannot reach /payroll-dashboard, /payout-preview,
  // /contractor-disbursement-export or /contractors (PAYROLL_PATHS below).
  // /reports/birthdays: Weekly Birthday Report (owner decision 2026-10-16); the
  // route itself is decided by canViewBirthdayReport in canAccess — this entry
  // only lets the sidebar show it.
  // /documents: Document Generators, so a Home Director can make a lead's admission packet (owner 2026-12-15;
  // can_generate_lead_packet() already lets her generate it).
  home_director: ["/", "/training-dashboard", "/attendance-alerts", "/staff-data-health", "/timecard-approval", "/reports/birthdays", "/documents"],

  // Full access — null means unrestricted
  executive_director: null,
  office_manager: null,
  // compliance_manager has full nav EXCEPT payroll pages
  compliance_manager: null,
  app_manager: null,
  // it_department is NOT full-access: it is restricted to the Security +
  // Communications pages (the two groups in its sidebar — see navConfig.js
  // buildNavGroups). SECURITY_PATHS / canAccessSecurity only GATE these paths,
  // they don't GRANT, so every IT-visible path must be listed explicitly here.
  it_department: [
    "/",
    "/security-dashboard", "/security-incidents", "/security-alerts",
    "/access-reviews", "/hipaa", "/audit-log",
    "/AccountingAuditLog", "/AdminUsers", "/system-health", "/data-audit", "/AdminSettings",
    "/communications", "/team-chat", "/ivr-system", "/call-recordings",
  ],

  accounting_manager: [
    "/",
    "/alerts",
    "/residents",
    "/residents/:id",
    "/residents/:id/face-sheet",
    "/residents-on-hold",
    "/billing-profiles",
    "/billing-profile-audit",
    "/billing-hierarchy-audit",
    "/billing-contacts",
    "/rates-and-fees",
    "/payer-aliases",
    "/settings/billing-flags",
    "/settings/income-pathways",
    // Read-only for this seat — see canWriteCollectionsCadence (exec / app
    // manager write; accounting_manager reads).
    "/settings/collections-cadence",
    "/invoice-automation",
    "/transactions",
    "/bank-activity",
    "/transaction-reconciliation",
    "/expense-coding",
    "/coded-transactions",
    "/deposit-matching",
    "/checks-not-in-bank",
    "/expense-categories",
    "/vendor-rules",
    "/check-register",
    "/intercompany-transfers",
    "/payee-matching",
    "/vendors",
    "/bulk-vendor-setup",
    "/finance/recurring",
    "/finance-revenue",
    "/finance-collections",
    "/finance-reports",
    "/mastercare-outstanding",
    "/reports/pni-outstanding",
    "/custom-rates",
    "/intercompany-transfers-report",
    "/finance-export",
    "/finance-dashboard",
    "/finance-alerts",
    "/bank-import",
    "/profitability",
    "/bank-accounts",
    "/bank-connections",
    "/cardholders",
    "/card-checkout",
    "/receipts-review",
    "/daily-operations",
    "/reports",
    "/reports/birthdays", // Weekly Birthday Report (route decided by canViewBirthdayReport)
    "/collector-performance",
    "/collector-report",
    "/executive-overview",
    "/billing-entity-audit",
    "/billing-portal-queue",
    "/manual-delivery-queue",
    "/intake-queue/billing",
    "/test-billing-run",
    "/LLCList",
    "/llc-directory",
    "/facility-directory",
    "/documents",
    "/pending-activations",
    "/communications",
    "/team-chat",
    "/pcp-override-report",
    "/crm-documentation",
    // Facilities group (mirrors TAB_CHILDREN.Facilities in tabAccessConfig.js)
    "/facilities",
    "/facilities/:id",
    "/care-home",
    "/rooms/:id",
    "/bed-lease",
    "/bed-lease/payouts",
    // The per-home drill-down behind both Bed Lease pages. Without it the
    // Facilities grant stopped at the list view and "View Detail" / a payout
    // home row landed on Access Denied.
    "/bed-lease-detail",
    "/partner-facilities",
  ],

  resident_services_coordinator: [
    "/",
    "/alerts",
    // Placement (all)
    "/pipeline",
    "/pending-activations",
    "/intake-queue/compliance",
    "/activation/:residentId",
    "/occupancy",
    "/vacancy-tracker",
    "/facility-matching",
    "/backfill",
    "/backfill/:id",
    "/leads/:id",
    // Residents (all)
    "/residents",
    "/residents/:id",
    "/residents/:id/face-sheet",
    "/residents-on-hold",
    "/assignments",
    "/roster",
    "/transfers",
    // Billing & Finance
    "/billing-profiles",
    "/billing-profile-audit",
    "/billing-hierarchy-audit",
    "/billing-contacts",
    "/billing-entity-audit",
    "/billing-portal-queue",
    "/manual-delivery-queue",
    "/rates-and-fees",
    "/payer-aliases",
    "/settings/billing-flags",
    "/settings/income-pathways",
    "/invoice-automation",
    "/transactions",
    "/transaction-reconciliation",
    "/expense-coding",
    "/coded-transactions",
    "/expense-categories",
    "/vendor-rules",
    "/check-register",
    "/intercompany-transfers",
    "/payee-matching",
    "/vendors",
    "/bulk-vendor-setup",
    "/finance/recurring",
    "/finance-revenue",
    "/finance-collections",
    "/finance-reports",
    "/mastercare-outstanding",
    "/reports/pni-outstanding",
    "/custom-rates",
    "/intercompany-transfers-report",
    "/finance-export",
    "/finance-dashboard",
    "/finance-alerts",
    "/bank-import",
    "/profitability",
    "/bank-accounts",
    "/bank-connections",
    "/bank-activity",
    "/deposit-matching",
    "/checks-not-in-bank",
    "/daily-operations",
    "/reports",
    "/reports/birthdays", // Weekly Birthday Report (route decided by canViewBirthdayReport)
    "/collector-performance",
    "/collector-report",
    "/executive-overview",
    "/pcp-override-report",
    "/LLCList",
    "/llc-directory",
    "/facility-directory",
    "/documents",
    // Facilities group (mirrors TAB_CHILDREN.Facilities in tabAccessConfig.js)
    "/care-home",
    "/facilities",
    "/facilities/:id",
    "/rooms/:id",
    "/bed-lease",
    "/bed-lease/payouts",
    // The per-home drill-down behind both Bed Lease pages. Without it the
    // Facilities grant stopped at the list view and "View Detail" / a payout
    // home row landed on Access Denied.
    "/bed-lease-detail",
    "/partner-facilities",
    // Communications
    "/communications",
    "/team-chat",
    "/crm-documentation",
  ],

  placement_agent: [
    "/",
    "/pipeline",
    "/leads/:id",
    // Owner decision 2026-12-28: placement agents convert a placed lead and finish the activation wizard.
    "/activation/:residentId",
    "/pending-activations",
    "/residents",
    "/residents/:id",
    "/residents/:id/face-sheet",
    "/roster",
    "/assignments",
    "/residents-on-hold",
    "/occupancy",
    "/vacancy-tracker",
    "/facility-matching",
    "/backfill",
    "/backfill/:id",
    "/facilities",
    "/facilities/:id",
    "/care-home",
    "/rooms/:id",
    "/documents",
    "/agent-metrics",
    "/communications",
    "/team-chat",
  ],
};

// System Settings paths — restricted to app_manager / it_department only
const SYSTEM_SETTINGS_PATHS = new Set([
  "/AdminUsers",
  "/user-management",
  "/RolesPermissions",
  "/AdminSettings",
  "/WorkflowBuilder",
  "/AccountingIntegrations",
  "/AccountingAuditLog",
  "/SLAManagement",
  "/DunningTemplates",
  "/PendingApprovals",
  "/AdminToggle",
  "/DisclaimerSettings",
  "/automations",
  "/admin/impersonation-audit",
]);

// Paths that are restricted to the pay-rate tier (see canViewPayRates).
// Covers the whole Payroll sidebar section: the two original disbursement pages
// plus the Payout Preview (moved off Scheduling) and the Contractors view
// (filtered vendor list that surfaces contractor pay).
const PAYROLL_PATHS = new Set([
  "/payroll-dashboard",
  // Payments records contractor money and voids it: the ledger row, the
  // check-register row, the timecard settlement, the adjustment applied flags
  // and the loan installment. Same pay-rate tier as the rest of the group, and
  // can_run_payout() re-checks it in Postgres so the RPCs are not reachable by
  // a typed URL. It sits in the Workforce nav group but is gated here.
  "/payments",
  "/contractor-disbursement-export",
  "/payout-preview",
  // Payout Runs records the actual contractor payments (method, date,
  // reference), settles timecards against them, and writes the check-register
  // and 1099-ledger rows behind them. Same pay-rate tier, and can_run_payout()
  // re-checks it in Postgres so the RPCs are not reachable by a typed URL.
  "/payout-runs",
  // Loans records repayable worker advances and takes the repayment off a
  // contractor's payout. Same pay-rate tier as the rest of the group, and every
  // write goes through a staff_loan_* RPC that re-checks finance access in
  // Postgres, so the operations are not reachable by a typed URL either.
  "/loans",
  "/contractors",
  // Year-end payout summary: per-person totals across the disbursement ledger
  // and the cash allocations. Same pay-rate tier as the rest of this group.
  "/payout-summary",
  // Year-end 1099 report: per-payee totals from the 1099 ledger and the
  // contractor check register, with W-9 status. Same pay-rate tier.
  "/form-1099-report",
  "/form-1099-filing",
  // Transportation driver payouts: records payments to drivers (check
  // register + 1099 ledger). Same pay-rate tier; record_transport_payout()
  // re-checks can_run_payout() in Postgres.
  "/transportation-payouts",
  // Placement payouts (Phase A): what is owed per placement (Mike Her / Jose
  // Aranda, outside companies, placement fees). Records NO payment. Same
  // pay-rate tier; every placement_* function re-checks can_run_payout().
  "/placement-payouts",
  "/maintenance-payouts",
  // 1099 payout statements: per-person, per-company statement PDFs from the
  // 1099 ledger. Same pay-rate tier, no wider.
  "/payout-statements",
]);

// Bank import is a finance-data operation. Tighter than /expense-coding:
// excludes compliance_manager (audit-only) and it_department (fixes the tool,
// doesn't operate it). Documented in PR #31 follow-up.
const BANK_IMPORT_PATHS = new Set([
  "/bank-import",
]);
const BANK_IMPORT_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
  "accounting_manager",
  "resident_services_coordinator",
]);
function canAccessBankImport(functionalRole) {
  return BANK_IMPORT_ROLES.has(functionalRole);
}

// Tab access path mappings — which routes are unlocked by each tab grant
// Page key (payout_page_grant.page) -> route. Keep in step with the CHECK in
// migration 20261231135500_payout_page_grants.sql (payoutPageGrants.test.js).
export const PAYOUT_PAGE_PATHS = {
  transportation: "/transportation-payouts",
  placement: "/placement-payouts",
  maintenance: "/maintenance-payouts",
};
export const payoutPageToken = (page) => `payout-page:${page}`;
const PAYOUT_PAGE_TAB_TOKENS = Object.fromEntries(
  Object.entries(PAYOUT_PAGE_PATHS).map(([page, path]) => [payoutPageToken(page), [path]]),
);
// Full Payroll for one named login (public.payroll_full_grant, migration 20270103010000): my_payout_pages() returns
// 'payroll' for it, which opens every PAYROLL_PATHS page. ACH Setups is not in PAYROLL_PATHS and stays closed.
export const FULL_PAYROLL_GRANT_TOKEN = payoutPageToken("payroll");
/** True when the caller's tab tokens carry the database's full-Payroll grant. */
export function hasFullPayrollGrant(tabAccess) {
  return Array.isArray(tabAccess) && tabAccess.includes(FULL_PAYROLL_GRANT_TOKEN);
}
/** True when the caller's tab tokens include a database payout-page grant for this path. */
export function hasPayoutPageGrant(tabAccess, path) {
  if (!Array.isArray(tabAccess)) return false;
  if (hasFullPayrollGrant(tabAccess) && PAYROLL_PATHS.has(path)) return true;
  return Object.entries(PAYOUT_PAGE_PATHS).some(([page, p]) => p === path && tabAccess.includes(payoutPageToken(page)));
}

const TAB_ACCESS_PATHS = {
  // Side payout pages granted to a named login (public.payout_page_grant, read
  // through my_payout_pages()). AuthContext adds these tokens from the database
  // answer only; they are not offered on Admin Users, and every function behind
  // the pages checks can_use_payout_page() itself.
  ...PAYOUT_PAGE_TAB_TOKENS,
  [FULL_PAYROLL_GRANT_TOKEN]: [...PAYROLL_PATHS],
  // Derived from TAB_CHILDREN (union of child paths) so the granular child
  // registry and the route gate cannot drift. Same paths as before, sourced
  // from one place.
  "Workforce": flattenChildPaths("Workforce"),
  // Phase 1A nav restructure: the old "Finance" tab group was dismantled into
  // Bank Activity + Setup, with some pages pulled into Billing / Reports. The
  // legacy "Finance" key below is RETAINED (union of all moved paths) so users
  // with a stored tab_access=["Finance"] grant keep route access; the new group
  // keys drive the regrouped nav lighting.
  "Billing": [
    "/intake-queue/billing",
    "/billing-portal-queue",
    "/manual-delivery-queue",
    "/invoice-automation",
    "/finance-collections",
    "/billing-profiles",
    "/billing-profile-audit",
    "/billing-hierarchy-audit",
    "/billing-contacts",
    "/rates-and-fees",
    "/payer-aliases",
    "/billing-entity-audit",
    "/test-billing-run",
    "/transactions",
  ],
  // Derived from TAB_CHILDREN (union of child paths) — same as Facilities /
  // Workforce — so the granular child registry and the route gate cannot drift.
  // The union reproduces the exact former hardcoded lists (incl. the
  // nav-less route /finance/recurring).
  "Bank Activity": flattenChildPaths("Bank Activity"),
  "Setup": flattenChildPaths("Setup"),
  // Legacy alias — kept for backward compatibility with stored tab_access grants.
  "Finance": [
    "/transactions",
    "/transaction-reconciliation",
    "/expense-coding",
    "/coded-transactions",
    "/expense-categories",
    "/vendor-rules",
    "/check-register",
    "/intercompany-transfers",
    "/payee-matching",
    "/vendors",
    "/bulk-vendor-setup",
    "/finance/recurring",
    "/finance-revenue",
    "/finance-collections",
    "/finance-reports",
    "/mastercare-outstanding",
    "/reports/pni-outstanding",
    "/custom-rates",
    "/finance-export",
    "/finance-dashboard",
    "/finance-alerts",
    "/bank-import",
    "/profitability",
    "/bank-accounts",
    "/bank-connections",
    "/cardholders",
    "/card-checkout",
    "/receipts-review",
    "/deposit-matching",
    "/checks-not-in-bank",
  ],
  "Compliance": [
    "/compliance-reports",
    // The Compliance QUEUE is the only nav item in the Compliance group, and it
    // was missing here — so a "Compliance" grant lit a sidebar section whose one
    // link opened Access Denied (the same nav-vs-page split as Bed Lease). The
    // group's own item must be what its own grant opens.
    "/intake-queue/compliance",
  ],
  "Communications": [
    "/communications",
    "/team-chat",
    "/call-recordings",
    "/ivr-system",
    "/crm-documentation",
  ],
  "Reports": [
    "/reports",
    "/agent-metrics",
    "/executive-overview",
    "/collector-performance",
    "/collector-report",
    "/pcp-override-report",
    "/transfers-report",
    "/custom-reports",
    // Pulled into Reports group in Phase 1A nav restructure:
    "/profitability",
    "/finance-reports",
    "/mastercare-outstanding",
    "/reports/pni-outstanding",
    "/custom-rates",
    "/finance-dashboard",
    "/finance-export",
  ],
  "Documents": [
    "/documents",
  ],
  "Placement": [
    "/pipeline",
    "/pending-activations",
    "/activation/:residentId",
    "/backfill",
    "/backfill/:id",
    "/leads/:id",
    "/occupancy",
    "/vacancy-tracker",
    "/facility-matching",
  ],
  "Residents": [
    "/residents",
    "/residents/:id",
    "/residents/:id/face-sheet",
    "/residents-on-hold",
    "/assignments",
    "/roster",
    "/transfers",
  ],
  // Derived from TAB_CHILDREN (union of child paths) — see Workforce note above.
  "Facilities": flattenChildPaths("Facilities"),
  "System": [
    "/infrastructure-import",
    "/bed-cleanup",
    "/bed-reset",
    "/resident-import",
    "/billing-profile-import",
    "/duplicate-manager",
    "/resident-photos-import",
    "/photo-matcher",
    "/data-audit",
    "/trello-import",
    "/trello-import-wizard",
    "/trello-file-migration",
    "/test-data-seed",
    "/qb-migration",
    "/migration-follow-ups",
    "/ivr-setup",
    "/ivr-system",
    "/ivr-test",
    "/ivr-webhook",
  ],
  "System Settings": [
    "/AdminUsers",
    "/user-management",
    "/RolesPermissions",
    "/AdminSettings",
    "/WorkflowBuilder",
    "/AccountingIntegrations",
    "/AccountingAuditLog",
    "/SLAManagement",
    "/DunningTemplates",
    "/PendingApprovals",
    "/AdminToggle",
    "/DisclaimerSettings",
    "/automations",
    "/admin/impersonation-audit",
    "/LLCList",
    "/llc-directory",
    "/facility-directory",
  ],
};

/**
 * Expand one stored tab_access token into the route patterns it unlocks.
 *   • A bare group key present in TAB_ACCESS_PATHS ("Facilities", "Finance",
 *     "Bank Activity", …) => that group's full path list (unchanged behavior).
 *   • A "Group:child-key" token whose child exists in TAB_CHILDREN => only that
 *     child's paths.
 * Anything unrecognized expands to [] (no access granted).
 */
function expandTabToken(token) {
  if (TAB_ACCESS_PATHS[token]) return TAB_ACCESS_PATHS[token];
  const idx = token.indexOf(":");
  if (idx === -1) return [];
  const group = token.slice(0, idx);
  // A legacy stored key resolves to the child that replaced it, so a rename
  // never silently revokes a grant already in user_profile.tab_access.
  const key = canonicalChildKey(group, token.slice(idx + 1));
  const child = (TAB_CHILDREN[group] || []).find(c => c.key === key);
  return child ? child.paths : [];
}

// Paths that are restricted to App Manager only (not Executive Director).
const APP_MANAGER_ONLY_PATHS = new Set([
  "/admin/impersonation-audit",
]);

// Administrative Personnel — the executive-only directory of non-caregiver
// people (executives, owners, administrators, consultants) whose records carry
// address, compensation, SSN and banking details.
//
// WHY THIS GATE KEYS OFF THE PLATFORM ROLE, NOT A FUNCTIONAL ROLE
// The backing table's RLS grants every read/write to `is_exec()`, which is
// `user_profile.role = 'admin'`. Gating the client on a functional role instead
// would hand an executive_director whose PLATFORM role is 'user' a nav item and
// a page that then 42501s on every call. One signal, both layers.
//
// This is also why it must be a DENY-GUARD ahead of the blanket short-circuits
// in canAccess: executive_director / office_manager / compliance_manager ("Team
// Lead") all return true there on functional role alone.
export const ADMIN_PERSONNEL_PATH = "/admin-personnel";
const ADMIN_PERSONNEL_PATHS = new Set([ADMIN_PERSONNEL_PATH]);

/**
 * Whether this seat may reach the Administrative Personnel directory.
 * Mirrors the server-side `is_exec()` predicate exactly.
 *
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @returns {boolean}
 */
export function canAccessAdminPersonnel(platformRole) {
  return platformRole === "admin";
}

// ACH Setups (/ach-setup) — the worklist of people who are not yet approved as an ACH
// payee at a company they are scheduled to work for. Restricted to the same
// executive tier as Administrative Personnel, and for the same kind of reason:
// every row carries a worker's pay exposure and, in its note, the last 4 of a
// bank account they hold at another company. That is cross-company pay and
// banking data, so the ACCOUNTING roles are deliberately excluded — being able
// to bill for a home is not standing to see what its caregivers are owed.
//
// Gated on the PLATFORM role for the same reason canAccessAdminPersonnel is:
// one signal for nav, route and page, with no functional role able to widen it.
// This must also be a DENY-GUARD that runs BEFORE the blanket short-circuits in
// canAccess — executive_director / office_manager / compliance_manager all
// return true there on functional role alone, and office_manager in particular
// sits inside canAccessPayroll, so leaning on PAYROLL_PATHS would let a
// non-exec Operations Supervisor straight in.
export const ACH_SETUP_PATH = "/ach-setup";
const ACH_SETUP_PATHS = new Set([ACH_SETUP_PATH]);

/**
 * Whether this seat may reach the ACH Setups worklist.
 * Same predicate as canAccessAdminPersonnel — platform role 'admin' only.
 *
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @returns {boolean}
 */
export function canAccessAchSetup(platformRole) {
  return platformRole === "admin";
}

// Cash Not Deposited per Home (/cash-not-deposited) — cash that was cashed and
// kept and its 50/50 split. Executive-only by the owner's decision (2026-10-08):
// the PRIMARY functional role must be executive_director or app_manager.
//
// Deliberately keyed on the FUNCTIONAL role, not the platform role (unlike
// Administrative Personnel / ACH Setups above), and on the primary role only —
// an additional role, a tab_access grant or platform 'admin' cannot widen it.
// office_manager, accounting_manager, resident_services_coordinator and
// compliance_manager lost access with this gate on purpose. Like the gates
// above it is a DENY-GUARD that resolves before the blanket short-circuits in
// canAccess, so one predicate covers the route, the sidebar and global search.
//
// This hides a SCREEN only. The rows stay readable through RLS and other pages.
export const CASH_NOT_DEPOSITED_PATH = "/cash-not-deposited";
const CASH_NOT_DEPOSITED_PATHS = new Set([CASH_NOT_DEPOSITED_PATH]);

/**
 * Whether this seat may open the Cash Not Deposited per Home report.
 *
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 * @returns {boolean}
 */
export function canViewCashNotDepositedReport(functionalRole) {
  return functionalRole === "executive_director" || functionalRole === "app_manager";
}

// Security Policies (/security-policies) — Security section, next to HIPAA and
// Access Reviews. Executives only: the SAME seat rule as Cash Not Deposited
// above (PRIMARY functional role executive_director or app_manager; no
// additional role, tab_access token or platform 'admin' widens it). Troy is
// app_manager, so he is in by his real seat.
//
// Unlike Cash Not Deposited this is not screen-only: the database enforces the
// identical predicate in public.is_security_policy_exec() (RLS on both
// security_policy tables, one SELECT policy, no client write grant, one save
// function). Deliberately its own function, not a call to
// canViewCashNotDepositedReport, so a later change to either audience cannot
// silently move the other. it_department sees the rest of the Security group
// but NOT this page.
export const SECURITY_POLICIES_PATH = "/security-policies";

/**
 * Whether this seat may open Security Policies. Client twin of
 * public.is_security_policy_exec().
 *
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 * @returns {boolean}
 */
export function canViewSecurityPolicies(functionalRole) {
  return functionalRole === "executive_director" || functionalRole === "app_manager";
}

/** True when `path` is the Security Policies route (case-insensitive, trailing slash ignored). */
export function isSecurityPoliciesPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === SECURITY_POLICIES_PATH;
}

// Executive Overview (/executive-overview) — company KPIs: AR balance, month
// revenue, revenue per resident, across LLCs. Team Lead (compliance_manager)
// reached it only through its blanket route grant; the owner decided
// (2026-10-09) that a Team Lead must NOT open it. This guard removes exactly
// that one seat, on the PRIMARY functional role, and changes nobody else's
// access (the other allow-list entries are listed for the owner to decide
// page by page). Screen-only: the underlying tables are still readable via RLS.
export const EXECUTIVE_OVERVIEW_PATH = "/executive-overview";

/**
 * Whether the executive-overview deny-guard refuses this seat.
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 */
export function isBlockedFromExecutiveOverview(functionalRole) {
  return functionalRole === "compliance_manager";
}

// Lawsuits (/lawsuits, /lawsuits/:id) — Executive section. The SAME seat rule
// as Cash Not Deposited above: PRIMARY functional role executive_director or
// app_manager, nothing else widens it (no additional role, no tab_access token,
// no platform 'admin'). Unlike Cash Not Deposited this is not screen-only: the
// database enforces the identical predicate in public.is_legal_exec() — every
// legal_* table, the legal-documents bucket, the lawsuit review tasks and
// review_due_items() — so a seat this refuses gets zero rows even by API.
//
// Deliberately its own function (not a call to canViewCashNotDepositedReport)
// so a later change to either report's audience cannot silently move the other.
// Later Executive pages (Projects/Permits; "Licensing & New RCFEs") get their
// own predicate and their own deny-guard — gates are per page, never per group.
export const LAWSUITS_PATH = "/lawsuits";
const LAWSUITS_ROUTE_RE = /^\/lawsuits(\/[^/]+)?$/;

/**
 * Whether this seat may open Lawsuits (list, case detail, dashboard tile).
 * Client twin of public.is_legal_exec().
 *
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 * @returns {boolean}
 */
export function canViewLawsuits(functionalRole) {
  return functionalRole === "executive_director" || functionalRole === "app_manager";
}

/** True when `path` is a Lawsuits route (case-insensitive, trailing slash ignored). */
export function isLawsuitsPath(path) {
  return LAWSUITS_ROUTE_RE.test(String(path || "").toLowerCase().replace(/\/+$/, ""));
}

// Permits & Projects (/permits-projects, /permits-projects/:id) — Executive
// section. TODAY the same seats as Lawsuits (primary functional role
// executive_director or app_manager), but a SEPARATE function with its own
// database twin, public.is_exec_projects_access() — every permit_* table, the
// permit-documents bucket, the permit review tasks and the permit block of
// review_due_items(). Widen THIS one (and the SQL function) to open permits to
// more seats; lawsuit access never moves with it.
export const PERMITS_PROJECTS_PATH = "/permits-projects";
const PERMITS_PROJECTS_ROUTE_RE = /^\/permits-projects(\/[^/]+)?$/;
const PERMITS_PROJECTS_ROLES = new Set(["executive_director", "app_manager"]);

/**
 * Whether this seat may open Permits & Projects (list, item detail, dashboard
 * card, permit review tasks). Client twin of public.is_exec_projects_access().
 *
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 * @returns {boolean}
 */
export function canViewPermitsProjects(functionalRole) {
  return PERMITS_PROJECTS_ROLES.has(functionalRole);
}

/** True when `path` is a Permits & Projects route (case-insensitive, trailing slash ignored). */
export function isPermitsProjectsPath(path) {
  return PERMITS_PROJECTS_ROUTE_RE.test(String(path || "").toLowerCase().replace(/\/+$/, ""));
}

// Licensing (/licensing, /licensing/:id) — the FIRST section wider than the
// executives: PRIMARY functional role executive_director, app_manager or
// home_director (by ROLE, never by person). Client twin of
// public.is_licensing_access(); its own function, so neither Lawsuits nor
// Permits & Projects move with it. Remove (soft delete) is narrower:
// canRemoveLicensing() / public.is_licensing_admin() — executive_director or
// app_manager, enforced in the database.
export const LICENSING_PATH = "/licensing";
const LICENSING_ROUTE_RE = /^\/licensing(\/[^/]+)?$/;
const LICENSING_ROLES = new Set(["executive_director", "app_manager", "home_director", "compliance_manager"]);
const LICENSING_ADMIN_ROLES = new Set(["executive_director", "app_manager"]);

/**
 * Whether this seat may open Licensing (list, item detail, dashboard card,
 * licensing review tasks). Client twin of public.is_licensing_access().
 *
 * @param {string|null|undefined} functionalRole  the PRIMARY functional role
 */
export function canViewLicensing(functionalRole) {
  return LICENSING_ROLES.has(functionalRole);
}

/** Whether this seat may Remove (soft delete) a licensing item. Twin of public.is_licensing_admin(). */
export function canRemoveLicensing(functionalRole) {
  return LICENSING_ADMIN_ROLES.has(functionalRole);
}

/** True when `path` is a Licensing route (case-insensitive, trailing slash ignored). */
export function isLicensingPath(path) {
  return LICENSING_ROUTE_RE.test(String(path || "").toLowerCase().replace(/\/+$/, ""));
}

// Administrator Certificates (/administrator-certificates) — a Workforce-group page for the CCLD RCFE administrator
// certificates. By PRIMARY functional role only (additional_roles, tab_access and platform 'admin' do not widen it).
// Client twin of public.is_admin_cert_access(), which every admin_cert_* policy uses: the five seats below, the same
// set as FACILITY_LICENSING_ROLES but a SEPARATE list so neither moves with the other. home_director is listed
// on purpose: it reaches only PART of Workforce (ROLE_NAV_ACCESS), so this page is opened to it explicitly, here, and
// the route gate in canAccess() resolves it before the allow-list is consulted. adminCertificatesAccess.test.js
// checks this list against the migration's array.
export const ADMIN_CERT_PATH = "/administrator-certificates";
export const ADMIN_CERT_ROLES = new Set([
  "executive_director", "app_manager", "home_director", "compliance_manager", "office_manager",
]);

/** Whether this seat may open Administrator Certificates (page, staff card, facility line). Twin of public.is_admin_cert_access(). */
export function canViewAdminCertificates(functionalRole) {
  // No legacy-alias handling, on purpose: the SQL gate compares assigned_role exactly, and AuthContext has already
  // normalized care_home_director to home_director before a role reaches here.
  return ADMIN_CERT_ROLES.has(functionalRole);
}

/** True when `path` is the Administrator Certificates route (case-insensitive, trailing slash ignored; the query string is not part of the path). */
export function isAdminCertPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === ADMIN_CERT_PATH;
}

// Weekly Birthday Report (/reports/birthdays). By PRIMARY functional role only
// (additional_roles, tab_access and platform 'admin' do not widen it), decided
// by the owner 2026-10-16. Client twin of public.can_view_birthday_report(),
// which public.get_weekly_birthdays() enforces — the route gate is not the only
// gate. "Care home director" is the login role home_director (the legacy value
// care_home_director is normalized to it, here and by public.normalize_role).
// weeklyBirthdays.test.js checks this list matches the migration's array.
// Administrator overseers have no login today; add their role here AND in the
// SQL function when they get one.
export const BIRTHDAY_REPORT_PATH = "/reports/birthdays";
export const BIRTHDAY_REPORT_ROLES = new Set([
  "resident_services_coordinator", "accounting_manager", "office_manager",
  "executive_director", "app_manager", "compliance_manager", "home_director",
]);

/** Whether this seat may open the Weekly Birthday Report. */
export function canViewBirthdayReport(functionalRole) {
  const role = functionalRole === "care_home_director" ? "home_director" : functionalRole;
  return BIRTHDAY_REPORT_ROLES.has(role);
}

/** True when `path` is the Weekly Birthday Report route (case-insensitive, trailing slash ignored). */
export function isBirthdayReportPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === BIRTHDAY_REPORT_PATH;
}

// Placement Reports (/agent-metrics) — a report picker. Every report in it
// (Agent Performance, Former Residents) uses exactly the gate of the tab
// itself, owner decision 2026-10-23: whatever canAccess() decides for
// /agent-metrics. Client twin of public.can_view_placement_reports(), which
// public.placement_report_former_residents() enforces; placementReports.test.js
// fails if the two ever disagree.
export const PLACEMENT_REPORTS_PATH = "/agent-metrics";

/** Whether this seat may open Placement Reports (and so run its reports). */
export function canViewPlacementReports(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  return canAccess(functionalRole, platformRole, PLACEMENT_REPORTS_PATH, additionalRoles, tabAccess);
}

// Overseer accountability (a report inside Care Home Reports, /care-home-reports?report=overseer_accountability).
// Executives only, by PRIMARY functional role (additional_roles, tab_access and platform 'admin' do not widen it).
// The role list is the report's `roles` in the Care Home Reports list (src/lib/careHomeReports.js), the one place it is written.
// Client twin of public.can_view_overseer_accountability(), which public.overseer_accountability_report() enforces
// (42501 otherwise); overseerAccountability.test.js fails if this list and the migration's /* exec_roles */ array differ.
// Widening it later (e.g. to home directors) is one change on each side, deliberately separate from lawsuit access.
export const OVERSEER_ACCOUNTABILITY_ROLES = new Set(careHomeReportRoles("overseer_accountability"));

/** Whether this seat may run the Overseer accountability report. */
export function canViewOverseerAccountability(functionalRole) {
  return OVERSEER_ACCOUNTABILITY_ROLES.has(functionalRole);
}

// Care Home Reports (/care-home-reports). Access is per REPORT, not per page: the page and its sidebar item are open to a
// seat exactly when at least one report in the list (src/lib/careHomeReports.js) lists that seat's PRIMARY functional role.
// Resolved totally in canAccess, so no tab_access token, additional role or blanket functional role (office_manager,
// compliance_manager) widens it; each report then applies its own role list again on the page.
export { CARE_HOME_REPORTS_PATH };

/** True when `path` is the Care Home Reports route (case-insensitive, trailing slash ignored). */
export function isCareHomeReportsPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === CARE_HOME_REPORTS_PATH;
}

/**
 * Overseer calendar (/my-calendar, owner 2026-12-22): Administrator Overseers and Leadership (the database's
 * overseer__is_leadership(): executive_director, app_manager, home_director, compliance_manager), by PRIMARY role only. Resolved
 * totally in canAccess, before tab grants and the blanket-role rules. The overseer additionally needs the page switch
 * (calendarOpenFor); every read and write is decided again by the calendar_* functions.
 */
export function isOverseerCalendarPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === CALENDAR_PATH;
}
export { canViewOverseerCalendar };

/** Whether this seat may open Care Home Reports (it can open at least one report in it). */
export function canViewCareHomeReports(functionalRole) {
  return canOpenAnyCareHomeReport(functionalRole);
}

// Weekly Anthem Insurance Check (/weekly-insurance-check). By PRIMARY functional
// role only (additional_roles, tab_access and platform 'admin' do not widen it).
// Client twin of public.can_record_weekly_insurance_check(), which every RPC and
// the private screenshot bucket enforce — this route gate is not the only gate.
// weeklyInsuranceCheck.test.js checks this list matches the migration's array.
// The page is ALSO hidden behind app_config 'weekly_insurance_check_visible_to'
// during launch (see src/lib/weeklyInsuranceCheck.js); that is UI only.
export const WEEKLY_INSURANCE_CHECK_PATH = "/weekly-insurance-check";
export const WEEKLY_INSURANCE_CHECK_ROLES = new Set([
  "resident_services_coordinator", "executive_director", "office_manager",
  "accounting_manager", "app_manager",
]);

/** Whether this seat may open the Weekly Insurance Check and record checks. */
export function canRecordWeeklyInsuranceCheck(functionalRole) {
  return heldInFull(functionalRole, WEEKLY_INSURANCE_CHECK_ROLES);
}

/** True when `path` is the Weekly Insurance Check route (case-insensitive, trailing slash ignored). */
export function isWeeklyInsuranceCheckPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === WEEKLY_INSURANCE_CHECK_PATH;
}

// Check Deposits (/check-deposits): every posted check waits for a mobile deposit, then an audit. By PRIMARY
// functional role OR a backup role in additional_roles (owner rule 2026-12-17: a backup holds the same access); tab_access
// and platform 'admin' do not widen it. Client twin of
// public.can_use_check_deposits() (migrations 20261215163300 / 20261218091730), which every RPC and the private
// receipt bucket enforce; checkDeposits.test.js checks this list matches the migration's array.
export const CHECK_DEPOSITS_PATH = "/check-deposits";
export const CHECK_DEPOSIT_ROLES = new Set([
  "accounting_manager", "office_manager", "executive_director", "app_manager",
]);

/** Whether this seat may open Check Deposits. */
export function canUseCheckDeposits(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .some((r) => CHECK_DEPOSIT_ROLES.has(r));
}

/** True when `path` is the Check Deposits route (case-insensitive, trailing slash ignored). */
export function isCheckDepositsPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === CHECK_DEPOSITS_PATH;
}

// Civil Penalties (/civil-penalties): civil penalties from licensing visits, paid by accounting once the invoice comes in
// the mail (owner request 2026-12-29). By PRIMARY or backup role, the same seats as Check Deposits. Client twin of
// public.can_pay_civil_penalties() (migration 20261230161500), which civil_penalty_list() / civil_penalty_mark_paid() and the
// <home>/civil_penalty/ storage folder enforce; civilPenalties.test.js checks this list matches the migration's array.
export const CIVIL_PENALTIES_PATH = "/civil-penalties";
export const CIVIL_PENALTY_ROLES = new Set([
  "accounting_manager", "office_manager", "executive_director", "app_manager",
]);

/** Whether this seat may open Civil Penalties. */
export function canPayCivilPenalties(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .some((r) => CIVIL_PENALTY_ROLES.has(r));
}

/** True when `path` is the Civil Penalties route (case-insensitive, trailing slash ignored). */
export function isCivilPenaltiesPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === CIVIL_PENALTIES_PATH;
}

// Office Files (/office-files): office-wide documents that belong to no home and no one person (imported Trello office
// boards). By PRIMARY functional role OR a backup role in additional_roles; tab_access and platform 'admin' do not widen
// it. Client twin of public.can_use_office_files() (migration 20261222144500), which the table and the private
// office-files bucket enforce; officeFiles.test.js checks this list matches the migration's array.
export const OFFICE_FILES_PATH = "/office-files";
export const OFFICE_FILE_ROLES = new Set([
  "accounting_manager", "office_manager", "executive_director", "app_manager",
]);

/** Whether this seat may open Office Files. */
export function canUseOfficeFiles(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .some((r) => OFFICE_FILE_ROLES.has(r));
}

// Dropbox import landing page (/dropbox-import, Executive group): files imported from Dropbox that have no clear home yet.
// PRIMARY functional role executive_director or app_manager only; tab_access, backup roles and platform 'admin' do not
// widen it. Client twin of public.can_use_dropbox_import() (migration 20261224171500); dropboxImport.test.js compares them.
export const DROPBOX_IMPORT_PATH = "/dropbox-import";

// Recurring Tasks settings (/settings/recurring-tasks, Executive group): edit a recurring task template's instructions and
// pause or unpause it. PRIMARY functional role executive_director or app_manager only, the client twin of
// public.can_manage_recurring_tasks() (the table's own policies). tab_access, backup roles and platform 'admin' never widen it.
export const RECURRING_TASKS_PATH = "/settings/recurring-tasks";
export const RECURRING_TASKS_ROLES = new Set(["executive_director", "app_manager"]);
export function canManageRecurringTasks(functionalRole) {
  return RECURRING_TASKS_ROLES.has(functionalRole);
}
export const DROPBOX_IMPORT_ROLES = new Set(["executive_director", "app_manager"]);

/** Whether this seat may open the Dropbox import page (and delete its files). */
export function canUseDropboxImport(functionalRole) {
  return DROPBOX_IMPORT_ROLES.has(functionalRole);
}

/** True when `path` is the Dropbox import route (case-insensitive, trailing slash ignored). */
export function isDropboxImportPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === DROPBOX_IMPORT_PATH;
}

/** True when `path` is the Office Files route (case-insensitive, trailing slash ignored). */
export function isOfficeFilesPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === OFFICE_FILES_PATH;
}

// Outside Placements (/outside-placements): one-time placement fees Sacramento Senior Placement LLC bills to facilities
// that are not ours. By PRIMARY functional role OR a backup role in additional_roles; tab_access and platform 'admin' do
// not widen it. Client twin of public.can_view_outside_placements() (migration 20261219170500), which every RPC and the
// private bucket enforce; outsidePlacements.test.js checks this list matches the migration's array. Money actions
// (payments, voids, fee changes) are narrower: public.can_manage_outside_placement_money(), told to the page by the server.
export const OUTSIDE_PLACEMENTS_PATH = "/outside-placements";
export const OUTSIDE_PLACEMENTS_ROLES = new Set([
  "placement_agent", "accounting_manager", "office_manager", "executive_director", "app_manager",
]);

/** Whether this seat may open Outside Placements. */
export function canViewOutsidePlacements(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .some((r) => OUTSIDE_PLACEMENTS_ROLES.has(r));
}

/** True when `path` is the Outside Placements route (case-insensitive, trailing slash ignored). */
export function isOutsidePlacementsPath(path) {
  return String(path || "").toLowerCase().replace(/\/+$/, "") === OUTSIDE_PLACEMENTS_PATH;
}

// Vacancy Tracker "Change type" on a room. By PRIMARY functional role only
// (additional_roles do not count). Client twin of public.can_change_room_type(),
// which public.set_room_type() enforces — hiding the button is not the gate.
// roomTypeChange.test.js checks this list matches the migration's array.
export const ROOM_TYPE_CHANGE_ROLES = new Set([
  "resident_services_coordinator", "executive_director", "app_manager", "office_manager",
]);

/** Whether this seat sees the Vacancy Tracker's "Change type" button. */
export function canChangeRoomType(functionalRole) {
  return heldInFull(functionalRole, ROOM_TYPE_CHANGE_ROLES);
}

// Care-home licensing (the OLDER tables: facility_license and
// facility_licensing_visit + children, plus licensing_visit documents) —
// Operations → Licenses, Operations → Licensing and the header licensing chips.
// By PRIMARY functional role, never by tab grant. Client twin of
// public.is_facility_licensing_access(); separate from canViewLicensing()
// (the #903 /licensing section), so neither moves with the other.
// It does NOT change who can open the care-home page itself.
export const FACILITY_LICENSING_ROLES = new Set([
  "executive_director", "app_manager", "home_director", "compliance_manager", "office_manager",
]);

/** Whether this seat may see the care-home licensing tabs and chips. Twin of public.is_facility_licensing_access(). */
export function canViewFacilityLicensing(functionalRole) {
  return FACILITY_LICENSING_ROLES.has(functionalRole);
}

/** The care-home Operations sub-tabs that read those tables. */
export const FACILITY_LICENSING_OPERATIONS_TABS = new Set(["licenses", "licensing"]);

// Facility leases (facility_lease: landlord contact, rent, deposit, portal login). By PRIMARY functional role.
// Client twins of public.can_write_facility_lease() / public.can_read_facility_lease() (migration
// 20261212191500_facility_lease_role_gate.sql), which the table's row-security policies call - hiding a button is not the gate.
//   WRITE: the three payout seats (public.can_run_payout()).
//   READ:  those three plus accounting_manager and resident_services_coordinator.
// The database ALSO lets a login through whose ADDITIONAL roles hold one of the three write seats (can_run_payout() counts
// additional_roles) and refuses an inactive login; the screens use the primary role only, so they are never wider than the database.
// facilityLeaseGate.test.js fails if these lists drift from the migration.
export const FACILITY_LEASE_WRITE_ROLES = new Set(["app_manager", "executive_director", "office_manager"]);
export const FACILITY_LEASE_READ_ROLES = new Set([
  ...FACILITY_LEASE_WRITE_ROLES, "accounting_manager", "resident_services_coordinator",
]);

/** Whether this seat may see lease records and the Reserve Planning section (get_reserve_targets loses homes without lease access). Twin of public.can_read_facility_lease(). */
export function canViewFacilityLease(functionalRole) {
  return heldInFull(functionalRole, FACILITY_LEASE_READ_ROLES);
}

/** Whether this seat may add or edit a lease. Twin of public.can_write_facility_lease(). */
export function canWriteFacilityLease(functionalRole) {
  return FACILITY_LEASE_WRITE_ROLES.has(functionalRole);
}

// Care-home Operations records: utility accounts, insurance, service contracts, maintenance log, associations, and the
// Partner Facilities list (owner decision 2026-12-17). By PRIMARY functional role. Client twin of
// public.can_use_facility_ops_records() (migration 20261217020000_facility_ops_records_role_gate.sql), which the tables'
// row-security policies call. The database also lets resident_services_coordinator READ utility accounts, insurance and
// partner facilities (Reserve Planning sums them); the screens never show those tabs to that seat.
// facilityOpsRecordsGate.test.js fails if this list drifts from the migration.
export const FACILITY_OPS_RECORD_ROLES = new Set([
  "accounting_manager", "executive_director", "app_manager", "office_manager", "home_director", "compliance_manager",
]);
export const FACILITY_OPS_RECORD_TABS = new Set(["utilities", "insurance", "services", "maintenance", "associations"]);

/** Whether this seat may see or change those care-home Operations records. Twin of public.can_use_facility_ops_records(). */
export function canViewFacilityOpsRecords(functionalRole) {
  return FACILITY_OPS_RECORD_ROLES.has(functionalRole);
}

// Incident reports and income pathway templates (owner decision 2026-12-17). Client twins of
// public.can_use_incident_reports() and public.can_manage_income_pathways()
// (migration 20261217050000_income_pathway_incident_role_gate.sql). Filing an incident stays open to any role.
export const INCIDENT_REPORT_ROLES = new Set([
  "home_director", "compliance_manager", "executive_director", "app_manager", "office_manager", "home_overseer",
]);
export const INCOME_PATHWAY_ROLES = new Set([
  "resident_services_coordinator", "accounting_manager", "executive_director", "app_manager", "office_manager",
]);
export function canViewIncidentReports(functionalRole) { return INCIDENT_REPORT_ROLES.has(functionalRole); }
export function canManageIncomePathways(functionalRole) { return heldInFull(functionalRole, INCOME_PATHWAY_ROLES); }

/** Whether this seat sees a given care-home Operations sub-tab (every other sub-tab is unchanged). */
export function canViewOperationsTab(tabId, functionalRole) {
  if (tabId === "lease") return canViewFacilityLease(functionalRole);
  if (FACILITY_OPS_RECORD_TABS.has(tabId)) return canViewFacilityOpsRecords(functionalRole);
  return !FACILITY_LICENSING_OPERATIONS_TABS.has(tabId) || canViewFacilityLicensing(functionalRole);
}

/**
 * Whether this seat may CHANGE a user's role or email — user_profile.role /
 * email / is_admin and functional_assignment.assigned_role / additional_roles /
 * user_email, or create/remove an assignment row. Client twin of the database's
 * public.is_role_admin(), which the guard triggers on those two tables enforce:
 * platform role 'admin' OR primary functional role 'app_manager' (the seats the
 * /AdminUsers in-page gate already used). Everyone else may still SAVE a form
 * that re-sends an unchanged role.
 *
 * @param {string|null|undefined} platformRole   "admin" | "user"
 * @param {string|null|undefined} functionalRole the PRIMARY functional role
 */
export function canEditUserRoles(platformRole, functionalRole) {
  return platformRole === "admin" || functionalRole === "app_manager";
}

// Functional roles that may administer user ACCOUNT settings (active, approval,
// departments, tab_access, inbox_email, mfa_required, exclude_from_task_assignment)
// in addition to platform admins. Must match the array in
// public.can_administer_user_accounts(). To widen (e.g. Operations onboarding),
// add "office_manager" here AND there.
export const ACCOUNT_ADMIN_FUNCTIONAL_ROLES = new Set(["app_manager"]);

/**
 * Client twin of public.can_administer_user_accounts(): may change another
 * user's account access settings. Role and email changes are canEditUserRoles.
 *
 * @param {string|null|undefined} platformRole   "admin" | "user"
 * @param {string|null|undefined} functionalRole the PRIMARY functional role
 */
export function canAdministerUserAccounts(platformRole, functionalRole) {
  return platformRole === "admin" || ACCOUNT_ADMIN_FUNCTIONAL_ROLES.has(functionalRole);
}

/**
 * Whether this seat may ADMINISTER task coverage — create a coverage window,
 * or end one early. Same predicate as canAccessAdminPersonnel above, and for
 * the same reason: it is the client-side twin of the server's `is_exec()`, which
 * is what actually gates insert/update/delete on public.user_coverage. One
 * signal, no functional role able to widen it.
 *
 * Note this gates only MANAGEMENT of coverage rows. Reading them is open to
 * every authenticated user (RLS `user_coverage_authenticated_read`), because the
 * Tasks page has to resolve "who is covering for whom" to render the banner and
 * the "Covering for X" marks.
 *
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @returns {boolean}
 */
export function canManageCoverage(platformRole) {
  return platformRole === "admin";
}

// Paths gated to the IT/Security role and the two roles with full operational visibility.
// `compliance_manager` is intentionally NOT included.
const SECURITY_PATHS = new Set([
  "/security-dashboard",
  "/security-incidents",
  "/security-alerts",
  "/access-reviews",
  "/hipaa",
]);

/**
 * Returns true if the given functional role can access security operations pages.
 * Only it_department, app_manager, and executive_director are allowed.
 */
export function canAccessSecurity(functionalRole) {
  return (
    functionalRole === "it_department" ||
    functionalRole === "app_manager" ||
    functionalRole === "executive_director"
  );
}

// Paths gated to the universal Audit Log read tier. This is canAccessSecurity
// PLUS compliance_manager — and, critically, EXCLUDES office_manager, who
// otherwise carries blanket access (see the block gate in canAccess).
const AUDIT_LOG_PATHS = new Set([
  "/audit-log",
]);

/**
 * Returns true if the given functional role can read the universal audit log.
 * Mirrors the backend RLS predicate (_can_read_audit_log): the three security
 * roles plus compliance_manager.
 */
export function canReadAuditLog(functionalRole) {
  return canAccessSecurity(functionalRole) || functionalRole === "compliance_manager";
}

// Collections Cadence (Billing > Collections Cadence) — the five `collections_cadence`
// rows that decide when the CRM chases money.
//
// WHY A DENY-GUARD AND NOT JUST A ROLE_NAV_ACCESS ENTRY
// The table's RLS grants SELECT to the three finance-facing roles OR
// has_finance_access(), and UPDATE to executive_director / app_manager ONLY.
// office_manager and compliance_manager carry BLANKET nav access in canAccess,
// so without a guard ahead of those short-circuits they would reach a page the
// database then returns zero rows for. Mirror the server, don't out-grant it.
export const COLLECTIONS_CADENCE_PATH = "/settings/collections-cadence";
const COLLECTIONS_CADENCE_PATHS = new Set([COLLECTIONS_CADENCE_PATH]);

/**
 * The seat's roles as `_has_functional_role` sees them.
 *
 * BOTH predicates below must read this, never `functionalRole` alone. The
 * server-side `_has_functional_role(p_roles)` matches p_roles against
 * `functional_assignment.assigned_role` OR any entry in
 * `functional_assignment.additional_roles`:
 *
 *   normalize_role(fa.assigned_role) = any(p_roles)
 *   or exists (select 1 from jsonb_array_elements_text(
 *                coalesce(fa.additional_roles,'[]'::jsonb)) ar
 *              where normalize_role(ar) = any(p_roles))
 *
 * A predicate that checks only the primary role DENIES seats the database
 * allows, silently and with no error. The live case is a
 * resident_services_coordinator carrying accounting_manager in
 * additional_roles: RLS returns the cadence rows, and a primary-role-only gate
 * would have blocked the page in front of them.
 *
 * Same union canAccess itself builds from ROLE_NAV_ACCESS below.
 */
function allFunctionalRoles(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .filter(Boolean);
}

/**
 * Whether this seat may READ the collections cadence.
 *
 * Mirrors `collections_cadence_read`: the three named roles held EITHER as the
 * primary functional role or in additional_roles (see allFunctionalRoles), plus
 * the standing half of has_finance_access() that is visible on the client
 * (`user_profile.role = 'admin'`). The department and temporary-grant halves of
 * has_finance_access() are NOT reproduced here — the client does not carry
 * finance_access_grant — so a temporary grant holder is gated by their own
 * role's allow-list, exactly as they are for every other finance page.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @param {string[]} [additionalRoles]  functional_assignment.additional_roles
 */
export function canReadCollectionsCadence(functionalRole, platformRole, additionalRoles = []) {
  if (platformRole === "admin") return true;
  return allFunctionalRoles(functionalRole, additionalRoles).some(
    (role) =>
      role === "executive_director" ||
      role === "app_manager" ||
      role === "accounting_manager",
  );
}

/**
 * Whether this seat may EDIT the collections cadence.
 *
 * Mirrors `collections_cadence_write` exactly: executive_director and
 * app_manager — held as the primary role OR in additional_roles, because
 * `_has_functional_role` accepts either — and nobody else. Accounting Manager
 * reads these values but does not set them: changing the ladder changes when
 * every payer in the system is chased.
 *
 * Platform 'admin' alone does NOT grant it. The RLS predicate is
 * `_has_functional_role`, not is_exec(), so the client must key off the
 * functional roles too — which is why this one does NOT short-circuit on
 * platformRole the way the read predicate does.
 *
 * Everyone with read access and without this sees the values and no edit
 * controls (there is no add or delete control for ANYONE — INSERT and DELETE
 * are revoked on the table).
 *
 * @param {string|null|undefined} functionalRole
 * @param {string[]} [additionalRoles]  functional_assignment.additional_roles
 */
export function canWriteCollectionsCadence(functionalRole, additionalRoles = []) {
  return allFunctionalRoles(functionalRole, additionalRoles).some(
    (role) => role === "executive_director" || role === "app_manager",
  );
}

/**
 * SINGLE SOURCE OF TRUTH for pay-rate / payout visibility.
 *
 * Only the Owner / Executive tier may see caregiver pay rates, payout amounts,
 * contractor disbursements, and the Payroll section:
 *   • app_manager        — Owner (Troy).
 *   • executive_director — Executive Director.
 *   • office_manager     — Operations Supervisor; a FULL_ACCESS role documented
 *                          as carrying "Payroll access" (RolesPermissions.jsx).
 *
 * Deliberately EXCLUDED (this predicate only ever RESTRICTS — it grants nothing
 * that wasn't already reachable):
 *   • it_department  — an admin/IT role; never had usable payroll page access
 *     (no nav grant), so dropping it is inert.
 *   • compliance_manager (relabeled "Team Lead") — a blanket-nav role, but pay
 *     is not part of its remit.
 *   • accounting_manager / resident_services_coordinator, caregivers, placement,
 *     home_admin/home_director — none may see pay rates.
 *
 * This is enforced at FETCH time (payRateVisibility.js strips the columns from
 * the shared data layer) AND at the route/nav layer (PAYROLL_PATHS below).
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canViewPayRates(functionalRole) {
  return (
    functionalRole === "app_manager" ||
    functionalRole === "executive_director" ||
    functionalRole === "office_manager"
  );
}

/**
 * The functional roles that may MODIFY billing and payment data.
 *
 * The SQL twin is public.can_write_billing_data(), which governs the write
 * policies on billing_profile, payer_alias, accounting_invoice,
 * accounting_payment, invoice_line_item, collection_case, collection_effort
 * and intercompany_transfer. The database is the enforcement; this list exists
 * so the UI does not offer an action the server will refuse, and
 * placementAgentWrites.test.js fails if the two lists drift.
 *
 * placement_agent was REMOVED 2026-11-23 by owner decision: a placement agent
 * may read billing status (can_read_billing_data() keeps it, and Pipeline reads
 * billing_setup_complete) but may not adjust an invoice, raise a credit memo,
 * split a payment, apply a deposit or post an intercompany transfer.
 *
 * NOTE: this is deliberately NOT the whole story on the server. A login that
 * holds the `accounting` department passes has_finance_access() and therefore
 * can_write_billing_data() whatever its functional role, so the server may
 * allow a write this predicate does not.
 *
 * It is the SQL twin ONLY (the drift test compares the two lists). It does NOT
 * decide who sees the Billing tab on a resident: that is
 * canSeeResidentBillingTab() below, which hides the tab from placement_agent
 * and from nobody else. Using this list for the tab would also have hidden it
 * from a platform admin with no functional role and from anyone who reaches the
 * page through an additional role or a tab grant, who see it today.
 */
export const BILLING_WRITE_ROLES = [
  "executive_director",
  "office_manager",
  "compliance_manager",
  "app_manager",
  "accounting_manager",
  "resident_services_coordinator",
  // Back in since 2026-12-28 (migration 20261229004000): the activation wizard writes billing profiles.
  "placement_agent",
];

/**
 * Functional roles that may NOT transfer or discharge a resident.
 *
 * Owner decision 2026-11-28 (Troy): placement agents do not transfer or discharge residents at this time.
 * transfer_resident() and discharge_resident() are SECURITY INVOKER, so everything they write (final invoices,
 * ending billing profiles) runs as the caller under row security. With placement_agent out of
 * can_write_billing_data() those writes are refused, and the result is worse than a refusal: a transfer
 * completes with no final invoice, a discharge of a private-pay resident reports success and leaves the billing
 * profile active (live dry run 2026-11-28, supabase/tests/placement_agent_writes/05_live_dry_run_states_and_rpcs.sql).
 * So the controls are hidden for this role. This is a UI control, not a database one: the RPCs are still
 * executable by any signed-in login. Every other role (and no role) is unaffected.
 */
// Owner decision 2026-12-27 (resident records, migration 20261227063000): transfer_resident / discharge_resident write
// assignment, bed, resident and hold rows as the caller, and only RSC, accounting, executives, Operations Manager,
// Home Director and Team Lead may change those records. Every other role is blocked so a click cannot half-finish.
export const TRANSFER_DISCHARGE_BLOCKED_ROLES = [
  "placement_agent", "caregiver", "home_admin", "care_home_admin", "care_home_staff", "home_overseer", "it_department",
];

/**
 * Returns false only for a role in TRANSFER_DISCHARGE_BLOCKED_ROLES; true for every other value, including null.
 * Read the REAL role (actualFunctionalRole), like canWriteBillingData: a permission check uses the real identity.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canTransferOrDischargeResident(functionalRole) {
  return !TRANSFER_DISCHARGE_BLOCKED_ROLES.includes(functionalRole);
}

/**
 * Returns true if the given functional role may modify billing/payment data.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canWriteBillingData(functionalRole) {
  return BILLING_WRITE_ROLES.includes(functionalRole);
}

/**
 * Roles for which the Billing tab on /residents/:id is hidden. Exactly one: placement_agent (owner decision
 * 2026-11-23: a placement agent may read billing status, not change money). It is a deny-list on purpose, so a role
 * nobody has thought about yet keeps the tab it has today.
 */
export const BILLING_TAB_HIDDEN_ROLES = ["placement_agent"];
/** The Administrator Overseer seat never sees the Billing tab either. Kept OUT of the list above on purpose: that list is pinned to exactly placement_agent by placementAgentWrites.test.js. */
export const BILLING_TAB_HIDDEN_FOR_OVERSEER = ["home_overseer"];

/**
 * Whether the Billing tab on a resident is shown. False ONLY when the PRIMARY functional role is placement_agent;
 * true for every other value, including null / undefined / "" (a platform admin with no functional role).
 *
 * It takes ONE argument on purpose: additional roles and tab grants cannot change the answer, so someone who reaches
 * the page that way sees exactly what they saw before. Call it with the REAL role (actualFunctionalRole): a permission
 * check uses the real identity, and the database gate reads the real auth.uid(). UI control only; the database refuses
 * a placement agent's billing writes through can_write_billing_data().
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canSeeResidentBillingTab(functionalRole) {
  return !BILLING_TAB_HIDDEN_ROLES.includes(functionalRole) && !BILLING_TAB_HIDDEN_FOR_OVERSEER.includes(functionalRole);
}

/**
 * Returns true if the given functional role can access payroll data/pages.
 * Now an alias of the single canViewPayRates concept so the route gate, the
 * component guards, and the fetch-level strip can never diverge. (This drops
 * it_department from the prior tier — a restriction with no behavioral effect,
 * since it_department has no payroll nav grant.)
 */
export function canAccessPayroll(functionalRole) {
  return canViewPayRates(functionalRole);
}

/**
 * Who may create a payroll adjustment — a bonus or a deduction against one
 * caregiver's NET payout (the Adjustment row action on /timecard-approval and
 * /timesheets, which opens PayrollAdjustmentDialog).
 *
 * WHY THIS IS A SEPARATE PREDICATE, AND NOT canViewPayRates
 * An adjustment AMOUNT is not a PAY RATE. A -$26.96 Lyft deduction or a +$100
 * bonus reveals nothing about what a caregiver earns per day. canViewPayRates
 * governs rates, gross pay and the payout/disbursement pages, and
 * compliance_manager and home_director remain excluded from all of it.
 * Conflating the two is what kept the people closest to the expense from being
 * able to record it: the Home Director and the Team Lead are the ones who know
 * that SSC paid for someone's Lyft ride, TB test or CPR training, and they had
 * to relay it up to be keyed in by hand.
 *
 * Allowed: the pay-rate tier PLUS floor management.
 *   • app_manager / executive_director / office_manager — already the pay tier.
 *   • home_director / compliance_manager ("Team Lead") — home-scoped floor
 *     management. See adjustmentSeesAllHomes: they may only adjust caregivers at
 *     homes in their own user_facility_access, exactly as /timecard-approval
 *     already scopes them.
 *
 * Everyone else — caregiver, home_admin, placement_agent, accounting_manager,
 * resident_services_coordinator, it_department — is excluded.
 *
 * This grants the ADJUSTMENT only. It does NOT grant a rate, a gross, a net, or
 * any payroll page; canViewPayRates / canAccessPayroll and PAYROLL_PATHS are
 * deliberately untouched, so these roles still cannot reach /payroll-dashboard,
 * /payout-preview, /contractor-disbursement-export or /contractors.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canCreatePayrollAdjustment(functionalRole) {
  return (
    canViewPayRates(functionalRole) ||
    functionalRole === "home_director" ||
    functionalRole === "compliance_manager"
  );
}

/**
 * True when an adjustment-capable role may adjust a caregiver at ANY home
 * (false = only homes in their own user_facility_access).
 *
 * Exactly the pay-rate tier — the same invariant timecardApprovalAccess.js
 * asserts: nobody sees every home without also holding canViewPayRates, so
 * widening this can never hand a home-scoped seat the whole company.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function adjustmentSeesAllHomes(functionalRole) {
  return canViewPayRates(functionalRole);
}

/**
 * Whether a viewer may adjust the caregiver on ONE row — the whole rule in a
 * pure function, so it is unit-testable without React or Supabase (the same
 * split timecardApprovalAccess.js uses for scopeRowsToHomes).
 *
 * `allowedFacilityIds === null` means unrestricted (the all-homes tier). An
 * ARRAY — including an empty one — means "only these homes", and a row with no
 * facilityId is REFUSED: a caregiver we cannot attribute to a home is one a
 * home-scoped viewer has no standing over. Empty array => nothing, which is
 * also the fail-closed state while the home set is still loading.
 *
 * @param {{staffId?: string|null, facilityId?: string|null}|null|undefined} row
 * @param {string[]|null} allowedFacilityIds
 * @param {boolean} canAdjust  result of canCreatePayrollAdjustment
 * @returns {boolean}
 */
export function canAdjustRowForHomes(row, allowedFacilityIds, canAdjust) {
  if (!canAdjust || !row?.staffId) return false;
  if (!Array.isArray(allowedFacilityIds)) return true;
  return !!row.facilityId && allowedFacilityIds.includes(row.facilityId);
}

/**
 * Who may work the /unavailability queue — acknowledging the days caregivers
 * tell us they can't work, or flagging a coverage conflict back to them.
 * Executive Director, Home Director, Office Manager, and compliance_manager
 * (relabeled "Team Lead") — plus the platform super-roles (app_manager / admin)
 * that carry full access everywhere.
 *
 * Team Leads are the people who actually work this queue day to day, which is
 * why they're here. This grants queue access ONLY — it says nothing about pay
 * data, which Team Leads still may never see (canViewPayRates / canAccessPayroll
 * deliberately exclude them, and that is unchanged).
 *
 * Nobody "approves" anything here: caregivers are 1099 contractors giving
 * notice, and the office acknowledges it and staffs around it.
 *
 * Reviewers are HOME-SCOPED (they see notices for their own homes) EXCEPT the
 * Executive Director, who sees every home. Team Leads are home-scoped like Home
 * Directors — see canReviewAllHomesUnavailability, which they are NOT in. That
 * home-scoping is applied by the page from the reviewer's UserFacilityAccess
 * rows, not by this predicate.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canReviewUnavailability(functionalRole, platformRole) {
  return (
    functionalRole === "executive_director" ||
    functionalRole === "home_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "compliance_manager" ||
    functionalRole === "app_manager" ||
    platformRole === "admin"
  );
}

/**
 * Whether a reviewer sees EVERY home's unavailability notices (true) or only
 * their own homes (false). Only the Executive Director (and platform
 * super-roles) see all.
 */
export function canReviewAllHomesUnavailability(functionalRole, platformRole) {
  return (
    functionalRole === "executive_director" ||
    functionalRole === "app_manager" ||
    platformRole === "admin"
  );
}

/**
 * Source-of-truth predicate for approving a "double shift" on an individual
 * timecard (pay that single work_date at 2× the flat daily rate).
 *
 * This is a MANAGEMENT approval, NOT a pay-rate-visibility concept — it never
 * reveals a dollar amount (the "2× DOUBLE SHIFT" badge and the checkbox carry no
 * rate), so it is deliberately DISTINCT from canViewPayRates. Allowed:
 *   • executive_director
 *   • home_director   — NOT in the pay-rate tier, but owns floor staffing, so it
 *                       must be able to approve the coverage-caused double shift.
 *   • office_manager
 *   • app_manager     — the Owner (Troy); every predicate in this file grants
 *                       app_manager, and §17.10 requires he always has access.
 *
 * Everyone else is excluded — most importantly `caregiver` and `compliance_manager`
 * (relabeled "Team Lead"), who must not even SEE the checkbox.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canApproveDoubleShift(functionalRole) {
  return (
    functionalRole === "executive_director" ||
    functionalRole === "home_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "app_manager"
  );
}

/**
 * Source-of-truth predicate for SSN reveal/edit access.
 * Only these functional roles may set a PIN, view, or edit SSNs.
 * Platform `admin` is a fallback for users not yet assigned a functional role.
 *
 * This is the SQL twin of public._can_access_ssn(); the two lists must match.
 * The newest migration that redefines that function is the authority — today
 * 20261211133000_can_access_ssn_add_home_director.sql, before it
 * 20261210234200_can_access_ssn_add_compliance_manager.sql. The drift guard
 * src/lib/__tests__/ssnTeamLeadAccess.test.js reads the newest one, so adding a
 * role means editing this list and shipping one migration, nothing else.
 *
 * `home_director` (Home Director) added 2026-12-11 by owner decision: she is the
 * Team Leads' boss, so she gets at least what they get. Like a Team Lead she
 * reveals / edits SSNs, sets her own PIN, and opens the SSN-bearing documents
 * (Social Security Card, Cheema packet, staff W-9) — and like a Team Lead she is
 * still refused the resident ACH / Credit Card form and the staff ACH file,
 * because those hang off _can_access_sensitive_docs(), which she is NOT in.
 *
 * `compliance_manager` (Team Lead) added 2026-12-10 by owner decision. The screens
 * also pre-flight getSSNPinStatus -> sensitive_doc_pin_status(). Owner decision
 * 2026-12-11 (option 2): its `can_access` is now documents OR SSN (so a Team Lead
 * can reach SSN screens and set her PIN), and a separate `can_access_docs` flag is
 * documents ONLY. _can_access_sensitive_docs() is unchanged: a Team Lead cannot
 * open Cheema / SS Card / ACH / Credit Card documents or any other PIN-locked
 * document. Document screens read `canOpenLockedDocs()` (src/lib/pinPolicy.js).
 *
 * Inline-copied byte-for-byte into each Deno backend function that gates SSN access.
 * If this changes, update every backend copy (grep for `canAccessSSN`).
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canAccessSSN(functionalRole, platformRole) {
  if (
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "accounting_manager" ||
    functionalRole === "resident_services_coordinator" ||
    functionalRole === "app_manager" ||
    functionalRole === "it_department" ||
    functionalRole === "compliance_manager" ||
    functionalRole === "home_director"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

/**
 * Source-of-truth predicate for "Swap Beds" access.
 * Only these functional roles may see the Swap Beds button and call the
 * swapResidentBedAssignments backend function. Platform `admin` is a fallback
 * for users not yet assigned a functional role.
 *
 * Inline-copied byte-for-byte into base44/functions/swapResidentBedAssignments/entry.ts.
 * If this changes, update that backend copy too (grep for `canSwapBeds`).
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canSwapBeds(functionalRole, platformRole) {
  if (
    functionalRole === "app_manager" ||
    functionalRole === "it_department" ||
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "accounting_manager" ||
    functionalRole === "resident_services_coordinator"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

/**
 * Source-of-truth predicate for the "Verify Mailing Address" action on Medi-Cal
 * insurance policy cards (resident Insurance tab). Only the roles that own
 * mailing-address verification may see the button and call the
 * verify_insurance_address RPC: resident_services_coordinator, accounting_manager,
 * and home_admin. Platform `admin` is a fallback for users not yet assigned a
 * functional role. The read-only verification status line is NOT gated by this —
 * it is visible to anyone who can see the card.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export const INSURANCE_ADDRESS_ROLES = [
  "resident_services_coordinator",
  "accounting_manager",
  "home_admin",
  "executive_director",
  "app_manager",
];
// Leadership seats: their saves are recorded as "Leadership", never by name (owner rule 2026-12-16).
export const INSURANCE_ADDRESS_LEADERSHIP_ROLES = ["executive_director", "app_manager"];
// Primary role OR a backup role in additional_roles (owner decision 2026-12-23: Julie is a Team Lead
// with Resident Services as an additional role and must get the same button).
export function canVerifyInsuranceAddress(functionalRole, platformRole, additionalRoles = []) {
  const roles = [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])].filter(Boolean);
  if (roles.some((r) => INSURANCE_ADDRESS_ROLES.includes(r))) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}
export function insuranceAddressSavedByLabel(functionalRole, platformRole, fallbackName) {
  if (INSURANCE_ADDRESS_LEADERSHIP_ROLES.includes(functionalRole) || (!functionalRole && platformRole === "admin")) {
    return "Leadership";
  }
  return fallbackName || "Unknown user";
}

// Functional roles permitted to fast-track a lead straight to "Placed" — and,
// by the same tier, to delete a Placed lead from the pipeline board. Placement
// agents are intentionally excluded.
const SKIP_TO_PLACED_ROLES = new Set([
  "app_manager",
  "executive_director",
  "resident_services_coordinator",
  "accounting_manager",
]);

/**
 * Source-of-truth predicate for the "Skip to Placed" admin tier (originally
 * inlined on the lead detail page's Skip-to-Placed button). Platform admin /
 * app_builder always qualify; otherwise the user's functional role must be in
 * SKIP_TO_PLACED_ROLES.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "app_builder" | "user"
 */
export function canSkipToPlaced(functionalRole, platformRole) {
  if (platformRole === "admin" || platformRole === "app_builder") return true;
  return SKIP_TO_PLACED_ROLES.has(functionalRole);
}

// Concrete probe path used to reuse the /activation/:residentId route ACL as the
// convert-to-resident permission. A literal segment (not ":residentId") so it
// exercises canAccess's normal pattern-matching against the stored
// "/activation/:residentId" allow-list entry (and the "Placement" tab_access grant).
const ACTIVATION_PROBE_PATH = "/activation/__probe__";

/**
 * Source-of-truth predicate for the "Convert to Resident" action in the
 * placement pipeline. Convert feeds STRAIGHT into the activation wizard
 * (/activation/:residentId), so anyone who cannot reach that route must not be
 * able to start a conversion — otherwise the direct entity writes create a
 * resident and the success redirect bounces the user to "Access Denied",
 * leaving a half-converted phantom resident.
 *
 * Intentionally NOT a new allow-list: it delegates to canAccess for the
 * activation route so the two can never drift. placement_agent is excluded
 * because it is excluded from /activation/:residentId; resident_services_coordinator,
 * the blanket-grant roles, platform admin, and any user with the "Placement"
 * tab_access grant are included.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @param {string[]} additionalRoles
 * @param {string[]} tabAccess
 * @returns {boolean}
 */
export function canConvertToResident(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  return canAccess(functionalRole, platformRole, ACTIVATION_PROBE_PATH, additionalRoles, tabAccess);
}

/**
 * May this login change a lead? Twin of public.can_write_leads() (migration 20261227050000, owner decision 2026-12-26):
 * primary OR additional role placement_agent / resident_services_coordinator / executive_director / app_manager /
 * office_manager, the "Placement" tab grant, or a platform admin with no functional role.
 * Team Leads, Home Directors and accounting READ leads but cannot change them.
 */
export const LEAD_WRITE_ROLES = ["placement_agent", "resident_services_coordinator", "executive_director", "app_manager", "office_manager"];
export function canWriteLeads(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  if ([functionalRole, ...(additionalRoles || [])].some((r) => LEAD_WRITE_ROLES.includes(r))) return true;
  if ((tabAccess || []).includes("Placement")) return true;
  return !functionalRole && platformRole === "admin";
}

/**
 * Converting a lead updates the lead (converted_resident_id, status "placed") after it creates the resident, so the
 * seat needs BOTH the activation route and lead write access. Without the second, a Team Lead would create a resident
 * and then be refused on the lead, leaving a half-converted record.
 */
export function canConvertLeadToResident(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  return canConvertToResident(functionalRole, platformRole, additionalRoles, tabAccess)
    && canWriteLeads(functionalRole, platformRole, additionalRoles, tabAccess);
}

/**
 * Source-of-truth predicate for editing/deleting sensitive resident data.
 * Management + admin roles may edit/delete existing sensitive records on the
 * resident profile (e.g. medications and their administration logs). Frontline
 * roles (caregiver, placement_agent) are intentionally excluded — they may add
 * records but not retroactively edit or delete them. Platform `admin` is a
 * fallback for users not yet assigned a functional role.
 *
 * Kept GENERAL (not medication-specific) so it can gate sensitive-data
 * edit/delete across the resident profile.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canManageSensitiveResidentData(functionalRole, platformRole) {
  if (
    functionalRole === "app_manager" ||
    functionalRole === "it_department" ||
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "compliance_manager" ||
    functionalRole === "home_admin" ||
    functionalRole === "home_director" ||
    functionalRole === "resident_services_coordinator"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

/**
 * Source-of-truth predicate for reactivating a discharged resident via the
 * Resident Reactivation wizard. Gated to admins + resident services, mirroring
 * the server-side gate on the `reactivate_resident` RPC (which is the real
 * authority — this client predicate only decides whether the entry point is
 * shown). Accepts either the coarse `department`/`departments` values on the
 * user profile OR the resolved functional role, so a user marked as
 * resident_services by department OR by functional role passes.
 *
 * Allowed: platform admin (or app_manager, its resolved functional role),
 * resident_services_coordinator, or a user whose department/departments include
 * "admin" or "resident_services".
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @param {object|null} user  the effective user object (for department fields)
 */
export function canReactivateResident(functionalRole, platformRole, user = null) {
  if (
    functionalRole === "app_manager" ||
    functionalRole === "resident_services_coordinator"
  ) return true;
  if (platformRole === "admin" || user?.role === "admin" || user?.is_admin === true) return true;
  const depts = [user?.department, ...(Array.isArray(user?.departments) ? user.departments : [])]
    .filter(Boolean);
  if (depts.some((d) => d === "admin" || d === "resident_services")) return true;
  return false;
}

/**
 * Predicate for OVERRIDING a Do-Not-Readmit block during reactivation.
 *
 * Deliberately NARROWER than canReactivateResident: resident services may
 * reactivate an ordinary discharged resident, but only an admin / app_manager
 * may force a reactivation past the do-not-readmit flag (which the override
 * also clears). The `reactivate_resident` RPC accepts the override from anyone
 * who passes its own coarser gate, so this client predicate is the only thing
 * keeping the override out of resident services' hands — keep it strict, and do
 * not widen it to the `department` fields.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @param {object|null} user  the effective user object
 */
export function canOverrideDoNotReadmit(functionalRole, platformRole, user = null) {
  if (functionalRole === "app_manager") return true;
  if (platformRole === "admin" || user?.role === "admin" || user?.is_admin === true) return true;
  return false;
}

/**
 * Scoped predicate for editing a resident's PCP (Primary Care Physician)
 * status, appointments, and bypass on the PCP & Transportation tab.
 *
 * Mirrors canManageSensitiveResidentData's allow-list PLUS accounting_manager,
 * because accounting backs up the Resident Services Coordinator for PCP/intake
 * coordination. Kept SEPARATE from canManageSensitiveResidentData so granting
 * accounting PCP-edit does NOT also grant clinical alert/health-flag/MAR
 * edit/delete rights (those remain gated by canManageSensitiveResidentData).
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canEditPCP(functionalRole, platformRole) {
  if (
    functionalRole === "app_manager" ||
    functionalRole === "it_department" ||
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "compliance_manager" ||
    functionalRole === "home_admin" ||
    functionalRole === "home_director" ||
    functionalRole === "resident_services_coordinator" ||
    functionalRole === "accounting_manager" ||
    functionalRole === "home_overseer"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

// Resident row writes (PCP, dentist, language, alerts) are refused by the database for these seats since the
// 2026-12-27 resident-records lock (migration 20261227063000: only RSC, accounting, executives, Operations Manager,
// Home Director and Team Lead change resident records). Their Edit buttons are hidden so a save cannot fail.
// home_overseer is deliberately NOT here: her PCP edit was an earlier explicit decision and is an open question.
export const RESIDENT_RECORD_EDIT_BLOCKED_ROLES = ["it_department", "home_admin"];
export function canEditResidentRecordFields(functionalRole) {
  return !RESIDENT_RECORD_EDIT_BLOCKED_ROLES.includes(functionalRole);
}

/**
 * Scoped predicate for managing a resident's health flags (creating a new flag
 * TYPE and removing a flag from a resident) on the resident profile.
 *
 * Mirrors canEditPCP's allow-list (incl. accounting_manager, which backs up the
 * RSC). Kept SEPARATE from canManageSensitiveResidentData so granting accounting
 * health-flag management does NOT also grant clinical alert/MAR edit/delete
 * rights (those remain gated by canManageSensitiveResidentData). Assigning an
 * existing flag is intentionally NOT gated by this — it stays open to everyone.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canManageHealthFlags(functionalRole, platformRole) {
  if (
    functionalRole === "app_manager" ||
    functionalRole === "it_department" ||
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "compliance_manager" ||
    functionalRole === "home_admin" ||
    functionalRole === "home_director" ||
    functionalRole === "resident_services_coordinator" ||
    functionalRole === "accounting_manager"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

/**
 * Source-of-truth predicate for managing (add / edit / archive / restore)
 * expense categories on /expense-categories. VIEW stays open to all finance
 * roles that can reach the page; only this exec tier may mutate. Category
 * SELECTION in coding modals is unaffected and intentionally not gated here.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canManageExpenseCategories(functionalRole) {
  return ['executive_director', 'office_manager', 'app_manager'].includes(functionalRole);
}

/**
 * Source-of-truth predicate for SETTING or CLEARING the permanent
 * "DO NOT REHIRE" flag on a staff member.
 *
 * This is deliberately a NARROW, high-trust tier — narrower than ordinary staff
 * management. Once set, the flag hard-blocks scheduling and reactivation, and
 * clearing it is the entire escape hatch, so the SAME small tier governs both
 * set and clear. Home Directors and Team Leads (compliance_manager) manage
 * staff day to day but MUST NOT be able to clear a DO-NOT-REHIRE flag — that is
 * the whole point of the feature.
 *
 * Allowed: executive_director, office_manager, app_manager (the Owner, Troy —
 * always granted, per CLAUDE.md §10/§17.10). Everyone else is excluded.
 *
 * This is the CLIENT gate (shows/hides the control). The database is the real
 * authority: block_reactivate_do_not_rehire() rejects reactivation of a flagged
 * staff member regardless of client, and block_schedule_for_do_not_rehire()
 * rejects scheduling them. See 20260728000000_staff_do_not_rehire.sql.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @returns {boolean}
 */
export function canSetDoNotRehire(functionalRole, platformRole) {
  if (
    functionalRole === "executive_director" ||
    functionalRole === "office_manager" ||
    functionalRole === "app_manager"
  ) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

// ── Task module: edit / cancel / delete ─────────────────────────────────────
// The functional role fed to these predicates is resolved the same way every
// other Tasks-page role check resolves it — makeUserVisibility(...).roleFor(user)
// in src/lib/userVisibility.js (case-insensitive user_email join onto
// functional_assignment). Nothing new is introduced here.

/** Roles that may administer ANY task regardless of their relationship to it. */
const TASK_ADMIN_ROLES = new Set(["executive_director", "app_manager"]);

/** Roles that may edit / cancel ANY task (not delete, reopen or reassign): the home_director, whose database read standing is already all tasks. */
function isTaskEditAllRole(functionalRole) {
  return (typeof functionalRole === "string" ? functionalRole.trim().toLowerCase() : "") === "home_director";
}

/** True when the functional role administers every task (edit/cancel/delete). */
function isTaskAdminRole(functionalRole) {
  return TASK_ADMIN_ROLES.has(
    typeof functionalRole === "string" ? functionalRole.trim().toLowerCase() : "",
  );
}

/**
 * Who may EDIT (correct a typo, move the due date, reassign) or CANCEL a task.
 *
 * The people with legitimate standing over a task: whoever created it
 * (assigned_by), whoever has to sign it off (reviewer_id), plus the
 * executive_director / app_manager tier. Notably NOT the assignee — a person
 * cannot rewrite the definition of the work handed to them, or their own due
 * date.
 *
 * Status is a SEPARATE gate the caller applies (a terminal task is not editable).
 *
 * @param {{assigned_by?:string, reviewer_id?:string}|null|undefined} task
 * @param {{id?:string}|null|undefined} user  the acting user_profile
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canEditTask(task, user, functionalRole) {
  if (!task || !user?.id) return false;
  if (isTaskAdminRole(functionalRole)) return true;
  // Home Director (owner decision 2026-12-30): sees every task (public.can_see_task) and may now edit / cancel any of them, but NOT
  // a money approval request (task_type 'approval_request', which also carries the extension requests): those stay with the
  // executive tier and their named approvers. Delete, reopen and reassign are unchanged (canDeleteTask / canReassignTask).
  if (isTaskEditAllRole(functionalRole) && task.task_type !== "approval_request") return true;
  return task.assigned_by === user.id || task.reviewer_id === user.id;
}

/**
 * Cancel (soft close) carries the exact same standing as edit, EXCEPT a task a walkthrough made: only leadership cancels that one
 * (owner decision 2026-12-12; the database enforces it, see src/lib/walkthroughTaskCancel.js).
 */
export function canCancelTask(task, user, functionalRole) {
  if (isWalkthroughItemTask(task)) return canCancelWalkthroughTask(functionalRole);
  return canEditTask(task, user, functionalRole);
}

/**
 * Who may HARD DELETE a task — executive_director / app_manager ONLY. This
 * destroys the task and (via ON DELETE CASCADE) its whole comment + event
 * history, so it is deliberately a narrower tier than edit/cancel: the creator
 * and reviewer get the reversible path (cancel), not the irreversible one.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canDeleteTask(functionalRole) {
  return isTaskAdminRole(functionalRole);
}

/**
 * Who may REOPEN an approved task: the executive tier, plus the Home Director (owner decision 2026-12-30) on anything but a money
 * approval request. Delete stays executive-only. The database still refuses reopening a recurring copy for non-executives.
 */
export function canReopenTask(task, functionalRole) {
  if (isTaskAdminRole(functionalRole)) return true;
  return isTaskEditAllRole(functionalRole) && task?.task_type !== "approval_request";
}

/**
 * Who may CHANGE A TASK'S ASSIGNEE — the executive_director / app_manager
 * tier, or the holder of the operations routing token (OPERATIONS_ROLE, held
 * as an ADDITIONAL role on functional_assignment — see
 * src/lib/taskErrorFound.js).
 *
 * This is deliberately NARROWER than canEditTask. A task's creator and its
 * reviewer keep every other edit (title, due date, criteria, reviewer,
 * priority, description, links) but can no longer move the work to a different
 * person: reassignment is Operations' call, reached through the assignee's
 * "Request reassignment" (src/lib/taskReassignment.js). The same predicate
 * gates redirecting a department task (src/lib/taskDepartments.js).
 *
 * Exactly ONE seat is consulted for the operations token: the caller must pass
 * the signed-in user's additional_roles (AuthContext exposes them) — the
 * primary functionalRole alone never carries it.
 *
 * @param {string|null|undefined} functionalRole  primary functional role
 * @param {string[]} [additionalRoles]            functional_assignment.additional_roles
 * @returns {boolean}
 */
export function canReassignTask(functionalRole, additionalRoles = []) {
  if (isTaskAdminRole(functionalRole)) return true;
  if (isTaskEditAllRole(functionalRole)) return true; // Home Director (owner decision 2026-12-30)
  const held = [functionalRole, ...(Array.isArray(additionalRoles) ? additionalRoles : [])]
    .map((r) => (typeof r === "string" ? r.trim().toLowerCase() : ""))
    .filter(Boolean);
  return held.includes(TASK_REASSIGN_TOKEN);
}

// The operations routing token, spelled here rather than imported so this
// module's import graph stays exactly as it is (taskErrorFound.js is the owner
// of the constant; src/lib/__tests__/permissions.tasks.test.js pins the two
// strings together).
const TASK_REASSIGN_TOKEN = "operations";

/**
 * Who may MANUALLY ESCALATE a task — raise it to the person who owns the
 * outcome without waiting for the daily sweep's overdue threshold.
 *
 * Same standing as edit/cancel: the creator (assigned_by), the reviewer
 * (reviewer_id), or the executive_director / app_manager tier. Escalation only
 * raises visibility — it changes no task content, adds no work, and cannot be
 * used to move a due date — so it needs no tier of its own. The assignee is
 * excluded for the same reason they are excluded from edit: escalating your own
 * task to your own reviewer is a conversation, not a control.
 *
 * Status is a SEPARATE gate the caller applies (a terminal task is not
 * escalatable), exactly as with edit/cancel.
 *
 * @param {{assigned_by?:string, reviewer_id?:string}|null|undefined} task
 * @param {{id?:string}|null|undefined} user  the acting user_profile
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canEscalateTask(task, user, functionalRole) {
  // Unchanged by the 2026-12-30 Home Director edit standing: she edits and cancels, escalation stays with creator / reviewer / exec tier.
  if (isTaskEditAllRole(functionalRole) && !(task && user?.id && (task.assigned_by === user.id || task.reviewer_id === user.id))) return false;
  return canEditTask(task, user, functionalRole);
}

/**
 * Who may ACT on an executive approval request (approve / decline) and see the
 * Approvals tab: the executive_director / app_manager tier, exactly the same set
 * as TASK_ADMIN_ROLES above — an approval request is routed to that tier as a
 * GROUP and the first one to act resolves it for everyone.
 *
 * Deliberately role-only, with no per-task relationship clause (unlike
 * canEditTask, which also lets the creator and reviewer in): an approval request
 * has no reviewer, and filing one grants the requester no authority over it.
 *
 * NOTE: this does NOT block an exec from approving a request they raised
 * themselves — they are on the approver list by role, and nothing here looks at
 * assigned_to. If segregation of duties should forbid self-approval, that is a
 * policy decision to add here, not an accident of this predicate.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function canActOnApproval(functionalRole) {
  return isTaskAdminRole(functionalRole);
}

/**
 * Who may APPROVE or DECLINE one SPECIFIC approval request.
 *
 * Two ways in, and only two:
 *
 *   1. The GENERAL tier — canActOnApproval(functionalRole). They work the whole
 *      pending queue and may decide any request on it. Unchanged.
 *   2. The NAMED approver — this user is the person the requester pointed the
 *      request at (task.requested_approver_id === userId) AND their functional
 *      role is in NAMED_APPROVER_ROLES (src/lib/taskApprovals.js). A Home
 *      Director gets in this way and no other.
 *
 * A NAMED APPROVER'S AUTHORITY IS SCOPED TO THE ONE REQUEST POINTED AT THEM. It
 * grants nothing else: not task delete, not task edit, not the general approvals
 * queue, not any other pending request — every one of those keeps reading its
 * own predicate (canDeleteTask / canEditTask / canActOnApproval), and none of
 * them consults this one.
 *
 * NOTE this predicate is the ENFORCEMENT POINT, not a UI convenience: the RLS
 * policy on public.task is a blanket authenticated policy, so the database will
 * not turn away a decision from the wrong seat. Every Approve/Decline control
 * and every approval mutation must gate on this.
 *
 * A null requested_approver_id must NEVER match a null userId — an untargeted
 * request plus a not-yet-loaded user is not a named approver, it is two pieces
 * of missing data — so both are positively required before the ids are compared.
 *
 * @param {{requested_approver_id?:string}|null|undefined} opts.task
 * @param {string|null|undefined} opts.functionalRole
 * @param {string|null|undefined} opts.userId  the acting user's id
 * @returns {boolean}
 */
export function canDecideApproval({ task, functionalRole, userId } = {}) {
  if (canActOnApproval(functionalRole)) return true;
  if (!task || !userId) return false;
  if (!task.requested_approver_id) return false;
  if (task.requested_approver_id !== userId) return false;
  return NAMED_APPROVER_ROLES.includes(
    typeof functionalRole === "string" ? functionalRole.trim().toLowerCase() : "",
  );
}

/**
 * Check if a user can access a given path.
 * @param {string} functionalRole
 * @param {string} platformRole  "admin" | "user"
 * @param {string} path
 * @param {string[]} additionalRoles
 * @param {string[]} tabAccess - tab names the user has explicit access to
 */
export function canAccess(functionalRole, platformRole, path, additionalRoles = [], tabAccess = []) {
  // A dual-role holder (src/lib/dualRoles.js) holds that role in full, so its route list counts like a primary role's.
  additionalRoles = [...(Array.isArray(additionalRoles) ? additionalRoles : []), ...getDualRoles()];
  // AI Developer is a platform-administrator-only tool. Do not allow full-nav
  // functional roles, tab_access tokens, or blanket role grants to widen it.
  if (path === "/ai-developer") return platformRole === "admin";
  // Administrative Personnel resolves TOTALLY from the platform role — it both
  // denies and grants here, and returns before any other rule runs. Nothing
  // below can widen it (no blanket functional-role short-circuit, no tab_access
  // token, no ROLE_NAV_ACCESS entry) and nothing below can narrow it either:
  // an exec who also holds a functional role with a restrictive allow-list
  // (accounting_manager, compliance_manager, …) would otherwise fall through to
  // that list and be denied a page the server is happy to serve them. One rule,
  // byte-for-byte the same predicate as is_exec().
  if (ADMIN_PERSONNEL_PATHS.has(path)) return canAccessAdminPersonnel(platformRole);
  // ACH Setups resolves the same way, and for the same reasons — see the
  // comment on ACH_SETUP_PATH. It sits in the Payroll nav group but is NOT in
  // PAYROLL_PATHS: returning here means the payroll deny-guard below never runs
  // for it, which is intended. Exec-only is strictly narrower than the payroll
  // tier (which includes office_manager), so adding it there would be dead code
  // at best and a second, looser gate at worst.
  if (ACH_SETUP_PATHS.has(path)) return canAccessAchSetup(platformRole);
  // Cash Not Deposited per Home — exec-only on the primary functional role. See
  // canViewCashNotDepositedReport. Resolves totally here, before tab_access and
  // the blanket-role short-circuits below.
  // Normalized because React Router matches routes case-insensitively and
  // ignores a trailing slash: "/Cash-Not-Deposited/" renders this page too, and
  // must not slip past to a blanket-role grant.
  if (CASH_NOT_DEPOSITED_PATHS.has(String(path || "").toLowerCase().replace(/\/+$/, ""))) {
    return canViewCashNotDepositedReport(functionalRole);
  }
  // Security Policies — executives only, resolved totally here (before tab_access
  // and the blanket-role short-circuits). See canViewSecurityPolicies.
  if (isSecurityPoliciesPath(path)) return canViewSecurityPolicies(functionalRole);
  // Executive Overview — Team Lead is refused (see EXECUTIVE_OVERVIEW_PATH).
  // Deny-only: every other seat falls through to the rules below unchanged.
  if (
    String(path || "").toLowerCase().replace(/\/+$/, "") === EXECUTIVE_OVERVIEW_PATH &&
    isBlockedFromExecutiveOverview(functionalRole)
  ) {
    return false;
  }
  // Lawsuits — same shape: resolves totally here, before tab_access and the
  // blanket-role short-circuits (compliance_manager / office_manager would
  // otherwise be let in on functional role alone). See canViewLawsuits.
  if (isLawsuitsPath(path)) return canViewLawsuits(functionalRole);
  // Dropbox import — same shape, its own rule (canUseDropboxImport).
  if (isDropboxImportPath(path)) return canUseDropboxImport(functionalRole);
  // Recurring Tasks settings — same shape (canManageRecurringTasks).
  if (String(path || "").toLowerCase().replace(/\/+$/, "") === RECURRING_TASKS_PATH) return canManageRecurringTasks(functionalRole);
  // Permits & Projects — same shape, its own rule (canViewPermitsProjects).
  if (isPermitsProjectsPath(path)) return canViewPermitsProjects(functionalRole);
  // Licensing — same shape, its own rule (canViewLicensing; adds home_director).
  if (isLicensingPath(path)) return canViewLicensing(functionalRole);
  // Administrator Certificates — same shape, its own rule (canViewAdminCertificates; opens home_director explicitly).
  if (isAdminCertPath(path)) return canViewAdminCertificates(functionalRole);
  // Weekly Birthday Report — same shape, its own rule (canViewBirthdayReport).
  if (isBirthdayReportPath(path)) return canViewBirthdayReport(functionalRole);
  // Care Home Reports — same shape, decided by the report list (canViewCareHomeReports).
  if (isCareHomeReportsPath(path)) return canViewCareHomeReports(functionalRole);
  // Overseer calendar — same shape, its own rule (canViewOverseerCalendar).
  if (isOverseerCalendarPath(path)) return canViewOverseerCalendar(functionalRole);
  // Weekly Insurance Check — same shape, its own rule (canRecordWeeklyInsuranceCheck).
  if (isWeeklyInsuranceCheckPath(path)) return canRecordWeeklyInsuranceCheck(functionalRole);
  // Check Deposits — same shape, its own rule (canUseCheckDeposits).
  if (isCheckDepositsPath(path)) return canUseCheckDeposits(functionalRole, additionalRoles);
  // Civil Penalties — same shape, its own rule (canPayCivilPenalties).
  if (isCivilPenaltiesPath(path)) return canPayCivilPenalties(functionalRole, additionalRoles);
  // Office Files — same shape, its own rule (canUseOfficeFiles).
  if (isOfficeFilesPath(path)) return canUseOfficeFiles(functionalRole, additionalRoles);
  // Outside Placements — same shape, its own rule (canViewOutsidePlacements).
  if (isOutsidePlacementsPath(path)) return canViewOutsidePlacements(functionalRole, additionalRoles);
  // Block payroll paths for everyone except the payroll role-tier
  // (canAccessPayroll) OR a user whose tab grant explicitly covers the path.
  // This is a DENY-GUARD: it only prevents access; the positive grant for a tab
  // is produced by the tab_access block below (unchanged). canAccessPayroll and
  // its callers are untouched — so it_department (in the tier but with no
  // downstream grant) still resolves to no-access, exactly as before.
  if (
    PAYROLL_PATHS.has(path) &&
    !canAccessPayroll(functionalRole) &&
    !(Array.isArray(tabAccess) && tabAccess.flatMap(expandTabToken).some(allowedPath => {
      if (allowedPath === path) return true;
      const pattern = allowedPath.replace(/:[^/]+/g, "[^/]+");
      return new RegExp(`^${pattern}$`).test(path);
    }))
  ) return false;
  // Block app-manager-only paths for everyone else (incl. executive_director).
  if (APP_MANAGER_ONLY_PATHS.has(path) && functionalRole !== "app_manager") return false;
  // Block security paths for everyone except it_department, app_manager, executive_director
  if (SECURITY_PATHS.has(path) && !canAccessSecurity(functionalRole)) return false;
  // Block the audit log for everyone outside its four-role tier. This MUST run
  // before the blanket-grant checks below, because office_manager gets blanket
  // access there but is NOT in the audit-read tier.
  if (AUDIT_LOG_PATHS.has(path) && !canReadAuditLog(functionalRole)) return false;
  // Block the collections cadence for everyone outside its read tier. Like the
  // audit-log guard above, this MUST run before the blanket-grant checks:
  // office_manager and compliance_manager return true there on functional role
  // alone, and RLS would hand them an empty table.
  if (
    COLLECTIONS_CADENCE_PATHS.has(path) &&
    !canReadCollectionsCadence(functionalRole, platformRole, additionalRoles)
  ) return false;
  // office_manager has access to system settings (same as executive_director)
  // Block bank-import paths for everyone except the explicitly-allowed finance roles.
  if (BANK_IMPORT_PATHS.has(path) && !canAccessBankImport(functionalRole)) return false;

  // Team Hub (internal knowledge base) is available to EVERY authenticated role
  // — including caregivers and it_department, who otherwise have a restricted
  // allow-list. Grant it before the role-specific logic so no role is excluded.
  // Covers the landing (/team-hub) and article routes (/team-hub/article/:slug).
  if (path === "/team-hub" || path.startsWith("/team-hub/")) return true;

  // Help & Support (in-app help desk) is available to EVERY authenticated role,
  // including caregivers and it_department. Grant it before the role-specific
  // logic so no role is excluded. Covers the landing (/support) and the ticket
  // detail routes (/support/:ticketId).
  if (path === "/support" || path.startsWith("/support/")) return true;

  // Tasks (general-purpose task module) is available to EVERY authenticated
  // role — no role gating in v1 (anyone can assign to anyone). Grant it before
  // the role-specific logic so no role is excluded, mirroring /team-hub and
  // /support above.
  if (path === "/tasks" || path.startsWith("/tasks/")) return true;

  // Links (role-gated directory of outside documents) is available to EVERY
  // authenticated role, mirroring /team-hub, /support and /tasks above. The
  // ROUTE is deliberately open: the real gating lives in RLS on external_link,
  // which only returns the rows whose allowed_roles include the caller's
  // functional role (the exec tier sees all of them). A route gate here would
  // be the wrong layer — every seat has SOME links, just not the same ones.
  if (path === "/links" || path.startsWith("/links/")) return true;

  // Receipt upload link (/submit-receipt/:token) is open at the ROUTE layer to
  // EVERY signed-in role, like /links above. A cardholder's link may be forwarded
  // to whoever holds the card (caregiver, overseer, Home Director...) and none
  // of them is in ROLE_NAV_ACCESS for it, so a route gate here showed them
  // "Access Denied". The real gate is in the database: receipt_pending has row
  // security with finance-only policies, and the page reads and submits ONLY
  // through receipt_submission_get / receipt_submission_submit, which need the
  // link's secret code. Opening the route grants no finance page: /receipts-review
  // and the rest stay gated exactly as before.
  if (path.startsWith("/submit-receipt/") && path.length > "/submit-receipt/".length) return true;

  // Functional role always wins for nav filtering.
  // Platform "admin" alone does NOT bypass nav — only app_manager functional role does.
  // it_department is intentionally NOT a blanket-grant role: it is restricted to
  // its explicit Security + Communications allow-list in ROLE_NAV_ACCESS below.
  if (functionalRole === "app_manager") return true;
  if (functionalRole === "executive_director") return true;
  if (functionalRole === "office_manager") return true;
  if (functionalRole === "compliance_manager") return true;

  // No functional role assigned: fall back to platform admin check
  if (!functionalRole) {
    if (platformRole === "admin") return true;
    return path === "/";
  }

  // Check tab_access grants — if user has explicit tab access, check if path is in that tab
  if (Array.isArray(tabAccess) && tabAccess.length > 0) {
    const tabPaths = tabAccess.flatMap(expandTabToken);
    const pathIsInTab = tabPaths.some(allowedPath => {
      if (allowedPath === path) return true;
      const pattern = allowedPath.replace(/:[^/]+/g, "[^/]+");
      return new RegExp(`^${pattern}$`).test(path);
    });
    if (pathIsInTab) return true;
  }

  // Build union of allowed paths from primary + additional roles
  const allRoles = [functionalRole, ...additionalRoles].filter(Boolean);
  const allAllowedPaths = allRoles.flatMap(role => ROLE_NAV_ACCESS[role] || []);

  if (allAllowedPaths.length === 0) return path === "/";

  return allAllowedPaths.some(allowedPath => {
    if (allowedPath === path) return true;
    const pattern = allowedPath.replace(/:[^/]+/g, "[^/]+");
    return new RegExp(`^${pattern}$`).test(path);
  });
}

// ── Sidebar nav-group visibility (default deny) ──────────────────────────────
// The sidebar decides GROUP visibility separately from route-guarding. A group
// renders only via a REAL grant — never because a role is a blanket short-circuit
// in canAccess. Two predicates below give buildNavGroups exactly that:
//
//   • hasFullNavAccess  — the seats that see EVERY nav group. These are the
//     blanket-grant roles whose sidebar SHOULD be the whole app. NOTE this set
//     is DELIBERATELY smaller than the blanket set inside canAccess: it excludes
//     `compliance_manager` (relabeled "Team Lead"). compliance_manager keeps its
//     blanket ROUTE access in canAccess (unchanged — its guards/actions are
//     untouched), but its SIDEBAR is tab_access-gated like every other non-full
//     seat. This is the fix for the "Team Lead sees Billing/Bank Activity/Reports/
//     Setup/System/System Settings" bug.
//
//   • hasExplicitRouteAccess — allow-list membership WITHOUT the blanket
//     short-circuit. A role whose ROLE_NAV_ACCESS is `null` (blanket) contributes
//     NOTHING here, so compliance_manager resolves to "no explicit route grants"
//     and its groups come purely from tab_access. Array allow-list roles
//     (accounting_manager, placement_agent, resident_services_coordinator, home_*,
//     it_department, caregiver) behave exactly as before.

// Roles whose sidebar is the ENTIRE operational nav (every group renders).
const FULL_NAV_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
]);

/**
 * True when the seat should see every nav group (blanket sidebar). Mirrors the
 * "no functional role + platform admin" fallback in canAccess. compliance_manager
 * is intentionally excluded — see the note above.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 * @returns {boolean}
 */
export function hasFullNavAccess(functionalRole, platformRole) {
  if (FULL_NAV_ROLES.has(functionalRole)) return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

/**
 * True when `path` is reached through an EXPLICIT ROLE_NAV_ACCESS allow-list
 * entry for the given roles. A `null` (blanket) allow-list contributes nothing,
 * so this never fires for the blanket short-circuit roles — it is the signal the
 * sidebar uses to default-deny groups for non-full-nav seats.
 *
 * @param {string|null|undefined} functionalRole
 * @param {string[]} additionalRoles
 * @param {string} path
 * @returns {boolean}
 */
export function hasExplicitRouteAccess(functionalRole, additionalRoles = [], path) {
  const allRoles = [functionalRole, ...additionalRoles].filter(Boolean);
  const allowed = allRoles.flatMap(r => (Array.isArray(ROLE_NAV_ACCESS[r]) ? ROLE_NAV_ACCESS[r] : []));
  return allowed.some(allowedPath => {
    if (allowedPath === path) return true;
    const pattern = allowedPath.replace(/:[^/]+/g, "[^/]+");
    return new RegExp(`^${pattern}$`).test(path);
  });
}

/** Default landing page per role */
export const ROLE_DEFAULT_LANDING = {
  accounting_manager: "/finance-dashboard",
  resident_services_coordinator: "/pending-activations",
  it_department: "/security-dashboard",
};

/** Roles that have full unrestricted access (no facility filter, no nav filter) */
// NOTE: it_department was removed here — it is now restricted to Security +
// Communications via ROLE_NAV_ACCESS. (This set is documentation only; it is not
// consulted by canAccess, so this edit has no functional effect on gating.)
export const FULL_ACCESS_ROLES = new Set(["executive_director", "office_manager", "compliance_manager", "app_manager"]);

// ── Resident Notes RBAC ──────────────────────────────────────────────────────
// NOTE ON ROLE NAMING: CLAUDE.md §10 lists "Operations Supervisor" — the code
// identifier for that role is `office_manager`, which is authoritative here.
//
// The five note types. Do NOT add types beyond these five.
export const NOTE_TYPES = [
  "care",
  "billing_general",
  "billing_collections",
  "administrative",
  "internal",
];

// Explicit read+write matrix (read and write are identical per product decision:
// any role that can read a note_type can also author it).
//
// This is an explicit whitelist. There is NO admin / executive_director / FULL_ACCESS
// fallthrough — roles not present here (including `it_department`) get NO note
// access at all. Unlisted role => [].
const ALL_NOTE_TYPES = Object.freeze([...NOTE_TYPES]);
export const NOTE_TYPE_MATRIX = Object.freeze({
  caregiver: ["care"],
  home_overseer: ["care"], // Administrator Overseer: care notes only
  placement_agent: ALL_NOTE_TYPES, // owner decision 2026-11-12: full resident-tab access (PIN-locked items stay locked via canAccessSSN)
  accounting_manager: ALL_NOTE_TYPES,
  home_admin: ALL_NOTE_TYPES,
  home_director: ALL_NOTE_TYPES,
  office_manager: ALL_NOTE_TYPES,
  executive_director: ALL_NOTE_TYPES,
  app_manager: ALL_NOTE_TYPES,
  resident_services_coordinator: ALL_NOTE_TYPES,
  // compliance_manager (Team Lead): all five types, read and write — owner
  // decision 2026-12-10, reversing the earlier explicit exclusion. This grants
  // VIEW and ADD only. Deleting is a separate rule in notesAccess.js
  // (canSoftDeleteNote) and in the note_soft_delete RPC, and neither is changed
  // here, so a Team Lead can still only delete their own note inside the usual
  // one-hour author window.
  compliance_manager: ALL_NOTE_TYPES,
});

/**
 * Source-of-truth predicate for resident-note access by type.
 * Read and write share the same matrix; `action` is accepted for call-site clarity
 * and future divergence but does not change the result today.
 *
 * Inline-copied byte-for-byte into each Deno backend function that gates note
 * access (snoozeFollowUp, completeFollowUp, reassignFollowUp, requestSnoozeApproval,
 * softDeleteNote). If this changes, update every backend copy (grep for
 * `canAccessNoteType`).
 *
 * @param {string|null|undefined} role  functional role identifier
 * @param {string} noteType  one of NOTE_TYPES
 * @param {"read"|"write"} [action]  accepted for clarity; same matrix either way
 * @returns {boolean}
 */
export function canAccessNoteType(role, noteType, action = "read") {
  const allowed = NOTE_TYPE_MATRIX[role];
  if (!allowed) return false;
  return allowed.includes(noteType);
}

/** Roles that MUST be scoped to their assigned facilities */
// home_director / care_home_director intentionally NOT scoped: they are treated
// as ordinary back-office roles with all-facility access (allowedFacilityIds =
// null at bootstrap). Removing them here also drops the CaregiverPortal
// "No facility assigned" gate. Their behavioral role-permissions are unchanged.
export const FACILITY_SCOPED_ROLES = new Set(["caregiver", "care_home_staff", "care_home_admin", "home_admin", "home_overseer"]);

/**
 * Human-readable DISPLAY labels for functional roles.
 *
 * IMPORTANT: the keys are the literal, canonical role strings used everywhere
 * for permissions, gating, SSN access, and role-assignment writes. NEVER rename
 * a key — this map only controls the visible text shown to users. e.g.
 * `accounting_manager` stays `accounting_manager` in code but renders as
 * "Accountant" in dropdowns, profile/header, badges, etc.
 *
 * Only roles whose display text differs from a plain Title-Case humanization of
 * the role string need an entry here; `roleDisplayName()` falls back to
 * Title-Case for anything not listed.
 */
export const ROLE_LABELS = {
  // ⚠️ DISPLAY-ONLY LABEL OVERRIDE — added June 2026.
  // The functional role string is STILL "accounting_manager" everywhere that matters
  // (permissions.js, canAccessSSN allow-list + backend RPC copies, functional_assignment, AdminUsers dropdown VALUE).
  // We ONLY relabel the visible text to "Accountant" because that seat is an accountant, not a manager.
  // If you're confused why the UI says "Accountant" but the role is accounting_manager — this is why. Nothing functional changed.
  accounting_manager: "Accountant",
  it_department: "IT Department",
  // My Homes overseer portal. Never reuse home_admin for this seat.
  home_overseer: "Administrator Overseer",
  // DISPLAY-ONLY relabel (July 2026): the seat formerly shown as "Compliance
  // Manager" is now called "Team Lead". The canonical functional-role VALUE is
  // STILL "compliance_manager" everywhere that matters (permissions logic,
  // functional_assignment.assigned_role, dashboards, banners, tests) — no user
  // is assigned to it and nothing functional changed; only the visible text.
  compliance_manager: "Team Lead",
  // ROUTING TOKEN, not a seat. Held as an ADDITIONAL role by the Operations
  // lead so Error Found reports route to them — see src/lib/taskErrorFound.js
  // and docs/TASK_ERROR_FOUND_ROUTING.md. Grants no access on its own.
  operations: "Operations",
};

/** The platform owner's login id (Troy). Same id as OWNER_USER_ID in the edge functions. */
export const PLATFORM_OWNER_USER_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";

/** Whether a login id may be offered in a person picker to this viewer. The owner's name is not shown to Administrator Overseers. */
export function canSeePersonInPicker(viewerRole, personId) {
  return !(viewerRole === "home_overseer" && personId === PLATFORM_OWNER_USER_ID);
}

/** My Homes overseer portal: the Administrator Overseer seat. */
export function canUseOverseerPortal(role) {
  return role === "home_overseer";
}

/** Leadership as the overseer portal defines it (they see the new tabs read-only, never get a walkthrough task). */
export const OVERSEER_LEADERSHIP_ROLES = ["executive_director", "app_manager", "home_director", "compliance_manager"];
export function isOverseerLeadershipRole(role) {
  return OVERSEER_LEADERSHIP_ROLES.includes(role);
}

/**
 * Returns the human-readable label for a functional role string.
 * Use this anywhere a role is shown to a user instead of formatting inline.
 *
 * @param {string|null|undefined} role  canonical functional role string
 * @returns {string} display label (Title-Case fallback for unmapped roles)
 */
export function roleDisplayName(role) {
  if (!role) return "";
  return ROLE_LABELS[role] || role.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * DISPLAY-ONLY per-user role label override.
 *
 * `user_profile.display_role_label` is a nullable text column. When it holds a
 * non-blank value it is the label to render for THAT USER in place of their
 * role label. When it is null/blank (the normal case) this falls straight back
 * to `roleDisplayName(role)`.
 *
 * This is presentation only. It never affects permissions, gating, RLS, or any
 * stored role value — the canonical functional role string is unchanged and is
 * still what every access check reads. Never branch on the returned string.
 *
 * The override is DATA-DRIVEN: the code never knows which user is relabelled.
 *
 * Use this wherever a SPECIFIC USER's role is shown (sidebar badge, note /
 * activity bylines, task attribution, per-user table cells). For a generic list
 * of role OPTIONS (a role-assignment dropdown, a role filter, a permissions
 * matrix) there is no user in context — keep using `roleDisplayName(role)`.
 *
 * @param {string|null|undefined} role           canonical functional role string
 * @param {string|null|undefined} overrideLabel  user_profile.display_role_label
 * @returns {string} the label to display ("" when there is nothing to show)
 */
export function displayRoleFor(role, overrideLabel) {
  const override = typeof overrideLabel === "string" ? overrideLabel.trim() : "";
  return override || roleDisplayName(role);
}
