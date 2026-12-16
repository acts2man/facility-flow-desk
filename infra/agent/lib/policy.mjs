// Patch policy for the autonomous developer. PURE: data in, verdict out. Used in two places that must agree:
//   - inside the agent container (early feedback so the agent can repair a rejected patch), and
//   - in the trusted publisher on the host, which is the only copy whose verdict counts.
//
// DESIGN. The earlier proposals classified a change by tier and let a human approve it. Here the default is REFUSAL:
//   1. every changed path must match the task's own allowlist (the task names the few files it may touch), AND
//   2. no changed path may match the hard-deny list or the name-based deny, whatever the task says, AND
//   3. the change must be additive/modifying text only: no deletes, no symlinks, no submodules, no mode changes, no
//      binaries, no odd file names, and it must stay under the file and line caps.
// Anything that cannot be classified is refused (fail closed).

import { scanText } from "./secretScan.mjs";
import { evaluateTestChanges } from "./testPolicy.mjs";
/** Only real test files (*.test.* / *.spec.*) are exempt from source-only patterns; a helper that merely lives in a __tests__ folder is not. */
const TEST_FILE_NAME_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?:[^"']*__tests__[^"']*|[^"']*\.(?:test|spec)(?:\.[cm]?[jt]sx?)?)["']/;

/** Convert a glob (`**`, `*`, `?`) to an anchored RegExp. `**` crosses `/`; `*` and `?` do not. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; re += "(?:[\\s\\S]*/)?"; } // `**/` also matches zero directories
        else re += "[\\s\\S]*"; // NOT ".*": "." skips line separators, which would let a path hide from a directory glob
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (".+^${}()|[]\\".includes(c)) re += "\\" + c;
    else re += c;
  }
  return new RegExp("^" + re + "$");
}

const cache = new Map();
export function matchesGlob(glob, path) {
  let re = cache.get(glob);
  if (!re) { re = globToRegExp(glob); cache.set(glob, re); }
  return re.test(path);
}
export const matchesAny = (globs, path) => globs.some((g) => matchesGlob(g, path));

/**
 * Why a path cannot be classified safely, or null when it is ordinary. Control characters, line/paragraph separators,
 * bidi and zero-width characters, replacement characters, NUL, dot segments and non-canonical separators are refused.
 */
export function unusualPathReason(path) {
  const p = String(path ?? "");
  if (p === "") return "empty path";
  if (/[\u0000-\u001f\u007f\u0080-\u009f]/.test(p)) return "control character in path";
  if (/[\u2028\u2029]/.test(p)) return "Unicode line/paragraph separator in path";
  if (/[\u202a-\u202e\u2060-\u206f\u200b-\u200f\ufeff\u00a0\u00ad\u180e\u2000-\u200a\u3000]/.test(p)) return "bidi, zero-width or look-alike space character in path";
  if (p.includes("\ufffd")) return "invalid UTF-8 bytes in path";
  if (p.includes("\\")) return "backslash in path";
  if (p.split("/").some((s) => s === ".." || s === ".")) return "dot segment in path";
  if (p.startsWith("/") || p.includes("//") || p.endsWith("/")) return "non-canonical path";
  if (/(^|\/)\.git(\/|$)/i.test(p)) return "path inside .git";
  return null;
}

