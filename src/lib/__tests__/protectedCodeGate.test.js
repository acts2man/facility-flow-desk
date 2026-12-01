// The protected-code review gate: it must be decided by WHAT A PULL REQUEST CHANGES, never by what its branch is called.
//
// Issue #1081. Until 2026-11-22 both jobs in care-hub-pr.yml were guarded by
//   if: ... contains(body,'care-hub-ref:') || startsWith(head.ref,'claude/')
// so a pull request from any other branch skipped the protected-code job entirely. A skipped check is neither a pass nor a fail, so GitHub
// reported such a pull request as `mergeable_state: clean` while it changed protected files. PR #1079 (branch `fix/...`) changed
// supabase/migrations/, CLAUDE.md and docs/agent/ and was evaluated by nothing; #1080, the byte-identical tree from a `claude/` branch, was
// correctly held. This file exists so that cannot come back: it pins the absence of the condition AND the behaviour of the script that decides.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { checkChange } from "../../../scripts/agent/pr-policy-check.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const WORKFLOW = fs.readFileSync(path.join(ROOT, ".github/workflows/care-hub-pr.yml"), "utf8");

/** The policy job's `if:` line, or null when it has none. */
function policyJobCondition() {
  const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:"));
  const policy = jobs.slice(jobs.indexOf("\n  policy:"), jobs.indexOf("\n  tests:"));
  const line = policy.split("\n").find((l) => /^\s{4}if:/.test(l));
  return line ?? null;
}

