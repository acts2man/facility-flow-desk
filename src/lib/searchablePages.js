import { ALL_NAV_ITEMS, SECURITY_NAV_ITEMS, IT_COMMUNICATIONS_NAV_ITEMS } from "@/lib/navConfig";

/**
 * Index of all CRM pages searchable from the global search bar.
 *
 * It is two lists joined (SEARCHABLE_PAGES, at the bottom of this section):
 *   1. CURATED_PAGES (below): hand-written entries whose keywords/aliases cover what staff actually type
 *      (e.g. "bank rec" for Bank Reconciliation). Optional.
 *   2. Every item of the sidebar config (navConfig.js) that is not in the curated list, added automatically with its
 *      sidebar group as the section. A page added to the sidebar is therefore searchable with no edit here.
 *      Add a curated entry only to give a page extra keywords.
 *
 * Per-page RBAC is enforced at search-time (useGlobalSearch): canAccess() from permissions.js plus the same
 * navHardGate() rules the sidebar uses.
 */
export const CURATED_PAGES = [
  // ── Dashboard / Alerts ─────────────────────────────────────────────────────
  { label: "Dashboard", path: "/", section: "Dashboard", keywords: ["home", "main", "overview"] },
  { label: "All Alerts", path: "/alerts", section: "Alerts", keywords: ["alerts", "notifications"] },
  { label: "Billing Alerts", path: "/alerts?category=billing", section: "Alerts", keywords: ["billing alerts"] },
  { label: "Finance Alerts", path: "/alerts?category=finance", section: "Alerts", keywords: ["finance alerts"] },
  { label: "Compliance Alerts", path: "/alerts?category=compliance", section: "Alerts", keywords: ["compliance alerts"] },
  { label: "Insurance Alerts", path: "/alerts?category=insurance", section: "Alerts", keywords: ["insurance alerts"] },
  { label: "Placement Alerts", path: "/alerts?category=placement", section: "Alerts", keywords: ["placement alerts"] },
  { label: "System Alerts", path: "/alerts?category=system", section: "Alerts", keywords: ["system alerts"] },

  // ── Placement ──────────────────────────────────────────────────────────────
  { label: "Placement Pipeline", path: "/pipeline", section: "Placement", keywords: ["leads", "kanban", "pipeline"] },
  { label: "Pending Activations", path: "/pending-activations", section: "Placement", keywords: ["activations", "wrap packet", "wrappacket"] },
  { label: "Vacancy Tracker", path: "/vacancy-tracker", section: "Placement", keywords: ["occupancy", "beds", "vacancy", "who is where"] },
  { label: "Occupancy", path: "/occupancy", section: "Placement", keywords: ["occupancy", "beds", "vacancy", "occupancy dashboard"] },
  { label: "Facility Matching", path: "/facility-matching", section: "Placement", keywords: ["matching engine", "match"] },
  { label: "Backfill Planning", path: "/backfill", section: "Placement", keywords: ["backfill", "vacancy planning"] },

  // ── Residents ──────────────────────────────────────────────────────────────
  { label: "Resident Directory", path: "/residents", section: "Residents", keywords: ["residents", "people"] },
  { label: "Assignments", path: "/assignments", section: "Residents", keywords: ["bed assignments", "room assignments"] },
  { label: "Roster", path: "/roster", section: "Residents", keywords: ["active roster", "placement roster"] },
  { label: "Transfers", path: "/transfers", section: "Residents", keywords: ["resident transfers", "move", "relocate"] },

  // ── Facilities ─────────────────────────────────────────────────────────────
  { label: "Care Homes", path: "/facilities", section: "Facilities", keywords: ["facilities", "homes", "rcfe"] },
  { label: "Bed Lease", path: "/bed-lease", section: "Facilities", keywords: ["lease", "bed lease"] },
  { label: "Partner Facilities", path: "/partner-facilities", section: "Facilities", keywords: ["partners"] },

  // ── Workforce ──────────────────────────────────────────────────────────────
  { label: "Staff Directory", path: "/staff", section: "Workforce", keywords: ["employees", "staff", "team"] },
  { label: "Scheduling", path: "/scheduling", section: "Workforce", keywords: ["schedule", "shifts"] },
  { label: "Time Clock", path: "/timelogs", section: "Workforce", keywords: ["clock in", "clock out", "timelogs", "timesheet"] },
  { label: "Timecard Approval", path: "/timecard-approval", section: "Workforce", keywords: ["timecards", "approve timecard"] },
  { label: "Unavailability", path: "/unavailability", section: "Workforce", keywords: ["unavailable", "unavailability", "can't work", "days off", "coverage"] },
  { label: "Contractor Portal", path: "/contractor-portal", section: "Workforce", keywords: ["1099", "contractors", "contractor portal"] },
  { label: "Contractors", path: "/contractors", section: "Payroll", keywords: ["1099", "contractors", "vendors paid for labor", "caregiver contractors"] },
  { label: "Training", path: "/training-dashboard", section: "Workforce", keywords: ["training", "certifications"] },
  { label: "Attendance Exceptions", path: "/attendance-exceptions", section: "Workforce", keywords: ["attendance", "exceptions", "missed"] },
  { label: "Attendance Alerts", path: "/attendance-alerts", section: "Workforce", keywords: ["attendance", "alerts", "no-show", "ncns", "absent", "late", "caregiver"] },
  { label: "Administrator Certificates", path: "/administrator-certificates", section: "Workforce", keywords: ["administrator certificate", "rcfe", "ccld", "certificate", "expiration", "renewal", "exam", "administrator on record"] },
  { label: "Staff Data Health", path: "/staff-data-health", section: "Workforce", keywords: ["staff data health", "missing info", "missing email", "missing phone", "pay rate set", "ach", "w9", "w-9", "crm login", "data completeness", "staff setup"] },
  { label: "Payroll Dashboard", path: "/payroll-dashboard", section: "Workforce", keywords: ["payroll", "wages"] },
  { label: "Disbursement Export", path: "/contractor-disbursement-export", section: "Workforce", keywords: ["disbursement", "contractor pay", "1099 export"] },

  // ── Billing (Money In) ─────────────────────────────────────────────────────
  { label: "Billing Queue", path: "/intake-queue/billing", section: "Billing", keywords: ["billing queue", "intake queue", "billing intake"] },
  { label: "Portal Submission Queue", path: "/billing-portal-queue", section: "Billing", keywords: ["portal queue", "submission queue"] },
  { label: "Manual Delivery Queue", path: "/manual-delivery-queue", section: "Billing", keywords: ["delivery queue", "manual delivery"] },
  { label: "Invoice Automation", path: "/invoice-automation", section: "Billing", keywords: ["invoices", "automation"] },
  { label: "Collections", path: "/finance-collections", section: "Billing", keywords: ["collections", "overdue", "ar", "worklist"] },
  { label: "Collector Performance", path: "/finance-collections?tab=performance", section: "Billing", keywords: ["collector", "performance", "collector performance"] },
  { label: "MasterCare Remittance Import", path: "/finance-collections?tab=remittance", section: "Billing", keywords: ["remittance", "mastercare remittance", "remittance import", "payment file", "weekly import"] },
  { label: "MasterCare Remittance Review", path: "/finance-collections?tab=remittance-review", section: "Billing", keywords: ["remittance review", "unmatched remittance", "match remittance", "mastercare review", "resolve remittance"] },
  { label: "Billing Profiles", path: "/billing-profiles", section: "Billing", keywords: ["billing profiles", "payer"] },
  { label: "Billing Contacts", path: "/billing-contacts", section: "Billing", keywords: ["billing contacts", "responsible party"] },
  { label: "Rates & Fees", path: "/rates-and-fees", section: "Billing", keywords: ["rates", "fees", "pricing"] },
  { label: "Payer Aliases", path: "/payer-aliases", section: "Billing", keywords: ["payer aliases", "mastercare", "private pay"] },
  { label: "Billing Entity Audit", path: "/billing-entity-audit", section: "Billing", keywords: ["audit", "billing audit"] },
  { label: "Billing Profile Audit", path: "/billing-profile-audit", section: "Billing", keywords: ["profile audit"] },
  { label: "Billing Hierarchy Audit", path: "/billing-hierarchy-audit", section: "Billing", keywords: ["hierarchy"] },
  { label: "Test Billing Run", path: "/test-billing-run", section: "Billing", keywords: ["test billing", "dry run"] },
  { label: "Invoices & Payments", path: "/transactions", section: "Billing", keywords: ["invoices", "payments", "transactions", "bank transactions"] },

  // ── Bank Activity (Money Out + Reconciliation) ─────────────────────────────
  { label: "Bank Activity Overview", path: "/bank-activity", section: "Bank Activity", keywords: ["bank activity", "overview", "command center", "hub", "bank dashboard"] },
  { label: "Import Bank CSV", path: "/bank-import", section: "Bank Activity", keywords: ["bank import", "csv import"] },
  { label: "Expense Coding", path: "/expense-coding", section: "Bank Activity", keywords: ["coding", "expenses"] },
  { label: "Checks Not in Bank", path: "/checks-not-in-bank", section: "Bank Activity", keywords: ["missing check", "check not deposited", "check not in bank", "undeposited check", "lost check", "check hunt"] },
  { label: "Deposit Matching", path: "/deposit-matching", section: "Bank Activity", keywords: ["deposit", "deposits", "match deposit", "receipts", "incoming payment", "apply deposit", "cash receipt"] },
  { label: "Receipts Review", path: "/receipts-review", section: "Bank Activity", keywords: ["receipts", "receipt review", "review receipts"] },
  { label: "Bank Reconciliation", path: "/transaction-reconciliation", section: "Bank Activity", keywords: ["reconciliation", "reconcile", "bank rec", "transaction reconciliation", "variance", "statement balance"] },
  { label: "Check Register", path: "/check-register", section: "Bank Activity", keywords: ["check", "register", "checks", "deborah"] },
  { label: "Intercompany Transfers", path: "/intercompany-transfers", section: "Bank Activity", keywords: ["intercompany", "inter-company", "llc transfer", "cross-llc", "money movement"] },
  { label: "Coded Transactions", path: "/coded-transactions", section: "Bank Activity", keywords: ["coded transactions"] },
  { label: "Recurring Expenses", path: "/finance/recurring", section: "Bank Activity", keywords: ["recurring", "subscriptions"] },
  { label: "Bank Rec Health Check", path: "/bank-activity/health-check", section: "Bank Activity", keywords: ["health check", "bank rec", "reconciliation integrity", "invariant", "audit", "double linked", "crossed reference", "integrity check"] },

  // ── Setup ──────────────────────────────────────────────────────────────────
  { label: "Bank Accounts", path: "/bank-accounts", section: "Setup", keywords: ["banks", "accounts"] },
  { label: "Bank Connections", path: "/bank-connections", section: "Setup", keywords: ["plaid", "connections"] },
  { label: "Card Holders", path: "/cardholders", section: "Setup", keywords: ["cardholders", "credit cards"] },
  { label: "Card Checkout", path: "/card-checkout", section: "Setup", keywords: ["credit card", "check out card", "check in card", "receipt"] },
  { label: "Expense Categories", path: "/expense-categories", section: "Setup", keywords: ["categories", "expense categories"] },
  { label: "Billing Flags", path: "/settings/billing-flags", section: "Setup", keywords: ["billing flags", "flags", "chips", "payment method", "who pays"] },
  { label: "Income Pathways", path: "/settings/income-pathways", section: "Setup", keywords: ["income pathways", "income establishment", "ceps", "ssi", "rep payee"] },
  { label: "Check Deposits", path: "/check-deposits", section: "Billing", keywords: ["check deposit", "deposit checks", "mobile deposit", "deposit receipt", "wrong account", "check audit", "checks to deposit"] },
  { label: "Civil Penalties", path: "/civil-penalties", section: "Payroll", keywords: ["civil penalty", "licensing fine", "ccld fine", "penalty invoice", "pay civil penalty", "citation fine"] },
  { label: "Outside Placements", path: "/outside-placements", section: "Placement", keywords: ["outside placement", "placement fee", "placement fees", "facility fee", "one-time fee"] },
  { label: "Collections Cadence", path: "/settings/collections-cadence", section: "Billing", keywords: ["collections cadence", "cadence", "dunning schedule", "pre-due", "post-due", "reminder ladder", "chase schedule", "auto-send"] },
  { label: "Vendor Rules", path: "/vendor-rules", section: "Setup", keywords: ["vendors", "rules"] },
  { label: "Vendors", path: "/vendors", section: "Setup", keywords: ["vendor", "payee", "1099", "contractor"] },
  { label: "Bulk Vendor Setup", path: "/bulk-vendor-setup", section: "Setup", keywords: ["bulk vendor", "vendor setup", "1099"] },

  // ── Documents ──────────────────────────────────────────────────────────────
  { label: "Document Generators", path: "/documents", section: "Documents", keywords: ["documents", "generators"] },
  { label: "Medical Documents", path: "/documents?category=medical_document", section: "Documents", keywords: ["medical documents"] },
  { label: "Payer Authorizations", path: "/documents?category=payer_authorization", section: "Documents", keywords: ["authorizations"] },
  { label: "Legal Documents", path: "/documents?category=legal_document", section: "Documents", keywords: ["legal"] },
  { label: "Facility Documents", path: "/documents?category=facility_document", section: "Documents", keywords: ["facility documents"] },
  { label: "Team Member Documents", path: "/documents?category=staff_document", section: "Documents", keywords: ["staff documents", "team documents"] },

  // ── Reports ────────────────────────────────────────────────────────────────
  { label: "Profitability", path: "/profitability", section: "Reports", keywords: ["profit", "margin", "p&l", "p & l", "pl", "pnl", "profit and loss", "income statement"] },
  { label: "Financial Reports", path: "/finance-reports", section: "Reports", keywords: ["financial reports", "reports"] },
  { label: "MasterCare Outstanding Report", path: "/mastercare-outstanding", section: "Reports", keywords: ["mastercare outstanding", "mastercare ar", "outstanding invoices", "recuperative", "long term", "aging"] },
  { label: "PNI Outstanding Report", path: "/reports/pni-outstanding", section: "Reports", keywords: ["pni", "personal needs", "incidentals", "pni outstanding", "resident trust", "statements needing send", "aging"] },
  { label: "Unlinked PNI Purchases", path: "/reports/pni-unlinked-matches", section: "Reports", keywords: ["pni", "unlinked", "match", "reconcile", "bank transaction", "expense coding"] },
  { label: "Cash Not Deposited per Home", path: "/cash-not-deposited", section: "Reports", keywords: ["cash not deposited", "cash", "owner draw", "1099", "undeposited", "cashed check", "per home", "allocation", "allocated to"] },
  { label: "Recurring Tasks", path: "/settings/recurring-tasks", section: "Executive", keywords: ["recurring tasks", "recurring", "repeating tasks", "task templates", "pause task", "unpause", "instructions"] },
  { label: "Lawsuits", path: "/lawsuits", section: "Executive", keywords: ["lawsuit", "lawsuits", "legal", "litigation", "case", "court", "settlement", "attorney", "mediation", "discovery"] },
  { label: "Licensing", path: "/licensing", section: "Licensing", keywords: ["licensing", "license", "ccld", "rcfe", "application", "license change", "change of ownership", "capacity", "enforcement", "ncc", "non-compliance", "citation", "plan of correction", "probation", "revocation"] },
  { label: "Permits & Projects", path: "/permits-projects", section: "Executive", keywords: ["permit", "permits", "project", "projects", "plan check", "building permit", "remodel", "inspection", "city", "county", "agency", "construction"] },
  { label: "Payout Runs", path: "/payout-runs", section: "Payroll", keywords: ["payout run", "payout runs", "mark paid", "pay caregivers", "check register", "ach", "zelle", "cash", "reissue", "void payment", "disbursement", "approve payout", "close period"] },
  { label: "Advances", path: "/loans", section: "Payroll", keywords: ["advance", "advances", "loan", "loans", "worker advance", "cash advance", "repayment", "installment", "payroll deduction", "owes", "balance remaining", "write off", "pause advance", "pause loan"] },
  { label: "Year-End Payout Summary", path: "/payout-summary", section: "Payroll", keywords: ["payout summary", "year end", "1099", "owner draw", "payouts", "class a", "class b", "recipient", "annual"] },
  { label: "1099 Payout Statements", path: "/payout-statements", section: "Payroll", keywords: ["1099", "payout statement", "contractor statement", "earnings statement", "pay stub", "ytd", "year to date", "pdf"] },
  { label: "1099 Filing", path: "/form-1099-filing", section: "Payroll", keywords: ["1099", "1099-nec", "1099-misc", "iris", "copy b", "file 1099", "e-file", "recipient copy", "tin", "year end"] },
  { label: "1099 Report", path: "/form-1099-report", section: "Payroll", keywords: ["1099", "1099-nec", "1099-misc", "nec", "misc", "rent", "landlord", "contractor", "year end", "w-9", "w9", "threshold", "irs"] },
  { label: "Custom Rates", path: "/custom-rates", section: "Reports", keywords: ["custom rate", "custom rates", "rate exception", "approved discount", "negotiated rate", "off standard rate", "sba rate"] },
  { label: "Budget & Spending", path: "/finance-dashboard", section: "Reports", keywords: ["budget", "spending", "finance dashboard", "dashboard"] },
  { label: "Report Center", path: "/reports", section: "Reports", keywords: ["reports", "report center"] },
  { label: "Weekly Birthday Report", path: "/reports/birthdays", section: "Reports", keywords: ["birthday", "birthdays", "weekly birthdays", "birthday list", "care homes", "turning"] },
  { label: "Executive Overview", path: "/executive-overview", section: "Reports", keywords: ["executive", "overview"] },
  { label: "Placement Reports", path: "/agent-metrics", section: "Reports", keywords: ["placement reports", "agent metrics"] },
  { label: "Care Home Reports", path: "/care-home-reports", section: "Reports", keywords: ["care home reports", "overseer accountability", "overseer"] },
  { label: "Compliance Reports", path: "/compliance-reports", section: "Reports", keywords: ["compliance reports"] },
  { label: "Custom Reports", path: "/custom-reports", section: "Reports", keywords: ["custom reports"] },
  { label: "Transfer Report", path: "/transfers-report", section: "Reports", keywords: ["transfer report"] },
  { label: "Intercompany Transfer Report", path: "/intercompany-transfers-report", section: "Reports", keywords: ["intercompany transfer report", "inter-company", "cross-llc", "llc transfer audit", "moved money", "intercompany audit"] },
  { label: "Export Wizard", path: "/finance-export", section: "Reports", keywords: ["export", "download"] },
  { label: "PCP Override Report", path: "/pcp-override-report", section: "Reports", keywords: ["pcp override"] },

  // ── Communications ─────────────────────────────────────────────────────────
  { label: "Emails", path: "/communications?tab=conversations", section: "Communications", keywords: ["conversations", "inbox", "messages", "email"] },
  { label: "Contacts", path: "/communications?tab=contacts", section: "Communications", keywords: ["contacts"] },
  { label: "IVR System", path: "/ivr-system", section: "Communications", keywords: ["ivr", "phone tree"] },
  { label: "Call Recordings", path: "/call-recordings", section: "Communications", keywords: ["calls", "recordings", "voicemail"] },

  // ── System ─────────────────────────────────────────────────────────────────
  { label: "System Health", path: "/system-health", section: "System", keywords: ["health", "diagnostics"] },
  { label: "Data Audit", path: "/data-audit", section: "System", keywords: ["data audit", "consistency"] },
  { label: "QB Migration Import", path: "/qb-migration", section: "System", keywords: ["quickbooks", "qb migration"] },
  { label: "Migration Follow-Ups", path: "/migration-follow-ups", section: "System", keywords: ["follow ups", "migration"] },
  { label: "LLC Facility Export", path: "/llc-facility-export", section: "System", keywords: ["llc export"] },
  { label: "Trello Import (Parser)", path: "/trello-import", section: "System", keywords: ["trello"] },
  { label: "Trello Import Wizard", path: "/trello-import-wizard", section: "System", keywords: ["trello wizard"] },
  { label: "Trello File Migration", path: "/trello-file-migration", section: "System", keywords: ["trello files"] },
  { label: "Infrastructure Import", path: "/infrastructure-import", section: "System", keywords: ["infrastructure"] },
  { label: "Resident Import", path: "/resident-import", section: "System", keywords: ["resident import"] },
  { label: "Staff Import", path: "/staff-import", section: "System", keywords: ["staff import"] },
  { label: "Billing Profile Import", path: "/billing-profile-import", section: "System", keywords: ["billing profile import"] },
  { label: "Duplicate Manager", path: "/duplicate-manager", section: "System", keywords: ["duplicates"] },
  { label: "Bed Cleanup", path: "/bed-cleanup", section: "System", keywords: ["bed cleanup"] },
  { label: "Bed Reset (CSV)", path: "/bed-reset", section: "System", keywords: ["bed reset"] },
  { label: "Photo Matcher", path: "/photo-matcher", section: "System", keywords: ["photo matcher", "photos"] },
  { label: "Impersonation Audit", path: "/admin/impersonation-audit", section: "System", keywords: ["impersonation", "view as audit"] },

  // ── System Settings ────────────────────────────────────────────────────────
  { label: "User Management", path: "/user-management", section: "System Settings", keywords: ["users", "user management"] },
  { label: "User Access Control", path: "/AdminUsers", section: "System Settings", keywords: ["access control", "admin users"] },
  { label: "Roles & Permissions", path: "/RolesPermissions", section: "System Settings", keywords: ["roles", "permissions"] },
  { label: "Admin Settings", path: "/AdminSettings", section: "System Settings", keywords: ["settings", "admin settings"] },
  { label: "LLC Directory", path: "/LLCList", section: "System Settings", keywords: ["llc", "llc directory"] },
  { label: "Facility Directory (Legacy)", path: "/facility-directory", section: "System Settings", keywords: ["facility directory"] },
  { label: "Workflows", path: "/WorkflowBuilder", section: "System Settings", keywords: ["workflow", "automation builder"] },
  { label: "Accounting Integrations", path: "/AccountingIntegrations", section: "System Settings", keywords: ["integrations", "accounting"] },
  { label: "Audit Log", path: "/audit-log", section: "System Settings", keywords: ["audit logs", "audit trail", "change history"] },
  { label: "Dunning Templates", path: "/DunningTemplates", section: "System Settings", keywords: ["dunning", "templates"] },
  { label: "Pending Approvals", path: "/PendingApprovals", section: "System Settings", keywords: ["approvals"] },
  { label: "Feature Flags", path: "/AdminToggle", section: "System Settings", keywords: ["flags", "toggles"] },
  { label: "Disclaimer Settings", path: "/DisclaimerSettings", section: "System Settings", keywords: ["disclaimer"] },
  { label: "Automations", path: "/automations", section: "System Settings", keywords: ["automations"] },
  { label: "Email Operations Setup", path: "/email-operations-setup", section: "System Settings", keywords: ["email", "inbound email"] },
  { label: "Inbound Email Diagnostics", path: "/inbound-email-diagnostics", section: "System Settings", keywords: ["email diagnostics", "resend"] },
  { label: "Resend Webhook Debug", path: "/resend-webhook-debug", section: "System Settings", keywords: ["resend", "webhook"] },
  { label: "CRM Documentation", path: "/crm-documentation", section: "System Settings", keywords: ["documentation", "docs", "help"] },

  // ── Security (it_department / executive / app_manager) ────────────────────
  { label: "Security Ops", path: "/security-dashboard", section: "Security", keywords: ["security", "ops"] },
  { label: "Security Incidents", path: "/security-incidents", section: "Security", keywords: ["incidents", "security incidents"] },
  { label: "Security Alerts", path: "/security-alerts", section: "Security", keywords: ["security alerts"] },
  { label: "Access Reviews", path: "/access-reviews", section: "Security", keywords: ["access reviews"] },
  { label: "HIPAA", path: "/hipaa", section: "Security", keywords: ["hipaa", "phi"] },
  { label: "Policies", path: "/security-policies", section: "Security", keywords: ["policies", "policy", "security policies"] },
];