/** Paths no task may ever touch: the agent's own tooling, governance, data layer, money, secrets and build config. */
// THE STOP LINE (owner decision, 2026-12-01). An assignment stops only where it
// would directly affect the autonomous billing of residents - start it, stop
// it, alter it, halt it - or where it would reach the two things below that are
// not about billing at all. Everything else is a green light: features,
// buttons, search, navigation, dashboards, reports, collections screens,
// invoice DISPLAY, and code that is merely adjacent to money.
//
// Why this was rewritten. The old list refused whole subtrees and any file
// whose NAME contained billing / payment / invoice / financ / collection /
// rate / statement, wherever it lived. That is association, not effect: a
// broken search box on a finance page, or a label on an invoice list, was
// refused as though it could stop a resident's invoice. The owner's rule is
// about effect, so the billing boundary below is a POSITIVE list of the code
// that really drives billing, and the heuristics are gone.
//
// Everything the agent produces is still a DRAFT pull request that a person
// merges, and the release gate and protected-code review still run. That human
// merge is the backstop for the categories this list no longer names.
export const HARD_DENY_GLOBS = [
  // (1) The agent's own rules, hooks and CI. NOT a billing question: this is
  // what makes the billing stop above enforceable at all. A run that can edit
  // scripts/agent/hooks/guard.mjs can delete the billing stop mid-run, before
  // any human sees a pull request, so widening this would quietly undo the
  // owner's own instruction rather than carry it out.
  ".github/**", ".claude/**", "infra/**", "scripts/**",
  // Same reason, one step out: these ARE the agent's rules and switches, not
  // features. CLAUDE.md is the briefing it is told to follow; docs/agent/** is
  // its contract; the AI Developer page and the GitHub handoff settings are the
  // CRM controls for dispatch, implementation and automatic release. A run that
  // can edit its own instructions or turn its own switches is not supervised,
  // whatever the stop line says about billing.
  "CLAUDE.md", "CLAUDE_OPERATING_RULES.md", "BILLING_GUARDRAIL.md", "docs/agent/**",
  "src/pages/AIDeveloper.jsx", "src/components/support/GithubHandoff*.jsx",
  "src/components/support/RunEligibleTickets.jsx",
  // (2) Secrets and keys. NOT a billing question either: a credential
  // committed to a branch is disclosed the moment it is pushed, whether or not
  // the pull request is ever merged, and no ticket needs it.
  ".env*", "**/.env*", "**/*.pem", "**/*.key", "**/*.p12", ".npmrc", "**/.npmrc",
  // (3) The controls that decide whether ANY of the above actually applies to a
  // real user. Not billing, and not the agent's own tooling - but if sign-in,
  // the route gate, the permission map, MFA, "view as" or the service worker
  // can be changed with no human read, then the billing stop is a rule about a
  // door that someone else can move. With automatic release ON, these reach
  // production unread, which is why they are here and not green.
  //
  // Resident SSNs are in this group for the same reason as secrets: exposure
  // is not undone by reverting the commit.
  //
  // This bucket is the one part of the 2026-12-01 change that goes beyond what
  // the owner said in so many words, so it is a SEPARATE named list rather
  // than being folded into the billing globs: striking any line is a one-line
  // change, and `rule: "oversight-control"` says in the refusal which bucket
  // stopped the work.
  // (2b) Dependencies and build configuration: BLOCKED, not review.
  //
  // The review tier works because a person reads the diff before the change
  // takes effect. That is not true here: CI runs `npm ci` and the build on the
  // pull request branch, so a dependency or a build-config change EXECUTES
  // before anyone looks at it - an install script runs at install time, and a
  // vite or eslint config runs at build time. "A person merges it" is not a
  // control over code that has already run.
  "package.json", "package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock",
  "vite.config.js", "vitest.config.js", "eslint.config.js", "jsconfig.json",
  "tailwind.config.js", "postcss.config.js",
  // Git plumbing, for the same reason one step further back: a .gitattributes
  // can mark a path binary so its diff is not rendered, and a .gitignore can
  // keep a file out of the change set entirely. Both defeat the review that the
  // review tier depends on, so neither can be review tier itself.
  "**/.gitattributes", "**/.gitignore", "**/.gitmodules", "**/.dockerignore", "**/.git*",
  ".gitignore", ".gitattributes", ".dockerignore",
  // Generated and vendored trees: nothing to review, and never the fix.
  "**/node_modules/**", "**/dist/**",
];

