// Ticket classification + CRM module identification. PURE: text in, verdict out. No network, no clock, no database.
//
// Used by three places that must agree (a test pins this):
//   * supabase/functions/ai-triage-ticket  - prompt vocabulary + normalisation of the model's answer
//   * src/lib/ticketEngineering.js         - the AI Developer / Help & Support screens
//   * scripts/agent/lib/ticketBrief.mjs    - the worker / Claude Code session brief
//
// WHY THIS EXISTS. TKT-01061 ("cash not deposited box exists for invoice payments, not for PNI") was once sent to the
// Dashboard because the investigator matched the word "cash"/"alert" by guesswork. The module is now chosen from the
// ticket's own category + vocabulary + the page it was filed from, never by the administrator guessing, and a module that
// holds money or access code is flagged `protectedReview` so it can never be auto-implemented.

export const CLASSIFICATIONS = [
  "bug", // the app does something other than designed
  "missing_feature", // the app works as built but lacks something the reporter needs
  "data_problem", // the code is fine, specific records are wrong
  "configuration_problem", // a setting / role / permission / mapping is wrong
  "user_question", // how-to; answered with a reply
  "needs_clarification", // too ambiguous to spend money investigating
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  bug: "Application bug",
  missing_feature: "Missing feature",
  data_problem: "Data problem",
  configuration_problem: "Configuration problem",
  user_question: "User question",
  needs_clarification: "Needs clarification",
};

/** What kind of resolution each classification leads to. Only bug / missing_feature can ever become code. */
export const RESOLUTION_BY_CLASSIFICATION: Record<Classification, "code_change" | "data_change" | "config_change" | "reply_only" | "ask_reporter"> = {
  bug: "code_change",
  missing_feature: "code_change",
  data_problem: "data_change",
  configuration_problem: "config_change",
  user_question: "reply_only",
  needs_clarification: "ask_reporter",
};

export const CONFIDENCE = ["high", "medium", "low"] as const;

export type CrmModule = {
  id: string;
  label: string;
  /** support_ticket.category slugs that point here. */
  categories: string[];
  /** Whole-word / phrase vocabulary (lower case). Weighted by length: a phrase beats a word. */
  keywords: string[];
  /** Router path fragments (page_context.referrerPath) that point here. */
  paths: string[];
  /** Representative files, so a human (and the agent's investigation) starts in the right place. */
  files: string[];
  tables: string[];
  /** Money, payroll, access or executive-only code. Never auto-implemented; needs a person. */
  protectedReview: boolean;
  /** ai_developer_job.area when the AI Developer may work on it unprotected; null otherwise. */
  area: string | null;
  docs: string[];
};

