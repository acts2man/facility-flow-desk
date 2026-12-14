// The automatic-release decision. PURE: facts in, verdict out. No network, no clock, no file system.
// Trusted code: it runs only from the default branch inside .github/workflows/care-hub-release-gate.yml and never executes anything from a pull request.
//
// FAIL CLOSED. The verdict is "merge" only when EVERY condition below holds; any missing, unknown, pending or malformed fact is a blocker. Nothing here is advisory.
//
// Eligible change categories (the only two that can ever merge unattended):
//   test_only          every file is a test file under src/**/__tests__/, added (or modified append-only), nothing protected, content checked
//   frontend_allowlist at least one file in the owner's explicit allowlist (release-policy.json -> frontend.allowlist), all other files are tests, small, content checked
// Everything else (migrations, billing/payroll, auth/permissions, resident data, secrets, CI, agent config, dependencies, deployment config, any protected path,
// deletions, renames, binaries, symlinks) is held for a person.

import { protectedReason, reviewReason, requiresManualBillingReview, unusualPathReason, matchesAny, ALWAYS_FORBIDDEN_ADDED, BILLING_DELIVERY_GLOBS, MIGRATION_PATH_GLOBS } from "../../../infra/agent/lib/policy.mjs";
import { scanText } from "../../../infra/agent/lib/secretScan.mjs";