export const OVERSIGHT_CONTROL_GLOBS = [
  // who may do what, and who the caller is. Patterned, not hand-listed: access
  // code is spread over many files (financeAccess, facilityAccess,
  // authorizationPolicy, AuthContext) and a hand list goes stale silently.
  "src/lib/permissions.js", "src/lib/threadAccess.js", "src/lib/alertVisibility.js",
  "src/lib/*Access*.js", "src/lib/auth*.js", "src/lib/Auth*.jsx", "src/lib/*permission*.js",
  "src/contexts/**", "src/components/security/**",
  // route gates and access guards, wherever they sit
  "src/components/ProtectedRoute.jsx", "src/components/*Guard*.jsx", "src/components/*Route*.jsx",
  "src/lib/authHelpers.js", "src/pages/Login.jsx", "src/AuthenticatedRoutes.jsx",
  "src/AuthenticatedApp.jsx", "src/App.jsx", "src/main.jsx", "src/PreAuthBoot.jsx",
  "src/components/MfaEnrollment.jsx", "src/pages/*Mfa*.jsx",
  "src/components/ViewAsPicker.jsx", "src/components/ImpersonationRouteLogger.jsx",
  // resident SSNs and PIN-locked documents: disclosure is not undone by a revert
  "src/lib/residentSsn.js", "src/lib/ssn.js", "src/lib/pinLockedDocsApi.js",
  // the executive approval flow is itself a control
  "src/lib/taskApprovals.js",
  // how every query is made, and what is served to every browser
  "src/api/**", "src/lib/supabaseClient.js", "src/lib/supabaseConfig.js", "public/**",
  // Deploy-time configuration: it changes what is served, but only once the
  // change is merged, so a human merge is a real control here.
  "netlify.toml", "vercel.json", "index.html",
];

const OVERSIGHT_CONTROL_LOWER = OVERSIGHT_CONTROL_GLOBS.map((g) => g.toLowerCase());