describe("the workflow cannot select the protected-code job by branch name", () => {
  it("the policy job's condition does not look at the branch name or the PR body", () => {
    const cond = policyJobCondition();
    // An event-kind condition is required (the workflow listens to both pull_request and pull_request_target) and is not a scoping rule.
    expect(cond).not.toBeNull();
    expect(cond).toContain("pull_request_target");
    expect(cond).not.toMatch(/head\.ref/);
    expect(cond).not.toMatch(/head_ref/);
    expect(cond).not.toMatch(/care-hub-ref/);
    expect(cond).not.toMatch(/claude\//);
    expect(cond).not.toMatch(/pull_request\.body/);
  });

  it("the job names are unchanged: they are an interface the CRM matches on", () => {
    expect(WORKFLOW).toContain("name: care-hub protected-code review required (fails when protected files change)");
    expect(WORKFLOW).toContain("name: care-hub tests (vitest and build)");
  });

  it("the policy job still runs base-branch code and never executes the pull request", () => {
    const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:"));
    const policy = jobs.slice(jobs.indexOf("\n  policy:"), jobs.indexOf("\n  tests:"));
    expect(policy).toContain("node scripts/agent/pr-policy-check.mjs");
    expect(policy).not.toMatch(/npm (ci|install)/);     // nothing from the PR is installed
    expect(policy).not.toMatch(/npx|vitest|npm run/);   // nothing from the PR is executed
  });

  it("records why the tests job is still scoped, so the asymmetry is not read as an oversight", () => {
    expect(WORKFLOW).toMatch(/COST decision, not a security one/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// What the gate actually decides, exercised against real git repositories. A branch name is varied deliberately: the same
// diff must produce the same verdict whether the branch is called `claude/x`, `fix/x` or `main-ish`.
describe("the gate's verdict comes from the diff", () => {
  let dir;
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" } });

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "protected-gate-"));
    git("init", "-q", "-b", "main");
    // A baseline containing one file in each place the policy cares about.
    for (const f of ["src/pages/Thing.jsx", "supabase/migrations/20200101000000_x.sql", ".github/workflows/care-hub-pr.yml",
                     "scripts/agent/pr-policy-check.mjs", "scripts/agent/release-policy.json", "src/lib/permissions.js",
                     "infra/agent/lib/policy.mjs", "CLAUDE.md", "docs/agent/NOTES.md", "src/lib/harmless.js"]) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), "// baseline\n");
    }
    git("add", "-A"); git("commit", "-qm", "baseline");
  });
  afterAll(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });

  /** Commit `edits` on a branch called `branch` and return the gate's findings. */
  function verdictOn(branch, edits) {
    git("checkout", "-q", "main");
    git("checkout", "-q", "-B", branch);
    for (const [f, body] of Object.entries(edits)) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), body);
    }
    git("add", "-A"); git("commit", "-qm", `edit on ${branch}`);
    return checkChange({ cwd: dir, base: "main", head: branch });
  }

  it("an ordinary frontend change passes", () => {
    const { findings } = verdictOn("fix/ordinary", { "src/pages/Thing.jsx": "// changed\n" });
    expect(findings).toEqual([]);
  });

  it("the SAME protected change is caught from every branch name", () => {
    const edit = { "supabase/migrations/20200101000000_x.sql": "-- changed\n" };
    const names = ["claude/with-the-blessed-prefix", "fix/the-convention-claude-md-documents", "feature/x", "audit/x", "whatever"];
    const verdicts = names.map((n) => verdictOn(n, edit).findings.map((f) => `${f.path}:${f.rule}`).sort());
    // identical, non-empty, for all of them - the branch name contributes nothing
    for (const v of verdicts) expect(v.length).toBeGreaterThan(0);
    for (const v of verdicts) expect(v).toEqual(verdicts[0]);
  });

  it.each([
    ["supabase/migrations/20200101000000_x.sql", "a migration"],
    [".github/workflows/care-hub-pr.yml", "the workflow that runs this very check"],
    ["scripts/agent/pr-policy-check.mjs", "the script that decides the check"],
    ["scripts/agent/release-policy.json", "the release gate's trusted policy"],
    ["src/lib/computeNextInvoiceDate.js", "when a resident's next invoice falls due"],
    ["src/components/billing/ChangePayerDialog.jsx", "which payer a resident is billed under"],
    ["src/components/billing/InvoiceList.jsx", "deletes invoices, despite reading as a list"],
    ["infra/agent/lib/policy.mjs", "the protected-path policy itself"],
    ["CLAUDE.md", "the project briefing"],
    ["docs/agent/NOTES.md", "the agent documentation"],
  ])("a change to %s is held for review (%s)", (file) => {
    const { findings } = verdictOn("fix/touching-protected", { [file]: "// changed\n" });
    expect(findings.map((f) => f.path)).toContain(file);
  });

  it("a protected change hidden among ordinary ones is still caught", () => {
    const { findings } = verdictOn("fix/mixed", {
      "src/pages/Thing.jsx": "// a\n", "src/lib/harmless.js": "// b\n",
      "src/lib/computeNextInvoiceDate.js": "// the real payload\n",
    });
    expect(findings.map((f) => f.path)).toEqual(["src/lib/computeNextInvoiceDate.js"]);
  });

  it("deleting a file needs a person, whatever the file is", () => {
    git("checkout", "-q", "main"); git("checkout", "-q", "-B", "fix/delete");
    fs.rmSync(path.join(dir, "src/lib/harmless.js"));
    git("add", "-A"); git("commit", "-qm", "delete");
    const { findings } = checkChange({ cwd: dir, base: "main", head: "fix/delete" });
    expect(findings.map((f) => f.rule)).toContain("deletion");
  });

  it("a symlink is refused", () => {
    git("checkout", "-q", "main"); git("checkout", "-q", "-B", "fix/symlink");
    fs.symlinkSync("/etc/passwd", path.join(dir, "src/lib/sneaky.js"));
    git("add", "-A"); git("commit", "-qm", "symlink");
    const { findings } = checkChange({ cwd: dir, base: "main", head: "fix/symlink" });
    expect(findings.map((f) => f.rule)).toContain("symlink");
  });

  it("an empty change set has nothing to hold", () => {
    const { files, findings } = checkChange({ cwd: dir, base: "main", head: "main" });
    expect(files).toEqual([]);
    expect(findings).toEqual([]);
  });
});

describe("finance report paths", () => {
  it("allows the report work and keeps invoice and payment code protected", async () => {
    const { protectedReason, requiresManualBillingReview } = await import("../../../infra/agent/lib/policy.mjs");
    const { classifyChange } = await import("../../../scripts/agent/lib/releasePolicy.mjs");
    for (const file of ["src/pages/FinanceReports.jsx", "src/components/finance/InsuranceReport.jsx",
      "src/components/finance/ReportSmartFilter.jsx", "src/components/finance/__tests__/ReportSmartFilter.test.jsx"]) {
      expect(protectedReason(file)).toBeNull();
    }
    expect(protectedReason("src/lib/invoiceDueDate.js")).not.toBeNull();
    expect(requiresManualBillingReview("src/components/billing/PostPaymentSplitDialog.jsx")).toBe(true);
    const config = { frontend: { allowlist: ["src/pages/**/*.jsx"] } };
    const file = { filename: "src/pages/FinanceReports.jsx", status: "modified", additions: 1, deletions: 0 };
    expect(classifyChange([{ ...file, patch: "+const filtered = rows.filter(matchesSearch);" }], config).category).toBe("frontend_allowlist");
    expect(classifyChange([{ ...file, patch: "+row.next_invoice_date = next;" }], config).blockers.map(x => x.code)).toContain("AUTOMATIC_BILLING_REVIEW");
  });
});