export const CRM_MODULES: CrmModule[] = [
  {
    id: "billing_invoicing",
    label: "Billing & Invoicing",
    categories: ["billing_invoicing", "billing", "payments", "invoices"],
    keywords: [
      "pni", "personal needs", "trust account", "cash not deposited", "cash envelope", "envelope", "deposit", "payment", "payments", "invoice", "invoices",
      "balance", "statement", "statements", "check register", "refund", "credit", "write off", "write-off", "ar", "collections", "payer", "mastercare",
      "private pay", "billing", "ach", "check number",
    ],
    paths: ["/billing", "/payments", "/invoices", "/pni", "/collections", "/billing-activity", "/statements", "/check-register", "/residents"],
    files: [
      "src/components/billing/PniTransactionDialog.jsx",
      "src/components/billing/PniTab.jsx",
      "src/components/billing/PostPaymentSplitDialog.jsx",
      "src/components/billing/EditPaymentDialog.jsx",
      "src/lib/cashNotDeposited.js",
      "src/lib/pniDepositState.js",
      "src/lib/cashEnvelopePickup.js",
    ],
    tables: ["accounting_payment", "accounting_invoice", "pni_transaction", "billing_profile", "payer_alias"],
    protectedReview: true,
    area: null,
    docs: ["docs/PAYMENT_1099_ARCHITECTURE.md", "CLAUDE.md (sections 3, 6, 16)"],
  },
  {
    id: "payroll_1099",
    label: "Payroll, payouts & 1099",
    categories: ["payroll", "timesheets", "payouts"],
    keywords: ["payroll", "payout", "payouts", "1099", "contractor payment", "pay period", "pay rate", "timecard", "timesheet", "paycheck", "wrapped", "bed lease"],
    paths: ["/payroll", "/timesheets", "/timecard-approval", "/payout", "/form-1099-report", "/check-register"],
    files: ["src/lib/payout*.js", "src/pages/PayoutRuns.jsx", "src/pages/Form1099Report.jsx"],
    tables: ["contractor_payment", "pay_period", "vendor"],
    protectedReview: true,
    area: null,
    docs: ["docs/PAYMENT_1099_ARCHITECTURE.md"],
  },
  {
    id: "access_users",
    label: "Users, roles & access",
    categories: ["login", "access", "permissions", "user_management"],
    keywords: ["login", "log in", "password", "cannot see", "can't see", "permission", "access", "role", "mfa", "locked out", "inactive", "under construction", "invite"],
    paths: ["/user-management", "/login"],
    files: ["src/lib/permissions.js", "src/lib/navConfig.js"],
    tables: ["user_profile", "functional_assignment"],
    protectedReview: true,
    area: null,
    docs: ["CLAUDE.md (section 10)"],
  },
  {
    id: "communications",
    label: "Communications & inbox",
    categories: ["communications", "email", "inbox"],
    keywords: ["inbox", "email", "emails", "sms", "text message", "thread", "compose", "recipient", "reply", "voicemail", "call recording", "phone"],
    paths: ["/communications", "/call-recordings"],
    files: ["src/lib/threadAccess.js", "src/lib/emailRecipients.js"],
    tables: ["communication_thread", "communication_message"],
    protectedReview: true,
    area: null,
    docs: ["CLAUDE.md (section 8)"],
  },
  {
    id: "dashboard",
    label: "Dashboard",
    categories: ["dashboard"],
    keywords: ["dashboard", "home screen", "home page", "tile", "widget", "alert center", "alert bell", "notification bell", "overview"],
    paths: ["/dashboard", "/home"],
    files: ["src/pages/Dashboard.jsx", "src/components/dashboard"],
    tables: ["system_alert"],
    protectedReview: false,
    area: "dashboard_ui",
    docs: [],
  },
  {
    id: "residents",
    label: "Residents",
    categories: ["residents", "resident"],
    keywords: ["resident", "residents", "roster", "profile", "care plan", "insurance tab", "pcp", "admission", "discharge", "transfer", "hold", "medi-cal", "income tab"],
    paths: ["/residents", "/roster", "/transfers"],
    files: ["src/pages/ResidentDetail.jsx", "src/components/residents"],
    tables: ["resident", "assignment", "resident_hold_event"],
    protectedReview: false,
    area: "resident_ui",
    docs: ["src/ARCHITECTURE.md"],
  },
  {
    id: "transportation",
    label: "Transportation scheduling",
    categories: ["transportation"],
    keywords: [
      "transportation", "transporation", "transport", "modivcare", "motivecare",
      "motivcare", "nonmedical trip", "nonmedical transportation", "ride",
      "rides", "driver", "appointment category", "other appointment",
    ],
    paths: ["/transportation"],
    files: [
      "src/components/residents/TransportationTab.jsx",
      "src/lib/transportRides.js",
      "src/lib/transportationType.js",
    ],
    tables: ["resident_transportation", "resident_transportation_profile"],
    // Routing to the transportation UI is not permission to alter resident data.
    // Database/permissions changes are still blocked by agent path policy.
    protectedReview: false,
    area: "resident_ui",
    docs: ["src/ARCHITECTURE.md"],
  },
  {
    id: "facilities",
    label: "Facilities & vacancy",
    categories: ["facilities", "vacancy"],
    keywords: ["facility", "facilities", "vacancy", "vacancies", "occupancy", "room", "rooms", "bed", "beds", "care home", "home director"],
    paths: ["/facilities", "/vacancy", "/occupancy"],
    files: ["src/pages/FacilityDetail.jsx", "src/components/vacancy"],
    tables: ["facility", "room", "bed", "llc"],
    protectedReview: false,
    area: "facility_ui",
    docs: ["src/ARCHITECTURE.md"],
  },
  {
    id: "tasks",
    label: "Tasks",
    categories: ["tasks", "task"],
    keywords: ["task", "tasks", "assigned to", "reassign", "acknowledge", "my queue", "due date", "reviewer"],
    paths: ["/tasks"],
    files: ["src/pages/Tasks.jsx", "src/components/tasks"],
    tables: ["task", "task_event"],
    protectedReview: false,
    area: "task_ui",
    docs: ["docs/TASK_ROUTING_AND_VERIFICATION.md"],
  },
  {
    id: "reports",
    label: "Reports",
    categories: ["reports", "reporting"],
    keywords: ["report", "reports", "export", "csv", "excel", "pdf export", "placement report", "birthday"],
    paths: ["/reports", "/report-center", "/agent-metrics", "/custom-reports"],
    files: ["src/pages/ReportCenter.jsx", "src/components/placementReports"],
    tables: [],
    protectedReview: false,
    area: "reports_ui",
    docs: [],
  },
  {
    id: "pipeline",
    label: "Leads & pipeline",
    categories: ["pipeline", "leads", "placement"],
    keywords: ["lead", "leads", "pipeline", "prospect", "assessment", "tour", "tentative", "placement agent"],
    paths: ["/pipeline", "/leads"],
    files: ["src/components/pipeline", "src/components/leads"],
    tables: ["lead"],
    protectedReview: false,
    area: null,
    docs: ["CLAUDE.md (section 12)"],
  },
  {
    id: "support",
    label: "Help & Support",
    categories: ["support", "help"],
    keywords: ["help desk", "support ticket", "ticket", "ai triage"],
    paths: ["/support"],
    files: ["src/components/support", "supabase/functions/ai-triage-ticket"],
    tables: ["support_ticket", "ticket_message"],
    protectedReview: true,
    area: null,
    docs: [],
  },
];