// The code that DIRECTLY drives a resident's billing: it creates or alters
// invoices, payments, billing profiles or payer rules, decides when the next
// invoice falls due, or evaluates a hold. Derived by searching for the writers
// (AccountingInvoice/AccountingPayment/BillingProfile create+update,
// claimInvoiceNumber, next_invoice_date) rather than by guessing from names,
// so a display-only file in the same folder is not caught.
//
// Schema is included: a migration can halt billing outright, which is squarely
// inside the owner's stop line, and it reaches production on merge.
//
// On the reviewed-draft scope: PostPaymentSplitDialog.jsx and
// src/lib/pniCashPosting.js post cash, so they look like they belong here, but
// they are an EXISTING owner-approved reviewed-draft scope
// (MANUAL_BILLING_DRAFT_PATHS) checked ABOVE this list, which therefore
// shadows any entry naming those two exact paths. That scope is left exactly as
// the owner approved it; this change neither widens nor revokes it. The
// "src/lib/pni*.js" entry below is still needed and is NOT dead: it covers
// every OTHER PNI file (pniDepositState.js and the rest), and because
// protectedReason also matches this list lower-cased, it catches a path whose
// case differs from the reviewed-scope Set's exact key.
export const BILLING_CORE_GLOBS = [
  // the engine and its arithmetic
  "src/lib/computeNextInvoiceDate.js", "src/lib/recurringBilling*.js",
  "src/lib/billingProfileDefaults.js", "src/lib/applyDepositAcrossInvoices.js", "src/lib/postedPaymentBump.js",
  "src/lib/autoApplyFunds.js", "src/lib/intercompanyTransfer.js", "src/lib/reactivation.js",
  // The screens, dialogs and pages that WRITE invoices, payments, billing
  // profiles or payer rules. This list is DERIVED, not hand-picked: it is every
  // file under src/ matching a writer of those entities
  // ((AccountingInvoice|AccountingPayment|BillingProfile|PniTransaction|PayerAlias)
  // .(create|update|delete), claimInvoiceNumber, or an assignment to
  // next_invoice_date), minus two verified false positives - src/lib/auditHistory.js
  // (a label map containing the string "Next invoice date") and
  // src/pages/CRMDocumentation.jsx (prose listing function names) - and minus
  // the three reviewed-draft paths noted above. Hand-picking is what let
  // InvoiceList.jsx, which updates AND DELETES invoices, be mistaken for a
  // display-only list on a first pass.
  "src/components/billing/AdjustInvoiceDialog.jsx", "src/components/billing/BillingProfileSection.jsx",
  "src/components/billing/BillingStartPanel.jsx", "src/components/billing/ChangePayerDialog.jsx",
  "src/components/billing/CreateLegacyInvoiceDialog.jsx", "src/components/billing/CreditMemoDialog.jsx",
  "src/components/billing/EditPaymentDialog.jsx", "src/components/billing/InvoiceFormDialog.jsx",
  "src/components/billing/InvoiceList.jsx",
  "src/components/billing/PaymentHistory.jsx", "src/components/billing/PniTab.jsx",
  "src/components/billing/PniTransactionDialog.jsx",
  "src/components/insurance/CoverageLapseDialog.jsx",
  "src/components/payer/PayerAliasFormDialog.jsx", "src/components/residents/ReactivateResidentDialog.jsx",
  "src/components/transactions/ReportResultsTable.jsx",
  "src/lib/residentCleanup.js",
  "src/pages/ActivationWizard.jsx", "src/pages/BillingProfileAudit.jsx", "src/pages/BillingProfileImport.jsx",
  "src/pages/BillingProfiles.jsx", "src/pages/ExpenseCoding.jsx", "src/pages/InvoiceAutomation.jsx",
  "src/pages/MobilePostPayment.jsx", "src/pages/PayerAliases.jsx", "src/pages/PniUnlinkedMatches.jsx",
  "src/pages/PortalSubmissionQueue.jsx",
  // Due dates and balances decide what is billed and what is overdue.
  "src/lib/invoiceDueDate.js", "src/lib/invoiceBalance.js", "src/lib/invoiceFormGuards.js",
  "src/lib/invoicePayLink.js", "src/lib/syncCollectionBalanceFromInvoices.js",
  "src/lib/pni*.js",
  // payerCanonical.js is the single source of truth for payer-type dispatch -
  // it decides whether a payer bills by calendar month or by days of occupancy,
  // which is the billing path itself. payPortalClient.js is the fetch wrapper
  // the family-facing hosted PAY pages use. Neither writes an entity directly,
  // so neither derivation above sees them.
  "src/lib/payerCanonical.js", "src/lib/payPortalClient.js",
  // Second derivation: files that RUN the billing engine or end a resident's
  // billing without writing an entity themselves, so the writer grep above
  // cannot see them. Found by searching for recurringBillingRun /
  // manualRecurringBillingRun / runHoldEvaluation / generate_*_invoice /
  // applyLateFees and for rpc('discharge_resident' | 'transfer_resident' |
  // 'reactivate_resident' | 'activate_resident'). Discharge and transfer are in
  // because they HALT billing, which the owner's rule names explicitly.
  "src/components/billing/ManualRecurringBillingTrigger.jsx",
  "src/components/billing/RecurringBillingPanel.jsx",
  "src/lib/holdLogic.js", "src/lib/returningResidentApi.js",
  // ResidentDetail.jsx is deliberately NOT here, though it calls
  // discharge_resident inline. It is the primary page of the resident_ui area,
  // so protecting it makes that whole area unusable - checkAreaScope refuses an
  // area whose own pages overlap a protected path, which is a real cost for no
  // real gain: the release policy's line-level AUTOMATIC_BILLING_REVIEW already
  // catches a changed line that touches billing, wherever it lives. Extracting
  // the discharge call into its own module is the clean fix and is a follow-up.
  // Verified false positives, deliberately NOT protected: these only NAME the
  // billing functions - AutomationHealthMonitor.jsx in monitoring labels,
  // invoiceDeliveryErrors.js in a comment, CRMDocumentation.jsx in prose.
  // A .sql file that is NOT a migration is a function snapshot - including
  // supabase/functions-snapshot/run_recurring_billing.sql, the engine itself.
  // Migrations are handled before this in protectedReason, so this does not
  // catch them; everything else .sql stays blocked.
  "**/*.sql",
  // Named one by one, NOT globbed on "invoice" / "billing" / "payment". The
  // name does not track the effect in either direction: a glob on *invoice*
  // catches render-invoice-pdf, which only draws a PDF, while the function that
  // fires catch-up invoicing is called triggerCatchUpOnProfileCreate and a glob
  // on *payment* misses stripe-webhook entirely. Globbing on names is the
  // mistake this whole change exists to correct, so it is not repeated here.
  //
  // In, because each one creates or moves invoices or payments:
  "supabase/functions/triggerCatchUpOnProfileCreate/**", // catch-up invoicing on profile create
  "supabase/functions/pay-portal/**",                    // receives payer payments
  "supabase/functions/stripe-webhook/**",                // records settled payments
  "supabase/functions/createInvoicePaymentLink/**",      // opens the pay path for an invoice
  "supabase/functions/send-invoices/**",                 // delivers and stamps invoices
  "supabase/functions/hold-notification-check/**",       // hold evaluation drives billed days
  // Out, because they render or notify and alter no billing: render-invoice-pdf,
  // render-payment-receipt, send-collections-reminders, send-mastercare-report.
];

