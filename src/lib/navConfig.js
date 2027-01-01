// Sidebar / drawer navigation config.
// Extracted from src/components/Layout.jsx during Phase 2 of the mobile build
// so the mobile drawer and desktop sidebar share a single source of truth.
//
// This module exports:
//   - ALL_NAV_ITEMS, SECURITY_NAV_ITEMS, IT_COMMUNICATIONS_NAV_ITEMS, CAREGIVER_NAV — raw configs
//   - CARE_HOME_ROLES — Set of functional roles that get the caregiver-specific sidebar
//   - GROUP_ORDER — canonical ordering for nav groups
//   - buildNavGroups(functionalRole, platformRole, additionalRoles, tabAccess) — produces the
//     filtered, grouped nav for a user
//   - isItemActive(item, location) — whether a given nav item matches the current route
//
// No JSX in this file; icons are imported as component references and rendered
// by whichever surface consumes the config (desktop sidebar, mobile drawer).

import {
  Building2, Users, Kanban, CalendarCheck2, DollarSign, UserCog, Trash2,
  CalendarDays, CalendarOff, Clock, LayoutDashboard, ShieldCheck, DatabaseZap,
  ClipboardList, ClipboardCheck, FileText, BarChart2,
  MapPin, Bed, Briefcase, AlertTriangle, AlertOctagon, Receipt, TrendingUp, Settings,
  UserCheck, Home, ArrowLeftRight, ArrowDownToLine, SearchX, Shield, LinkIcon, Zap,
  Stethoscope, CreditCard, Scale, Award, CheckCircle, Upload, MessageSquare, Bell, Mic,
  Camera, Phone, Wrench, BookOpen, UtensilsCrossed, FolderOpen, Repeat, LayoutGrid,
  GraduationCap, History, PauseCircle, LifeBuoy, Wallet, BadgeDollarSign,
  Landmark, Gavel, Tag, CalendarClock, Banknote, HandCoins, Ambulance, Cake, HeartHandshake, BadgeCheck,
} from "lucide-react";
import {
  canAccess, canAccessSecurity, canViewSecurityPolicies, hasFullNavAccess, hasExplicitRouteAccess,
  canAccessAdminPersonnel, ADMIN_PERSONNEL_PATH,
  canAccessAchSetup, ACH_SETUP_PATH,
  canViewLawsuits, LAWSUITS_PATH, canUseDropboxImport, DROPBOX_IMPORT_PATH, canManageRecurringTasks, RECURRING_TASKS_PATH,
  canViewPermitsProjects, PERMITS_PROJECTS_PATH,
  canViewLicensing, LICENSING_PATH,
  canViewAdminCertificates, ADMIN_CERT_PATH,
  canViewBirthdayReport, BIRTHDAY_REPORT_PATH,
  canViewCareHomeReports, CARE_HOME_REPORTS_PATH,
  canRecordWeeklyInsuranceCheck, WEEKLY_INSURANCE_CHECK_PATH,
  canUseCheckDeposits, CHECK_DEPOSITS_PATH, canPayCivilPenalties, CIVIL_PENALTIES_PATH, canUseOfficeFiles, OFFICE_FILES_PATH,
  canViewOutsidePlacements, OUTSIDE_PLACEMENTS_PATH,
  canViewOverseerCalendar,
  hasPayoutPageGrant,
} from "@/lib/permissions";
import { CALENDAR_PATH, CALENDAR_OVERSEER_ROLE, isCalendarStaffSeat, isCalendarExec } from "@/lib/overseerCalendar";
import { childToken, findChildKeyForPath, canonicalChildKey } from "@/lib/tabAccessConfig";
import { isRestrictedAlertRole, RESTRICTED_HIDDEN_CATEGORIES } from "@/lib/alertVisibility";