const pageKey = (path) => String(path || "").toLowerCase();

// Sidebar items the search adds on its own (anything the curated list does not already cover, by path).
function navDerivedPages() {
  const paths = new Set(CURATED_PAGES.map((p) => pageKey(p.path)));
  const out = [];
  for (const item of [...ALL_NAV_ITEMS, ...SECURITY_NAV_ITEMS, ...IT_COMMUNICATIONS_NAV_ITEMS]) {
    if (!item.path || !item.label) continue;
    const key = pageKey(item.path);
    if (paths.has(key)) continue;
    paths.add(key);
    out.push({ label: item.label, path: item.path, section: item.group || "General", keywords: [] });
  }
  return out;
}

export const SEARCHABLE_PAGES = [...CURATED_PAGES, ...navDerivedPages()];

/**
 * Build a fuzzy-match score between a user query and a candidate text.
 * Returns 0 when no match, otherwise a positive number where larger = better.
 *
 * Behavior:
 *   - case-insensitive
 *   - exact match > startsWith > substring > token coverage
 *   - multi-word tolerant: "john mary" matches "Mary Johnson"
 */
export function fuzzyScore(query, text) {
  if (!query || !text) return 0;
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const t = String(text).toLowerCase();

  if (t === q) return 1000;
  if (t.startsWith(q)) return 800 - Math.min(100, t.length);
  if (t.includes(q)) return 600 - Math.min(100, t.indexOf(q));

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((tok) => t.includes(tok))) {
    return 400;
  }
  return 0;
}

/**
 * Best score across multiple candidate strings for one query.
 */
export function bestScore(query, candidates) {
  let best = 0;
  for (const c of candidates) {
    const s = fuzzyScore(query, c);
    if (s > best) best = s;
  }
  return best;
}