/**
 * Files whose NAME suggests money, credentials, access control or an external integration are refused wherever they live.
 * Matched case-insensitively against the base name. Fail closed: a false positive costs an elevated review, a miss costs more.
 */
export const NAME_DENY_REGEX = /(credential|secret|password|passphrase|apikey)/i;

/** camelCase / snake / kebab tokens of a base name: payPortalClient -> pay, portal, client. */
export const nameTokens = (name) => name.replace(/\.[^.]*$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// Was a long list of money-adjacent words (pay, rate, cash, credit, balance,
// deposit, nav, admin...). Those are associations, not effects, and they were
// what refused ordinary feature work. The billing boundary is BILLING_CORE_GLOBS.
export const DENY_TOKENS = new Set([]);

/**
 * Directory-name gating is retired (owner decision, 2026-12-01).
 *
 * It put whole subtrees out of reach because of what the folder was called -
 * `src/components/billing/**` refused an invoice LIST, `finance/` refused a
 * report filter - which is association rather than effect. The files in those
 * folders that really drive billing are named in BILLING_CORE_GLOBS instead.
 *
 * Kept as an empty pattern that matches nothing, so the call site and its
 * tests stay honest rather than silently dropping a rule.
 */
export const SENSITIVE_SEGMENT_REGEX = /^(?!)/;

/** Tests that guard security, access or the agent itself: never added to, edited or relaxed by the agent. */
export const PROTECTED_TEST_GLOBS = [
  "**/__tests__/agentV1/**", "**/__tests__/lock*.test.*", "**/__tests__/*Guard*.test.*", "**/__tests__/*guard*.test.*",
  "supabase/functions/**/__tests__/**",
  // Tests of the oversight controls above. These were previously caught by the
  // name heuristic ("access", "auth", "token"); with that gone they need naming,
  // or the agent could relax the test that proves a gate works and leave the
  // gate itself untouched.
  "**/__tests__/*Access*.test.*", "**/__tests__/*access*.test.*",
  "**/__tests__/permission*.test.*", "**/__tests__/*ermissions*.test.*",
  "**/__tests__/*auth*.test.*", "**/__tests__/*Auth*.test.*",
  "**/__tests__/*Token*.test.*", "**/__tests__/*Secret*.test.*", "**/__tests__/*Ssn*.test.*",
];

const HARD_DENY_LOWER = HARD_DENY_GLOBS.map((g) => g.toLowerCase());

// These files participate in a deliberate payment-posting action. They can be
// changed in a proposed PR and must be reviewed before release. The scheduled
// engine, shared posting functions, and security controls remain protected.
const MANUAL_BILLING_DRAFT_PATHS = new Set([
  "src/components/billing/PostPaymentSplitDialog.jsx",
  "src/lib/pniCashPosting.js",
  "src/lib/__tests__/pniCashPosting.test.js",
]);

export const requiresManualBillingReview = (path) => MANUAL_BILLING_DRAFT_PATHS.has(path);
// Verified report UI entry points. Directory names alone do not make these
// part of automatic billing. The release gate still checks the changed lines.
const ROUTINE_FINANCE_REPORT_PATHS = new Set([
  "src/pages/FinanceReports.jsx",
  "src/components/finance/ReportSmartFilter.jsx",
  "src/components/finance/InsuranceReport.jsx",
  "src/components/finance/__tests__/ReportSmartFilter.test.jsx",
]);

/** Why a path may never be changed through the ordinary workflow, or null. Ordered: structural, hard list, directories, names. */
export function protectedReason(path) {
  const odd = unusualPathReason(path);
  if (odd) return { rule: "unusual-path", why: odd };
  if (matchesAny(HARD_DENY_GLOBS, path) || matchesAny(HARD_DENY_LOWER, path.toLowerCase())) return { rule: "hard-deny", why: "protected path: never changed by the agent" };
  if (requiresManualBillingReview(path) || ROUTINE_FINANCE_REPORT_PATHS.has(path)) return null;
  // A migration is OPEN tier (see MIGRATION_PATH_GLOBS). It must not be caught
  // by the blanket "**/*.sql" rule below, which exists for function snapshots.
  // What a migration DOES is still held, from its own text, at the release gate:
  // a billing object makes it FILE_PROTECTED, destructive DDL makes it
  // DESTRUCTIVE_SCHEMA_CHANGE. A path cannot tell any of that apart.
  if (matchesAny(MIGRATION_PATH_GLOBS, path)) return null;
  if (matchesAny(BILLING_CORE_GLOBS, path) || matchesAny(BILLING_CORE_GLOBS.map((g) => g.toLowerCase()), path.toLowerCase())) {
    return { rule: "billing-core", why: "this code directly drives resident billing (invoices, payments, billing profiles, payer rules, hold evaluation or schema); a person must make this change" };
  }

  const segs = path.split("/");
  const dir = segs.slice(0, -1).find((sgm) => SENSITIVE_SEGMENT_REGEX.test(sgm));
  if (dir) return { rule: "sensitive-dir", why: `directory "${dir}" holds money, access or executive-only code` };
  const base = segs[segs.length - 1];
  if (NAME_DENY_REGEX.test(base) || nameTokens(base).some((t) => DENY_TOKENS.has(t))) return { rule: "name-deny", why: "the file name suggests money, credentials or access control" };
  if (matchesAny(PROTECTED_TEST_GLOBS, path)) return { rule: "protected-test", why: "this test guards security or the agent and is never edited" };
  return null;
}

/**
 * Files that write an invoice row, but only for DELIVERY or DOCUMENT reasons
 * (owner decision, 2026-12-01).
 *
 * BILLING_CORE_GLOBS is derived by finding everything that writes a billing
 * entity. That catches the engine, but it is too coarse at the edges: it asks
 * WHICH TABLE is written, not WHICH COLUMN. These two files call
 * AccountingInvoice.update and write nothing that moves money:
 *
 *   InvoiceDeliveryActions.jsx  delivery_status, scheduled_send_at,
 *                               delivered_at, delivered_by, delivery_method,
 *                               last_edited_by_email, last_edited_at
 *   InvoiceAttachmentsButton.jsx  attachment_urls
 *
 * No total, balance, status, period, rate or payer. Adding an email address to
 * an invoice that already exists cannot start, stop or alter a resident's
 * billing, so refusing it was association again, one level down: the right
 * table, the wrong conclusion. TKT-01054 is the cost - the agent implemented
 * and tested the feature, then reverted it and asked for approval, because the
 * file it had to touch was on the list.
 *
 * They are ordinary work. What keeps that honest is a CONTENT check rather
 * than a path one: the release gate refuses a change to one of these files
 * that starts writing a billing field (releasePolicy.mjs,
 * BILLING_FIELD_WRITE). The day one of them needs to set a total, it stops
 * being delivery code and the gate says so.
 */
/**
 * Migrations are REVIEW tier, not blocked (owner decision, 2026-12-02).
 *
 * Every migration used to be blocked, which sounded prudent and in practice
 * meant the agent could never finish anything. Measured on the live queue:
 * TKT-01027 and TKT-01039 were both re-assessed under the current rules, both
 * correctly found that nothing they touch reaches invoice generation, and both
 * still stopped - because each needs a column or a database function, and
 * schema was blocked outright. Most real features need schema. "Blocked on all
 * migrations" is "blocked on most work".
 *
 * A migration is not billing. It is, however, the one kind of change that
 * reaches production on merge (section 0A), so the human merge is a real gate -
 * which is exactly what review tier means. CI already runs lint-migrations,
 * lint-secure-by-default and lint-definer-grants on the pull request before
 * anyone reads it.
 *
 * What stays BLOCKED is a migration that touches resident billing. A path
 * cannot tell, so the release gate decides it from CONTENT
 * (MIGRATION_BILLING_OBJECT in releasePolicy.mjs): a migration naming an
 * invoice, payment, billing-profile or payer object, or the billing engine's
 * functions, is held exactly as before.
 */
// supabase/tests/** is here too: a migration is expected to arrive with its
// rolled-back proof (section 0A), and holding the proof while allowing the
// migration would mean the agent could change schema but not evidence it.
//
// OWNER DECISION 2026-12-02: a migration no longer needs a person just for
// being a migration. Adding a feature usually needs a column, a table or a
// function, and holding every one of those for approval stopped most tickets
// from ever being finished (TKT-01027, 01039, 01056 and 01060 all stalled on
// exactly this). What still holds a migration is what it DOES, read from its
// own text at the release gate:
//   - it names a billing object  -> FILE_PROTECTED (resident billing)
//   - it is destructive          -> DESTRUCTIVE_SCHEMA_CHANGE
// and schema still only reaches production when a person merges the pull
// request (CLAUDE.md section 0A), which no tier here can change. The
// secure-by-default and definer-grant CI guards still run on every migration,
// and both live on protected paths the agent cannot edit.
export const MIGRATION_PATH_GLOBS = ["supabase/migrations/**", "supabase/tests/**"];

// Kept so an older import keeps resolving. The name is a lie now -- a migration
// is OPEN tier -- so new code should use MIGRATION_PATH_GLOBS.
export const MIGRATION_REVIEW_GLOBS = MIGRATION_PATH_GLOBS;

export const BILLING_DELIVERY_GLOBS = [
  "src/components/invoice/InvoiceDeliveryActions.jsx",
  "src/components/billing/InvoiceAttachmentsButton.jsx",
];

/**
 * TWO TIERS, not a wall (owner decision, 2026-12-01).
 *
 * The old model had one question - may the agent touch this file? - and every
 * answer but "yes" stopped the work and sent a decision back to the owner. That
 * is what made the AI Developer feel like it needed a chaperone: it could not
 * even draft a change to a permission map, so a ticket that needed one died as
 * a question rather than arriving as a reviewable pull request.
 *
 * There are really two different questions, and they deserve different answers:
 *
 *   blocked - the agent must not change this at all. Resident billing (it can
 *             halt someone's invoice), the agent's own rules and switches (it
 *             could delete the billing stop before any human sees a diff), and
 *             secrets (disclosed on push, merged or not).
 *
 *   review  - the agent MAY investigate, implement, test and open a pull
 *             request. What it may not do is release it by itself: the gate
 *             holds it for a human merge. Authorization, sign-in, MFA, "view
 *             as", the data layer, resident SSNs, anything served to every
 *             browser, and build and deploy configuration.
 *
 *   open    - full autonomy, through to production.
 *
 * The owner sees finished work on the review tier instead of a question, and
 * sees nothing at all on the open tier.
 */
export function reviewReason(path) {
  if (matchesAny(OVERSIGHT_CONTROL_GLOBS, path) || matchesAny(OVERSIGHT_CONTROL_LOWER, path.toLowerCase())) {
    return { rule: "oversight-control", why: "the agent may implement this, but a person merges it: it decides who may do what, who the caller is, or what every browser is served" };
  }
  return null;
}

/** "blocked" | "review" | "open" for one path. */
export function changeTier(path) {
  if (protectedReason(path)) return "blocked";
  if (reviewReason(path)) return "review";
  return "open";
}

/** Added lines matching these are refused in every task. */
export const ALWAYS_FORBIDDEN_ADDED = [
  { label: "eval()", re: /\beval\s*\(/ },
  { label: "new Function()", re: /\bnew\s+Function\s*\(/ },
  { label: "child_process", re: /\bchild_process\b/ },
  { label: "process.binding", re: /\bprocess\.binding\b/ },
  { label: "document.write", re: /\bdocument\.write\s*\(/ },
  { label: "dangerouslySetInnerHTML", re: /dangerouslySetInnerHTML/ },
  { label: "inline <script>", re: /<script[\s>]/i },
  // Obfuscation and exfiltration routes that a static review can miss.
  { label: "computed global access", re: /\b(globalThis|window|self|global)\s*\[/ },
  { label: ".constructor()", re: /\.constructor\s*\(/ },
  { label: "dynamic import of a non-literal", re: /\bimport\s*\(\s*[^'"`\s)]/ },
  { label: "navigator.sendBeacon", re: /\bsendBeacon\b/ },
  { label: "WebSocket/EventSource", re: /\b(WebSocket|EventSource)\b/ },
  { label: "XMLHttpRequest", re: /\bXMLHttpRequest\b/ },
  { label: "new Image()", re: /\bnew\s+Image\s*\(/ },
  { label: "importScripts/Worker", re: /\b(importScripts|SharedWorker|ServiceWorker)\b/ },
  { label: "document.cookie", re: /\bdocument\.cookie\b/ },
  { label: "process.env / import.meta.env read", re: /\b(process\.env|import\.meta\.env)\b/ },
  { label: "string-built identifier", re: /["'](ev|Fun|child_|proc)["']\s*\+\s*["']/ },
];

const DEFAULT_CAPS = { max_files: 6, max_added_lines: 600 };

/**
 * @param files  [{ filename, status: 'added'|'modified'|'removed', mode, old_mode, added, deleted, binary }]
 * @param task   a validated task (see task.mjs)
 * @param added  optional { [path]: [{ line, text }] } added lines per file, for the content scan
 * @returns { ok, violations: [{ rule, file, why }], totals }
 */
export function evaluatePatch({ files, task, added = null, testContents = null }) {
  const violations = [];
  const v = (rule, file, why) => violations.push({ rule, file: JSON.stringify(String(file)), why });
  const maxFiles = task.max_files ?? DEFAULT_CAPS.max_files;
  const maxAdded = task.max_added_lines ?? DEFAULT_CAPS.max_added_lines;
  const allowed = task.allowed_paths ?? [];
  const extraDeny = task.forbidden_paths ?? [];

  if (!Array.isArray(files)) return { ok: false, violations: [{ rule: "input", file: '""', why: "no change list" }], totals: { files: 0, added: 0 } };
  if (files.length === 0) v("empty", "", "the patch changes nothing");
  if (files.length > maxFiles) v("too-many-files", "", `${files.length} files changed, the task allows ${maxFiles}`);

  let addedLines = 0;
  for (const f of files) {
    const p = f.filename;
    const odd = unusualPathReason(p);
    if (odd) { v("unusual-path", p, odd); continue; }
    if (f.mode === "120000" || f.old_mode === "120000") v("symlink", p, "symlinks are not allowed");
    if (f.mode === "160000" || f.old_mode === "160000") v("submodule", p, "submodules are not allowed");
    if (f.status === "removed") v("deletion", p, "deleting files is not allowed in V1");
    if (f.status === "modified" && f.old_mode && f.mode && f.old_mode !== f.mode) v("mode-change", p, `file mode ${f.old_mode} -> ${f.mode}`);
    if (f.status === "added" && f.mode && f.mode !== "100644") v("mode", p, `new file has mode ${f.mode}; only plain 100644 files are allowed`);
    if (f.binary) v("binary", p, "binary files are not allowed");
    const prot = protectedReason(p);
    if (prot) v(prot.rule, p, prot.why);
    if (extraDeny.length && matchesAny(extraDeny, p)) v("task-forbidden", p, "the task forbids this path");
    if (!matchesAny(allowed, p)) v("not-allowed", p, "not in the task's allowed_paths");
    addedLines += Number.isFinite(f.added) ? f.added : 0;
  }
  if (addedLines > maxAdded) v("too-many-lines", "", `${addedLines} added lines, the task allows ${maxAdded}`);

  if (added) {
    const taskPatterns = (task.forbidden_added_patterns ?? []).map((s) => ({ label: `task pattern /${s}/`, re: new RegExp(s) }));
    const sourcePatterns = (task.forbidden_added_patterns_source_only ?? []).map((s) => ({ label: `task source pattern /${s}/`, re: new RegExp(s) }));   // not applied to test files
    for (const [path, lines] of Object.entries(added)) {
      for (const { line, text } of lines) {
        for (const r of ALWAYS_FORBIDDEN_ADDED) if (r.re.test(text)) v("forbidden-content", path, `${r.label} at line ${line}`);
        for (const r of taskPatterns) if (r.re.test(text)) v("forbidden-content", path, `${r.label} at line ${line}`);
        if (!TEST_FILE_NAME_RE.test(path) && sourcePatterns.length && TEST_IMPORT_RE.test(text)) v("forbidden-content", path, `a source file may not import from a test file or a __tests__ folder (the test files are exempt from this task's source-only patterns) at line ${line}`);
        if (!TEST_FILE_NAME_RE.test(path)) for (const r of sourcePatterns) if (r.re.test(text)) v("forbidden-content", path, `${r.label} at line ${line}`);
        for (const label of scanText(text)) v("secret", path, `${label} at line ${line}`);
      }
    }
  }
  for (const tv of evaluateTestChanges({ files, task, contents: testContents })) v(tv.rule, tv.file, tv.why);
  return { ok: violations.length === 0, violations, totals: { files: files.length, added: addedLines } };
}