export const ALL_NAV_ITEMS = [
  { group: null, label: "Dashboard", path: "/", icon: LayoutDashboard },
  // Team Hub — internal knowledge base. Ungrouped (top-level, like Dashboard);
  // visible to every authenticated role via the universal /team-hub grant in
  // permissions.canAccess.
  { group: null, label: "Team Hub", path: "/team-hub", icon: GraduationCap },
  // Help & Support — in-app help desk / ticketing. Ungrouped (top-level, like
  // Dashboard / Team Hub); visible to every authenticated role via the
  // universal /support grant in permissions.canAccess.
  { group: null, label: "Help & Support", path: "/support", icon: LifeBuoy, supportBadge: true },
  // Tasks — general-purpose task module. Ungrouped (top-level, like Dashboard /
  // Team Hub / Help & Support); visible to every authenticated role via the
  // universal /tasks grant in permissions.canAccess (no role gating in v1).
  { group: null, label: "Tasks", path: "/tasks", icon: ClipboardCheck, tasksBadge: true },
  // Chat — Internal Chat only (no email). This top-level copy is shown ONLY to the Administrator Overseer, who has no Communications
  // group; every other seat has "Chat" in the Communications group, directly under Emails (buildNavGroups keeps exactly one copy).
  { group: null, label: "Chat", path: "/team-chat", icon: MessageSquare, chatBadge: true },
  // Links — role-gated directory of outside documents (Google Sheets etc).
  // Ungrouped (top-level, like Dashboard / Team Hub / Help & Support / Tasks);
  // visible to every authenticated role via the universal /links grant in
  // permissions.canAccess. Which LINKS a seat actually sees is decided by RLS
  // on external_link, not by this nav entry.
  { group: null, label: "Links", path: "/links", icon: LinkIcon },
  // Licensing — TOP-LEVEL (not in the Executive group, which a home_director
  // cannot see). canViewLicensing: executive_director, app_manager,
  // home_director — the client twin of the database's is_licensing_access().
  { group: null, label: "Licensing", path: LICENSING_PATH, icon: ShieldCheck },

  { group: "Alerts", label: "All Alerts", path: "/alerts", icon: Bell, badge: "all" },
  { group: "Alerts", label: "Billing Alerts", path: "/alerts?category=billing", icon: AlertTriangle, badge: "billing" },
  { group: "Alerts", label: "Finance Alerts", path: "/alerts?category=finance", icon: DollarSign, badge: "finance" },
  { group: "Alerts", label: "Compliance Alerts", path: "/alerts?category=compliance", icon: ShieldCheck, badge: "compliance" },
  { group: "Alerts", label: "Insurance Alerts", path: "/alerts?category=insurance", icon: ShieldCheck, badge: "insurance" },
  { group: "Alerts", label: "Placement Alerts", path: "/alerts?category=placement", icon: AlertTriangle, badge: "placement" },
  { group: "Alerts", label: "System Alerts", path: "/alerts?category=system", icon: AlertTriangle, badge: "system" },
  { group: "Alerts", label: "Task Alerts", path: "/alerts?category=task", icon: ClipboardCheck, badge: "task" },

  { group: "Placement", label: "Placement Pipeline", path: "/pipeline",          icon: Kanban },
  { group: "Placement", label: "Pending Activations", path: "/pending-activations", icon: AlertTriangle },
  { group: "Placement", label: "Vacancy Tracker",     path: "/vacancy-tracker",   icon: Bed },
  { group: "Placement", label: "Facility Matching",  path: "/facility-matching", icon: Home },
  { group: "Placement", label: "Backfill Planning",  path: "/backfill",          icon: CalendarCheck2 },
  // Outside Placements — canViewOutsidePlacements, the client twin of public.can_view_outside_placements().
  { group: "Placement", label: "Outside Placements", path: OUTSIDE_PLACEMENTS_PATH, icon: Receipt },

  { group: "Residents", label: "Resident Directory", path: "/residents",   icon: Users },
  { group: "Residents", label: "Residents on Hold",  path: "/residents-on-hold", icon: PauseCircle },
  { group: "Residents", label: "Assignments",        path: "/assignments", icon: ArrowLeftRight },
  { group: "Residents", label: "Roster",             path: "/roster",      icon: ClipboardList },
  { group: "Residents", label: "Transfers",          path: "/transfers",   icon: ArrowLeftRight },

  { group: "Facilities", label: "Care Homes",         path: "/facilities",         icon: Building2 },
  // Overseer calendar (owner 2026-12-22; sits directly under Care Homes by his request): Leadership's Team calendar and the overseer's own. Shown by role (navHardGate); for an
  // overseer, Layout and the phone drawer also hide it while the page switch is closed (calendarOpenFor).
  { group: "Facilities", label: "Overseer Calendar",  path: CALENDAR_PATH,         icon: CalendarDays },
  { group: "Facilities", label: "Room & Board",      path: "/bed-lease",          icon: Briefcase },
  // Company offices (SSC main office, SSP office): the Company Offices tab of the Facilities page. Same /facilities route and gate as Care Homes.
  { group: "Facilities", label: "Company Offices",    path: "/facilities?tab=offices", icon: Building2 },
  { group: "Facilities", label: "Partner Facilities", path: "/partner-facilities", icon: MapPin },

  { group: "Workforce", label: "Staff Directory",       path: "/staff",                          icon: UserCog },
  { group: "Workforce", label: "Scheduling",            path: "/scheduling",                     icon: CalendarDays },
  { group: "Workforce", label: "Time Clock",            path: "/timelogs",                       icon: Clock },
  { group: "Workforce", label: "Timesheets",           path: "/timesheets",                     icon: ClipboardCheck },
  { group: "Workforce", label: "Timecard Approval",     path: "/timecard-approval",              icon: FileText },
  { group: "Workforce", label: "Unavailability",       path: "/unavailability",                 icon: CalendarOff },
  { group: "Workforce", label: "Training",              path: "/training-dashboard",             icon: Award },
  { group: "Workforce", label: "Attendance Exceptions", path: "/attendance-exceptions",          icon: AlertTriangle },
  { group: "Workforce", label: "Attendance Alerts",     path: "/attendance-alerts",              icon: Bell, attendanceBadge: true },
  { group: "Workforce", label: "Staff Data Health",     path: "/staff-data-health",              icon: Stethoscope },
  // Administrator Certificates (CCLD RCFE). Hard, both-directions role filter in buildNavGroups below
  // (canViewAdminCertificates): the five seats see it even where they hold only part of Workforce
  // (home_director) or a tab-grant-only sidebar (compliance_manager); nobody else does, whatever grants they hold.
  { group: "Workforce", label: "Administrator Certificates", path: ADMIN_CERT_PATH,              icon: BadgeCheck },

  // ── Payroll (pay-rate tier only — gated by canViewPayRates / PAYROLL_PATHS) ──
  // Moved out of Workforce so pay data is a distinct, role-locked section.
  // "Contractors" is the filtered vendor view (people paid for labour), NOT the
  // old contractor self-portal (/contractor-portal).
  { group: "Payroll", label: "Payout Preview",       path: "/payout-preview",                 icon: DollarSign },
  // The payout RUN is the operation the preview only ever described: one run
  // per company per pay period, carried from draft through approval, payment
  // and close. Marking a worker paid here writes their check_register row and
  // their contractor_payment ledger row, so the money shows up in
  // reconciliation and on the 1099 without a second hand-entry.
  { group: "Payroll", label: "Payout Runs",          path: "/payout-runs",                    icon: Banknote },
  // Recording contractor money, one payment at a time: the Outstanding tab, the
  // payment history and the unreconciled backlog. It sat under Workforce
  // "because that is where the office is when a caregiver needs paying" — and
  // it took a read of this file to find it. An operator recording a payment is
  // doing payroll work; it is gated exactly like the rest of this group
  // (/payments is in PAYROLL_PATHS, the page sits behind PayrollAccessGuard)
  // and it lives next to Payout Runs, which records the same money in bulk.
  // Label and route are unchanged.
  { group: "Payroll", label: "Payments",             path: "/payments",                       icon: Banknote },
  // Civil Penalties (owner: "a payout screen for payroll") — NOT in PAYROLL_PATHS: accounting pays these, so the gate is
  // canPayCivilPenalties (primary or backup role), the client twin of public.can_pay_civil_penalties().
  { group: "Payroll", label: "Civil Penalties",      path: CIVIL_PENALTIES_PATH,              icon: Gavel },
  // Repayable worker advances. Listed here rather than under Workforce because
  // the lending company decides which payout the repayment comes off and which
  // 1099 it lands on — it is a payroll question, not an HR one.
  { group: "Payroll", label: "Advances",             path: "/loans",                          icon: HandCoins },
  { group: "Payroll", label: "Payroll Dashboard",    path: "/payroll-dashboard",              icon: LayoutDashboard },
  { group: "Payroll", label: "Disbursement Export",  path: "/contractor-disbursement-export", icon: DatabaseZap },
  { group: "Payroll", label: "Contractors",          path: "/contractors",                    icon: Briefcase },
  // Year-end rollup of everything paid out, by recipient: the disbursement
  // ledger (class A) alongside the cash-not-deposited allocation split (class B).
  { group: "Payroll", label: "Year-End Payout Summary", path: "/payout-summary",              icon: Receipt },
  // Year-end 1099 report: one row per payee per form (NEC / MISC rent), with
  // the reporting threshold and W-9 status. Reads the 1099 ledger plus
  // contractor checks, never a stored total.
  { group: "Payroll", label: "1099 Report",          path: "/form-1099-report",               icon: FileText },
  { group: "Payroll", label: "1099 Filing",          path: "/form-1099-filing",               icon: FileText },
  // Resident transportation drivers (Gina, Jim, Compass, write-ins): twice-
  // monthly preview by LLC and driver, and Record Payment, which writes the
  // check register + 1099 ledger rows. Same tier as the rest of the group.
  { group: "Payroll", label: "Transportation Payouts", path: "/transportation-payouts",       icon: Ambulance },
  // What is owed for each placement (Mike Her / Jose Aranda, outside companies,
  // placement fees). Phase A records no payment. PAYROLL_PATHS.
  { group: "Payroll", label: "Placement Payouts",      path: "/placement-payouts",             icon: HeartHandshake },
  { group: "Payroll", label: "Maintenance Payouts",    path: "/maintenance-payouts",           icon: Wrench },
  // Per-person payout statement PDFs, one per paying company. PAYROLL_PATHS.
  { group: "Payroll", label: "1099 Payout Statements", path: "/payout-statements",            icon: FileText },
  // Grouped with Payroll because that is where the operator already is when pay
  // is on their mind, but gated HARDER than the rest of the group: exec-only,
  // decided by the platform role in buildNavGroups below and in canAccess. The
  // rows carry pay exposure and bank account last-4 across companies.
  { group: "Payroll", label: "ACH Setups",           path: ACH_SETUP_PATH,                    icon: Landmark, achSetupBadge: true },

  // ── Executive (was labelled "Administrative") ─────────────────────────────
  // The group LABEL is the only thing the rename changed. Every item here is
  // gated PER PAGE by its own hard filter in buildNavGroups (and the matching
  // deny-guard in canAccess) — never by the group. "Executive" is absent from
  // tabAccessConfig.AVAILABLE_TABS, so no tab_access token can light anything
  // in it. Room is left for later PRs: "Projects / Permits" (executives only)
  // goes here with its own predicate; "Licensing & New RCFEs" (executives +
  // Home Director) is planned as its own TOP-LEVEL item, not in this group.
  //
  // Executive-only directory of non-caregiver personnel. Deliberately NOT under
  // Workforce — these people are not in the caregiver staff directory.
  { group: "Executive", label: "Owners", path: ADMIN_PERSONNEL_PATH, icon: Landmark },
  // Lawsuits — canViewLawsuits (primary role executive_director / app_manager),
  // the client twin of the database's is_legal_exec().
  { group: "Executive", label: "Lawsuits", path: LAWSUITS_PATH, icon: Scale },
  // Permits & Projects — canViewPermitsProjects (today the same seats as
  // Lawsuits), the client twin of the database's is_exec_projects_access().
  { group: "Executive", label: "Permits & Projects", path: PERMITS_PROJECTS_PATH, icon: ClipboardList },
  // Dropbox import — canUseDropboxImport (executive_director / app_manager), twin of public.can_use_dropbox_import().
  { group: "Executive", label: "Dropbox Import", path: DROPBOX_IMPORT_PATH, icon: FolderOpen },
  // Recurring Tasks settings — canManageRecurringTasks (executive_director / app_manager), twin of can_manage_recurring_tasks().
  { group: "Executive", label: "Recurring Tasks", path: RECURRING_TASKS_PATH, icon: Repeat },

  { group: "System", label: "AI Developer", path: "/ai-developer", icon: Wrench },
  { group: "System", label: "System Health", path: "/system-health", icon: ShieldCheck },
  { group: "System", label: "Impersonation Audit", path: "/admin/impersonation-audit", icon: Shield },

  { group: "Compliance", label: "Compliance Queue", path: "/intake-queue/compliance", icon: ClipboardCheck },
  // Weekly Insurance Check — canRecordWeeklyInsuranceCheck (primary role), the
  // client twin of public.can_record_weekly_insurance_check(). Layout also hides
  // it behind the launch switch (useWeeklyInsuranceCheckVisibility).
  { group: "Compliance", label: "Weekly Insurance Check", path: WEEKLY_INSURANCE_CHECK_PATH, icon: ShieldCheck },

  // ── Billing (Money In) ──────────────────────────────────────────────────────
  // Portal Queue + Manual Delivery Queue intentionally kept as separate pages,
  // ordered immediately after Billing Queue (Phase 1A nav restructure).
  { group: "Billing", label: "Billing Queue",          path: "/intake-queue/billing",    icon: ClipboardCheck },
  { group: "Billing", label: "Portal Queue",           path: "/billing-portal-queue",    icon: Upload, deliveryBadge: "portal_required" },
  { group: "Billing", label: "Manual Delivery Queue",  path: "/manual-delivery-queue",   icon: FileText, deliveryBadge: "manual_delivery_required" },
  { group: "Billing", label: "Invoice Automation",     path: "/invoice-automation",      icon: Zap },
  { group: "Billing", label: "Collections",            path: "/finance-collections",     icon: AlertTriangle },
  // Check Deposits — canUseCheckDeposits (primary role), the client twin of public.can_use_check_deposits().
  { group: "Billing", label: "Check Deposits",         path: CHECK_DEPOSITS_PATH,        icon: Landmark },
  // Office Files — canUseOfficeFiles (primary or backup role), the client twin of public.can_use_office_files().
  { group: "Documents", label: "Office Files",           path: OFFICE_FILES_PATH,          icon: FolderOpen },
  // The control panel behind the Collections worklist: when each track gets
  // chased. Route-gated to the cadence read tier (see canReadCollectionsCadence).
  { group: "Billing", label: "Collections Cadence",    path: "/settings/collections-cadence", icon: CalendarClock },
  { group: "Billing", label: "Billing Profiles",       path: "/billing-profiles",        icon: Users },
  { group: "Billing", label: "Billing Contacts",       path: "/billing-contacts",        icon: Users },
  { group: "Billing", label: "Rates & Fees",           path: "/rates-and-fees",          icon: TrendingUp },
  { group: "Billing", label: "Payer Aliases",          path: "/payer-aliases",           icon: LinkIcon },
  { group: "Billing", label: "Billing Entity Audit",   path: "/billing-entity-audit",    icon: ShieldCheck },
  { group: "Billing", label: "Test Billing Run",       path: "/test-billing-run",        icon: BarChart2 },
  // Renamed from "Transactions" (label only; route /transactions unchanged).
  { group: "Billing", label: "Invoices & Payments",    path: "/transactions",            icon: Receipt },

  // ── Bank Activity (Money Out + Reconciliation) ──────────────────────────────
  // Overview is the command-center hub (Phase 1B): a normal nav item (NOT a
  // clickable group header), pinned first in the group.
  { group: "Bank Activity", label: "Overview",              path: "/bank-activity",              icon: LayoutGrid },
  { group: "Bank Activity", label: "Import Bank CSV",        path: "/bank-import",                icon: Upload },
  { group: "Bank Activity", label: "Expense Coding",         path: "/expense-coding",             icon: DollarSign },
  { group: "Bank Activity", label: "Deposit Matching",       path: "/deposit-matching",           icon: ArrowDownToLine },
  { group: "Bank Activity", label: "Checks Not in Bank",     path: "/checks-not-in-bank",         icon: SearchX },
  { group: "Bank Activity", label: "Receipts Review",        path: "/receipts-review",            icon: FileText },
  { group: "Bank Activity", label: "Reconciliation",         path: "/transaction-reconciliation", icon: Receipt },
  { group: "Bank Activity", label: "Check Register",         path: "/check-register",             icon: Receipt },
  { group: "Bank Activity", label: "Intercompany Transfers", path: "/intercompany-transfers",     icon: ArrowLeftRight },
  { group: "Bank Activity", label: "Coded Transactions",     path: "/coded-transactions",         icon: CheckCircle },
  // "Journal Entries" (/finance-gl) retired: this business does not run a
  // double-entry general ledger — accounting is category-coded bank transactions
  // plus AR invoices. journal_entry/journal_line never existed as tables, so the
  // page threw on every write. Removed (page, route, nav, search).
  { group: "Bank Activity", label: "Health Check",           path: "/bank-activity/health-check", icon: Stethoscope },

  // ── Setup ───────────────────────────────────────────────────────────────────
  { group: "Setup", label: "Bank Accounts",      path: "/bank-accounts",      icon: CreditCard },
  { group: "Setup", label: "Bank Connections",   path: "/bank-connections",   icon: LinkIcon },
  { group: "Setup", label: "Card Holders",       path: "/cardholders",        icon: CreditCard },
  { group: "Setup", label: "Card Checkout",      path: "/card-checkout",      icon: CreditCard },
  { group: "Setup", label: "Expense Categories", path: "/expense-categories", icon: DollarSign },
  { group: "Setup", label: "Billing Flags",      path: "/settings/billing-flags", icon: Tag },
  { group: "Setup", label: "Income Pathways",    path: "/settings/income-pathways", icon: ClipboardList },
  { group: "Setup", label: "Vendor Rules",       path: "/vendor-rules",       icon: Zap },
  { group: "Setup", label: "Vendors",            path: "/vendors",            icon: Users },
  { group: "Setup", label: "Bulk Vendor Setup",  path: "/bulk-vendor-setup",  icon: Users },
  // NOTE (Phase 1A retire — nav + search only; routes + .jsx files KEPT alive):
  //   • Daily Operations (/daily-operations) — still wired to A/R cards / dashboards
  //   • Revenue Ledger   (/finance-revenue)  — still wired to A/R cards / dashboards
  //   • Finance Alerts   (/finance-alerts)   — folded into the existing Alerts group
  //     ("Finance Alerts" → /alerts?category=finance); standalone item dropped to
  //     avoid a duplicate nav label.

  { group: "Documents", label: "Document Generators",  path: "/documents",                              icon: FileText },
  { group: "Documents", label: "Medical Documents",    path: "/documents?category=medical_document",    icon: Stethoscope },
  { group: "Documents", label: "Payer Authorizations", path: "/documents?category=payer_authorization", icon: CreditCard },
  { group: "Documents", label: "Legal Documents",      path: "/documents?category=legal_document",      icon: Scale },
  { group: "Documents", label: "Facility Documents",   path: "/documents?category=facility_document",   icon: Building2 },
  { group: "Documents", label: "Team Member Documents", path: "/documents?category=staff_document",      icon: UserCog },

  // Renamed: "Finance Dashboard" → "Budget & Spending" (label only; route kept).
  { group: "Reports", label: "Profitability",         path: "/profitability",         icon: TrendingUp },
  { group: "Reports", label: "Financial Reports",     path: "/finance-reports",       icon: BarChart2 },
  { group: "Reports", label: "MasterCare Outstanding Report", path: "/mastercare-outstanding", icon: BarChart2 },
  { group: "Reports", label: "PNI Outstanding Report", path: "/reports/pni-outstanding", icon: BarChart2 },
  { group: "Reports", label: "Unlinked PNI Purchases", path: "/reports/pni-unlinked-matches", icon: LinkIcon },
  { group: "Reports", label: "Cash Not Deposited per Home", path: "/cash-not-deposited", icon: Wallet },
  { group: "Reports", label: "Custom Rates",          path: "/custom-rates",          icon: BadgeDollarSign },
  { group: "Reports", label: "Budget & Spending",     path: "/finance-dashboard",     icon: LayoutDashboard },
  { group: "Reports", label: "Report Center",         path: "/reports",               icon: BarChart2 },
  { group: "Reports", label: "Weekly Birthday Report", path: BIRTHDAY_REPORT_PATH,    icon: Cake },
  { group: "Reports", label: "Executive Overview",    path: "/executive-overview",    icon: LayoutDashboard },
  { group: "Reports", label: "Placement Reports",     path: "/agent-metrics",         icon: BarChart2 },
  { group: "Reports", label: "Care Home Reports",     path: CARE_HOME_REPORTS_PATH,   icon: BarChart2 },
  { group: "Reports", label: "Compliance Reports",    path: "/compliance-reports",    icon: Shield },
  { group: "Reports", label: "Custom Reports",        path: "/custom-reports",        icon: FileText },
  { group: "Reports", label: "Transfer Report",       path: "/transfers-report",      icon: TrendingUp },
  { group: "Reports", label: "Intercompany Transfer Report", path: "/intercompany-transfers-report", icon: ArrowLeftRight },
  { group: "Reports", label: "Export Wizard",         path: "/finance-export",        icon: DatabaseZap },
  // Collector Performance merged into Collections as a "Performance" tab
  // (/finance-collections?tab=performance); route /collector-performance kept alive.

  { group: "Communications", label: "Emails",         path: "/communications?tab=conversations", icon: MessageSquare, emailsBadge: true },
  { group: "Communications", label: "Chat",           path: "/team-chat",                        icon: MessageSquare, chatBadge: true },
  { group: "Communications", label: "Contacts",       path: "/communications?tab=contacts",      icon: Users },
  { group: "Communications", label: "IVR System",     path: "/ivr-system",                       icon: Zap },
  { group: "Communications", label: "Call Recordings", path: "/call-recordings",                  icon: Mic },

  { group: "System", label: "QB Migration Import",   path: "/qb-migration",           icon: DatabaseZap },
  { group: "System", label: "Migration Follow-Ups",  path: "/migration-follow-ups",   icon: AlertTriangle },
  { group: "System", label: "LLC Facility Export",   path: "/llc-facility-export",    icon: DatabaseZap },
  { group: "System", label: "Trello Import (Parser)", path: "/trello-import",          icon: Upload },
  { group: "System", label: "Trello Import Wizard",   path: "/trello-import-wizard",   icon: Upload },
  { group: "System", label: "Trello File Migration",  path: "/trello-file-migration",  icon: DatabaseZap },
  { group: "System", label: "Data Audit",             path: "/data-audit",             icon: ShieldCheck },
  { group: "System", label: "Infrastructure Import",  path: "/infrastructure-import",  icon: DatabaseZap },
  { group: "System", label: "Resident Import",        path: "/resident-import",        icon: DatabaseZap },
  { group: "System", label: "Staff Import",           path: "/staff-import",           icon: Upload },
  { group: "System", label: "Billing Profile Import", path: "/billing-profile-import", icon: DatabaseZap },
  { group: "System", label: "Duplicate Manager",      path: "/duplicate-manager",      icon: DatabaseZap },
  { group: "System", label: "Bed Cleanup",            path: "/bed-cleanup",            icon: DatabaseZap },
  { group: "System", label: "Bed Reset (CSV)",        path: "/bed-reset",              icon: DatabaseZap },
  { group: "System", label: "Purge Test Resident",    path: "/purge-test-resident",    icon: Trash2 },
  { group: "System", label: "Photo Matcher",          path: "/photo-matcher",          icon: DatabaseZap },

  { group: "System Settings", label: "Users",               path: "/user-management",        icon: Users },
  { group: "System Settings", label: "User Access Control", path: "/AdminUsers",             icon: Users },
  { group: "System Settings", label: "Roles & Permissions", path: "/RolesPermissions",       icon: Shield },
  { group: "System Settings", label: "Settings",            path: "/AdminSettings",          icon: Settings },
  { group: "System Settings", label: "LLC Directory",       path: "/LLCList",                icon: Building2 },
  { group: "System Settings", label: "Facility Directory",  path: "/facility-directory",     icon: Building2 },
  { group: "System Settings", label: "Workflows",           path: "/WorkflowBuilder",        icon: Zap },
  { group: "System Settings", label: "Integrations",        path: "/AccountingIntegrations", icon: LinkIcon },
  // (The old "Audit Logs" → /AccountingAuditLog entry was removed: it read an
  // accounting_audit_log table that does not exist, so it was always empty. That
  // route now redirects to /audit-log.)
  // Universal Audit Log viewer (Phase 4). Gated to the four-role audit tier via
  // the AUDIT_LOG_PATHS block gate in permissions.canAccess, so this item shows
  // ONLY for executive_director / app_manager / compliance_manager here (and for
  // it_department via the security-sidebar injection in buildNavGroups). Distinct
  // from the retired /AccountingAuditLog page, which now redirects here.
  { group: "System Settings", label: "Audit Log",           path: "/audit-log",              icon: History },
  // SLA Rules nav entry hidden until /SLAManagement page is built out (currently a stub).
  // { group: "System Settings", label: "SLA Rules",           path: "/SLAManagement",          icon: AlertTriangle },
  { group: "System Settings", label: "Dunning Templates",   path: "/DunningTemplates",       icon: FileText },
  { group: "System Settings", label: "Pending Approvals",   path: "/PendingApprovals",       icon: CheckCircle },
  { group: "System Settings", label: "Feature Flags",       path: "/AdminToggle",            icon: Settings },
  { group: "System Settings", label: "Disclaimer Settings", path: "/DisclaimerSettings",     icon: FileText },
  { group: "System Settings", label: "Automations",            path: "/automations",              icon: Zap },
];