const REF_LINE = /(?:^|\n)care-hub-ref: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[ \t]*(?:\r?\n|$)/;
const TEST_FILE = /^src\/(?:[A-Za-z0-9_.-]+\/)*__tests__\/[A-Za-z0-9_.-]+\.test\.jsx?$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Weakening a test, or reaching outside the test sandbox, is never "just a test". Checked on ADDED lines of test files. */
export const TEST_FORBIDDEN_ADDED = [
  { label: ".skip / .only / .todo / .fails", re: /\b(?:describe|it|test|suite)\s*\.\s*(?:skip|only|todo|fails|failing)\b|\b(?:xit|xdescribe|xtest|fit|fdescribe)\s*\(/ },
  { label: "network access", re: /\b(?:fetch|axios|got)\s*\(|\bhttps?:\/\/(?!localhost|127\.0\.0\.1|example\.(?:com|org))/ },
  { label: "process control", re: /\bprocess\s*\.\s*(?:exit|kill|abort|chdir|binding|setuid)\b|\bworker_threads\b|\bcluster\b|\bnode:(?:child_process|net|http|https|dgram|dns|tls|vm)\b/ },
  { label: "file mutation", re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|mkdirSync|copyFileSync|chmod|chmodSync)\s*\(/ },
  { label: "git / shell invocation", re: /\b(?:execSync|execFileSync|spawnSync|spawn|exec|execFile)\s*\(/ },
  { label: "supabase / base44 data access", re: /\b(?:supabase|base44)\b(?!\s*[,}])|\.rpc\s*\(/ },
];
/** The automatic engine remains protected even when a proposed call site is in routine application code. */
const PROTECTED_AUTOMATIC_OPERATIONS = /\b(?:recurringBillingRun|sweepMissedAdmissionInvoices|autoStopRecuperativeBilling|claimInvoiceNumber|triggerCatchUpOnProfileCreate|computeAdmissionCatchUp|generate_invoices_for_profile|generate_admission_catchup_for_profile|compute_admission_catchup|activate_resident|next_invoice_date|invoice_schedule|billing_calculation_method|billing_period_direction)\b/i;

// Writing one of these fields moves money or moves the billing schedule. It is
// checked ONLY inside BILLING_DELIVERY_GLOBS - the files that write an invoice
// row for delivery or document reasons and nothing else. Those files are
// ordinary work precisely because they do not touch these; the moment a diff
// starts setting one, the premise is gone and a person decides.
//
// Matched as an object key in an update payload (`total:`), which is how every
// write in those files is shaped, so a mention in a comment or a variable name
// does not trip it.
//
// resident_id and facility_id were in this list and are NOT any more. They are
// identity REFERENCES, passed by name into audit and query calls far more often
// than they are written - the first real change through this guard, the
// TKT-01054 delivery-email control, was refused because its logBillingAudit
// call passes `resident_id: invoice.resident_id`. A guard that fires on
// reading an id teaches people to ignore it. Re-pointing an invoice at another
// resident is caught by the path rules instead: the files that write those
// columns are billing-core, and these two delivery files cannot reach them.
//
// `status` stays: the delimiter means `delivery_status:` does not match it,
// only a bare `status:`.
const BILLING_FIELD_WRITE = /(?:^|[{,\s])(?:total|subtotal|balance|amount|amount_due|payments_applied|credits_applied|write_offs_applied|invoice_number|period_start|period_end|due_date|rate_amount|payer_alias_id|llc_id|status)\s*:/;

// A migration is review tier (the agent writes it, a person merges it) UNLESS
// it touches resident billing, which stays blocked. A path cannot tell those
// apart, so this reads the migration's own text: the billing tables, the
// billing engine's functions, and the columns that move money or the schedule.
//
// Deliberately matched on the OBJECT name, not on a loose word: "billing" in a
// comment does not trip it, `accounting_invoice` does.
const MIGRATION_BILLING_OBJECT = /\b(?:accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item|billing_audit_log|collection_case|collection_effort|intercompany_transfer|recurring_billing|generate_[a-z_]*invoice|claim_invoice_number|next_invoice_date|run_late_fees|recuperative|hold_notification|billing_calculation_method|billing_period_direction)\b/i;

// Adding a feature needs a column, a table or a function. DESTROYING one is a
// different act, and until 2026-12-02 nothing checked for it: a migration was
// held only for being a migration, so when migrations became open tier (owner
// decision: a feature should not need approval just because it needs schema)
// this became the guard that has to exist instead.
//
// Read from added lines only, so DELETING a line that contains "drop table"
// does not trip it. `drop ... if exists` on a function or policy the same
// migration recreates is ordinary, so only the destructive-to-DATA forms are
// listed: tables, columns, schemas, types, and row deletion.
const DESTRUCTIVE_DDL = [
  { label: "DROP TABLE", re: /\bdrop\s+table\b/i },
  { label: "DROP SCHEMA", re: /\bdrop\s+schema\b/i },
  { label: "DROP COLUMN", re: /\bdrop\s+column\b/i },
  { label: "DROP TYPE", re: /\bdrop\s+type\b/i },
  { label: "DROP DATABASE", re: /\bdrop\s+database\b/i },
  { label: "TRUNCATE", re: /\btruncate\b/i },
  { label: "DELETE FROM", re: /\bdelete\s+from\b/i },
  { label: "ALTER COLUMN ... TYPE", re: /\balter\s+column\b[\s\S]{0,60}\btype\b/i },
];

const lines = (patch) => String(patch ?? "").split("\n");
const addedLines = (patch) => lines(patch).filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
const changedLines = (patch) => lines(patch).filter(l => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l)).map(l => l.slice(1));
const removedLines = (patch) => lines(patch).filter((l) => l.startsWith("-") && !l.startsWith("---")).length;

export function refFromBody(body) { return REF_LINE.exec(String(body ?? ""))?.[1] ?? null; }
export const isTestFile = (p) => TEST_FILE.test(p);

/** Classify the whole change. Returns { category, blockers[], totals }. */
export function classifyChange(files, policy) {
  const blockers = []; const add = (code, detail) => blockers.push({ code, detail });
  const totals = { files: Array.isArray(files) ? files.length : 0, changedLines: 0, frontendFiles: 0, frontendLines: 0, testFiles: 0 };
  if (!Array.isArray(files) || files.length === 0) { add("NO_FILES", "the pull request changes no files"); return { category: null, blockers, totals }; }
  const allow = Array.isArray(policy?.frontend?.allowlist) ? policy.frontend.allowlist : [];
  let frontend = 0, tests = 0;
  for (const f of files) {
    const name = String(f?.filename ?? "");
    const odd = unusualPathReason(name);
    if (odd) { add("FILE_UNUSUAL_PATH", `${JSON.stringify(name)}: ${odd}`); continue; }
    const prot = protectedReason(name);
    if (prot) { add("FILE_PROTECTED", `${name} (${prot.rule})`); continue; }
    // Review tier: the agent was allowed to WRITE this, so it arrives as a real
    // pull request instead of a question - but it is never released
    // automatically. This blocker is what keeps "the agent may implement it"
    // from silently becoming "the agent may ship it".
    // ── Migrations ─────────────────────────────────────────────────────────
    // Open tier since 2026-12-02, so the agent writes them. What HOLDS one is
    // read from its own text, and this must key on the PATH: it used to hang
    // off `reviewReason(name).rule === "schema-change"`, and once migrations
    // stopped being review tier that condition would never be true again --
    // which would have silently un-held billing migrations, the exact opposite
    // of the intent.
    if (matchesAny(MIGRATION_PATH_GLOBS, name)) {
      const patch = String(f.patch ?? "");
      if (MIGRATION_BILLING_OBJECT.test(patch)) {
        const hit = MIGRATION_BILLING_OBJECT.exec(patch)?.[0];
        add("FILE_PROTECTED", `${name} (billing-core): the migration touches ${hit}`);
        continue;
      }
      const addedSql = addedLines(patch).join("\n");
      const destructive = DESTRUCTIVE_DDL.find((d) => d.re.test(addedSql));
      if (destructive) {
        add("DESTRUCTIVE_SCHEMA_CHANGE", `${name}: adds ${destructive.label}; destroying schema or rows is not an additive feature change`);
        continue;
      }
      // Nothing here can auto-release schema: it reaches production only when a
      // person merges (CLAUDE.md section 0A). Said plainly, rather than letting
      // it fall through to "not a test file and not on the frontend allowlist".
      add("HUMAN_MERGE_REQUIRED", `${name}: the agent wrote this migration; schema reaches production when you merge`);
      continue;
    }

    const rev = reviewReason(name);
    if (rev) {
      add("HUMAN_MERGE_REQUIRED", `${name} (${rev.rule}): implemented by the agent, merged by a person`);
      continue;
    }
    if (requiresManualBillingReview(name)) { add("MANUAL_BILLING_REVIEW", `${name} requires review before release`); continue; }
    if (f.status !== "added" && f.status !== "modified") { add("FILE_STATUS", `${name} is ${f.status} (only added or modified files can be released automatically)`); continue; }
    if (f.previous_filename) { add("FILE_STATUS", `${name} was renamed`); continue; }
    if (typeof f.patch !== "string" || f.patch.length === 0) { add("PATCH_MISSING", `${name} has no readable patch (binary, empty or too large)`); continue; }
    const changed = Number(f.additions ?? 0) + Number(f.deletions ?? 0);
    totals.changedLines += changed;
    const added = addedLines(f.patch);
    const sec = scanText(added.join("\n"), { strict: true });
    if (Array.isArray(sec) && sec.length) { add("FORBIDDEN_CONTENT", `${name}: possible secret (${sec.map((s) => s.label ?? s).slice(0, 3).join(", ")})`); continue; }
    const bad = ALWAYS_FORBIDDEN_ADDED.find((r) => added.some((l) => r.re.test(l)));
    if (bad) { add("FORBIDDEN_CONTENT", `${name}: ${bad.label}`); continue; }
    if (isTestFile(name)) {
      tests++; totals.testFiles++;
      if (f.status === "modified" && (Number(f.deletions ?? 0) > 0 || removedLines(f.patch) > 0)) { add("TEST_WEAKENED", `${name}: existing test lines were removed or changed`); continue; }
      const t = TEST_FORBIDDEN_ADDED.find((r) => added.some((l) => r.re.test(l)));
      if (t) add("FORBIDDEN_CONTENT", `${name}: ${t.label}`);
      continue;
    }
    if (allow.length && matchesAny(allow, name) && /\.(jsx?|css)$/.test(name)) {
      frontend++; totals.frontendFiles++; totals.frontendLines += changed;
      if (matchesAny(BILLING_DELIVERY_GLOBS, name) && changedLines(f.patch).some((line) => BILLING_FIELD_WRITE.test(line))) {
        add("AUTOMATIC_BILLING_REVIEW", `${name}: writes a billing field, so it is no longer delivery-only code`);
      }
      if (changedLines(f.patch).some(line => PROTECTED_AUTOMATIC_OPERATIONS.test(line))) {
        add("AUTOMATIC_BILLING_REVIEW", `${name}: changes a reference to a protected automatic billing operation or setting`);
      }
      continue;
    }
    add("FILE_NOT_ELIGIBLE", `${name} is not a test file and not on the frontend allowlist`);
  }
  if (blockers.length) return { category: null, blockers, totals };
  if (frontend === 0) {
    const lim = policy?.testOnly ?? {};
    if (tests !== files.length) add("FILE_NOT_ELIGIBLE", "not every file is a test file");
    if (totals.files > (lim.maxFiles ?? 5)) add("TOO_MANY_FILES", `${totals.files} files (limit ${lim.maxFiles ?? 5})`);
    if (totals.changedLines > (lim.maxChangedLines ?? 400)) add("TOO_LARGE", `${totals.changedLines} changed lines (limit ${lim.maxChangedLines ?? 400})`);
    return { category: blockers.length ? null : "test_only", blockers, totals };
  }
  const lim = policy?.frontend ?? {};
  if (totals.frontendFiles > (lim.maxFrontendFiles ?? 3)) add("TOO_MANY_FILES", `${totals.frontendFiles} UI files (limit ${lim.maxFrontendFiles ?? 3})`);
  if (totals.files > (lim.maxTotalFiles ?? 6)) add("TOO_MANY_FILES", `${totals.files} files (limit ${lim.maxTotalFiles ?? 6})`);
  if (totals.frontendLines > (lim.maxFrontendChangedLines ?? 40)) add("TOO_LARGE", `${totals.frontendLines} changed UI lines (limit ${lim.maxFrontendChangedLines ?? 40})`);
  return { category: blockers.length ? null : "frontend_allowlist", blockers, totals };
}

/** Required checks must exist, be completed and succeeded, from the expected app, FOR THE EXACT COMMIT. Every other check must not be failing or pending. */
export function evaluateChecks(checks, headSha, policy) {
  const blockers = []; const add = (code, detail) => blockers.push({ code, detail });
  const required = policy?.requiredChecks ?? [];
  const okOther = new Set(policy?.nonRequiredAcceptable ?? ["success", "neutral", "skipped"]);
  const app = policy?.requiredCheckApp ?? "github-actions";
  const mine = (Array.isArray(checks) ? checks : []).filter((c) => c && c.head_sha === headSha);
  // One name can have several runs for the same commit: the care-hub workflow runs on two events and the job that does not apply to an event is reported as
  // "skipped" (so a success and a skipped run of the same name normally coexist), and a re-run adds a newer run. Rule: skipped runs never count when a real run
  // exists; among real runs the NEWEST counts (a newer failure is never hidden by an older success, a newer success replaces an older failure).
  const byName = new Map();
  for (const c of mine) { if (!byName.has(c.name)) byName.set(c.name, []); byName.get(c.name).push(c); }
  const pick = (runs) => {
    const real = runs.filter((r) => r.conclusion !== "skipped");
    const pool = real.length ? real : runs;
    return pool.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));
  };
  const latest = new Map([...byName].map(([k, v]) => [k, pick(v)]));
  const summary = [];
  for (const name of required) {
    const c = latest.get(name);
    if (!c) { add("CHECK_MISSING", name); continue; }
    summary.push({ name, conclusion: c.conclusion ?? c.status });
    if (c.app_slug !== app) { add("CHECK_WRONG_APP", `${name} was reported by ${c.app_slug}, not ${app}`); continue; }
    if (c.status !== "completed") { add("CHECK_PENDING", name); continue; }
    if (c.conclusion === "skipped" || c.conclusion === "neutral") { add("CHECK_SKIPPED", name); continue; }
    if (c.conclusion !== "success") { add("CHECK_FAILED", `${name}: ${c.conclusion}`); continue; }
  }
  for (const [name, c] of latest) {
    if (required.includes(name)) continue;
    if (c.status !== "completed") { add("CHECK_PENDING", name); continue; }
    if (!okOther.has(c.conclusion)) add("CHECK_FAILED", `${name}: ${c.conclusion}`);
  }
  return { blockers, summary };
}

/**
 * @param facts {
 *   pr: { number, state, merged, draft, base_ref, base_repo, head_repo, head_ref, head_sha, body, mergeable, behind_by },
 *   files: [{ filename, status, additions, deletions, patch, previous_filename }], filesComplete: boolean,
 *   checks: [{ id, name, status, conclusion, app_slug, head_sha }],
 *   baseChangedPaths: string[]            // paths changed on the base branch since the merge base (for the behind-by overlap rule)
 *   authorization: { authorized, reason } | null,   // from the CRM (server-side policy)
 *   ref: string | null, refMatchesAuthorization: boolean,
 *   currentHeadSha: string                // re-read immediately before acting
 * }
 * @returns { action: "merge" | "hold", definitive, category, blockers, totals, checks }
 *   definitive = the holdup is a real finding the CRM should be told about (not "still running")
 */
export function decideRelease(facts, policy) {
  const blockers = []; const add = (code, detail) => blockers.push({ code, detail });
  const pr = facts?.pr ?? {};
  if (!pr.number) add("NO_PR", "no pull request");
  if (pr.state !== "open" || pr.merged) add("PR_NOT_OPEN", `state ${pr.state}${pr.merged ? ", merged" : ""}`);
  if (pr.base_ref !== (policy?.baseBranch ?? "main")) add("WRONG_BASE", `base is ${pr.base_ref}`);
  if (!pr.head_repo || pr.head_repo !== pr.base_repo) add("FOREIGN_HEAD", "the branch is not in this repository");
  if (!String(pr.head_ref ?? "").startsWith(policy?.branchPrefix ?? "claude/")) add("BRANCH_NAME", `branch ${pr.head_ref} is not a ${policy?.branchPrefix ?? "claude/"} branch`);
  if (!FULL_SHA.test(String(pr.head_sha ?? ""))) add("BAD_HEAD", "head commit unknown");
  if (!facts?.ref) add("NO_REF", "the pull request body has no care-hub-ref line");
  if (facts?.filesComplete !== true) add("FILES_INCOMPLETE", "the file list is incomplete (too many files?)");
  if (facts?.currentHeadSha !== pr.head_sha) add("HEAD_CHANGED", "the branch changed after verification started");
  if (pr.mergeable === false) add("CONFLICT", "the pull request conflicts with main");
  else if (pr.mergeable !== true) add("MERGEABLE_UNKNOWN", "GitHub has not finished computing mergeability");
  if (Number(pr.behind_by ?? 0) > (policy?.maxBehindBy ?? 30)) add("TOO_FAR_BEHIND", `${pr.behind_by} commits behind main`);
  if (Number(pr.behind_by ?? 0) > 0) {
    const mine = new Set((facts?.files ?? []).map((f) => f.filename));
    const overlap = (facts?.baseChangedPaths ?? []).filter((p) => mine.has(p));
    if (overlap.length) add("BEHIND_OVERLAP", `main changed the same file(s): ${overlap.slice(0, 3).join(", ")}`);
  }
  const cls = classifyChange(facts?.files, policy);
  blockers.push(...cls.blockers);
  const chk = evaluateChecks(facts?.checks, pr.head_sha, policy);
  blockers.push(...chk.blockers);
  const auth = facts?.authorization;
  if (!auth || auth.authorized !== true) add("NOT_AUTHORIZED", auth?.reason ?? "no authorisation from the CRM");
  else if (facts?.refMatchesAuthorization === false) add("NOT_AUTHORIZED", "the authorisation does not match this pull request");
  const action = blockers.length === 0 ? "merge" : "hold";
  // "definitive" = a real finding worth telling the administrator. Still-running checks, an unfinished mergeability calculation, and the quiet reasons a pull
  // request was never meant to be released automatically (no permission, switched off, paused, another release underway) are not.
  const transient = new Set(["CHECK_PENDING", "MERGEABLE_UNKNOWN"]);
  const quietAuth = (b) => b.code === "NOT_AUTHORIZED" && /did not allow|switched off|paused|underway|no CRM assignment|already released|no authorisation/.test(String(b.detail));
  const definitive = blockers.some((b) => !transient.has(b.code) && !quietAuth(b));
  return { action, definitive, category: blockers.length === 0 ? cls.category : null, blockers, totals: cls.totals, checks: chk.summary };
}
