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
export const HARD_DENY_GLOBS = [
  // governance, tooling, CI: the agent must not be able to change its own rules or the pipeline
  ".github/**", ".claude/**", "infra/**", "scripts/**", "docs/agent/**",
  // database, edge functions, migrations, legacy platform
  "supabase/**", "db/**", "base44/**", "src/api/**", "src/integrations/**",
  // access control and client configuration
  "src/lib/permissions.js", "src/lib/threadAccess.js", "src/lib/alertVisibility.js",
  "src/lib/supabaseClient.js", "src/lib/supabaseConfig.js",
  // billing, payments, payouts, payroll, 1099
  "src/components/payments/**", "src/lib/payment*.js", "src/lib/payout*.js", "src/lib/payroll*.js", "src/lib/invoice*.js",
  "src/lib/vendor1099.js",
  "src/lib/transportPayouts.js", "src/lib/transportRidePricing.js", "src/lib/transportRides.js",
  "src/pages/Payments.jsx", "src/pages/CheckRegister.jsx", "src/pages/Form1099Report.jsx", "src/pages/PayoutRuns.jsx",
  "src/pages/PayoutPreview.jsx", "src/pages/PayoutStatements.jsx", "src/pages/TransportationPayouts.jsx",
  // operating documents
  "BILLING_GUARDRAIL.md", "CLAUDE.md", "CLAUDE_OPERATING_RULES.md", "docs/PAYMENT_1099_ARCHITECTURE.md", "docs/MIGRATION*.md", "docs/TASK_*.md",
  // dependencies and build/deploy configuration
  "package.json", "package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock", ".npmrc",
  "vite.config.js", "vitest.config.js", "eslint.config.js", "jsconfig.json", "tailwind.config.js", "postcss.config.js",
  "netlify.toml", "vercel.json", "index.html", "public/_redirects", "public/_headers",
  ".gitignore", ".gitattributes", ".dockerignore", "**/.gitattributes", "**/.gitignore", "**/.gitmodules", "**/.npmrc", "**/.dockerignore", "**/.git*",
  // application shell, routing and gating, impersonation, MFA, service worker and public assets
  "src/App.jsx", "src/AuthenticatedApp.jsx", "src/AuthenticatedRoutes.jsx", "src/main.jsx", "src/PreAuthBoot.jsx", "src/components/Layout.jsx", "src/lib/navConfig.js",
  "src/pages/AIDeveloper.jsx", "src/pages/Login.jsx", "src/pages/ActivationWizard.jsx", "src/pages/*Mfa*.jsx",
  "src/components/support/GithubHandoff*.jsx", "src/components/support/RunEligibleTickets.jsx", "src/components/support/EngineeringThreadPanel.jsx",
  "src/components/ViewAsPicker.jsx", "src/components/MfaEnrollment.jsx", "src/components/ImpersonationRouteLogger.jsx", "public/**",
  // secrets, keys, generated and vendored trees
  ".env*", "**/.env*", "**/*.sql", "**/*.pem", "**/*.key", "**/*.p12", "**/node_modules/**", "**/dist/**",
];

/**
 * Files whose NAME suggests money, credentials, access control or an external integration are refused wherever they live.
 * Matched case-insensitively against the base name. Fail closed: a false positive costs an elevated review, a miss costs more.
 */
export const NAME_DENY_REGEX = /(billing|payment|payout|invoice|payroll|1099|credential|secret|password|token|ledger|migration|permission|auth|access|guard|role|route|session|policy|rls|supabase|netlify|stripe|telnyx|resend|pingram|cron|financ|collection|bedlease|loan|mastercare|statement|impersonat)/i;

/** camelCase / snake / kebab tokens of a base name: payPortalClient -> pay, portal, client. */
export const nameTokens = (name) => name.replace(/\.[^.]*$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const DENY_TOKENS = new Set(["pay", "payer", "payers", "price", "prices", "pricing", "rate", "rates", "wage", "wages", "salary", "salaries", "tax", "taxes", "ssn", "cash", "fund", "funds", "admin", "pin", "pins", "approval", "approvals", "nav", "mfa", "viewas", "autoapply", "envelope", "deposit", "deposits", "refund", "refunds", "credit", "credits", "debit", "balance", "balances", "writeoff", "writeoffs"]);

/** Any DIRECTORY segment matching this puts the whole subtree out of reach (billing, finance, payroll, access, exec-only sections...). */
export const SENSITIVE_SEGMENT_REGEX = /^(billing|invoice|payer|payment|payout|payroll|finance|financial|collection|bedlease|loan|hostedpay|security|admin|lawsuit|licensing|permit|insurance|accounting|vendor|qb|ivr|budget|timesheet|workforce|transaction|system|communication|auth|context|migration|function|__fixtures__)/i;

/** Tests that guard security, access or the agent itself: never added to, edited or relaxed by the agent. */
export const PROTECTED_TEST_GLOBS = [
  "**/__tests__/agentV1/**", "**/__tests__/lock*.test.*", "**/__tests__/*Guard*.test.*", "**/__tests__/*guard*.test.*",
  "supabase/functions/**/__tests__/**",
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

const OTHER_PNI_PATHS = ["src/lib/pni*.js".toLowerCase()];

/** Why a path may never be changed through the ordinary workflow, or null. Ordered: structural, hard list, directories, names. */
export function protectedReason(path) {
  const odd = unusualPathReason(path);
  if (odd) return { rule: "unusual-path", why: odd };
  if (matchesAny(HARD_DENY_GLOBS, path) || matchesAny(HARD_DENY_LOWER, path.toLowerCase())) return { rule: "hard-deny", why: "protected path: never changed by the agent" };
  if (requiresManualBillingReview(path) || ROUTINE_FINANCE_REPORT_PATHS.has(path)) return null;
  if (matchesAny(OTHER_PNI_PATHS, path.toLowerCase())) return { rule: "hard-deny", why: "shared PNI code remains protected" };
  const segs = path.split("/");
  const dir = segs.slice(0, -1).find((sgm) => SENSITIVE_SEGMENT_REGEX.test(sgm));
  if (dir) return { rule: "sensitive-dir", why: `directory "${dir}" holds money, access or executive-only code` };
  const base = segs[segs.length - 1];
  if (NAME_DENY_REGEX.test(base) || nameTokens(base).some((t) => DENY_TOKENS.has(t))) return { rule: "name-deny", why: "the file name suggests money, credentials or access control" };
  if (matchesAny(PROTECTED_TEST_GLOBS, path)) return { rule: "protected-test", why: "this test guards security or the agent and is never edited" };
  return null;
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