// Security / IT-role sidebar nav.
// Visible to it_department, app_manager, and executive_director. For
// it_department this is the ONLY nav shown; for the other two it appears
// at the bottom in addition to the operational nav.
export const SECURITY_NAV_ITEMS = [
  { group: "Security", label: "Security Ops",   path: "/security-dashboard", icon: Shield },
  { group: "Security", label: "Incidents",      path: "/security-incidents", icon: AlertOctagon },
  { group: "Security", label: "Alerts",         path: "/security-alerts",    icon: Bell },
  { group: "Security", label: "Users & Access", path: "/AdminUsers",         icon: Users },
  { group: "Security", label: "HIPAA",          path: "/hipaa",              icon: ClipboardCheck },
  { group: "Security", label: "Access Reviews", path: "/access-reviews",     icon: ClipboardList },
  { group: "Security", label: "System Health",  path: "/system-health",      icon: ShieldCheck },
  { group: "Security", label: "Data Audit",     path: "/data-audit",         icon: ShieldCheck },
  { group: "Security", label: "Admin Settings", path: "/AdminSettings",      icon: Settings },
];

export const IT_COMMUNICATIONS_NAV_ITEMS = [
  { group: "Communications", label: "Emails",          path: "/communications?tab=conversations", icon: MessageSquare, emailsBadge: true },
  { group: "Communications", label: "Chat",            path: "/team-chat",                        icon: MessageSquare, chatBadge: true },
  { group: "Communications", label: "Contacts",        path: "/communications?tab=contacts",      icon: Users },
  { group: "Communications", label: "IVR System",      path: "/ivr-system",                       icon: Zap },
  { group: "Communications", label: "Call Recordings", path: "/call-recordings",                  icon: Mic },
];