export type ModuleMatch = { module: CrmModule; score: number; reasons: string[] };

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9/\- ]+/g, " ").replace(/\s+/g, " ").trim();
const hasPhrase = (hay: string, phrase: string) => ` ${hay} `.includes(` ${norm(phrase)} `);

export type TicketLike = { category?: string | null; subject?: string | null; description?: string | null; page_context?: { referrerPath?: string | null } | null };

/**
 * Rank modules for a ticket. Category is the strongest signal (the reporter chose it), then vocabulary in the subject
 * (weighted double), then vocabulary in the description, then the referring page. Ties keep registry order, so the order
 * above is the tie-break (money before dashboard). Returns every module with a positive score, best first.
 */
export function rankModules(t: TicketLike): ModuleMatch[] {
  const subject = norm(t.subject), body = norm(t.description), path = norm(t.page_context?.referrerPath), category = norm(t.category).replace(/ /g, "_");
  const out: ModuleMatch[] = [];
  for (const module of CRM_MODULES) {
    let score = 0;
    const reasons: string[] = [];
    if (category && module.categories.includes(category)) { score += 10; reasons.push(`ticket category "${category}"`); }
    for (const kw of module.keywords) {
      const weight = Math.min(3, 1 + norm(kw).split(" ").length - 1) ; // phrase beats word
      if (hasPhrase(subject, kw)) { score += 2 * weight; reasons.push(`subject mentions "${kw}"`); }
      else if (hasPhrase(body, kw)) { score += weight; reasons.push(`description mentions "${kw}"`); }
    }
    if (path && module.paths.some((p) => path === p || path.startsWith(p + "/"))) { score += 2; reasons.push(`filed from ${path}`); }
    if (score > 0) out.push({ module, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Best module, plus whether the call is safe to act on (clear winner) or the reporter/owner should confirm. */
export function identifyModule(t: TicketLike): { primary: ModuleMatch | null; secondary: ModuleMatch[]; ambiguous: boolean } {
  const ranked = rankModules(t);
  if (!ranked.length) return { primary: null, secondary: [], ambiguous: true };
  const [first, second] = ranked;
  // A protected module that scores anywhere near the winner is surfaced as protected review: fail closed on money/access.
  const ambiguous = !!second && second.score >= first.score * 0.8;
  return { primary: first, secondary: ranked.slice(1, 4), ambiguous };
}

/** Recognize reporting scope without treating a heading such as Finance as an engine dependency. */
export function isRoutineBillingReport(subject: unknown, description: unknown): boolean {
  const text = [subject, description].filter(value => typeof value === "string").join(" ");
  return /\b(?:financial reports?|finance reports?|report search|report filters?|insurance reports?)\b/i.test(text)
    && !/\b(?:autopay|payouts?|payment methods?|fund transfers?|recurring|scheduled|automatic|allocat\w*|generat\w* invoices?|billing rules?|billing rates?|start billing|stop billing)\b/i.test(text);
}

/** True when ANY plausible module (primary or a close secondary) is money/access code. Fail-closed gate for automation. */
export function touchesProtectedModule(t: TicketLike, { assessedImplementation = false } = {}): boolean {
  const { primary, secondary } = identifyModule(t);
  if (!primary) return false;
  const needsProtection = (module: CrmModule) =>
    module.protectedReview && !(module.id === "billing_invoicing" &&
      (assessedImplementation || isRoutineBillingReport(t.subject, t.description)));
  if (needsProtection(primary.module)) return true;
  return secondary.some((s) => needsProtection(s.module) && s.score >= primary.score * 0.8);
}

// ── Triage verdict (what ai_diagnosis carries, additively) ───────────────────

export type EngineeringTriage = {
  classification: Classification;
  resolution: (typeof RESOLUTION_BY_CLASSIFICATION)[Classification];
  module_id: string | null;
  module_label: string | null;
  protected_review: boolean;
  clarifying_questions: string[];
  engineering_summary: string;
  independent_check: { agrees_with_prior_diagnosis: boolean | null; notes: string };
};

const str = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

/**
 * Normalise whatever the model returned into a verdict we trust. Anything unrecognised becomes needs_clarification, never a guess.
 * The module is NOT taken from the model: it is re-derived from the ticket text, and if the model named a different MODULE the
 * disagreement is recorded. A protected module can never be reported as unprotected.
 */
export function normalizeTriage(raw: any, ticket: TicketLike): EngineeringTriage {
  const id = identifyModule(ticket);
  const claimed = CLASSIFICATIONS.includes(raw?.classification) ? (raw.classification as Classification) : "needs_clarification";
  const questions = (Array.isArray(raw?.clarifying_questions) ? raw.clarifying_questions : []).map((q: unknown) => str(q, 300)).filter(Boolean).slice(0, 4);
  // A "needs_clarification" with no question is useless; a code classification on an ambiguous module must ask which module.
  let classification = claimed;
  if (classification === "needs_clarification" && questions.length === 0) questions.push("Which screen were you on, and what did you expect to be able to do there?");
  if (id.ambiguous && (classification === "bug" || classification === "missing_feature") && questions.length === 0) {
    questions.push("Which screen are you describing? The report matches more than one part of the CRM.");
  }
  return {
    classification,
    resolution: RESOLUTION_BY_CLASSIFICATION[classification],
    module_id: id.primary?.module.id ?? null,
    module_label: id.primary?.module.label ?? null,
    protected_review: touchesProtectedModule(ticket),
    clarifying_questions: questions,
    engineering_summary: str(raw?.engineering_summary, 1200),
    independent_check: {
      agrees_with_prior_diagnosis: typeof raw?.independent_check?.agrees_with_prior_diagnosis === "boolean" ? raw.independent_check.agrees_with_prior_diagnosis : null,
      notes: str(raw?.independent_check?.notes, 800),
    },
  };
}

/** Whether spending money on a deep investigation is justified yet. Ambiguous reports get questions first. */
export function shouldAskBeforeInvestigating(t: TicketLike, triage: EngineeringTriage): boolean {
  if (triage.classification === "needs_clarification") return true;
  const { primary, ambiguous } = identifyModule(t);
  return !primary || ambiguous;
}

// ── Deterministic first pass (no model, no Anthropic charge) ─────────────────

/**
 * First-pass triage computed from the ticket's own words: module, protected flag, starting files and tables. It does NOT guess a
 * root cause and does NOT classify bug vs missing feature (that needs reading code, which is the Claude Code engineering step).
 * A report that names no single module gets the clarifying question. Pure; used when ai-triage-ticket runs with AI_TRIAGE_MODE=deterministic.
 */
export function deterministicDiagnosis(t: TicketLike): { diagnosis: Record<string, unknown>; engineering: EngineeringTriage; needsClarification: boolean } {
  const id = identifyModule(t);
  const needsClarification = !id.primary || id.ambiguous;
  const engineering = normalizeTriage({ classification: "needs_clarification", engineering_summary: id.primary ? `Matched ${id.primary.module.label} from the ticket wording; no code investigation has been run.` : "No CRM module could be identified from the wording." }, t);
  if (!needsClarification) engineering.clarifying_questions = [];
  const m = id.primary?.module;
  const diagnosis = {
    root_cause: needsClarification
      ? "The report does not identify a single screen or record, so no engineering investigation is proposed yet."
      : `Routed to ${m!.label}${m!.protectedReview ? " (protected: money, payroll or access code, plan only)" : ""}. Root cause not determined: it needs a code investigation, which an administrator can start from the AI Developer page.`,
    confidence: "low",
    proposed_fix_type: needsClarification ? "reply_only" : "code_change",
    proposed_fix_description: needsClarification ? "Ask the reporter the question below." : "Send to the engineering investigation (Claude Code) if an administrator agrees.",
    drafted_reply: needsClarification ? "Thanks for the ticket. To look into this properly I need a little more detail: " + engineering.clarifying_questions.join(" ") : "",
    evidence: id.primary ? `Deterministic match (${id.primary.reasons.slice(0, 4).join("; ")}); starting files: ${m!.files.slice(0, 5).join(", ")}` : "Deterministic check: no module matched.",
    engineering,
    queries_run: [],
    model: "none (deterministic)",
  };
  return { diagnosis, engineering, needsClarification };
}
