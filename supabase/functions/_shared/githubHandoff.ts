// CRM -> GitHub engineering handoff: pure logic (no network, no database), shared by the two edge functions and unit-tested.
//
//   * buildAssignment()    the redacted, narrowly scoped GitHub issue an administrator approves (hash-bound).
//   * sensitiveFindings()  fail-closed scan of the final text for personal / financial / credential content (counts only, never values).
//   * verifySignature()    HMAC check of a GitHub webhook delivery.
//   * summarizeEvent()     reduce a webhook payload to the few verified facts the database may act on (never free text it would trust).
//
// Nothing here holds or needs an Anthropic credential. The only credentials involved are GitHub's (App private key, webhook secret).

import { CRM_MODULES, CLASSIFICATION_LABELS, isRoutineBillingReport, type Classification } from "./triageClassification.ts";

export const REPO = "acts2man/facility-flow-desk";

/** Label the Claude Code scheduled task keys on. Applied once, at issue creation, by the CRM's GitHub App - never edited afterwards. */
export const LABEL_APPROVED = "care-hub:approved";
/** Status labels. Only the Claude Code run (the owner's GitHub identity) may set these; the webhook ignores anyone else. */
export const STATUS_LABELS = {
  "care-hub:accepted": "accepted",
  "care-hub:investigating": "investigating",
  "care-hub:needs-info": "needs_info",
  "care-hub:plan-proposed": "plan_proposed",
  "care-hub:protected-review": "protected_review",
  "care-hub:in-progress": "in_progress",
} as const;
export const ALL_LABELS = [LABEL_APPROVED, ...Object.keys(STATUS_LABELS)];

/** The names of the two GitHub Actions jobs whose conclusions the CRM reflects (see .github/workflows/care-hub-pr.yml). */
export const CHECK_TESTS = "care-hub tests (vitest and build)";
export const CHECK_POLICY = "care-hub protected-code review required (fails when protected files change)";

export const STATUS_TEXT: Record<string, string> = {
  reserved: "Preparing the GitHub assignment",
  sent: "Sent to GitHub - waiting for Claude Code to pick it up",
  accepted: "Assignment accepted",
  investigating: "Investigating",
  needs_info: "Waiting for clarification",
  plan_proposed: "Plan proposed",
  protected_review: "Requires protected-code review",
  in_progress: "Development underway",
  pr_ready: "Draft PR ready",
  closed: "Closed on GitHub",
  failed: "Could not be sent to GitHub",
  superseded: "Replaced by a newer assignment",
};

// ---- sensitive-content scan ---------------------------------------------------------------------------------------------------------
export type Finding = { kind: string; count: number };
const PATTERNS: Array<[string, RegExp]> = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ["ssn", /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g],
  ["phone", /(?:\+?1[ .-]?)?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g],
  ["long_number", /\b\d{9,}\b/g],
  ["date_of_birth", /\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:19|20)\d{2}\b/g],
  ["medi_cal_id", /\b\d{8}[A-Z]\b/g],
  ["credential", /\b(?:sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{12,}|xox[abp]-[A-Za-z0-9-]{10,})\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g],
  ["hex_secret", /\b[0-9a-f]{32,}\b/gi],
  ["private_key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["connection_string", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s]+/gi],
];

/**
 * @param residentNames full names ("first last") of residents; a hit means the text names a resident. Counts only, never the value.
 * The SQL redactor already masks email / SSN / phone / long numbers; anything left here means the text must be changed by a person.
 */