// Caregiver care-home sidebar nav (sections within /?section=...).
// Owner decision 2026-11-25: a caregiver sees ONLY these sections. Everything else is not offered and not reachable by URL.
export const CAREGIVER_NAV = [
  { id: "overview",     label: "Overview",             icon: LayoutDashboard },
  { id: "residents",    label: "Residents",            icon: Users },
  { id: "schedule",     label: "Schedule",             icon: CalendarDays },
  { id: "daily",        label: "Daily Operations",     icon: Zap },
  { id: "photos",       label: "Photos & Activities",  icon: Camera },
  { id: "todo",         label: "To-Do",                icon: CheckCircle },
  { id: "training",     label: "Training",             icon: Award },
];

export const CAREGIVER_SECTION_IDS = CAREGIVER_NAV.map(n => n.id);

// Functional roles that get the caregiver-specific sidebar / drawer instead
// of the operational nav.
// home_admin / care_home_admin / home_director / care_home_director are
// intentionally excluded: they render the standard operational sidebar
// (buildNavGroups, i.e. tab_access-driven) like other back-office roles.
export const CARE_HOME_ROLES = new Set([
  "caregiver",
  "care_home_staff",
]);

export const GROUP_ORDER = [
  null,
  // Communications is the FIRST collapsible group, directly above Alerts (owner
  // decision 2026-11-24). The ungrouped items above it (Dashboard / Team Hub /
  // Help & Support / Tasks / Links / Licensing) are the `null` slot and are not
  // collapsible, so this is the top group a user opens. Its CONTENTS are
  // unchanged — see the `group: "Communications"` entries in ALL_NAV_ITEMS.
  "Communications",
  "Alerts",
  "Placement",
  "Residents",
  "Facilities",
  "Workforce",
  "Payroll",
  "Executive",
  "Compliance",
  // Finance cluster (Phase 1A nav restructure): the old "Finance" group was
  // dismantled and split into Bank Activity + Setup; Reports pulled adjacent.
  "Billing",
  "Bank Activity",
  "Reports",
  "Setup",
  "Documents",
  "System",
  "System Settings",
];

