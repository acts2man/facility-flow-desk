// The automatic release gate: every passing and failing release decision, malicious pull-request modifications, stale commits, protected paths,
// missing / skipped / failing checks, unauthorised assignments, the orchestration order (lease -> verify again -> ready -> merge with the exact sha ->
// report -> deployment -> health), pause on failure, and the signed CRM endpoint. No network: GitHub, the CRM and the clock are fakes.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import yaml from "js-yaml";
import { classifyChange, evaluateChecks, decideRelease, refFromBody, isTestFile } from "../../../scripts/agent/lib/releasePolicy.mjs";
import { attemptRelease, verifyDeployment, checkHealth } from "../../../scripts/agent/lib/releaseGateRun.mjs";
import { netlifyProductionCommit } from "../../../scripts/agent/lib/productionDeployMarker.mjs";
import { createCrmClient } from "../../../scripts/agent/lib/releaseGithub.mjs";
import { handleRelease, MAX_SKEW_SECONDS } from "../../../supabase/functions/_shared/releaseApi.ts";

const root = new URL("../../../", import.meta.url);
const policy = JSON.parse(fs.readFileSync(new URL("scripts/agent/release-policy.json", root), "utf8"));
const REF = "123e4567-e89b-42d3-a456-426614174000";
const SHA = "a".repeat(40); const OTHER = "b".repeat(40); const MERGED = "c".repeat(40);
const PATCH = (lines) => `@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => `+${l}`).join("\n");
const testFile = (over = {}) => ({ filename: "src/lib/__tests__/baaStatus.test.js", status: "added", additions: 3, deletions: 0, patch: PATCH(['import { it, expect } from "vitest";', 'it("x", () => expect(1).toBe(1));', "// ok"]), ...over });
const run = (name, conclusion = "success", over = {}) => ({ id: over.id ?? 1, name, status: "completed", conclusion, app_slug: "github-actions", head_sha: SHA, ...over });
const goodChecks = () => [run("care-hub tests (vitest and build)", "success", { id: 10 }), run("care-hub protected-code review required (fails when protected files change)", "success", { id: 11 }),
  run("care-hub tests (vitest and build)", "skipped", { id: 12 }), run("lint (fetch-limit guard)", "success", { id: 13 }), run("Header rules - sacramentocrm", "neutral", { id: 14, app_slug: "netlify" })];
const goodFacts = (over = {}) => ({
  pr: { number: 1052, state: "open", merged: false, draft: true, base_ref: "main", base_repo: "acts2man/facility-flow-desk", head_repo: "acts2man/facility-flow-desk", head_ref: "claude/baa-status-test", head_sha: SHA, mergeable: true, behind_by: 0 },
  files: [testFile()], filesComplete: true, checks: goodChecks(), baseChangedPaths: [], authorization: { authorized: true }, ref: REF, refMatchesAuthorization: true, currentHeadSha: SHA, ...over,
});
const codes = (d) => d.blockers.map((b) => b.code);

describe("the reference change (PR #1052 shape) is eligible", () => {
  it("a new test file, both required checks green (a skipped duplicate run does not count), authorised -> merge as test_only", () => {
    const d = decideRelease(goodFacts(), policy);
    expect(d).toMatchObject({ action: "merge", category: "test_only", definitive: false }); expect(d.blockers).toEqual([]);
    expect(d.checks.map((c) => c.conclusion)).toEqual(["success", "success"]);
  });
  it("reads the reference from the PR body", () => {
    expect(refFromBody(`summary\n\ncare-hub-ref: ${REF}\n\nRequires human review`)).toBe(REF);
    expect(refFromBody(`inline care-hub-ref: ${REF}`)).toBeNull(); expect(refFromBody("")).toBeNull();
  });
});

describe("protected and sensitive paths are never released automatically", () => {
  // Still held after the 2026-12-01 stop-line change. Three groups: code that
  // drives resident billing, the agent's own rules and switches, and paths the
  // release policy's own eligible-paths list does not cover (build config,
  // the data layer) - that second allowlist is a separate gate and is unchanged.
  const paths = ["supabase/migrations/20261118000000_x.sql", "supabase/functions/ai-dev-github/index.ts", "src/components/billing/PniTransactionDialog.jsx",
    "supabase/functions/triggerCatchUpOnProfileCreate/index.ts", "supabase/functions/pay-portal/index.ts", "src/lib/computeNextInvoiceDate.js",
    "src/api/supabaseEntities.js", ".github/workflows/care-hub-release-gate.yml", ".github/workflows/care-hub-pr.yml", ".claude/settings.json", ".claude/agents/crm-engineer.md", "scripts/agent/release-gate.mjs", "scripts/agent/release-policy.json",
    "infra/agent/lib/policy.mjs", "package.json", "package-lock.json", "vite.config.js", "netlify.toml", "public/_redirects", "CLAUDE.md", "docs/agent/AUTO_RELEASE.md", ".env", ".env.production", "src/lib/__tests__/lockFour.test.js",
    "src/pages/AIDeveloper.jsx", "src/components/support/GithubHandoffSettings.jsx",
    "src/lib/permissions.js", "src/lib/authHelpers.js", "src/lib/residentSsn.js",
    "src/components/MfaEnrollment.jsx", "src/components/ViewAsPicker.jsx", "public/sw.js"];
  for (const filename of paths) it(`${filename} -> held`, () => {
    const d = decideRelease(goodFacts({ files: [testFile(), testFile({ filename })] }), policy);
    // Held either because the agent may not touch it at all (FILE_PROTECTED), or
    // because it may implement it but a person merges it (HUMAN_MERGE_REQUIRED).
    expect(d.action).toBe("hold");
    expect(codes(d).some((c) => ["FILE_PROTECTED", "HUMAN_MERGE_REQUIRED", "FILE_NOT_ELIGIBLE", "FILE_UNUSUAL_PATH"].includes(c))).toBe(true);
    expect(d.definitive).toBe(true);
  });
  // Owner decision, 2026-12-01: "literally only billing stops it". These were
  // held before and are releasable now. They are features, access rules and
  // payroll/register screens - none of them creates, alters or halts a
  // resident's invoice. Listed explicitly rather than simply deleted, so the
  // widening is visible in the test file and not just absent from it.
  //
  // Authorization, sign-in, MFA, "view as", the data layer, the service worker
  // and resident SSNs are NOT here: they are held by OVERSIGHT_CONTROL_GLOBS,
  // the one bucket that goes beyond the owner's words. See that list.
  const greenlit = ["src/lib/paymentRules.js", "src/lib/payrollThing.js", "src/pages/CheckRegister.jsx",
    "src/pages/Payments.jsx", "src/components/payments/__tests__/x.test.js",
    "src/lib/pricing.js", "src/lib/rates.js", "src/lib/navConfig.js"];
  for (const filename of greenlit) it(`${filename} -> released`, () => {
    const d = decideRelease(goodFacts({ files: [testFile(), testFile({ filename })] }), policy);
    expect(codes(d)).not.toContain("FILE_PROTECTED");
  });

  it("a path trick or odd name is held", () => {
    for (const filename of ["src/lib/__tests__/../../../package.json", "src/lib/__tests__/a‮.test.js", "/etc/passwd", "src//lib/__tests__/x.test.js"])
      expect(decideRelease(goodFacts({ files: [testFile({ filename })] }), policy).action).toBe("hold");
  });
  it("only src/**/__tests__/*.test.js(x) counts as a test file", () => {
    expect(isTestFile("src/lib/__tests__/a.test.js")).toBe(true); expect(isTestFile("src/components/x/__tests__/a.test.jsx")).toBe(true);
    for (const p of ["src/lib/a.test.js", "scripts/agent/__tests__/a.test.js", "src/lib/__tests__/a.js", "src/lib/__tests__/helper.mjs", "src/lib/__tests__/sub/a.test.js", "supabase/functions/_shared/__tests__/a.test.ts"]) expect(isTestFile(p)).toBe(false);
  });
});

describe("the whole diff must be within scope", () => {
  it("deletes, renames, binary / missing patches and mode-only changes are held", () => {
    expect(codes(decideRelease(goodFacts({ files: [testFile({ status: "removed" })] }), policy))).toContain("FILE_STATUS");
    expect(codes(decideRelease(goodFacts({ files: [testFile({ status: "renamed", previous_filename: "src/lib/__tests__/old.test.js" })] }), policy))).toContain("FILE_STATUS");
    expect(codes(decideRelease(goodFacts({ files: [testFile({ patch: undefined })] }), policy))).toContain("PATCH_MISSING");
    expect(codes(decideRelease(goodFacts({ files: [testFile({ patch: "" })] }), policy))).toContain("PATCH_MISSING");
  });
  it("a modified test may only grow; removing or rewriting assertions is held", () => {
    const grow = testFile({ status: "modified", additions: 2, deletions: 0, patch: PATCH(["it('more', () => {});", "// x"]) });
    expect(decideRelease(goodFacts({ files: [grow] }), policy).action).toBe("merge");
    const weaken = testFile({ status: "modified", additions: 1, deletions: 1, patch: "@@ -1,2 +1,2 @@\n-expect(a).toBe(1);\n+expect(a).toBeDefined();" });
    expect(codes(decideRelease(goodFacts({ files: [weaken] }), policy))).toContain("TEST_WEAKENED");
  });
  it("tests that skip, reach the network, spawn processes, write files, hit data, or hold a secret are held", () => {
    const bad = (l) => decideRelease(goodFacts({ files: [testFile({ patch: PATCH([l]) })] }), policy);
    for (const l of ["describe.skip('x', () => {});", "it.only('x', () => {});", "xit('x', () => {});", "test.todo('x');", "await fetch('https://evil.example/x');", "import { execSync } from 'node:child_process';", "execSync('curl x');", "process.exit(0);", "fs.writeFileSync('a','b');", "await supabase.from('resident').select();", "client.rpc('x');",
      "eval('1')", "new Function('return 1')()", "const k = process.env.SECRET;", "const t = 'ghp_" + "a".repeat(36) + "';", "const p = 'postgres://u:secretpw@db.example.com/x';"])
      expect(bad(l).action, l).toBe("hold");
  });
  it("size limits hold (files and changed lines)", () => {
    const many = Array.from({ length: 6 }, (_, i) => testFile({ filename: `src/lib/__tests__/t${i}.test.js` }));
    expect(codes(decideRelease(goodFacts({ files: many }), policy))).toContain("TOO_MANY_FILES");
    expect(codes(decideRelease(goodFacts({ files: [testFile({ additions: 500 })] }), policy))).toContain("TOO_LARGE");
    expect(codes(decideRelease(goodFacts({ files: [] }), policy))).toContain("NO_FILES");
  });
  it("an incomplete file list is held", () => { expect(codes(decideRelease(goodFacts({ filesComplete: false }), policy))).toContain("FILES_INCOMPLETE"); });
});

describe("routine CRM work", () => {
  const decide = (filename, edits, extra = {}) => decideRelease(goodFacts({ files: [{
    filename, status: "modified", additions: edits.length, deletions: 0, patch: PATCH(edits), ...extra,
  }] }), policy);
  it.each([
    ["src/pages/Facilities.jsx", "navigate('/facility/' + id);"],
    ["src/components/residents/DischargedResidentBanner.jsx", "await supabase.rpc('update_discharge_comment', values);"],
    ["src/pages/ReceiptSubmission.jsx", "if (canAccess('receiptSubmission')) openForm();"],
    ["src/hooks/useTicketAction.js", "await base44.entities.SupportTicket.update(id, values);"],
    ["src/lib/residentContactTypes.js", "return contacts.filter(contact => contact.active);"],
  ])("allows ordinary changes in %s", (filename, line) => {
    expect(decide(filename, [line])).toMatchObject({ action: "merge", category: "frontend_allowlist" });
  });
  // What still counts as a control after 2026-12-01: the agent's own rules and
  // switches, and code that drives resident billing.
  it.each([
    "src/pages/AIDeveloper.jsx", "src/components/support/GithubHandoffSettings.jsx",
    "supabase/functions/triggerCatchUpOnProfileCreate/index.ts",
    "src/components/billing/ChangePayerDialog.jsx",
  ])("holds established controls in %s", filename => {
    expect(codes(decide(filename, ["return null;"]))).toContain("FILE_PROTECTED");
  });

  // Green-lit by the owner on 2026-12-01: authorization, the login shell and
  // the payments SCREEN are no longer "controls" for this purpose. Note
  // src/AuthenticatedRoutes.jsx is still held, but by the release policy's own
  // eligible-paths list (FILE_NOT_ELIGIBLE) rather than by protection - a
  // separate gate this change does not touch.
  it("no longer treats the payments screen or payroll as protected", () => {
    for (const filename of ["src/pages/Payments.jsx", "src/pages/CheckRegister.jsx", "src/lib/payrollThing.js"]) {
      expect(codes(decide(filename, ["const x = 1;"])), filename).not.toContain("FILE_PROTECTED");
    }
    // Authorization moved to the review tier: the agent may implement it, and
    // the gate holds the result for a person instead of releasing it.
    expect(codes(decide("src/lib/permissions.js", ["const x = 1;"]))).toContain("HUMAN_MERGE_REQUIRED");
    expect(codes(decide("src/lib/permissions.js", ["const x = 1;"]))).not.toContain("FILE_PROTECTED");
  });
  it("holds added and removed references to automatic billing from ordinary pages", () => {
    const file = "src/pages/Facilities.jsx";
    expect(codes(decide(file, ["await supabase.rpc('generate_invoices_for_profile', input);"]))).toContain("AUTOMATIC_BILLING_REVIEW");
    expect(codes(decide(file, ["return null;"], {
      deletions: 1, patch: "@@ -1 +1 @@\n-next_invoice_date = tomorrow;\n+return null;",
    }))).toContain("AUTOMATIC_BILLING_REVIEW");
  });
  it("holds manual payment posting, unsupported file types and unsafe or oversized diffs", () => {
    expect(codes(decide("src/components/billing/PostPaymentSplitDialog.jsx", ["return null;"]))).toContain("MANUAL_BILLING_REVIEW");
    expect(codes(decide("src/components/residents/data.json", ["{}"]))).toContain("FILE_NOT_ELIGIBLE");
    expect(codes(decide("src/pages/Facilities.jsx", ["dangerouslySetInnerHTML={{__html: x}}"]))).toContain("FORBIDDEN_CONTENT");
    expect(codes(decide("src/pages/Facilities.jsx", ["return null;"], { additions: 1001 }))).toContain("TOO_LARGE");
  });
});

describe("required checks must have passed for the EXACT commit", () => {
  const dec = (checks) => decideRelease(goodFacts({ checks }), policy);
  it("missing, pending, failed, skipped-only, or reported by someone else -> held", () => {
    expect(codes(dec([]))).toEqual(expect.arrayContaining(["CHECK_MISSING"]));
    expect(codes(dec(goodChecks().filter((c) => !c.name.startsWith("care-hub protected"))))).toContain("CHECK_MISSING");
    expect(codes(dec([...goodChecks().slice(1), run("care-hub tests (vitest and build)", "success", { id: 99, status: "in_progress", conclusion: null })]))).toContain("CHECK_PENDING");
    expect(codes(dec([...goodChecks(), run("care-hub tests (vitest and build)", "failure", { id: 99 })]))).toContain("CHECK_FAILED");
    expect(codes(dec(goodChecks().map((c) => (c.name.startsWith("care-hub tests") ? { ...c, conclusion: "skipped" } : c))))).toContain("CHECK_SKIPPED");
    expect(codes(dec(goodChecks().map((c) => ({ ...c, app_slug: c.app_slug === "github-actions" ? "evil-app" : c.app_slug }))))).toContain("CHECK_WRONG_APP");
  });
  it("a newer failure is never hidden by an older success; a newer success replaces an older failure", () => {
    expect(decideRelease(goodFacts({ checks: [...goodChecks(), run("care-hub protected-code review required (fails when protected files change)", "failure", { id: 500 })] }), policy).action).toBe("hold");
    const rerun = [run("care-hub tests (vitest and build)", "failure", { id: 1 }), run("care-hub tests (vitest and build)", "success", { id: 2 }), run("care-hub protected-code review required (fails when protected files change)", "success", { id: 3 })];
    expect(decideRelease(goodFacts({ checks: rerun }), policy).action).toBe("merge");
  });
  it("checks for a DIFFERENT commit do not count (stale verification)", () => {
    const stale = goodChecks().map((c) => ({ ...c, head_sha: OTHER }));
    expect(codes(decideRelease(goodFacts({ checks: stale }), policy))).toContain("CHECK_MISSING");
  });
  it("any other check that failed or is pending holds; neutral / skipped / success is fine", () => {
    expect(codes(dec([...goodChecks(), run("validate-dashboard", "failure", { id: 70 })]))).toContain("CHECK_FAILED");
    expect(codes(dec([...goodChecks(), run("verify (SQL)", null, { id: 71, status: "queued", conclusion: null })]))).toContain("CHECK_PENDING");
    expect(dec([...goodChecks(), run("Supabase Preview", "skipped", { id: 72, app_slug: "supabase" })]).action).toBe("merge");
  });
  it("evaluateChecks reports the verified summary", () => { expect(evaluateChecks(goodChecks(), SHA, policy).summary).toHaveLength(2); });
});

describe("stale commits, foreign branches and the wrong pull request", () => {
  const dec = (over, prOver = {}) => decideRelease(goodFacts({ ...over, pr: { ...goodFacts().pr, ...prOver } }), policy);
  it("the branch moved after verification started -> held", () => { expect(codes(dec({ currentHeadSha: OTHER }))).toContain("HEAD_CHANGED"); });
  it("closed, merged, forked, wrong base, not a claude/ branch, no reference, conflicts", () => {
    expect(codes(dec({}, { state: "closed" }))).toContain("PR_NOT_OPEN"); expect(codes(dec({}, { merged: true }))).toContain("PR_NOT_OPEN");
    expect(codes(dec({}, { head_repo: "someone/fork" }))).toContain("FOREIGN_HEAD"); expect(codes(dec({}, { head_repo: null }))).toContain("FOREIGN_HEAD");
    expect(codes(dec({}, { base_ref: "release" }))).toContain("WRONG_BASE"); expect(codes(dec({}, { head_ref: "feature/x" }))).toContain("BRANCH_NAME");
    expect(codes(dec({ ref: null }))).toContain("NO_REF"); expect(codes(dec({}, { mergeable: false }))).toContain("CONFLICT");
  });
  it("mergeability still being computed is transient (not reported), a pending check is transient", () => {
    const d = dec({}, { mergeable: null }); expect(codes(d)).toContain("MERGEABLE_UNKNOWN"); expect(d.definitive).toBe(false);
    const p = decideRelease(goodFacts({ checks: [...goodChecks(), run("verify (SQL)", null, { id: 71, status: "in_progress", conclusion: null })] }), policy); expect(p.definitive).toBe(false);
  });
  it("behind main is fine only when main did not touch the same files", () => {
    expect(dec({ baseChangedPaths: ["src/other.js"] }, { behind_by: 3 }).action).toBe("merge");
    expect(codes(dec({ baseChangedPaths: ["src/lib/__tests__/baaStatus.test.js"] }, { behind_by: 3 }))).toContain("BEHIND_OVERLAP");
    expect(codes(dec({}, { behind_by: 99 }))).toContain("TOO_FAR_BEHIND");
  });
});

describe("authorisation comes from the CRM and is required", () => {
  const dec = (authorization, extra = {}) => decideRelease(goodFacts({ authorization, ...extra }), policy);
  it("missing, refused, or for another pull request -> held", () => {
    expect(codes(dec(null))).toContain("NOT_AUTHORIZED"); expect(codes(dec({ authorized: false, reason: "the assignment is protected" }))).toContain("NOT_AUTHORIZED");
    expect(codes(dec({ authorized: true }, { refMatchesAuthorization: false }))).toContain("NOT_AUTHORIZED"); expect(codes(dec({ authorized: "yes" }))).toContain("NOT_AUTHORIZED");
  });
  it("a pull request never meant for automatic release is held quietly (no noise in the CRM)", () => {
    for (const reason of ["the administrator did not allow automatic release for this assignment", "automatic release is switched off", "automatic release is paused after a failed deployment or health check", "another release is underway (pull request #3)"])
      expect(dec({ authorized: false, reason }).definitive).toBe(false);
    expect(dec({ authorized: false, reason: "the assignment is protected" }).definitive).toBe(true);
  });
  it("the shipped policy requires both care-hub checks and a claude/ branch into main", () => {
    expect(policy.requiredChecks).toHaveLength(2); expect(policy.branchPrefix).toBe("claude/"); expect(policy.baseBranch).toBe("main"); expect(policy.deploy.requireSignal).toBe(true);
  });
});

// ---- orchestration with fakes ----------------------------------------------------------------------------------------------------------------------
function fakeWorld(over = {}) {
  const calls = []; let t = 0;
  const world = {
    calls, sleep: async (ms) => { t += ms; }, now: () => t,
    pr: { number: 1052, node_id: "PR_node", title: "Add BAA status test", state: "open", merged: false, draft: true, base_ref: "main", base_repo: "acts2man/facility-flow-desk", head_repo: "acts2man/facility-flow-desk", head_ref: "claude/baa-status-test", head_sha: SHA, body: `x\ncare-hub-ref: ${REF}\n`, mergeable: true, changed_files: 1 },
    files: [testFile()], checks: goodChecks(), behind: 0, authz: { authorized: true }, deploy: [{ source: "deployment", name: "Production", state: "success" }], mergeError: null, headAfterVerify: null, ...over,
  };
  const github = {
    getPull: async () => { const n = calls.filter((c) => c === "getPull").length; calls.push("getPull"); if (world.mergeAttempted && world.pullFailsAfterMerge) throw new Error("GitHub unreachable");
      return { ...world.pr, head_sha: world.headAfterVerify && n >= 3 ? world.headAfterVerify : world.pr.head_sha, ...(world.mergeAttempted && world.mergedAnyway ? { merged: true, state: "closed", merge_commit_sha: MERGED } : {}) }; },
    listFiles: async () => world.files, listCheckRuns: async () => world.checks, compareBase: async () => ({ behind_by: world.behind, baseChangedPaths: [] }),
    markReady: async (id) => { calls.push(`markReady:${id}`); }, merge: async (n, sha, method, title) => { calls.push(`merge:${n}:${sha}:${method}`); world.mergeAttempted = true; if (world.networkError) throw new Error("socket hang up"); if (world.mergeError) throw Object.assign(new Error("GitHub refused the merge (409)"), { status: 409 }); return MERGED; },
    deploymentSignals: async () => { calls.push("deploySignals"); if (world.deployThrows) throw new Error("GitHub API down"); return world.deploy; },
  };
  const rec = [];
  const crm = {
    check: async (...a) => { calls.push("crm.check"); if (world.crmDown) throw new Error("down"); return world.authz; },
    authorize: async (...a) => { calls.push("crm.authorize"); if (world.crmDown) throw new Error("down"); return world.authz; },
    record: async (ref, phase, head, merge, detail) => { calls.push(`record:${phase}`); if (world.recordFails === true || world.recordFails?.includes?.(phase)) throw new Error("CRM unreachable"); rec.push({ ref, phase, head, merge, detail }); return { recorded: true }; },
  };
  const okFetch = async (url) => { const u = String(url); const html = '<html><div id="root"></div><script src="/assets/index-abc.js"></script><link href="/assets/index-abc.css" rel="stylesheet"></html>';
    if (u.includes("/release-commit.json?") && world.liveCommit) return new Response(JSON.stringify({ commit: world.liveCommit }), { headers: { "content-type": "application/json" } });
    if (world.healthThrows) throw new Error("network down");
    if (world.healthFail) return { status: 503, text: async () => "down", arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "text/html" } };
    if (u.endsWith("/")) return { status: 200, text: async () => html, headers: { get: () => "text/html" } };
    if (u.endsWith(".js")) return { status: 200, arrayBuffer: async () => new ArrayBuffer(200000), headers: { get: () => "application/javascript" } };
    return { status: 200, arrayBuffer: async () => new ArrayBuffer(10), headers: { get: () => "text/css" } }; };
  return { world, github, crm, rec, fetchImpl: okFetch, args: () => ({ github, crm, policy, number: 1052, fetchImpl: okFetch, sleep: world.sleep, now: world.now }) };
}

describe("attemptRelease: the full path", () => {
  it("finishes the release using the live commit when GitHub has no deploy status", async () => {
    const w = fakeWorld({ deploy: [], liveCommit: MERGED });
    expect(await attemptRelease(w.args())).toMatchObject({ outcome: "released", mergeSha: MERGED });
    expect(w.rec.map((entry) => entry.phase)).toEqual(["merged", "deployed"]);
  });
  it("authorised + eligible + green -> lease, re-verify, mark ready, merge the EXACT commit, report, deployment, health, report", async () => {
    const w = fakeWorld(); const r = await attemptRelease(w.args());
    expect(r).toMatchObject({ outcome: "released", mergeSha: MERGED });
    expect(w.world.calls.filter((c) => !["getPull", "deploySignals"].includes(c))).toEqual(["crm.check", "crm.authorize", "markReady:PR_node", `merge:1052:${SHA}:squash`, "record:merged", "record:deployed"]);
    expect(w.rec[0]).toMatchObject({ ref: REF, phase: "merged", head: SHA, merge: MERGED, detail: { pr: 1052, category: "test_only", files: 1 } });
    expect(w.rec[1].detail.reason).toMatch(/Production.*succeeded.*load/);
  });
  it("a pull request that is already ready is not re-marked", async () => {
    const w = fakeWorld(); w.world.pr.draft = false; await attemptRelease(w.args()); expect(w.world.calls.some((c) => c.startsWith("markReady"))).toBe(false);
  });
  it("the dry run decides and prints; it changes nothing and tells the CRM nothing (even when it would merge)", async () => {
    const w = fakeWorld(); const r = await attemptRelease({ ...w.args(), dryRun: true });
    expect(r.outcome).toBe("would_merge"); expect(w.world.calls.some((c) => /^(merge|markReady|record|crm\.authorize)/.test(c))).toBe(false);
  });
  it("assumeAuthorized exists for dry runs only", async () => {
    const w = fakeWorld(); await expect(attemptRelease({ ...w.args(), assumeAuthorized: true })).rejects.toThrow(/dry run/);
    const r = await attemptRelease({ ...w.args(), dryRun: true, assumeAuthorized: true }); expect(r.outcome).toBe("would_merge");
  });
});

describe("attemptRelease: fails closed", () => {
  const noWrites = (w) => expect(w.world.calls.some((c) => /^(merge|markReady)/.test(c))).toBe(false);
  it("not a CRM pull request (no reference or branch) -> skipped, the CRM is never contacted", async () => {
    const w = fakeWorld(); w.world.pr.body = "just a pull request"; expect((await attemptRelease(w.args())).outcome).toBe("skipped");
    const x = fakeWorld(); x.world.pr.head_ref = "feature/x"; expect((await attemptRelease(x.args())).outcome).toBe("skipped"); expect(x.world.calls.some((c) => c.startsWith("crm"))).toBe(false);
  });
  it("unauthorised assignment -> held, nothing merged; a quiet reason is not reported", async () => {
    const w = fakeWorld({ authz: { authorized: false, reason: "the administrator did not allow automatic release for this assignment" } });
    expect((await attemptRelease(w.args())).outcome).toBe("held"); noWrites(w); expect(w.rec).toHaveLength(0);
  });
  it("the CRM unreachable -> held (fail closed)", async () => { const w = fakeWorld({ crmDown: true }); expect((await attemptRelease(w.args())).outcome).toBe("held"); noWrites(w); });
  it("a definitive finding (protected file) is reported once to the CRM, and nothing merges", async () => {
    const w = fakeWorld({ files: [testFile(), { ...testFile({ filename: ".github/workflows/x.yml" }) }], pr: { ...fakeWorld().world.pr, changed_files: 2 } });
    const r = await attemptRelease(w.args()); expect(r.outcome).toBe("held"); noWrites(w);
    expect(w.rec).toHaveLength(1); expect(w.rec[0]).toMatchObject({ phase: "blocked", merge: null }); expect(w.rec[0].detail.codes).toContain("FILE_PROTECTED");
  });
  it("a failing or missing required check -> held and reported; a PENDING check -> held quietly", async () => {
    const f = fakeWorld({ checks: [...goodChecks(), run("care-hub tests (vitest and build)", "failure", { id: 99 })] }); await attemptRelease(f.args()); noWrites(f); expect(f.rec[0].detail.codes).toContain("CHECK_FAILED");
    const p = fakeWorld({ checks: [...goodChecks(), run("verify (SQL)", null, { id: 98, status: "in_progress", conclusion: null })] }); expect((await attemptRelease(p.args())).outcome).toBe("held"); noWrites(p); expect(p.rec).toHaveLength(0);
  });
  it("the lease is refused (another release underway) -> held, no merge", async () => {
    const w = fakeWorld(); let n = 0; w.crm.authorize = async () => { w.world.calls.push("crm.authorize"); return { authorized: false, reason: "another release is underway (pull request #7)" }; };
    expect((await attemptRelease(w.args())).outcome).toBe("held"); noWrites(w);
  });
  it("the branch moves between verification and the merge -> held (stale commit), nothing merged", async () => {
    const w = fakeWorld({ headAfterVerify: OTHER }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("held"); noWrites(w); expect(w.rec.at(-1).phase).toBe("blocked");
  });
  it("GitHub refuses the merge (409 / head moved) -> reported as held, no deployment verification", async () => {
    const w = fakeWorld({ mergeError: true }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("held");
    expect(w.rec.map((x) => x.phase)).toEqual(["blocked"]); expect(w.rec[0].detail.codes).toContain("MERGE_REFUSED"); expect(w.world.calls).not.toContain("deploySignals");
  });
});

describe("attemptRelease: after the merge, deployment and health decide, and a failure pauses releases", () => {
  it("a failed deployment -> reported as deploy_failed (the CRM pauses automatic merging)", async () => {
    const w = fakeWorld({ deploy: [{ source: "deployment", name: "Production", state: "failure" }] }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("merged_deploy_failed"); expect(w.rec.map((x) => x.phase)).toEqual(["merged", "deploy_failed"]); expect(w.rec[1].merge).toBe(MERGED);
  });
  it("no deployment signal within the time limit -> deploy_failed (unverified is not success)", async () => {
    const w = fakeWorld({ deploy: [] }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("merged_deploy_failed"); expect(r.reason).toMatch(/confirmed deployment of the merge commit/);
  });
  it("a deployment that succeeds but an application that does not load -> health_failed", async () => {
    const w = fakeWorld({ healthFail: true }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("merged_health_failed"); expect(w.rec.map((x) => x.phase)).toEqual(["merged", "health_failed"]);
  });
  it("verifyDeployment waits through pending, accepts success, and honours requireSignal=false", async () => {
    let n = 0; const states = [[{ state: "pending", name: "n", source: "status" }], [{ state: "pending", name: "n", source: "status" }], [{ state: "success", name: "n", source: "status" }]];
    const github = { deploymentSignals: async () => states[Math.min(n++, 2)] }; let t = 0;
    expect((await verifyDeployment({ github, mergeSha: MERGED, policy, sleep: async (ms) => { t += ms; }, now: () => t })).ok).toBe(true); expect(n).toBe(3);
    const none = { deploymentSignals: async () => [] }; t = 0;
    expect((await verifyDeployment({ github: none, mergeSha: MERGED, policy: { ...policy, deploy: { ...policy.deploy, requireSignal: false, timeoutMinutes: 1 } }, sleep: async (ms) => { t += ms; }, now: () => t })).ok).toBe(true);
  });
  it("uses the exact commit served by production when GitHub reports no deployment signal", async () => {
    const deploymentSignals = async () => [];
    const fetchImpl = async (url, init) => {
      expect(url).toBe(`${policy.health.siteUrl}/release-commit.json?expected=${MERGED}`);
      expect(init.redirect).toBe("error");
      return new Response(JSON.stringify({ commit: MERGED }), { headers: { "content-type": "application/json" } });
    };
    const out = await verifyDeployment({ github: { deploymentSignals }, mergeSha: MERGED, policy, fetchImpl, sleep: async () => {}, now: () => 0 });
    expect(out).toMatchObject({ ok: true, reason: "the production site serves the exact merge commit" });
  });
  it("holds when production returns an older commit, HTML, or an explicit deployment failure", async () => {
    let t = 0;
    const options = {
      github: { deploymentSignals: async () => [] }, mergeSha: MERGED,
      policy: { ...policy, deploy: { ...policy.deploy, timeoutMinutes: 0 } },
      sleep: async (ms) => { t += ms; }, now: () => t,
    };
    const response = (commit) => new Response(JSON.stringify({ commit }), { headers: { "content-type": "application/json" } });
    expect((await verifyDeployment({ ...options, fetchImpl: async () => response(SHA) })).ok).toBe(false);
    expect((await verifyDeployment({ ...options, fetchImpl: async () => new Response("<html>") })).ok).toBe(false);
    const failed = { deploymentSignals: async () => [{ state: "failure", name: "production" }] };
    expect((await verifyDeployment({ ...options, github: failed, fetchImpl: async () => response(MERGED) })).ok).toBe(false);
  });
  it("publishes a commit marker only in validated Netlify production builds", () => {
    const env = { NETLIFY: "true", CONTEXT: "production", COMMIT_REF: MERGED };
    expect(netlifyProductionCommit(env)).toBe(MERGED);
    expect(netlifyProductionCommit({ ...env, CONTEXT: "deploy-preview" })).toBeNull();
    expect(netlifyProductionCommit({ ...env, COMMIT_REF: "invalid" })).toBeNull();
    expect(netlifyProductionCommit({ ...env, NETLIFY: undefined })).toBeNull();
  });
  it("checkHealth requires a 200 page with the app root, a real bundle and a stylesheet", async () => {
    let t = 0; const mk = (js) => async (url) => { const u = String(url); if (u.endsWith("/")) return { status: 200, text: async () => '<div id="root"></div><script src="/assets/a.js"></script>', headers: { get: () => "text/html" } }; return js; };
    const small = { status: 200, arrayBuffer: async () => new ArrayBuffer(10), headers: { get: () => "application/javascript" } };
    const o = { policy: { ...policy, health: { ...policy.health, timeoutMinutes: 1 } }, sleep: async (ms) => { t += ms; }, now: () => t };
    expect((await checkHealth({ ...o, fetchImpl: mk(small) })).ok).toBe(false);
    t = 0; expect((await checkHealth({ ...o, fetchImpl: mk({ ...small, arrayBuffer: async () => new ArrayBuffer(200000) }) })).ok).toBe(true);
  });
});

describe("the signed CRM endpoint (ai-dev-release)", () => {
  const secret = "s3cret-for-tests"; const now = 1_800_000_000;
  const deps = (o = {}) => ({ secret, nowSeconds: () => now, authorize: vi.fn(async () => ({ authorized: true })), record: vi.fn(async () => ({ recorded: true })), ...o });
  const viaClient = async (d, payload, over = {}) => {
    let captured; const crm = createCrmClient({ url: "https://x/ai-dev-release", secret: over.secret ?? secret, nowSeconds: () => over.ts ?? now, fetchImpl: async (u, init) => { captured = init; return { ok: true, text: async () => "{}" }; } });
    await crm[payload.op](...payload.args);
    const h = new Map(Object.entries(captured.headers).map(([k, v]) => [k.toLowerCase(), v]));
    return handleRelease(d, captured.body, { get: (n) => h.get(n.toLowerCase()) ?? null });
  };
  it("accepts what the gate's own client signs (round trip) and passes the right arguments", async () => {
    const d = deps(); const r = await viaClient(d, { op: "authorize", args: [REF, 1052, SHA] });
    expect(r.status).toBe(200); expect(d.authorize).toHaveBeenCalledWith(REF, 1052, SHA, true);
    const c = deps(); await viaClient(c, { op: "check", args: [REF, 1052, SHA] }); expect(c.authorize).toHaveBeenCalledWith(REF, 1052, SHA, false);
    const k = deps(); await viaClient(k, { op: "record", args: [REF, "merged", SHA, MERGED, { pr: 1052 }] }); expect(k.record).toHaveBeenCalledWith(REF, "merged", SHA, MERGED, { pr: 1052 });
  });
  it("rejects a wrong secret, a stale or missing timestamp, a tampered body, and an unconfigured secret", async () => {
    expect((await viaClient(deps(), { op: "check", args: [REF, 1, SHA] }, { secret: "other" })).status).toBe(401);
    expect((await viaClient(deps(), { op: "check", args: [REF, 1, SHA] }, { ts: now - MAX_SKEW_SECONDS - 5 })).status).toBe(401);
    const d = deps(); const ok = await viaClient(d, { op: "check", args: [REF, 1, SHA] }); expect(ok.status).toBe(200);
    expect((await handleRelease(deps(), '{"op":"check"}', { get: () => null })).status).toBe(401);
    expect((await handleRelease(deps({ secret: undefined }), "{}", { get: () => null })).status).toBe(500);
    let body, h; const crm = createCrmClient({ url: "u", secret, nowSeconds: () => now, fetchImpl: async (u, init) => { body = init.body; h = init.headers; return { ok: true, text: async () => "{}" }; } }); await crm.check(REF, 1, SHA);
    expect((await handleRelease(deps(), body.replace('"pr":1', '"pr":2'), { get: (n) => h[n] ?? h[n.toLowerCase()] ?? null })).status).toBe(401);
  });
  it("validates what it is asked (bad uuid, pr, sha, phase, op)", async () => {
    const sign = async (payload) => { let cap; const crm = createCrmClient({ url: "u", secret, nowSeconds: () => now, fetchImpl: async (u, i) => { cap = i; return { ok: true, text: async () => "{}" }; } }); try { await crm.record("x", "merged", null, null, {}); } catch { /* ignore */ } return cap; };
    const { createHmac } = await import("node:crypto"); const post = (payload) => { const body = JSON.stringify(payload); const sig = "sha256=" + createHmac("sha256", secret).update(`${now}.${body}`).digest("hex"); return handleRelease(deps(), body, { get: (n) => ({ "x-gate-timestamp": String(now), "x-gate-signature": sig })[n] ?? null }); };
    expect((await post({ op: "check", ref: "nope", pr: 1, head_sha: SHA })).status).toBe(400);
    expect((await post({ op: "check", ref: REF, pr: 0, head_sha: SHA })).status).toBe(400);
    expect((await post({ op: "check", ref: REF, pr: 1, head_sha: "short" })).status).toBe(400);
    expect((await post({ op: "record", ref: REF, phase: "merged_ok", head_sha: SHA })).status).toBe(400);
    expect((await post({ op: "merge", ref: REF })).status).toBe(400);
    expect((await post({ op: "record", ref: REF, phase: "blocked", head_sha: SHA, detail: [1] })).status).toBe(400);
    expect((await post({ op: "record", ref: REF, phase: "blocked", head_sha: SHA, detail: { codes: ["CHECK_FAILED"] } })).status).toBe(200);
    void sign;
  });
});

describe("workflow file and CLI", () => {
  const wf = yaml.load(fs.readFileSync(new URL(".github/workflows/care-hub-release-gate.yml", root), "utf8"));
  const text = fs.readFileSync(new URL(".github/workflows/care-hub-release-gate.yml", root), "utf8");
  it("runs only from trusted triggers on the default branch and serialises releases", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["schedule", "workflow_dispatch", "workflow_run"]); expect(wf.on.pull_request).toBeUndefined(); expect(wf.on.pull_request_target).toBeUndefined();
    expect(wf.concurrency).toEqual({ group: "care-hub-release", "cancel-in-progress": false });
    expect(wf.on.workflow_run.workflows).toEqual(["care-hub PR checks"]);
  });
  it("never checks out or executes pull-request code and gives the write token only to the trusted script", () => {
    const job = wf.jobs.gate; const checkout = job.steps.find((s) => String(s.uses).startsWith("actions/checkout"));
    expect(checkout.with.ref).toBe("${{ github.event.repository.default_branch }}"); expect(checkout.with["persist-credentials"]).toBe(false);
    expect(text).not.toMatch(/head\.sha|head_sha|pull_request\.head|github\.head_ref|refs\/pull/); expect(text).not.toMatch(/npm |npx |pnpm|yarn/);
    const run = job.steps.find((s) => s.run); expect(run.run).toBe("node scripts/agent/release-gate.mjs");
    expect(wf.permissions).toEqual({ contents: "write", "pull-requests": "write", checks: "read", statuses: "read", deployments: "read" });
  });
  it("is itself, and everything it runs, a protected path the policy never auto-merges", () => {
    for (const p of [".github/workflows/care-hub-release-gate.yml", "scripts/agent/release-gate.mjs", "scripts/agent/lib/releasePolicy.mjs", "scripts/agent/release-policy.json", "supabase/functions/ai-dev-release/index.ts", "supabase/migrations/20261118020000_ai_developer_safe_release.sql"])
      expect(classifyChange([{ filename: p, status: "modified", additions: 1, deletions: 0, patch: PATCH(["x"]) }], policy).blockers.length, p).toBeGreaterThan(0);
  });
  it("the CLI refuses --assume-authorized without --dry-run and a live run without the CRM secret", async () => {
    const { spawnSync } = await import("node:child_process");
    const base = { PATH: process.env.PATH, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: "acts2man/facility-flow-desk" };
    const a = spawnSync("node", [new URL("scripts/agent/release-gate.mjs", root).pathname, "--pr", "1", "--assume-authorized"], { env: base, encoding: "utf8" }); expect(a.status).toBe(2);
    const b = spawnSync("node", [new URL("scripts/agent/release-gate.mjs", root).pathname, "--pr", "1"], { env: base, encoding: "utf8" }); expect(b.status).toBe(2); expect(b.stderr).toMatch(/fail closed/);
    const c = spawnSync("node", [new URL("scripts/agent/release-gate.mjs", root).pathname, "--pr", "1", "--dry-run"], { env: { ...base, GITHUB_REPOSITORY: "evil/repo" }, encoding: "utf8" }); expect(c.status).toBe(2);
  });
});

describe("after a successful merge nothing is ever reported as 'held'", () => {
  const MERGED_OUTCOMES = ["released", "merged_deploy_failed", "merged_health_failed", "merged_report_failed"];
  const afterMerge = (w) => w.world.calls.some((c) => c.startsWith("merge:"));
  it("CRM down for every report after the merge -> merged_report_failed (never held), the gate still verifies, and it exits as a failure", async () => {
    const w = fakeWorld({ recordFails: true }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("merged_report_failed"); expect(r.mergeSha).toBe(MERGED); expect(afterMerge(w)).toBe(true); expect(r.reason).toMatch(/did not accept/);
    expect(w.world.calls).toContain("deploySignals");
    expect(w.world.calls.filter((c) => c === "record:merged").length).toBe(2);   // one retry
  });
  it("the 'merged' report fails but the rest is fine -> still not released (the CRM lease stays) and never held", async () => {
    const w = fakeWorld({ recordFails: ["merged"] }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("merged_report_failed"); expect(r.outcome).not.toBe("held");
  });
  it("'merged' cannot be recorded -> 'deployed' is never sent, so the CRM lease is not settled", async () => {
    const w = fakeWorld({ recordFails: ["merged"] }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("merged_report_failed"); expect(w.world.calls).not.toContain("record:deployed"); expect(r.reason).toMatch(/could not be recorded/);
  });
  it("the CRM refusing 'deployed' (merge not on record) also ends as merged_report_failed", async () => {
    const w = fakeWorld(); const rec = w.crm.record; w.crm.record = async (ref, phase, ...rest) => (phase === "deployed" ? { recorded: false, reason: "the merge was not recorded first" } : rec(ref, phase, ...rest));
    expect((await attemptRelease(w.args())).outcome).toBe("merged_report_failed");
  });
  it("only the final 'deployed' report fails -> merged_report_failed (settlement never reached the CRM, so releases stay blocked)", async () => {
    const w = fakeWorld({ recordFails: ["deployed"] }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("merged_report_failed"); expect(r.mergeSha).toBe(MERGED);
  });
  it("deployment reporting fails after a failed deployment -> merged_report_failed, not merged_deploy_failed, so the run fails and nothing says 'held'", async () => {
    const w = fakeWorld({ deploy: [{ source: "deployment", name: "Production", state: "failure" }], recordFails: ["deploy_failed"] }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("merged_report_failed"); expect(r.reason).toMatch(/deployment reported a failure/);
  });
  it("health reporting fails -> merged_report_failed", async () => {
    const w = fakeWorld({ healthFail: true, recordFails: ["health_failed"] }); expect((await attemptRelease(w.args())).outcome).toBe("merged_report_failed");
  });
  it("a deployment lookup that throws is a failed deployment (reported), a health check that throws is a failed health check (reported)", async () => {
    const d = fakeWorld({ deployThrows: true }); const rd = await attemptRelease(d.args()); expect(rd.outcome).toBe("merged_deploy_failed"); expect(d.rec.at(-1).phase).toBe("deploy_failed");
    const h = fakeWorld({ healthThrows: true }); const rh = await attemptRelease(h.args()); expect(rh.outcome).toBe("merged_health_failed"); expect(h.rec.at(-1).phase).toBe("health_failed");
  });
  it("an unexpected exception after the merge pauses releases and is never 'held'", async () => {
    const w = fakeWorld(); const orig = w.github.deploymentSignals; w.github.deploymentSignals = async () => { throw new Error("boom"); };
    const args = w.args(); args.sleep = async () => { throw new Error("sleep exploded"); };
    const r = await attemptRelease({ ...args, fetchImpl: undefined, github: w.github }); expect(MERGED_OUTCOMES).toContain(r.outcome); expect(r.mergeSha).toBe(MERGED); void orig;
  });
  it("the merge call loses its connection but GitHub says it merged -> post-merge path (never 'held')", async () => {
    const w = fakeWorld({ networkError: true, mergedAnyway: true }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("released"); expect(r.mergeSha).toBe(MERGED); expect(w.rec.map((x) => x.phase)).toEqual(["merged", "deployed"]);
  });
  it("the merge call loses its connection and GitHub confirms it did NOT merge -> held truthfully", async () => {
    const w = fakeWorld({ networkError: true }); const r = await attemptRelease(w.args()); expect(r.outcome).toBe("held"); expect(w.rec.at(-1).detail.codes).toContain("GATE_ERROR");
  });
  it("the merge outcome cannot be determined at all -> merge_state_unknown (not held, not released; the CRM lease is left in place)", async () => {
    const w = fakeWorld({ networkError: true, pullFailsAfterMerge: true }); const r = await attemptRelease(w.args());
    expect(r.outcome).toBe("merge_state_unknown"); expect(w.rec.map((x) => x.phase)).not.toContain("blocked");
  });
  it("a refusal BEFORE the merge still releases the lease (blocked) and reports held", async () => {
    const w = fakeWorld({ mergeError: true }); expect((await attemptRelease(w.args())).outcome).toBe("held"); expect(w.rec.map((x) => x.phase)).toEqual(["blocked"]);
  });
  it("the CLI treats every unsettled post-merge outcome as a failed run (stops after it, non-zero exit)", () => {
    const src = fs.readFileSync(new URL("scripts/agent/release-gate.mjs", root), "utf8");
    for (const o of ["merged_deploy_failed", "merged_health_failed", "merged_report_failed", "merge_state_unknown"]) expect(src).toContain(`"${o}"`);
  });
  it("the CRM lease has no expiry of its own: settled only by a recorded outcome or an administrator (migration pins it)", () => {
    const sql = fs.readFileSync(new URL("supabase/migrations/20261118020000_ai_developer_safe_release.sql", root), "utf8");
    expect(sql).toMatch(/p_phase = 'deployed' and l\.release_state is distinct from 'merged'/);
    expect(sql).toMatch(/release_inflight_pr is not null and c\.release_inflight_pr <> p_pr/); expect(sql).not.toMatch(/release_inflight_until > now\(\)/); expect(sql).not.toMatch(/interval '45 minutes'/);
  });
});