export function sensitiveFindings(text: string, residentNames: string[] = []): Finding[] {
  const out: Finding[] = [];
  for (const [kind, re] of PATTERNS) { const m = text.match(re); if (m) out.push({ kind, count: m.length }); }
  const low = ` ${text.toLowerCase().replace(/[^a-z0-9' -]+/g, " ").replace(/\s+/g, " ")} `;
  let names = 0;
  for (const n of residentNames) {
    const c = n.toLowerCase().replace(/[^a-z0-9' -]+/g, " ").replace(/\s+/g, " ").trim();
    if (c.length >= 5 && c.includes(" ") && low.includes(` ${c} `)) names++;
  }
  if (names) out.push({ kind: "resident_name", count: names });
  return out;
}

/** Scan a finished assignment: the opaque reference, the footer and sha256 digests are generated identifiers, not content, so they are not scanned. */
export function scanAssignment(body: string, residentNames: string[] = []): Finding[] {
  // Only the generated footer and the assignment's OWN reference are exempt. Any other UUID or long hex string in the text is reported.
  const foot = /\n*<!-- care-hub:v1 ref=([0-9a-f-]{36}) [^>]*-->\s*$/.exec(body);
  let content = body.replace(/\n*<!-- care-hub:v1 [^>]*-->\s*$/, "");
  if (foot) content = content.split(foot[1]).join("REF");
  content = content.replace(/^## Approved plan \(sha256 `[0-9a-f]{64}` of the trimmed text below\)$/m, "## Approved plan (sha256 SHA)");
  const out = sensitiveFindings(content, residentNames);
  const uuids = content.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi);
  if (uuids) out.push({ kind: "record_id", count: uuids.length });
  return out;
}

// ---- hashing / signatures -----------------------------------------------------------------------------------------------------------
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
/** GitHub's X-Hub-Signature-256: "sha256=<hex hmac of the raw body>". Constant-time compare. */
export async function verifySignature(secret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!secret || !header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const a = new TextEncoder().encode(mac), b = new TextEncoder().encode(header.slice(7));
  let diff = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// ---- the assignment (issue) ---------------------------------------------------------------------------------------------------------
export type AssignmentKind = "initial" | "followup" | "implement" | "assess";
/**
 * What the GitHub issue asks the agent to do.
 *   "autonomous" = one full cycle (investigate, implement, test, draft PR); only ever chosen for UNPROTECTED work.
 *   "assess"     = read a support ticket, work out what the reporter actually needs, investigate the real implementation and
 *                  answer with a structured assessment. It changes NO file. This is the mode the CRM dispatches by itself,
 *                  which is why it is a read: nothing an administrator has not seen can turn into a code change.
 */
export type IssueMode = AssignmentKind | "autonomous";
export type AssignmentInput = {
  kind: AssignmentKind;
  ref: string; seq: number;
  ticketNumber: string | null;
  moduleId: string | null; classification: string | null; protectedReview: boolean;
  assessedImplementation?: boolean;
  /** Redacted subject / report text; a person has approved exactly this. */
  subject: string; report: string;
  clarifications?: string;               // follow-up: the administrator's redacted answers
  priorIssue?: number | null;            // follow-up / implement: the issue this continues
  plan?: { text: string; sha256: string } | null;   // implement: the approved plan, verbatim
  /**
   * implement: the ASSESSMENT this work comes from, verbatim, when the CRM dispatched the assignment itself (Stage C).
   * It travels instead of an administrator's approved plan: the requirements and acceptance criteria are the ones the
   * assessment recorded, so nobody re-types or re-interprets them between the ticket and the branch.
   */
  assessment?: {
    intent?: string; classification?: string; confidence?: string; summary?: string;
    requirements?: string[]; acceptance_criteria?: string[]; cross_module_risks?: string[];
    regression_tests?: string[]; modules?: string[]; tables?: string[]; evidence?: string[];
  } | null;
  /** The administrator ticked "allow automatic release if eligible" (only ever honoured for autonomous, unprotected work). Part of the approved text, so part of the hash. */
  releaseAuto?: boolean;
};

/** Hidden HTML comments, zero-width / bidi / control characters and footer-look-alike lines would let the issue say one thing to the administrator and another to the agent. */
export const cleanText = (s: string): string => String(s ?? "")
  .replace(/<!--[\s\S]*?-->/g, "").replace(/<!--/g, "")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export const MODE_TEXT: Record<IssueMode, string> = {
  assess: "ASSESS THIS SUPPORT TICKET. Change no file and open no pull request. Work out what the reporter is trying to achieve, investigate how the CRM actually behaves today, and answer with ONE comment in the format below. The reporter is a care-home employee, not an engineer: judge the request by what the system does, never by whether they used technical words.",
  autonomous: "AUTONOMOUS RUN. In this single run: investigate, decide, implement the smallest change that fulfils the assignment, run the tests and repair failures (bounded retries), then open a DRAFT pull request and report. The administrator's approval of this assignment is the only approval needed for unprotected work; do not stop to ask for plan approval.",
  initial: "INVESTIGATE AND PLAN. Do not change any file.",
  followup: "INVESTIGATE AND PLAN (continuation). Do not change any file.",
  implement: "IMPLEMENT THE APPROVED PLAN below and open a DRAFT pull request.",
};

export async function buildAssignment(i: AssignmentInput): Promise<{ title: string; body: string; bodySha256: string; labels: string[]; protectedReview: boolean; moduleId: string | null; mode: IssueMode; releaseAuto: boolean }> {
  const mod = CRM_MODULES.find((m) => m.id === i.moduleId) ?? null;
  const cls = (i.classification && (CLASSIFICATION_LABELS as Record<string, string>)[i.classification]) || "Not classified";
  const assessedBilling = i.kind === "implement" && i.assessedImplementation === true && mod?.id === "billing_invoicing";
  const routineReport = mod?.id === "billing_invoicing" && isRoutineBillingReport(i.subject, i.report);
  const protectedHere = i.protectedReview || (!!mod?.protectedReview && !assessedBilling && !routineReport);
  const fromAssessment = i.kind === "implement" && i.assessedImplementation === true && !i.plan
    && Array.isArray(i.assessment?.acceptance_criteria) && i.assessment.acceptance_criteria.length > 0;
  if (i.kind === "implement") {
    if (protectedHere) throw new Error("an implementation assignment is never created for a protected module: Claude Code produces a plan only");
    if (!fromAssessment) {
      if (!i.plan?.text || !/^[0-9a-f]{64}$/.test(i.plan.sha256)) throw new Error("an implementation assignment needs the approved plan and its sha256, or an assessment with acceptance criteria");
      if (i.plan.text.trim().length > 7000) throw new Error("the approved plan is too long to send whole; shorten it and approve it again");
    }
  }
  // The database still records Stage C work as kind=implement. On the runner's
  // wire protocol, implement means a separately approved plan with a digest.
  // An eligible assessment delegates work through the existing autonomous mode.
  const mode: IssueMode = fromAssessment ? "autonomous" : i.kind === "assess" ? "assess" : i.kind === "implement" ? "implement" : protectedHere ? i.kind : "autonomous";
  if (i.kind === "assess" && i.releaseAuto) throw new Error("an assessment never releases anything");
  i = { ...i, subject: cleanText(i.subject), report: cleanText(i.report), clarifications: i.clarifications === undefined ? undefined : cleanText(i.clarifications), plan: i.plan ? { ...i.plan, text: cleanText(i.plan.text) } : i.plan };
  const lines: string[] = [];
  lines.push(fromAssessment ? "## Engineering assignment (authorized by the CRM's automatic implementation policy)"
    : "## Engineering assignment (generated by the CRM, approved by an administrator)", "");
  lines.push(`- Ticket: ${i.ticketNumber ?? "direct assignment from the administrator"} (opaque reference \`${i.ref}\`, assignment ${i.seq}${i.priorIssue ? `, continues #${i.priorIssue}` : ""})`);
  lines.push(`- CRM module: ${mod ? `${mod.label}${protectedHere ? " - PROTECTED" : ""}` : "not identified"}`);
  lines.push(`- Classification: ${cls}`);
  lines.push(`- Mode: **${fromAssessment ? "AUTONOMOUS RUN. Implement the recorded assessment within its acceptance criteria, test the change, and open a DRAFT pull request." : MODE_TEXT[mode]}**`);
  const releaseAuto = !fromAssessment && mode === "autonomous" && i.releaseAuto === true;
  if (releaseAuto) lines.push("- Release: **automatic merge allowed** only if an independent release gate finds the change eligible (tests only, or an allow-listed UI fix) and every required check passed. You never merge; otherwise a person reviews the draft pull request.");
  if (protectedHere) lines.push("- Protected-code review: **required.** The current implementation gate requires review; this is not evidence that automatic billing changes. Assess actual impact under BILLING_GUARDRAIL.md. Use the installed routine’s reviewed-draft procedure when the assigned work fits its discharge-comment scope. Otherwise produce a plan and, if useful, a proposed patch as plain text in a comment. Do NOT commit to any protected path outside that reviewed-draft scope. Human review is required before release.");
  if (mod?.files.length) lines.push(`- Starting points (hints, not limits): ${mod.files.map((f) => `\`${f}\``).join(", ")}`);
  lines.push("", "## Report (redacted)", "", `**${oneLine(i.subject)}**`, "", clip(i.report.trim(), 4000) || "(no description)");
  if (i.clarifications?.trim()) lines.push("", "## Administrator's answers (redacted)", "", clip(i.clarifications.trim(), 3000));
  if (i.kind === "implement" && i.plan) lines.push("", `## Approved plan (sha256 \`${await sha256Hex(i.plan.text.trim())}\` of the trimmed text below)`, "", i.plan.text.trim());
  if (fromAssessment && i.assessment) {
    const a = i.assessment;
    const bullets = (label: string, xs?: string[]) => (xs?.length ? ["", `**${label}**`, ...xs.map((x) => `- ${cleanText(x)}`)] : []);
    lines.push("", "## The assessment this comes from (recorded by the earlier assessment run - implement THIS, do not re-scope it)", "",
      `- Intent: ${oneLine(cleanText(a.intent ?? ""))}`,
      `- Kind: ${a.classification ?? "not stated"} (confidence ${a.confidence ?? "unknown"})`,
      ...(a.summary ? [`- Summary: ${oneLine(cleanText(a.summary))}`] : []),
      ...bullets("Requirements", a.requirements),
      ...bullets("Acceptance criteria - each one needs a test or a stated reason it cannot have one", a.acceptance_criteria),
      ...bullets("Cross-module risks the assessment found", a.cross_module_risks),
      ...bullets("Existing tests that must still pass", a.regression_tests),
      ...bullets("What the assessment read", a.evidence),
      "",
      "Follow the same stop-and-plan rule if the acceptance criteria are wrong. An existing manual payment action can be eligible for a draft PR when the path guard permits it. Ordinary access checks, authorized data reads and saves, navigation and workflow logic are implemented within application files. The independent release gate checks the diff.",
      "Check the knowledge system before you code and record what you verified afterwards (`node scripts/agent/knowledge.mjs query --text \"...\"`, `arch.mjs db <table>`, then `knowledge.mjs add` / `repin`). A pull request that changes a file the knowledge store cites must re-pin that record, and CI fails if it does not.");
  }
  if (mode === "assess") {
    lines.push("", "## What the assessment must answer", "",
      "1. **Intent** - what the reporter is trying to achieve, in their terms. Not a restatement of the subject.",
      "2. **What the CRM does today** - traced in the code, with `path:line`. Check the DATABASE too, not just the client: `node scripts/agent/knowledge.mjs query --text \"<terms>\"` for what is already known, and `ARCH_ROOT=\"$PWD\" ARCH_DB_INDEX=/tmp/db.json node infra/agent/tools/arch.mjs db <table> | fn <name> | users <table>` for real columns, policies, triggers and SECURITY DEFINER functions. Most of the schema has no CREATE TABLE in the repository, so never infer a column or a constraint from client code.",
      "3. **Which kind of request it is**, exactly one: `bug` (behaves other than designed), `missing_feature` (works as built, lacks what they need), `data_problem` (code fine, specific records wrong), `configuration_problem` (a setting, role, mapping), `training_request` (the CRM already does it and they need to be shown how), `workflow_conflict` (two rules in the CRM contradict each other, or a guard blocks the real-world process), `incomplete_requirements` (what they ask for is not yet decided AND no smaller version is worth building first), `needs_info` (you cannot tell without an answer from them - see the constraint below before you choose this).",
      "   A ticket that READS like a how-to question is only `training_request` if you found the working path and can name it. If the path is blocked by a guard, a permission or a missing field, it is a `workflow_conflict` or a `missing_feature` - say so.",
      "4. **Cross-module dependencies and regression risks** - what else writes the same tables, which triggers and policies fire, what a change here would break elsewhere.",
      "5. **Requirements and acceptance criteria** - what would have to be true for this to be fixed, written so a later run can implement and verify it without re-reading the ticket.",
      "", "Post exactly ONE comment whose first line is `<!-- care-hub:assessment v1 ref=" + i.ref + " -->`, then your prose, then this block (the CRM reads only this block and refuses anything it cannot read):",
      "", "````", "```json care-hub-assessment",
      JSON.stringify({
        intent: "one or two sentences",
        classification: "bug|missing_feature|data_problem|configuration_problem|training_request|workflow_conflict|incomplete_requirements|needs_info",
        recommendation: "code_change|data_change|config_change|training_reply|needs_info|no_action",
        protected_area: false, confidence: "high|medium|low",
        modules: ["domain ids from docs/agent/context/domains.json"], tables: ["table names"],
        requirements: ["what must be true"], acceptance_criteria: ["how a reviewer checks it"],
        cross_module_risks: ["what else this touches and why it matters"], regression_tests: ["existing tests that must still pass"],
        questions: ["only when a wrong choice would be unsafe, irreversible or wasted work - say what you would have built instead"],
        assumptions: ["the readings you chose, and what you deliberately left out"], evidence: ["path:line or migration file"],
        summary: "two or three sentences for the administrator",
      }, null, 1),
      "```", "````", "",
      "`recommendation: code_change` needs at least one acceptance criterion; `needs_info` needs at least one question; Set `protected_area: true` ONLY for the `blocked` tier - work a person must decide whether to do at all. A file that is `review` tier is NOT protected_area: the agent writes it and a person merges it. For billing, set `protected_area: true` when the proposed change would alter automatic invoice generation, recurring calculations, schedules, eligibility, automatic start/stop behavior, or shared logic used by those processes. A report, button, dropdown, or authorized user-initiated action using existing interfaces is not protected solely because it relates to billing or payments. Trace the actual automatic call path and cite the specific behavior at risk; if none is found, say so. Use routine classification for screen-level access checks, authorized reads and saves through existing interfaces, navigation, and workflow logic. Retain independent protections for payroll, platform authorization, sensitive data disclosure, a destructive schema change (drop, truncate, retyping a column), CI and agent configuration. A MIGRATION IS NOT PROTECTED and is not a reason for protected_area: writing schema is ordinary feature work, and only a resident-billing object or a destructive change holds one, and identify any existing executable protected-path restriction separately from the billing impact. Do not infer permission to bypass a path guard. The issue may carry a LIVE CRM DATA block the CRM read from its own tables: treat it as fact and reason from it. Never ask the reporter what a record holds (field values, whether invoices exist, how or by whom a record was made, dates); if a record you need is missing, write `NEEDS LIVE READ: <table and columns>` under evidence and still conclude. Ask a question ONLY when you cannot assess without the answer and only a person can give it (what they intended, what they saw, what outcome they want) - an assessment that says \"it depends\" is not an assessment. Prefer `missing_feature` with a stated assumption over `needs_info`: if you can name something buildable that would leave the reporter better off, that IS the assessment.");
  }
  lines.push("", "## Constraints (non-negotiable)", "",
      "THERE ARE THREE TIERS, NOT TWO. Ask the harness which one a file is in - `ARCH_ROOT=\"$PWD\" node infra/agent/tools/arch.mjs protected <path>` answers `blocked`, `review` or `open` - and NEVER decide it from the folder name or from how the file feels. `blocked`: do not change it. Stop, post a plan comment, add `care-hub:protected-review`, change nothing. This is resident billing (the code that creates or alters invoices, payments, billing profiles or payer rules, the engine, hold evaluation, the billing edge functions), the agent\'s own rules and switches, secrets, and anything that executes in CI before a human reads the diff. `review`: IMPLEMENT IT, test it, and open the draft pull request exactly as you would for ordinary work - authorization, sign-in, MFA, view-as, the data layer, resident SSNs, public/ and deploy config are yours to write. The release gate holds that pull request for a person to merge; stopping at a plan instead is WRONG and wastes the run. MIGRATIONS ARE `open`, NOT REVIEW (owner decision 2026-12-02): adding a feature normally needs a column, a table or a function, and that is ordinary work - A MIGRATION IS NEVER A REASON TO STOP OR TO ASK. Write it with its rolled-back proof under supabase/tests/, follow section 0A (a version LATER than the live ledger max) and section 0B (lock every new object in the same file). Two things still hold a migration, read from its own text and not from you: one that touches resident billing - accounting_invoice, accounting_payment, billing_profile, payer_alias, the billing engine's functions or next_invoice_date - is held as protected, so do not write that one; and one that DESTROYS schema or rows (drop table, drop column, drop schema, drop type, truncate, delete from, retyping a column) is held too, so do not write that one either - add, do not remove. Everything else additive you write and finish. `open`: implement and let it release. Do not add `care-hub:protected-review` for a `review`-tier file - that label means a person must decide whether the work happens at all, not that a person merges it.",

    "- This issue contains no resident, medical, financial-account or credential data and must not be enriched with any. If you need data, ask for it in a comment instead.",
    "- You have no production database access and must not ask for any. Work from the repository only.",
    "- Investigate before asking. Turn each uncertainty into a research question, then check the ticket and redacted conversation, relevant screens and handlers, schema, tests, and repository guidance. Trace alternate workflows and rule them in or out with evidence. If research answers it, leave it out of the questions list.",
    "- A VAGUE TICKET IS NOT A BLOCKED TICKET. The reporter is a care-home employee describing a problem in their words; they are not writing a specification, and they will not enjoy being asked to. When a request can be read more than one way, pick the SMALLEST reading that is clearly useful and buildable from what already exists, build THAT, and write down the assumption you made and what you deliberately left out. Shipping the useful half of an ambiguous request beats asking which half they meant.",
    "- Before you ask anything, answer this in your own head: what would I build if nobody replied? If there is a defensible answer, build it. Ask only when choosing wrong would be UNSAFE, IRREVERSIBLE, or would waste the work because the two readings produce genuinely different systems. \"I would rather be told\" is not one of those.",
    "- If you do ask, say in the same breath what you would have built and why you judged it too risky to guess. A question with no such sentence is a question you should not be asking.",
    ...(mode === "autonomous" ? ["- Stay inside the assignment: change only what it needs (at most 15 files). If it turns out to need protected files (billing, payroll, access control, CI, agent configuration), stop, post a plan comment and add `care-hub:protected-review` instead of changing them. A DATABASE MIGRATION IS NOT ONE OF THOSE: write it, with its rolled-back proof under `supabase/tests/`. Only a migration naming a resident-billing object, or a destructive schema change (drop, truncate, retyping a column), is held - and the release gate decides that from the file's text, so you do not have to.", "- Ask a question only when essential information is missing or you hit a genuine blocker; make ordinary technical AND SCOPE decisions yourself. Choosing which reasonable reading of a request to build is your decision, not the administrator's - build the smallest useful one and record the assumption."] : []),
    ...(mode === "assess" ? ["- This is an assessment: change no file, create no branch, open no pull request. If you believe the fix is obvious, say so in the assessment; the administrator decides whether anything is built."] : []),
    "- Never merge, never deploy, never push to `main`. Work only on a `claude/` branch and open a **draft** pull request.",
    "- Follow the repository's CLAUDE.md and the protected-path list in `docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md`.",
    `- Put \`care-hub-ref: ${i.ref}\` on its own line in any pull request body, and answer in comments that start with the markers described in that document.`);
  const body = lines.join("\n");
  const bodySha256 = await sha256Hex(body);
  const footer = `\n\n<!-- care-hub:v1 ref=${i.ref} seq=${i.seq} mode=${mode} protected=${protectedHere ? 1 : 0} body_sha256=${bodySha256} -->`;
  const prefix = mod ? mod.label : "Engineering";
  return { title: clip(`[care-hub] ${prefix}: ${oneLine(i.subject)}`, 120), body: body + footer, bodySha256, labels: [LABEL_APPROVED], protectedReview: protectedHere, moduleId: mod?.id ?? null, mode, releaseAuto };
}

export type Marker = { ref: string; seq: number; mode: IssueMode; protectedReview: boolean; bodySha256: string };
/** Read the footer back (the scheduled task does the same with sha256sum). Returns null when absent or malformed. */
export function parseMarker(body: string): Marker | null {
  const m = /<!-- care-hub:v1 ref=([0-9a-f-]{36}) seq=(\d{1,3}) mode=(initial|followup|implement|autonomous|assess) protected=([01]) body_sha256=([0-9a-f]{64}) -->\s*$/.exec(body ?? "");
  return m ? { ref: m[1], seq: Number(m[2]), mode: m[3] as IssueMode, protectedReview: m[4] === "1", bodySha256: m[5] } : null;
}
export async function markerMatchesBody(body: string): Promise<boolean> {
  const m = parseMarker(body); if (!m) return false;
  const stripped = body.slice(0, body.lastIndexOf("\n\n<!-- care-hub:v1 "));
  return (await sha256Hex(stripped)) === m.bodySha256;
}

// ---- webhook -> verified facts --------------------------------------------------------------------------------------------------------
export type EventSummary =
  | { kind: "issue_label"; sender: string; issue_number: number; label: string }
  | { kind: "issue_closed" | "issue_reopened"; sender: string; issue_number: number }
  | { kind: "issue_edited"; sender: string; issue_number: number; edited_body: boolean; edited_title: boolean }
  | { kind: "issue_comment"; sender: string; issue_number: number; comment_id: number; comment_kind: "plan" | "question" | "finding" | "result" | "assessment" | null; comment_text: string | null }
  | { kind: "pr"; sender: string; pr_number: number; pr_url: string; pr_draft: boolean; pr_merged: boolean; pr_state: string; pr_head_sha: string; pr_ref: string | null }
  | { kind: "check"; check_name: string; check_status: string; check_conclusion: string | null; check_head_sha: string; check_app: string | null };
export type Ignored = { ignore: string };

const REF_IN_BODY = /(?:^|\n)care-hub-ref: ([0-9a-f-]{36})\s*(?:\n|$)/;
const str = (v: unknown, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
const int = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e9 ? (v as number) : 0);
/** GitHub comment / event ids are 64-bit and have passed 6 billion (the first live comment ids were ~6.86e9): accept any positive safe integer, never a lossy one. */
const bigId = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);

/** Only repository facts GitHub itself sent; comment text is passed through only for the two marked kinds and is length-capped. */
export function summarizeEvent(event: string, p: any): EventSummary | Ignored {
  if (!p || typeof p !== "object") return { ignore: "no payload" };
  if (str(p.repository?.full_name) !== REPO) return { ignore: "other repository" };
  const sender = str(p.sender?.login, 60);
  const action = str(p.action, 40);
  if (event === "issues") {
    const n = int(p.issue?.number); if (!n) return { ignore: "no issue number" };
    if (p.issue?.pull_request) return { ignore: "pull request" };
    if (action === "labeled") return { kind: "issue_label", sender, issue_number: n, label: str(p.label?.name, 60) };
    if (action === "closed") return { kind: "issue_closed", sender, issue_number: n };
    if (action === "reopened") return { kind: "issue_reopened", sender, issue_number: n };
    if (action === "edited") return { kind: "issue_edited", sender, issue_number: n, edited_body: !!p.changes?.body, edited_title: !!p.changes?.title };
    return { ignore: `issues.${action}` };
  }
  if (event === "issue_comment" && action === "created") {
    const n = int(p.issue?.number); const id = bigId(p.comment?.id); if (!n || !id) return { ignore: "no issue / comment id" };
    if (p.issue?.pull_request) return { ignore: "comment on a pull request" };
    // Structured assessment comments can exceed 9 KB; clipping here silently corrupts their JSON block.
    // The reducer still redacts and stores only bounded portions in the CRM.
    const text = str(p.comment?.body, 20000);
    const first = text.split("\n", 1)[0];
    const marker = (k: string) => new RegExp(`^<!-- care-hub:${k} v1 ref=[0-9a-f-]{36} -->$`).test(first.trim());
    const kind = marker("plan") ? "plan" : marker("question") ? "question" : marker("finding") ? "finding" : marker("result") ? "result" : marker("assessment") ? "assessment" : null;
    return { kind: "issue_comment", sender, issue_number: n, comment_id: id, comment_kind: kind, comment_text: kind ? text : null };
  }
  if (event === "pull_request") {
    if (!["opened", "reopened", "synchronize", "ready_for_review", "converted_to_draft", "closed", "edited"].includes(action)) return { ignore: `pull_request.${action}` };
    const pr = p.pull_request; const n = int(pr?.number); if (!n) return { ignore: "no PR number" };
    const url = str(pr.html_url, 200);
    if (!new RegExp(`^https://github\\.com/${REPO.replace("/", "\\/")}/pull/\\d{1,7}$`).test(url)) return { ignore: "unexpected PR url" };
    const head = str(pr.head?.sha, 40);
    return { kind: "pr", sender, pr_number: n, pr_url: url, pr_draft: !!pr.draft, pr_merged: !!pr.merged, pr_state: str(pr.state, 10), pr_head_sha: /^[0-9a-f]{40}$/.test(head) ? head : "",
             pr_ref: REF_IN_BODY.exec(str(pr.body, 20000))?.[1] ?? null };
  }
  if (event === "check_run" && action === "completed") {
    const c = p.check_run; const name = str(c?.name, 200);
    if (name !== CHECK_TESTS && name !== CHECK_POLICY) return { ignore: "unrelated check" };
    const sha = str(c?.head_sha, 40);
    return { kind: "check", check_name: name, check_status: str(c?.status, 20), check_conclusion: c?.conclusion ? str(c.conclusion, 20) : null, check_head_sha: /^[0-9a-f]{40}$/.test(sha) ? sha : "", check_app: c?.app?.slug ? str(c.app.slug, 60) : null };
  }
  return { ignore: `${event}.${action}` };
}