// Security Policies is executives-only, so it is deliberately NOT in
// SECURITY_NAV_ITEMS (that list is also the whole it_department sidebar). It is
// inserted right after Access Reviews only when the caller says the seat may see it.
const SECURITY_POLICIES_NAV_ITEM = { group: "Security", label: "Policies", path: "/security-policies", icon: FileText };

function buildSecurityGroup({ withPolicies = false } = {}) {
  const items = SECURITY_NAV_ITEMS.map(item => ({ ...item, built: true }));
  if (withPolicies) {
    const at = items.findIndex(i => i.path === "/access-reviews");
    items.splice(at >= 0 ? at + 1 : items.length, 0, { ...SECURITY_POLICIES_NAV_ITEM, built: true });
  }
  return { label: "Security", items };
}

// Universal Audit Log viewer nav item. Placed in ALL_NAV_ITEMS (covers
// executive_director / app_manager / compliance_manager) AND injected into
// it_department's security sidebar below (it_department is not a blanket role and
// never sees ALL_NAV_ITEMS). It is deliberately NOT in SECURITY_NAV_ITEMS, so
// exec / app_manager — who render ALL_NAV_ITEMS plus the appended security group
// — see it exactly once.
const AUDIT_LOG_NAV_ITEM = { group: "Security", label: "Audit Log", path: "/audit-log", icon: History };

// Whether a nav item is lit by the user's tab_access grants.
// Grants if EITHER the bare group string is present (= all items in the group,
// including any that don't map to a granular child — e.g. Payroll under
// Workforce, matching prior behavior), OR the item's path belongs to a granted
// child ("Group:child-key" token). Items with no owning child only pass via the
// bare-group branch (or via hasRoleAccess back in buildNavGroups).
function itemHasTabAccess(item, tabAccess) {
  const group = item.group;
  if (!group || !Array.isArray(tabAccess) || tabAccess.length === 0) return false;
  if (tabAccess.includes(group)) return true;
  const path = item.path.split("?")[0];
  // A side payout page granted in the database (payout_page_grant) lights that one Payroll item only.
  if (hasPayoutPageGrant(tabAccess, path)) return true;
  const childKey = findChildKeyForPath(group, path);
  if (!childKey) return false;
  if (tabAccess.includes(childToken(group, childKey))) return true;
  // A stored token may use a LEGACY child key (child keys live in
  // user_profile.tab_access, so a rename must not revoke anyone's nav item).
  // Canonicalise each stored token for this group before comparing.
  return tabAccess.some(t =>
    typeof t === "string" &&
    t.startsWith(`${group}:`) &&
    canonicalChildKey(group, t.slice(group.length + 1)) === childKey,
  );
}

/**
 * The per-page rules that decide a nav item BEFORE the group / tab-grant logic.
 * Returns true or false when a rule decides the page (in BOTH directions, whatever tab grants a seat holds),
 * false when a REMOVE-only rule refuses it, and undefined when the normal group rules apply.
 *
 * Shared by buildNavGroups (sidebar) and the global search (useGlobalSearch), so a page the sidebar hides for a seat
 * can never be offered by the search bar, and a page the sidebar shows is never missing from it.
 */
export function navHardGate(path, functionalRole, platformRole, additionalRoles = []) {
  // Match the hard route restriction, regardless of group or tab grants.
  if (path === "/ai-developer") return platformRole === "admin";
  // Chat-only page: the overseer always has it; every other seat follows the normal Communications group rules.
  if (path === "/team-chat" && functionalRole === "home_overseer") return true;
  // Administrative Personnel is decided ENTIRELY by the platform role, exactly
  // as the route gate decides it. Returning early in both directions matters:
  // it stops a tab_access token from lighting an item whose records hold SSN,
  // banking and compensation data, AND it stops the default-deny group logic
  // from hiding the item from an exec who also holds a functional role
  // with a restrictive allow-list (compliance_manager, accounting_manager, ...).
  if (path === ADMIN_PERSONNEL_PATH) return canAccessAdminPersonnel(platformRole);
  // ACH Setups: exec-only, decided by the platform role, same reasoning.
  if (path === ACH_SETUP_PATH) return canAccessAchSetup(platformRole);
  // Lawsuits / Permits & Projects / Licensing / Administrator Certificates: decided by the primary functional role alone.
  if (path === LAWSUITS_PATH) return canViewLawsuits(functionalRole);
  if (path === PERMITS_PROJECTS_PATH) return canViewPermitsProjects(functionalRole);
  if (path === DROPBOX_IMPORT_PATH) return canUseDropboxImport(functionalRole);
  if (path === RECURRING_TASKS_PATH) return canManageRecurringTasks(functionalRole);
  if (path === LICENSING_PATH) return canViewLicensing(functionalRole);
  if (path === ADMIN_CERT_PATH) return canViewAdminCertificates(functionalRole);
  // Weekly Birthday Report: REMOVE-only (seats it allows follow the normal group rules; Team Lead stays default-deny).
  if (path === BIRTHDAY_REPORT_PATH && !canViewBirthdayReport(functionalRole)) return false;
  // Care Home Reports: shown only to a seat that can open at least one report in it.
  if (path === CARE_HOME_REPORTS_PATH) return canViewCareHomeReports(functionalRole);
  // Overseer calendar: by primary role (the overseer's page switch is applied in Layout and the phone drawer).
  if (path === CALENDAR_PATH) return canViewOverseerCalendar(functionalRole);
  // Weekly Insurance Check (the launch switch is applied in Layout).
  if (path === WEEKLY_INSURANCE_CHECK_PATH) return canRecordWeeklyInsuranceCheck(functionalRole);
  // Check Deposits / Outside Placements: by primary or backup (additional) role.
  if (path === CHECK_DEPOSITS_PATH) return canUseCheckDeposits(functionalRole, additionalRoles);
  if (path === CIVIL_PENALTIES_PATH) return canPayCivilPenalties(functionalRole, additionalRoles);
  if (path === OFFICE_FILES_PATH) return canUseOfficeFiles(functionalRole, additionalRoles);
  if (path === OUTSIDE_PLACEMENTS_PATH) return canViewOutsidePlacements(functionalRole, additionalRoles);
  return undefined;
}

export function buildNavGroups(functionalRole, platformRole, additionalRoles = [], tabAccess = []) {
  // it_department gets a security-focused sidebar + their own Communications group.
  if (functionalRole === "it_department") {
    const security = buildSecurityGroup();
    security.items.push({ ...AUDIT_LOG_NAV_ITEM, built: true });
    return [
      security,
      { label: "Communications", items: IT_COMMUNICATIONS_NAV_ITEMS.map(item => ({ ...item, built: true })) },
      // Help & Support is universal — surface it in it_department's restricted
      // sidebar too (their allow-list otherwise excludes ungrouped items).
      { label: null, items: [{ group: null, label: "Help & Support", path: "/support", icon: LifeBuoy, supportBadge: true, built: true }] },
      // Links is universal too — surface it in it_department's restricted
      // sidebar for the same reason Help & Support is surfaced above (their
      // allow-list otherwise excludes ungrouped items).
      { label: null, items: [{ group: null, label: "Links", path: "/links", icon: LinkIcon, built: true }] },
    ];
  }

  // GROUP VISIBILITY IS DEFAULT DENY. A grouped nav item renders only via a REAL
  // grant — a tab_access token or an EXPLICIT allow-list route — never because a
  // role is a blanket short-circuit inside canAccess. This is what stops
  // compliance_manager ("Team Lead"), a blanket ROUTE role, from lighting every
  // sidebar group (Billing / Bank Activity / Reports / Setup / System / System
  // Settings) despite a narrow tab_access grant.
  //
  //   • full-nav seats (app_manager / executive_director / office_manager /
  //     no-role platform admin) keep the ENTIRE sidebar: canAccess stays
  //     authoritative for them (still honoring its deny-guards — payroll,
  //     app-manager-only, audit-log, …), OR'd with tab_access exactly as before,
  //     so they lose nothing.
  //   • every other seat: a grouped item needs `hasTabAccess`, OR a real
  //     allow-list grant (`hasRoleAccess && hasExplicitRouteAccess`). The
  //     `hasExplicitRouteAccess` conjunct strips the blanket short-circuit, so a
  //     null-allow-list blanket role (compliance_manager) resolves purely from
  //     tab_access; the `hasRoleAccess` conjunct keeps every canAccess deny-guard
  //     in force. Array allow-list roles behave exactly as before.
  //
  // Ungrouped universal items (Dashboard / Team Hub / Help & Support / Tasks /
  // Links) are never group-gated — they resolve exactly as before.
  const fullNav = hasFullNavAccess(functionalRole, platformRole);
  const visible = ALL_NAV_ITEMS.filter(item => {
    // Chat has two entries: a top-level one (Administrator Overseer only) and one in Communications under Emails (everyone else).
    if (item.path === "/team-chat" && (item.group === null) !== (functionalRole === "home_overseer")) return false;
    // Hard, per-page rules (decided in navHardGate, shared with the global search).
    const hard = navHardGate(item.path, functionalRole, platformRole, additionalRoles);
    if (hard !== undefined) return hard;
    // Home Director / Team Lead (compliance_manager) never see the billing /
    // finance / placement Alert nav entries (or their badges, which live inside
    // the entry). Removes the entry outright, regardless of any tab_access /
    // route grant. See STEP 1 of alert-visibility-by-role.
    if (
      item.group === "Alerts" &&
      item.badge &&
      isRestrictedAlertRole(functionalRole) &&
      RESTRICTED_HIDDEN_CATEGORIES.has(item.badge)
    ) {
      return false;
    }
    const path = item.path.split("?")[0];
    // THE ROUTE GATE IS THE CEILING. Layout renders "Access Denied" from
    // canAccess(..., tabAccess); an item whose path that call refuses must not
    // appear in the sidebar at all. This runs FIRST and can only ever REMOVE an
    // item: canAccess-with-tabAccess is a superset of the canAccess-without-it
    // used below, so no seat loses an item it could actually open.
    //
    // Without it, group-level tab grants light items the page then refuses,
    // because a group's nav membership and its TAB_ACCESS_PATHS list are not the
    // same set, and because several routes carry their own deny-guard tier
    // (bank import, collections cadence, audit log, app-manager-only). That is
    // the class of bug that put "Bed Lease" in the sidebar for seats the page
    // turned away. See permissions.facilitiesNav.test.js, which asserts this
    // invariant across every tab and child grant.
    if (!canAccess(functionalRole, platformRole, path, additionalRoles, tabAccess)) return false;
    const hasRoleAccess = canAccess(functionalRole, platformRole, path, additionalRoles);
    const hasTabAccess = itemHasTabAccess(item, tabAccess);
    if (item.group === null) return hasRoleAccess || hasTabAccess;
    if (fullNav) return hasRoleAccess || hasTabAccess;
    return hasTabAccess || (hasRoleAccess && hasExplicitRouteAccess(functionalRole, additionalRoles, path));
  });
  const grouped = {};
  visible.forEach(item => {
    const g = item.group;
    if (!grouped[g]) grouped[g] = [];
    grouped[g].push({ ...item, built: true });
  });
  // Administrator Overseer (owner 2026-12-22): she has no Facilities section (her homes are under My Homes), so her calendar is
  // its own top-level item, "Calendar", right after Tasks. Every other seat keeps it under Facilities, below Care Homes.
  // Placement and office seats (owner 2026-12-24) are the same: no Facilities section for them, so "Calendar" sits after Tasks.
  // An executive sees every calendar, so her item is plain "Calendar" (still under Facilities, below Care Homes).
  if ((functionalRole === CALENDAR_OVERSEER_ROLE || isCalendarStaffSeat(functionalRole)) && grouped.Facilities) {
    const cal = grouped.Facilities.find(i => i.path === CALENDAR_PATH);
    if (cal) {
      grouped.Facilities = grouped.Facilities.filter(i => i !== cal);
      const top = grouped[null] || (grouped[null] = []);
      const after = top.findIndex(i => i.path === "/tasks");
      top.splice(after === -1 ? top.length : after + 1, 0, { ...cal, label: "Calendar" });
    }
  }
  if (isCalendarExec(functionalRole) && grouped.Facilities) {
    grouped.Facilities = grouped.Facilities.map(i => (i.path === CALENDAR_PATH ? { ...i, label: "Calendar" } : i));
  }
  const groups = GROUP_ORDER
    .filter(g => grouped[g]?.length > 0)
    .map(g => ({ label: g, items: grouped[g] }));

  // app_manager and executive_director additionally see the security nav at the bottom.
  if (canAccessSecurity(functionalRole)) {
    groups.push(buildSecurityGroup({ withPolicies: canViewSecurityPolicies(functionalRole) }));
  }

  return groups;
}

/**
 * Remove every item with `path` from built nav groups, dropping a group left
 * empty. Used for launch switches that depend on async data (the Weekly
 * Insurance Check's app_config switch), which buildNavGroups can't read.
 */
export function hideNavPath(groups, path) {
  return (groups || [])
    .map(g => ({ ...g, items: (g.items || []).filter(i => i.path !== path) }))
    .filter(g => g.items.length > 0);
}

export function isItemActive(item, location) {
  if (!item.path) return false;
  if (item.path.includes("?tab=")) {
    const [basePath, query] = item.path.split("?");
    const tabVal = new URLSearchParams(query).get("tab");
    const currentTab = new URLSearchParams(location.search).get("tab");
    return location.pathname === basePath && currentTab === tabVal;
  }
  if (item.path.includes("?category=")) {
    const [basePath, query] = item.path.split("?");
    const categoryVal = new URLSearchParams(query).get("category");
    const currentCategory = new URLSearchParams(location.search).get("category");
    return location.pathname === basePath && currentCategory === categoryVal;
  }
  if (item.path === "/documents") {
    return location.pathname === "/documents" && !new URLSearchParams(location.search).get("category");
  }
  return location.pathname === item.path || (item.path !== "/" && location.pathname.startsWith(item.path));
}